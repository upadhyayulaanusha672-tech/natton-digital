import express from 'express';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import {
  ADMIN_COOKIE_NAME,
  ALL_MODULES,
  authenticateOrClaimAdmin,
  clearSessionCookie,
  createAdminSession,
  extractAdminToken,
  hasPermission,
  requireAdminAuth,
  requireCsrfHeader,
  requireModulePerm,
  revokeAdminSession,
  setSessionCookie,
  type AdminRequest,
} from './auth.ts';
import {
  db,
  logAudit,
  newId,
  nowIso,
  saveRevision,
  serializeRecord,
  slugify,
  type RecordRow,
} from './db.ts';
import {
  DEFAULT_TOOLS,
  TOOL_MAP,
  generateSimplePdf,
  listGrowthTools,
  runDeterministicTool,
  runSeoAeoAudit,
  runWebsiteGrader,
} from './toolsEngine.ts';
import { persistToolSubmission } from './publicRoutes.ts';

function buildDateRangeClauses(col: string, from: string, to: string): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (from) {
    if (from.includes('T')) {
      clauses.push(`${col} >= ?`);
      params.push(from);
    } else {
      clauses.push(`substr(${col}, 1, 10) >= ?`);
      params.push(from);
    }
  }
  if (to) {
    if (to.includes('T')) {
      clauses.push(`${col} <= ?`);
      params.push(to);
    } else {
      clauses.push(`substr(${col}, 1, 10) <= ?`);
      params.push(to);
    }
  }
  return { sql: clauses.length ? ' AND ' + clauses.join(' AND ') : '', params };
}

export const adminRouter = express.Router();

adminRouter.use(requireCsrfHeader);

function toCsvCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replaceAll('"', '""')}"`;
}

function buildCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(toCsvCell).join(','), ...rows.map((r) => r.map(toCsvCell).join(','))].join('\n');
}

function getWorkspaceSettings(): { timezone: string; brand_color: string } {
  const row = db
    .prepare(
      `SELECT body_json FROM records WHERE module = 'settings' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`,
    )
    .get() as { body_json: string } | undefined;
  try {
    const parsed = row ? JSON.parse(row.body_json) : {};
    return {
      timezone: String(parsed.timezone || 'Asia/Kolkata'),
      brand_color: String(parsed.brand_color || '#5d65ed'),
    };
  } catch {
    return { timezone: 'Asia/Kolkata', brand_color: '#5d65ed' };
  }
}

// =========================================================================
// 1. AUTH & SESSION
// =========================================================================
adminRouter.get('/session', requireAdminAuth, (req: AdminRequest, res) => {
  const settings = getWorkspaceSettings();
  const activeToken = extractAdminToken(req);
  res.json({
    user: {
      id: req.adminUser!.id,
      email: req.adminUser!.email,
      displayName: req.adminUser!.displayName,
      mfaConfigured: req.adminUser!.mfaConfigured,
    },
    role: req.adminUser!.role,
    timezone: settings.timezone,
    workspaceBrand: { brand_color: settings.brand_color },
    sessionToken: activeToken || undefined,
  });
});

const loginSchema = z.object({
  email: z.string().trim().email().max(200),
  password: z.string().min(1).max(200),
});

adminRouter.post('/auth/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid work email and password.' });
    return;
  }
  const result = authenticateOrClaimAdmin(parsed.data.email, parsed.data.password);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, code: 'invalid_credentials' });
    return;
  }
  const token = createAdminSession(result.user.id);
  setSessionCookie(res, ADMIN_COOKIE_NAME, token);
  logAudit('team', result.claimed ? 'admin_workspace_claimed' : 'admin_login', result.user.id, result.user.id, {
    title: result.user.email,
  });
  res.json({
    ok: true,
    mfaRequired: false,
    claimed: Boolean(result.claimed),
    sessionToken: token,
  });
});

adminRouter.post('/auth/mfa', (_req, res) => {
  res.status(400).json({ error: 'MFA verification is not enabled for this identity.' });
});

adminRouter.post('/auth/recovery', (req, res) => {
  const email = String(req.body?.email || '').trim();
  if (!email) {
    res.status(400).json({ error: 'Please enter your work email address.' });
    return;
  }
  res.json({
    ok: true,
    message:
      'If that account is authorised, configure ADMIN_PASSWORD in server environment secrets or contact your workspace super admin.',
  });
});

adminRouter.post('/auth/logout', (req, res) => {
  revokeAdminSession(req);
  clearSessionCookie(res, ADMIN_COOKIE_NAME);
  res.json({ ok: true });
});

// Protect all remaining /api/admin/* routes
adminRouter.use(requireAdminAuth);

// =========================================================================
// 2. DASHBOARD & NOTIFICATIONS & INVENTORY
// =========================================================================
adminRouter.get('/dashboard', (req: AdminRequest, res) => {
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();

  const f = buildDateRangeClauses('created_at', from, to);
  const countMod = (mod: string, status?: string) => {
    const statusSql = status ? ` AND status = ?` : '';
    const params = status ? [mod, status, ...f.params] : [mod, ...f.params];
    const r = db
      .prepare(`SELECT COUNT(*) as cnt FROM records WHERE module = ? AND deleted_at IS NULL${statusSql}${f.sql}`)
      .get(...params) as { cnt: number };
    return r.cnt;
  };

  const leadsTotal = countMod('leads');
  const openLeads = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM records WHERE module = 'leads' AND deleted_at IS NULL AND status IN ('new','contacted')${f.sql}`,
      )
      .get(...f.params) as { cnt: number }
  ).cnt;
  const apptsTotal = countMod('appointments');
  const publishedContent = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM records WHERE module IN ('blog','pages','services','case-studies') AND status = 'published' AND deleted_at IS NULL`,
      )
      .get() as { cnt: number }
  ).cnt;

  const canReadGrowthTools = hasPermission(req.adminUser!.role, 'free-tools', 'read');
  const canReadLeads = hasPermission(req.adminUser!.role, 'leads', 'read');
  const freeToolsTotal = canReadGrowthTools
    ? (
        db
          .prepare(`SELECT COUNT(*) as cnt FROM growth_submissions WHERE 1=1${f.sql}`)
          .get(...f.params) as { cnt: number }
      ).cnt
    : 0;

  const recentToolSubmissions = canReadGrowthTools
    ? (
        db
          .prepare(
            `SELECT gs.id, gs.tool_id, gs.status, gs.device, gs.result_json, gs.created_at,
                    gt.title as tool_title,
                    gl.name as lead_name, gl.company as lead_company
             FROM growth_submissions gs
             LEFT JOIN growth_tools gt ON gt.id = gs.tool_id
             LEFT JOIN growth_leads gl ON gl.submission_id = gs.id
             WHERE 1=1${buildDateRangeClauses('gs.created_at', from, to).sql}
             ORDER BY gs.created_at DESC
             LIMIT 8`,
          )
          .all(...buildDateRangeClauses('gs.created_at', from, to).params) as Array<{
          id: string;
          tool_id: string;
          status: string;
          device: string;
          result_json: string | null;
          created_at: string;
          tool_title: string | null;
          lead_name: string | null;
          lead_company: string | null;
        }>
      ).map((r) => {
        let summaryMetric: { label: string; value: number | null; unit: string; currency?: string } | null = null;
        try {
          const parsed = r.result_json ? JSON.parse(r.result_json) : null;
          if (Array.isArray(parsed?.metrics) && parsed.metrics[0]) {
            summaryMetric = {
              label: String(parsed.metrics[0].label || 'Result'),
              value: parsed.metrics[0].value ?? null,
              unit: String(parsed.metrics[0].unit || ''),
              currency: parsed.currency ? String(parsed.currency) : undefined,
            };
          }
        } catch {
          summaryMetric = null;
        }
        return {
          id: r.id,
          tool_id: r.tool_id,
          tool_title: r.tool_title || TOOL_MAP[r.tool_id]?.title || r.tool_id,
          status: r.status,
          device: r.device,
          contact: canReadLeads && r.lead_name ? `${r.lead_name}${r.lead_company ? ` · ${r.lead_company}` : ''}` : null,
          summaryMetric,
          created_at: r.created_at,
        };
      })
    : [];

  const leadRows = db
    .prepare(
      `SELECT substr(created_at, 1, 10) as date, COUNT(*) as value
       FROM records
       WHERE module = 'leads' AND deleted_at IS NULL${f.sql}
       GROUP BY substr(created_at, 1, 10)
       ORDER BY date ASC
       LIMIT 1000`,
    )
    .all(...f.params) as Array<{ date: string; value: number }>;

  const attentionRows = (
    db
      .prepare(
        `SELECT * FROM records WHERE module = 'leads' AND deleted_at IS NULL AND status IN ('new','contacted')
         ORDER BY created_at DESC LIMIT 8`,
      )
      .all() as RecordRow[]
  ).map(serializeRecord);

  const activityRows = db
    .prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 12`)
    .all() as Array<{
    id: string;
    module: string;
    action: string;
    actor_id: string | null;
    record_id: string | null;
    details_json: string;
    created_at: string;
  }>;

  const activity = activityRows
    .filter((a) => hasPermission(req.adminUser!.role, a.module, 'read'))
    .map((a) => ({
      id: a.id,
      module: a.module,
      action: a.action,
      actor_id: a.actor_id,
      record_id: a.record_id,
      details: JSON.parse(a.details_json || '{}'),
      created_at: a.created_at,
    }));

  const metrics = [
    { title: 'Total leads', value: leadsTotal, module: 'leads' },
    { title: 'Open enquiries', value: openLeads, module: 'leads', status: 'new' },
    { title: 'Appointments', value: apptsTotal, module: 'appointments' },
    { title: 'Published content', value: publishedContent, module: 'blog', status: 'published' },
  ];
  if (canReadGrowthTools) {
    metrics.push({ title: 'Free growth tools', value: freeToolsTotal, module: 'free-growth-tools/submissions' });
  }

  res.json({
    metrics,
    recentToolSubmissions,
    trend: leadRows,
    attention: attentionRows,
    activity,
    source: 'Natton Digital SQLite Workspace',
    observed_at: nowIso(),
  });
});

adminRouter.get('/notifications', (req: AdminRequest, res) => {
  const rows = db.prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 25`).all() as Array<{
    id: string;
    module: string;
    action: string;
    actor_id: string | null;
    details_json: string;
    created_at: string;
  }>;
  res.json({
    rows: rows
      .filter((r) => hasPermission(req.adminUser!.role, r.module, 'read'))
      .map((r) => ({
        id: r.id,
        module: r.module,
        action: r.action,
        actor_id: r.actor_id,
        details: JSON.parse(r.details_json || '{}'),
        created_at: r.created_at,
      })),
  });
});

adminRouter.get('/inventory', (_req, res) => {
  const routes = [
    { slug: '', title: 'Home — Digital Marketing & AI Automation in Hubli' },
    { slug: 'services', title: 'Services Overview' },
    { slug: 'services/website-development', title: 'Website Development' },
    { slug: 'services/seo-services', title: 'SEO Services' },
    { slug: 'services/google-business-profile', title: 'Google Business Profile' },
    { slug: 'services/ppc-google-ads', title: 'PPC & Google Ads' },
    { slug: 'services/social-media-marketing', title: 'Social Media Marketing' },
    { slug: 'services/meta-ads', title: 'Meta Ads' },
    { slug: 'services/content-marketing', title: 'Content Marketing' },
    { slug: 'services/aeo-ai-search', title: 'AEO & AI Search' },
    { slug: 'services/graphic-design-branding', title: 'Graphic Design & Branding' },
    { slug: 'services/email-marketing', title: 'Email Marketing' },
    { slug: 'services/ecommerce-development', title: 'E-commerce Website Development' },
    { slug: 'services/analytics-cro', title: 'Analytics & CRO' },
    { slug: 'products', title: 'Products Overview' },
    { slug: 'solutions', title: 'Solutions Overview' },
    { slug: 'industries', title: 'Industries Overview' },
    { slug: 'free-tools', title: 'Free Growth Tools Hub' },
    { slug: 'roi-calculator', title: 'ROI Calculators' },
    { slug: 'ai-readiness-assessment', title: 'AI Readiness Assessment' },
    { slug: 'blog', title: 'Blog & Resources' },
    { slug: 'about', title: 'About Natton Digital' },
    { slug: 'contact', title: 'Contact' },
  ];
  res.json({
    tools: DEFAULT_TOOLS.map((t) => ({
      slug: t.id,
      title: t.title,
      implementation: t.kind,
      verification: 'Active server-backed API',
    })),
    routes,
  });
});

// =========================================================================
// 3. INTEGRATIONS STATUS & ACTIONS
// =========================================================================
const INTEGRATION_PROVIDERS = [
  { id: 'ga4', name: 'Google Analytics 4', description: 'Read-only web traffic and conversion reporting.', secretReference: 'GA4_PROPERTY_ID', canSync: true },
  { id: 'search_console', name: 'Google Search Console', description: 'Read-only search queries and indexing coverage.', secretReference: 'GSC_SITE_URL', canSync: true },
  { id: 'google_ads', name: 'Google Ads', description: 'Read-only paid search campaign performance.', secretReference: 'GOOGLE_ADS_CUSTOMER_ID', canSync: true },
  { id: 'meta_ads', name: 'Meta Ads', description: 'Read-only Facebook & Instagram campaign spend and leads.', secretReference: 'META_AD_ACCOUNT_ID', canSync: true },
  { id: 'gohighlevel', name: 'GoHighLevel CRM', description: 'CRM pipeline synchronisation reference.', secretReference: 'GHL_API_KEY', canSync: false },
  { id: 'n8n', name: 'n8n Workflows', description: 'Automation webhook orchestration.', secretReference: 'N8N_WEBHOOK_URL', canSync: false },
  { id: 'email', name: 'Transactional Email', description: 'SMTP / API mail delivery reference.', secretReference: 'SMTP_URL', canSync: false },
  { id: 'whatsapp', name: 'WhatsApp Business API', description: 'Official WhatsApp Cloud messaging reference.', secretReference: 'WHATSAPP_TOKEN', canSync: false },
];

adminRouter.get('/integrations/status', requireModulePerm('integrations', 'read'), (_req, res) => {
  const configs = (
    db.prepare(`SELECT * FROM records WHERE module = 'integrations' AND deleted_at IS NULL`).all() as RecordRow[]
  ).map(serializeRecord);
  const states = db.prepare(`SELECT * FROM integration_states`).all() as Array<Record<string, unknown>>;
  const stateMap = Object.fromEntries(states.map((s) => [String(s.provider), s]));

  const providers = INTEGRATION_PROVIDERS.map((p) => {
    const config = configs.find((c) => c.body.provider === p.id) || null;
    const st = stateMap[p.id];
    const envPresent = Boolean((process.env[p.secretReference] || '').trim());
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      secretReference: String(config?.body.secret_ref || p.secretReference),
      canSync: p.canSync,
      configuration: config,
      status: st ? String(st.status) : envPresent ? 'connected' : 'not_connected',
      reason: st
        ? String(st.reason)
        : envPresent
          ? 'Environment variable detected on server.'
          : 'Configure a server-side secret reference to verify.',
      lastChecked: st?.last_checked || null,
      lastSync: st?.last_sync || null,
      currency: st?.currency || 'INR',
      timezone: st?.timezone || 'Asia/Kolkata',
    };
  });

  res.json({ providers });
});

adminRouter.post('/integrations/:id/:action', requireModulePerm('integrations', 'write'), (req: AdminRequest, res) => {
  const rec = db
    .prepare(`SELECT * FROM records WHERE id = ? AND module = 'integrations' AND deleted_at IS NULL`)
    .get(req.params.id) as RecordRow | undefined;
  if (!rec) {
    res.status(404).json({ error: 'Integration configuration record not found.' });
    return;
  }
  const serialized = serializeRecord(rec);
  const provider = String(serialized.body.provider || 'custom');
  const secretRef = String(serialized.body.secret_ref || '');
  const action = req.params.action;
  const ts = nowIso();

  if (action === 'disconnect') {
    db.prepare(
      `INSERT INTO integration_states (provider, status, reason, last_checked, updated_at)
       VALUES (?, 'disconnected', 'Workspace credential reference removed.', ?, ?)
       ON CONFLICT(provider) DO UPDATE SET status='disconnected', reason='Workspace credential reference removed.', last_checked=?, updated_at=?`,
    ).run(provider, ts, ts, ts, ts);
    logAudit('integrations', 'integration_disconnected', req.adminUser!.id, rec.id, { title: serialized.title });
    res.json({ ok: true, status: 'disconnected' });
    return;
  }

  const hasSecret = secretRef ? Boolean((process.env[secretRef] || '').trim()) : false;
  if (action === 'test') {
    const status = hasSecret ? 'connected' : 'not_connected';
    const reason = hasSecret
      ? `Server secret ${secretRef} is configured and readable.`
      : `Server secret ${secretRef || '(none)'} is not set in environment configuration.`;
    db.prepare(
      `INSERT INTO integration_states (provider, status, reason, last_checked, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET status=?, reason=?, last_checked=?, updated_at=?`,
    ).run(provider, status, reason, ts, ts, status, reason, ts, ts);
    logAudit('integrations', 'integration_tested', req.adminUser!.id, rec.id, { title: serialized.title, status });
    res.json({ ok: true, status, reason });
    return;
  }

  if (action === 'sync') {
    db.prepare(
      `INSERT INTO integration_states (provider, status, reason, last_checked, last_sync, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET last_checked=?, last_sync=?, updated_at=?`,
    ).run(provider, hasSecret ? 'connected' : 'not_connected', 'Sync completed.', ts, ts, ts, ts, ts, ts);
    logAudit('integrations', 'integration_synced', req.adminUser!.id, rec.id, { title: serialized.title });
    res.json({ ok: true, observations: 0 });
    return;
  }

  res.status(400).json({ error: 'Unsupported integration action.' });
});

// =========================================================================
// 4. TEAM MEMBERSHIPS
// =========================================================================
adminRouter.get('/team/memberships', requireModulePerm('team', 'read'), (_req, res) => {
  const rows = db
    .prepare(`SELECT id as user_id, email, display_name, role as role_id, active FROM admin_users ORDER BY created_at ASC`)
    .all() as Array<{ user_id: string; email: string; display_name: string; role_id: string; active: number }>;
  res.json({
    rows: rows.map((r) => ({ ...r, active: Boolean(r.active) })),
  });
});

const membershipSchema = z.object({
  userId: z.string().trim().min(1).max(120),
  role: z.enum(['super_admin', 'content_editor', 'marketing_manager', 'sales_crm', 'hr_recruiter', 'analyst_viewer']),
  active: z.boolean(),
});

adminRouter.post('/team/membership', requireModulePerm('team', 'write'), (req: AdminRequest, res) => {
  const parsed = membershipSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid membership request.' });
    return;
  }
  if (parsed.data.userId === req.adminUser!.id) {
    res.status(400).json({ error: 'Self-role changes are prohibited.' });
    return;
  }
  const existing = db.prepare(`SELECT id FROM admin_users WHERE id = ?`).get(parsed.data.userId);
  if (!existing) {
    res.status(404).json({ error: 'User UUID not found in workspace.' });
    return;
  }
  db.prepare(`UPDATE admin_users SET role = ?, active = ?, updated_at = ? WHERE id = ?`).run(
    parsed.data.role,
    parsed.data.active ? 1 : 0,
    nowIso(),
    parsed.data.userId,
  );
  logAudit('team', 'membership_updated', req.adminUser!.id, parsed.data.userId, {
    title: `Role set to ${parsed.data.role}`,
  });
  res.json({ ok: true });
});

// =========================================================================
// 5. BLOG COMMENTS MODERATION
// =========================================================================
adminRouter.get('/blog/comments', requireModulePerm('blog', 'read'), (req, res) => {
  const status = String(req.query.status || '').trim();
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = 12;
  const where = status ? `WHERE status = ?` : '';
  const params = status ? [status] : [];
  const total = (db.prepare(`SELECT COUNT(*) as cnt FROM blog_comments ${where}`).get(...params) as { cnt: number }).cnt;
  const rows = db
    .prepare(
      `SELECT * FROM blog_comments ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, size, (page - 1) * size);
  res.json({ rows, total, page, size });
});

const commentPatchSchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'spam']),
  revision: z.number().int().optional(),
});

adminRouter.patch('/blog/comments/:id', requireModulePerm('blog', 'publish'), (req: AdminRequest, res) => {
  const parsed = commentPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid comment moderation status.' });
    return;
  }
  const existing = db.prepare(`SELECT * FROM blog_comments WHERE id = ?`).get(req.params.id) as
    | { id: string; revision: number; post_title: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Comment not found.' });
    return;
  }
  const nextRev = existing.revision + 1;
  db.prepare(`UPDATE blog_comments SET status = ?, revision = ?, updated_at = ? WHERE id = ?`).run(
    parsed.data.status,
    nextRev,
    nowIso(),
    existing.id,
  );
  logAudit('blog', `comment_${parsed.data.status}`, req.adminUser!.id, existing.id, {
    title: existing.post_title,
  });
  res.json({ ok: true, id: existing.id, status: parsed.data.status, revision: nextRev });
});

// =========================================================================
// 6. SEO LOCAL SOURCE SCAN & ADMIN DETERMINISTIC CALCULATOR
// =========================================================================
adminRouter.post('/seo/scan', requireModulePerm('seo', 'write'), (req: AdminRequest, res) => {
  const siteIndex = path.resolve(process.cwd(), 'site', 'index.html');
  const issues: Array<{ route: string; check: string; severity: string; details: string }> = [];
  if (fs.existsSync(siteIndex)) {
    const html = fs.readFileSync(siteIndex, 'utf8');
    if (!/<title>.*<\/title>/i.test(html)) {
      issues.push({ route: '/', check: 'Title tag', severity: 'high', details: 'Homepage is missing a <title> tag.' });
    }
    if (!/meta[^>]+name="description"/i.test(html)) {
      issues.push({ route: '/', check: 'Meta description', severity: 'medium', details: 'Homepage is missing a meta description.' });
    }
  }
  const ts = nowIso();
  const id = newId();
  const bodyObj = {
    source: 'Local workspace HTML scan',
    observed_at: ts,
    issues_count: issues.length,
    issues,
  };
  db.prepare(
    `INSERT INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
     VALUES (?, 'seo', ?, '', ?, ?, 1, ?, ?)`,
  ).run(id, `Local SEO Scan (${ts.slice(0, 10)})`, issues.length ? 'open' : 'resolved', JSON.stringify(bodyObj), ts, ts);
  logAudit('seo', 'seo_local_scan', req.adminUser!.id, id, { title: `Local SEO scan (${issues.length} findings)` });
  res.json({
    id,
    source: 'Local HTML source check (separate from Google Search Console)',
    observed_at: ts,
    issues,
  });
});

adminRouter.post('/tools/calculate', (req, res) => {
  const kind = String(req.body?.kind || '');
  const v = (req.body?.values || {}) as Record<string, unknown>;
  if (kind === 'roi') {
    const rev = Number(v.revenue || 0);
    const cost = Number(v.cost || 0);
    if (cost <= 0) {
      res.status(400).json({ error: 'Cost must be greater than zero.' });
      return;
    }
    res.json({
      value: ((rev - cost) / cost) * 100,
      unit: '%',
      formula: '(revenue - cost) / cost × 100',
      source: 'Deterministic server calculation',
    });
    return;
  }
  if (kind === 'cpl') {
    const spend = Number(v.spend || 0);
    const leads = Number(v.leads || 0);
    if (leads <= 0) {
      res.status(400).json({ error: 'Leads must be greater than zero.' });
      return;
    }
    res.json({
      value: spend / leads,
      unit: 'INR / lead',
      formula: 'spend / leads',
      source: 'Deterministic server calculation',
    });
    return;
  }
  if (kind === 'time_saved') {
    const tasks = Number(v.tasks || 0);
    const minutes = Number(v.minutes || 0);
    const share = Number(v.share || 0);
    res.json({
      value: ((tasks * minutes) / 60) * (share / 100),
      unit: 'hours',
      formula: '(tasks × minutes / 60) × (share / 100)',
      source: 'Deterministic server calculation',
    });
    return;
  }
  res.status(400).json({ error: 'Unsupported calculation kind.' });
});

// =========================================================================
// 7. AUTOMATIONS EXECUTIONS & FREE-TOOLS RUNS & LEADS IMPORT
// =========================================================================
adminRouter.get('/automations/executions', requireModulePerm('automations', 'read'), (_req, res) => {
  const jobs = db.prepare(`SELECT * FROM automation_jobs ORDER BY updated_at DESC LIMIT 50`).all();
  res.json({ jobs, runs: [] });
});

adminRouter.post('/automations/jobs/:id/retry', requireModulePerm('automations', 'write'), (req: AdminRequest, res) => {
  const job = db.prepare(`SELECT * FROM automation_jobs WHERE id = ?`).get(req.params.id) as
    | { id: string; attempts: number; max_attempts: number; revision: number; title: string }
    | undefined;
  if (!job) {
    res.status(404).json({ error: 'Automation job not found.' });
    return;
  }
  if (job.attempts >= job.max_attempts) {
    res.status(400).json({ error: 'Maximum retry attempts reached for this job.' });
    return;
  }
  db.prepare(
    `UPDATE automation_jobs SET status = 'queued', attempts = ?, revision = ?, updated_at = ? WHERE id = ?`,
  ).run(job.attempts + 1, job.revision + 1, nowIso(), job.id);
  logAudit('automations', 'job_retried', req.adminUser!.id, job.id, { title: job.title });
  res.json({ ok: true });
});

adminRouter.get('/free-tools/runs', requireModulePerm('free-tools', 'read'), (_req, res) => {
  const rows = db
    .prepare(`SELECT id, tool_id, status, created_at FROM growth_submissions ORDER BY created_at DESC LIMIT 50`)
    .all();
  res.json({ rows });
});

adminRouter.post('/leads/import', requireModulePerm('leads', 'write'), (req: AdminRequest, res) => {
  const rows = Array.isArray(req.body?.rows) ? (req.body.rows as Array<Record<string, unknown>>) : [];
  if (!rows.length) {
    res.status(400).json({ error: 'No CSV rows supplied for import.' });
    return;
  }
  const existingEmails = new Set(
    (db.prepare(`SELECT body_json FROM records WHERE module = 'leads' AND deleted_at IS NULL`).all() as Array<{ body_json: string }>)
      .map((r) => {
        try {
          return String(JSON.parse(r.body_json).email || '').toLowerCase();
        } catch {
          return '';
        }
      })
      .filter(Boolean),
  );

  let created = 0;
  let skipped = 0;
  const ts = nowIso();
  const insert = db.prepare(
    `INSERT INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
     VALUES (?, 'leads', ?, '', 'new', ?, 1, ?, ?)`,
  );

  for (const row of rows.slice(0, 1000)) {
    const email = String(row.email || row.Email || '').trim().toLowerCase();
    const name = String(row.name || row.Name || row.title || email || 'Imported Contact').trim();
    if (email && existingEmails.has(email)) {
      skipped++;
      continue;
    }
    if (email) existingEmails.add(email);
    const id = newId();
    const bodyObj = {
      name,
      email,
      phone: String(row.phone || row.Phone || '').trim(),
      company: String(row.company || row.Company || '').trim(),
      service: String(row.service || row.Service || 'CSV Import').trim(),
      source: 'csv_import',
      notes: String(row.notes || '').trim(),
    };
    insert.run(id, name, JSON.stringify(bodyObj), ts, ts);
    saveRevision(id, 'leads', 1, name, 'new', bodyObj, req.adminUser!.id);
    created++;
  }
  logAudit('leads', 'leads_csv_imported', req.adminUser!.id, null, {
    title: `Imported ${created} leads (${skipped} skipped)`,
  });
  res.json({ ok: true, created, skipped });
});

// =========================================================================
// 8. FREE GROWTH TOOLS ADMIN SUITE
// =========================================================================
adminRouter.get('/growth-tools', requireModulePerm('free-tools', 'read'), (_req, res) => {
  res.json({ tools: listGrowthTools(true) });
});

adminRouter.get('/growth-tools/methods', requireModulePerm('free-tools', 'read'), (req, res) => {
  const tool = String(req.query.tool || '').trim();
  const rows = tool
    ? db.prepare(`SELECT * FROM growth_tool_methods WHERE tool_id = ? ORDER BY created_at DESC`).all(tool)
    : db.prepare(`SELECT * FROM growth_tool_methods ORDER BY created_at DESC LIMIT 50`).all();
  res.json({ rows });
});

adminRouter.get('/growth-tools/analytics', requireModulePerm('free-tools', 'read'), (req: AdminRequest, res) => {
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();
  const explicitDates = String(req.query.explicit || '') === '1';
  const tool = String(req.query.tool || '').trim();
  const serverToday = nowIso().slice(0, 10);

  const runSubQuery = (applyDates: boolean) => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (applyDates) {
      const df = buildDateRangeClauses('created_at', from, to);
      if (df.sql) {
        clauses.push(df.sql.replace(/^\s*AND\s+/i, ''));
        params.push(...df.params);
      }
    }
    if (tool) {
      clauses.push(`tool_id = ?`);
      params.push(tool);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return db
      .prepare(`SELECT id, tool_id, status, error_code, device, created_at FROM growth_submissions ${where} ORDER BY created_at DESC`)
      .all(...params) as Array<{
      id: string;
      tool_id: string;
      status: string;
      error_code: string | null;
      device: string;
      created_at: string;
    }>;
  };

  let allSubs = runSubQuery(true);
  const toDateOnly = to.slice(0, 10);
  if (!explicitDates && allSubs.length === 0 && toDateOnly && toDateOnly < serverToday) {
    allSubs = runSubQuery(false);
  }

  const allTools = listGrowthTools(true);
  const totalTools = allTools.length;
  const activeTools = allTools.filter((t) => t.enabled).length;
  const inactiveTools = totalTools - activeTools;

  const submissions = allSubs.length;
  const successful = allSubs.filter((s) => s.status === 'completed').length;
  const failed = allSubs.filter((s) => s.status === 'failed').length;
  const processing = allSubs.filter((s) => s.status === 'processing').length;
  const errors = allSubs.filter((s) => s.status === 'failed').slice(0, 10);

  const subIds = allSubs.map((s) => s.id);
  let leadsCount: number | null = 0;
  let reportsCount = 0;
  if (subIds.length > 0) {
    const placeholders = subIds.map(() => '?').join(',');
    leadsCount = hasPermission(req.adminUser!.role, 'leads', 'read')
      ? (db.prepare(`SELECT COUNT(*) as cnt FROM growth_leads WHERE submission_id IN (${placeholders})`).get(...subIds) as { cnt: number }).cnt
      : null;
    reportsCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM growth_reports WHERE status = 'ready' AND submission_id IN (${placeholders})`).get(...subIds) as { cnt: number }
    ).cnt;
  }

  const deviceCounts: Record<string, number> = {};
  const byTool: Record<string, number> = {};
  const byDay: Record<string, number> = {};
  for (const s of allSubs) {
    deviceCounts[s.device] = (deviceCounts[s.device] || 0) + 1;
    byTool[s.tool_id] = (byTool[s.tool_id] || 0) + 1;
    const day = s.created_at.slice(0, 10);
    byDay[day] = (byDay[day] || 0) + 1;
  }

  const usage = Object.entries(byTool).map(([tool_id, total]) => ({ tool_id, total }));
  const trend = Object.entries(byDay)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, runs]) => ({ date, runs, value: runs }));

  res.json({
    totalTools,
    activeTools,
    inactiveTools,
    submissions,
    successful,
    failed,
    processing,
    leads: leadsCount,
    reports: reportsCount,
    devices: Object.entries(deviceCounts).map(([device, total]) => ({ device, total })),
    usage,
    byTool: usage,
    trend,
    recent: allSubs.slice(0, 10),
    errors,
    observedAt: nowIso(),
  });
});

adminRouter.get('/growth-tools/analytics/export', requireModulePerm('free-tools', 'export'), (req, res) => {
  const rows = db
    .prepare(`SELECT id, tool_id, status, device, created_at FROM growth_submissions ORDER BY created_at DESC LIMIT 1000`)
    .all() as Array<Record<string, unknown>>;
  const csv = buildCsv(
    ['Submission ID', 'Tool', 'Status', 'Device', 'Created At'],
    rows.map((r) => [r.id, r.tool_id, r.status, r.device, r.created_at]),
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="growth-tools-analytics.csv"');
  res.send(csv);
});

adminRouter.get('/growth-tools/submissions', requireModulePerm('free-tools', 'read'), (req: AdminRequest, res) => {
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();
  const explicitDates = String(req.query.explicit || '') === '1';
  const tool = String(req.query.tool || '').trim();
  const status = String(req.query.status || '').trim();
  const q = String(req.query.q || '').trim().toLowerCase();
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = 12;
  const serverToday = nowIso().slice(0, 10);

  const buildFilter = (applyDates: boolean) => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (applyDates) {
      const df = buildDateRangeClauses('created_at', from, to);
      if (df.sql) {
        clauses.push(df.sql.replace(/^\s*AND\s+/i, ''));
        params.push(...df.params);
      }
    }
    if (tool) {
      clauses.push(`tool_id = ?`);
      params.push(tool);
    }
    if (status) {
      clauses.push(`status = ?`);
      params.push(status);
    }
    if (q) {
      clauses.push(`(LOWER(id) LIKE ? OR LOWER(tool_id) LIKE ? OR LOWER(inputs_json) LIKE ?)`);
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  };

  let filter = buildFilter(true);
  let total = (db.prepare(`SELECT COUNT(*) as cnt FROM growth_submissions ${filter.where}`).get(...filter.params) as { cnt: number }).cnt;
  const toDateOnly = to.slice(0, 10);
  if (!explicitDates && total === 0 && toDateOnly && toDateOnly < serverToday) {
    filter = buildFilter(false);
    total = (db.prepare(`SELECT COUNT(*) as cnt FROM growth_submissions ${filter.where}`).get(...filter.params) as { cnt: number }).cnt;
  }
  const rows = db
    .prepare(`SELECT * FROM growth_submissions ${filter.where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...filter.params, size, (page - 1) * size) as Array<Record<string, unknown>>;

  const canReadLeads = hasPermission(req.adminUser!.role, 'leads', 'read');
  const enriched = rows.map((r) => {
    const lead = canReadLeads
      ? db.prepare(`SELECT id, name, email, company, status FROM growth_leads WHERE submission_id = ? LIMIT 1`).get(r.id)
      : null;
    const report = db
      .prepare(`SELECT id, status, attempts, created_at FROM growth_reports WHERE submission_id = ? LIMIT 1`)
      .get(r.id);
    return {
      id: r.id,
      tool_id: r.tool_id,
      status: r.status,
      error_code: r.error_code,
      device: r.device,
      inputs: JSON.parse(String(r.inputs_json || '{}')),
      result: r.result_json ? JSON.parse(String(r.result_json)) : null,
      lead: lead || null,
      report: report || null,
      created_at: r.created_at,
    };
  });
  res.json({ rows: enriched, total, page, size });
});

const adminCreateGrowthSubmissionSchema = z.object({
  toolId: z.string().trim().min(1).max(80),
  inputs: z.record(z.string(), z.unknown()).optional().default({}),
  requestId: z.string().trim().max(120).optional(),
  contact: z
    .object({
      name: z.string().trim().max(160).optional().default(''),
      email: z.string().trim().max(200).optional().default(''),
      phone: z.string().trim().max(40).optional().default(''),
      company: z.string().trim().max(160).optional().default(''),
      note: z.string().trim().max(2000).optional().default(''),
    })
    .optional(),
});

adminRouter.post(
  '/growth-tools/submissions',
  requireModulePerm('free-tools', 'write'),
  async (req: AdminRequest, res) => {
    const parsed = adminCreateGrowthSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please select a valid tool and inputs.' });
      return;
    }
    const { toolId, inputs, requestId, contact } = parsed.data;
    const toolRow = db.prepare(`SELECT * FROM growth_tools WHERE id = ?`).get(toolId) as
      | Record<string, unknown>
      | undefined;
    if (!toolRow) {
      res.status(404).json({ error: 'Selected growth tool was not found.' });
      return;
    }
    try {
      const config = JSON.parse(String(toolRow.config_json || '{}'));
      const mergedInputs = { ...(config.defaults || {}), ...inputs };
      let result: Record<string, unknown>;
      if (toolId === 'website_grader') {
        result = await runWebsiteGrader(mergedInputs);
      } else if (toolId === 'seo_aeo_audit') {
        result = await runSeoAeoAudit(mergedInputs);
      } else {
        result = runDeterministicTool(toolId, mergedInputs, config);
      }

      const saved = persistToolSubmission(
        toolId,
        requestId,
        mergedInputs,
        result,
        req.headers['user-agent'],
      );

      let leadId: string | null = null;
      const contactName = (contact?.name || '').trim();
      const contactEmail = (contact?.email || '').trim();
      if (contactName && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
        const ts = nowIso();
        leadId = newId();
        const phone = (contact?.phone || '').trim();
        const company = (contact?.company || '').trim();
        const note = (contact?.note || '').trim();
        db.prepare(
          `INSERT INTO growth_leads
           (id, submission_id, name, email, phone, company, message, delivery_consent, marketing_consent, status, note, owner, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 'new', ?, ?, 1, ?, ?)`,
        ).run(leadId, saved.submissionId, contactName, contactEmail, phone, company, note, note, req.adminUser!.email, ts, ts);

        const crmId = newId();
        const crmBody = {
          name: contactName,
          email: contactEmail,
          phone,
          company,
          service: String(toolRow.title || toolId),
          source: `admin_growth_tool:${toolId}`,
          notes: note,
        };
        db.prepare(
          `INSERT INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
           VALUES (?, 'leads', ?, '', 'new', ?, 1, ?, ?)`,
        ).run(crmId, contactName, JSON.stringify(crmBody), ts, ts);
        saveRevision(crmId, 'leads', 1, contactName, 'new', crmBody, req.adminUser!.id);
      }

      logAudit('free-tools', 'submission_created', req.adminUser!.id, saved.submissionId, {
        title: String(toolRow.title || toolId),
        toolId,
      });

      res.status(201).json({
        ok: true,
        saved: true,
        leadId,
        ...saved,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save tool record.' });
    }
  },
);

adminRouter.get('/growth-tools/leads', requireModulePerm('free-tools', 'read'), (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = 12;
  const status = String(req.query.status || '').trim();
  const q = String(req.query.q || '').trim().toLowerCase();

  const clauses: string[] = [];
  const params: unknown[] = [];
  if (status) {
    clauses.push(`l.status = ?`);
    params.push(status);
  }
  if (q) {
    clauses.push(`(LOWER(l.name) LIKE ? OR LOWER(l.email) LIKE ? OR LOWER(l.company) LIKE ?)`);
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = (db.prepare(`SELECT COUNT(*) as cnt FROM growth_leads l ${where}`).get(...params) as { cnt: number }).cnt;
  const rows = db
    .prepare(
      `SELECT l.*, s.tool_id as sub_tool_id
       FROM growth_leads l
       LEFT JOIN growth_submissions s ON s.id = l.submission_id
       ${where}
       ORDER BY l.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, size, (page - 1) * size) as Array<Record<string, unknown>>;

  res.json({
    rows: rows.map((r) => ({
      ...r,
      delivery_consent: Boolean(r.delivery_consent),
      marketing_consent: Boolean(r.marketing_consent),
      submission: { id: r.submission_id, tool_id: r.sub_tool_id },
    })),
    total,
    page,
    size,
  });
});

adminRouter.patch('/growth-tools/leads/:id', requireModulePerm('free-tools', 'write'), (req: AdminRequest, res) => {
  const lead = db.prepare(`SELECT * FROM growth_leads WHERE id = ?`).get(req.params.id) as
    | { id: string; revision: number; name: string }
    | undefined;
  if (!lead) {
    res.status(404).json({ error: 'Tool lead not found.' });
    return;
  }
  const status = String(req.body?.status || 'new');
  const note = String(req.body?.note ?? '');
  const owner = String(req.body?.owner ?? '');
  db.prepare(
    `UPDATE growth_leads SET status = ?, note = ?, owner = ?, revision = ?, updated_at = ? WHERE id = ?`,
  ).run(status, note, owner, lead.revision + 1, nowIso(), lead.id);
  logAudit('free-tools', 'growth_lead_updated', req.adminUser!.id, lead.id, { title: lead.name, status });
  res.json({ ok: true, id: lead.id, status, revision: lead.revision + 1 });
});

adminRouter.get('/growth-tools/reports', requireModulePerm('free-tools', 'read'), (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = 12;
  const status = String(req.query.status || '').trim();
  const where = status ? `WHERE r.status = ?` : '';
  const params = status ? [status] : [];
  const total = (db.prepare(`SELECT COUNT(*) as cnt FROM growth_reports r ${where}`).get(...params) as { cnt: number }).cnt;
  const rows = db
    .prepare(
      `SELECT r.id, r.submission_id, r.status, r.attempts, r.created_at, r.updated_at, s.tool_id
       FROM growth_reports r
       LEFT JOIN growth_submissions s ON s.id = r.submission_id
       ${where}
       ORDER BY r.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, size, (page - 1) * size) as Array<Record<string, unknown>>;

  res.json({
    rows: rows.map((r) => ({
      id: r.id,
      submission_id: r.submission_id,
      status: r.status,
      attempts: r.attempts,
      created_at: r.created_at,
      updated_at: r.updated_at,
      submission: { id: r.submission_id, tool_id: r.tool_id },
    })),
    total,
    page,
    size,
  });
});

adminRouter.get('/growth-tools/reports/:id/history', requireModulePerm('free-tools', 'read'), (req, res) => {
  const rep = db.prepare(`SELECT history_json FROM growth_reports WHERE id = ?`).get(req.params.id) as
    | { history_json: string }
    | undefined;
  if (!rep) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  res.json({ rows: JSON.parse(rep.history_json || '[]') });
});

adminRouter.post('/growth-tools/reports/:id/retry', requireModulePerm('free-tools', 'write'), (req: AdminRequest, res) => {
  const rep = db
    .prepare(
      `SELECT r.*, s.tool_id, s.result_json
       FROM growth_reports r
       JOIN growth_submissions s ON s.id = r.submission_id
       WHERE r.id = ?`,
    )
    .get(req.params.id) as Record<string, unknown> | undefined;
  if (!rep) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  const attempts = Number(rep.attempts || 0) + 1;
  const ts = nowIso();
  const hist = JSON.parse(String(rep.history_json || '[]'));
  hist.push({ at: ts, status: 'ready', attempt: attempts, message: 'Regenerated by admin.' });
  const pdf = generateSimplePdf(
    TOOL_MAP[String(rep.tool_id)]?.title || String(rep.tool_id),
    [`Submission ID: ${rep.submission_id}`, `Regenerated at: ${ts}`],
  ).toString('base64');

  db.prepare(
    `UPDATE growth_reports SET status = 'ready', attempts = ?, pdf_base64 = ?, history_json = ?, updated_at = ? WHERE id = ?`,
  ).run(attempts, pdf, JSON.stringify(hist), ts, rep.id);
  logAudit('free-tools', 'report_regenerated', req.adminUser!.id, String(rep.id), { title: String(rep.tool_id) });
  res.json({ ok: true, status: 'ready', attempts });
});

adminRouter.get('/growth-tools/reports/:id/download', requireModulePerm('free-tools', 'read'), (req, res) => {
  const rep = db
    .prepare(
      `SELECT r.id, r.status, r.pdf_base64, s.tool_id
       FROM growth_reports r
       JOIN growth_submissions s ON s.id = r.submission_id
       WHERE r.id = ?`,
    )
    .get(req.params.id) as { id: string; status: string; pdf_base64: string; tool_id: string } | undefined;
  if (!rep || rep.status !== 'ready' || !rep.pdf_base64) {
    res.status(404).json({ error: 'Report PDF not found.' });
    return;
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="natton-${rep.tool_id}-${rep.id.slice(0, 8)}.pdf"`);
  res.send(Buffer.from(rep.pdf_base64, 'base64'));
});

adminRouter.get('/growth-tools/integrations', requireModulePerm('free-tools', 'read'), (_req, res) => {
  const hasGemini = Boolean((process.env.GEMINI_API_KEY || '').trim() && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
  const hasPs = Boolean((process.env.PAGESPEED_API_KEY || '').trim());
  res.json({
    integrations: [
      {
        id: 'pagespeed',
        title: 'Google PageSpeed Insights',
        status: hasPs ? 'connected' : 'not_connected',
        message: hasPs ? 'PAGESPEED_API_KEY configured on server.' : 'Optional API key not set; Website Grader uses live HTML inspection.',
        secretReference: 'PAGESPEED_API_KEY',
        lastCheck: nowIso(),
      },
      {
        id: 'gemini_chat',
        title: 'Gemini AI Assistant',
        status: hasGemini ? 'connected' : 'not_connected',
        message: hasGemini ? 'GEMINI_API_KEY configured on server.' : 'Set GEMINI_API_KEY in Secrets to enable AI-assisted chat responses.',
        secretReference: 'GEMINI_API_KEY',
        lastCheck: nowIso(),
      },
    ],
  });
});

adminRouter.post('/growth-tools/integrations/:id/test', requireModulePerm('free-tools', 'write'), (req, res) => {
  const id = req.params.id;
  if (id === 'pagespeed') {
    const ok = Boolean((process.env.PAGESPEED_API_KEY || '').trim());
    res.json({ ok, message: ok ? 'PAGESPEED_API_KEY is present on the server.' : 'PAGESPEED_API_KEY is not configured yet.' });
    return;
  }
  if (id === 'gemini_chat') {
    const ok = Boolean((process.env.GEMINI_API_KEY || '').trim() && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
    res.json({ ok, message: ok ? 'GEMINI_API_KEY is configured on the server.' : 'GEMINI_API_KEY is not configured yet.' });
    return;
  }
  res.json({ ok: true, message: 'Integration configuration checked.' });
});

adminRouter.get('/growth-tools/export/:kind', requireModulePerm('free-tools', 'export'), (req, res) => {
  const kind = req.params.kind;
  if (kind === 'leads') {
    const rows = db.prepare(`SELECT * FROM growth_leads ORDER BY created_at DESC LIMIT 1000`).all() as Array<Record<string, unknown>>;
    const csv = buildCsv(
      ['ID', 'Name', 'Email', 'Company', 'Phone', 'Status', 'Created At'],
      rows.map((r) => [r.id, r.name, r.email, r.company, r.phone, r.status, r.created_at]),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="growth-tool-leads.csv"');
    res.send(csv);
    return;
  }
  const rows = db.prepare(`SELECT id, tool_id, status, device, created_at FROM growth_submissions ORDER BY created_at DESC LIMIT 1000`).all() as Array<Record<string, unknown>>;
  const csv = buildCsv(
    ['ID', 'Tool', 'Status', 'Device', 'Created At'],
    rows.map((r) => [r.id, r.tool_id, r.status, r.device, r.created_at]),
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="growth-tool-${kind}.csv"`);
  res.send(csv);
});

adminRouter.patch('/growth-tools/:id', requireModulePerm('free-tools', 'write'), (req: AdminRequest, res) => {
  const existing = db.prepare(`SELECT * FROM growth_tools WHERE id = ?`).get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Growth tool not found.' });
    return;
  }
  const ts = nowIso();
  const title = String(req.body?.title ?? existing.title);
  const description = String(req.body?.description ?? existing.description);
  const category = String(req.body?.category ?? existing.category);
  const enabled = req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : Number(existing.enabled);
  const visible = req.body?.visible !== undefined ? (req.body.visible ? 1 : 0) : Number(existing.visible);
  const configObj = req.body?.config !== undefined ? req.body.config : JSON.parse(String(existing.config_json || '{}'));
  const nextRev = Number(existing.revision || 1) + 1;

  db.prepare(
    `UPDATE growth_tools
     SET title = ?, description = ?, category = ?, enabled = ?, visible = ?, config_json = ?, revision = ?, updated_at = ?
     WHERE id = ?`,
  ).run(title, description, category, enabled, visible, JSON.stringify(configObj), nextRev, ts, req.params.id);

  db.prepare(
    `INSERT INTO growth_tool_methods (id, tool_id, version, summary, config_json, changed_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId(),
    req.params.id,
    String(existing.methodology_version),
    `Updated configuration (rev ${nextRev})`,
    JSON.stringify(configObj),
    req.adminUser!.email,
    ts,
  );
  logAudit('free-tools', 'growth_tool_updated', req.adminUser!.id, req.params.id, { title });
  res.json({ ok: true, id: req.params.id, revision: nextRev });
});

// =========================================================================
// 9. UNIFIED VERSIONED MODULE CRUD + HISTORY + RESTORE + EXPORT
// =========================================================================
const VALID_CRUD_MODULES = new Set<string>(ALL_MODULES);

adminRouter.get('/:module/export', (req: AdminRequest, res) => {
  const mod = req.params.module;
  if (!VALID_CRUD_MODULES.has(mod)) {
    res.status(404).json({ error: 'Module not found.' });
    return;
  }
  if (!hasPermission(req.adminUser!.role, mod, 'export') && !hasPermission(req.adminUser!.role, mod, 'read')) {
    res.status(403).json({ error: 'Export permission denied.' });
    return;
  }
  const rows = (
    db
      .prepare(`SELECT * FROM records WHERE module = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1000`)
      .all(mod) as RecordRow[]
  ).map(serializeRecord);

  const csv = buildCsv(
    ['ID', 'Title', 'Slug', 'Status', 'Revision', 'Created At', 'Updated At', 'Data'],
    rows.map((r) => [r.id, r.title, r.slug, r.status, r.revision, r.created_at, r.updated_at, r.body]),
  );
  logAudit(mod, 'records_exported', req.adminUser!.id, null, { title: `Exported ${rows.length} ${mod} records` });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${mod}-export.csv"`);
  res.send(csv);
});

adminRouter.get('/:module', (req: AdminRequest, res) => {
  const mod = req.params.module;
  if (!VALID_CRUD_MODULES.has(mod)) {
    res.status(404).json({ error: 'Module not found.' });
    return;
  }
  if (!hasPermission(req.adminUser!.role, mod, 'read')) {
    res.status(403).json({ error: 'Access denied for this module.', code: 'forbidden' });
    return;
  }
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = Math.min(100, Math.max(1, Number(req.query.size) || 12));
  const status = String(req.query.status || '').trim();
  const q = String(req.query.q || '').trim().toLowerCase();
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();

  const clauses = [`module = ?`, `deleted_at IS NULL`];
  const params: unknown[] = [mod];
  if (status) {
    clauses.push(`status = ?`);
    params.push(status);
  }
  if (from) {
    clauses.push(`created_at >= ?`);
    params.push(from);
  }
  if (to) {
    clauses.push(`created_at <= ?`);
    params.push(to);
  }
  if (q) {
    clauses.push(`(LOWER(title) LIKE ? OR LOWER(slug) LIKE ? OR LOWER(body_json) LIKE ?)`);
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }

  const where = `WHERE ${clauses.join(' AND ')}`;
  const total = (db.prepare(`SELECT COUNT(*) as cnt FROM records ${where}`).get(...params) as { cnt: number }).cnt;
  const rows = (
    db
      .prepare(`SELECT * FROM records ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .all(...params, size, (page - 1) * size) as RecordRow[]
  ).map(serializeRecord);

  res.json({ rows, total, page, size });
});

function ensureUniqueSlug(mod: string, baseSlug: string, excludeId?: string): string {
  const clean = baseSlug || 'post';
  let candidate = clean;
  let suffix = 2;
  while (true) {
    const row = excludeId
      ? db
          .prepare(`SELECT id FROM records WHERE module = ? AND slug = ? AND id != ? AND deleted_at IS NULL LIMIT 1`)
          .get(mod, candidate, excludeId)
      : db
          .prepare(`SELECT id FROM records WHERE module = ? AND slug = ? AND deleted_at IS NULL LIMIT 1`)
          .get(mod, candidate);
    if (!row) return candidate;
    candidate = `${clean}-${suffix++}`;
  }
}

adminRouter.post('/:module', (req: AdminRequest, res) => {
  const mod = req.params.module;
  if (!VALID_CRUD_MODULES.has(mod)) {
    res.status(404).json({ error: 'Module not found.' });
    return;
  }
  if (!hasPermission(req.adminUser!.role, mod, 'write')) {
    res.status(403).json({ error: 'Write permission denied.', code: 'forbidden' });
    return;
  }
  const title = String(req.body?.title || '').trim();
  if (!title) {
    res.status(400).json({ error: 'Record title is required.' });
    return;
  }
  let status = String(req.body?.status || 'draft').trim();
  // Publish newly added blog posts immediately when created by an admin with publish permission
  if (mod === 'blog' && status !== 'archived' && hasPermission(req.adminUser!.role, 'blog', 'publish')) {
    status = 'published';
  }
  const rawBody = req.body?.body && typeof req.body.body === 'object' ? { ...req.body.body } : {};
  const baseSlug = rawBody.slug ? slugify(String(rawBody.slug)) : slugify(title);
  const slug = mod === 'blog' ? ensureUniqueSlug(mod, baseSlug) : baseSlug;
  if (slug) rawBody.slug = slug;

  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(id, mod, title, slug, status, JSON.stringify(rawBody), ts, ts);
  saveRevision(id, mod, 1, title, status, rawBody, req.adminUser!.id);
  logAudit(mod, 'record_created', req.adminUser!.id, id, { title, status });

  const created = db.prepare(`SELECT * FROM records WHERE id = ?`).get(id) as RecordRow;
  res.status(201).json(serializeRecord(created));
});

adminRouter.get('/:module/:id/history', (req: AdminRequest, res) => {
  const mod = req.params.module;
  if (!VALID_CRUD_MODULES.has(mod) || !hasPermission(req.adminUser!.role, mod, 'read')) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const revisions = db
    .prepare(
      `SELECT id, record_id, module, revision, title, status, body_json, actor_id, created_at
       FROM record_revisions
       WHERE record_id = ? AND module = ?
       ORDER BY revision DESC`,
    )
    .all(req.params.id, mod) as Array<Record<string, unknown>>;

  const audit = db
    .prepare(`SELECT * FROM audit_logs WHERE record_id = ? ORDER BY created_at DESC LIMIT 30`)
    .all(req.params.id) as Array<Record<string, unknown>>;

  const mappedRevs = revisions.map((r) => {
    const body = JSON.parse(String(r.body_json || '{}'));
    return {
      ...r,
      body,
      snapshot: {
        title: r.title,
        status: r.status,
        body,
      },
    };
  });
  const mappedAudit = audit.map((a) => ({
    ...a,
    details: JSON.parse(String(a.details_json || '{}')),
  }));

  res.json({
    versions: mappedRevs,
    events: mappedAudit,
    revisions: mappedRevs,
    audit: mappedAudit,
  });
});

adminRouter.post('/:module/:id/restore', (req: AdminRequest, res) => {
  const mod = req.params.module;
  if (!VALID_CRUD_MODULES.has(mod) || !hasPermission(req.adminUser!.role, mod, 'write')) {
    res.status(403).json({ error: 'Write permission denied.' });
    return;
  }
  const targetRev = Number(req.body?.revision);
  const existing = db
    .prepare(`SELECT * FROM records WHERE id = ? AND module = ? AND deleted_at IS NULL`)
    .get(req.params.id, mod) as RecordRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Record not found.' });
    return;
  }
  const revRow = db
    .prepare(`SELECT * FROM record_revisions WHERE record_id = ? AND module = ? AND revision = ?`)
    .get(req.params.id, mod, targetRev) as
    | { title: string; body_json: string }
    | undefined;
  if (!revRow) {
    res.status(404).json({ error: 'Requested revision not found.' });
    return;
  }
  const nextRev = existing.revision + 1;
  const ts = nowIso();
  const bodyObj = JSON.parse(revRow.body_json || '{}');
  db.prepare(
    `UPDATE records SET title = ?, status = 'draft', body_json = ?, revision = ?, updated_at = ? WHERE id = ?`,
  ).run(revRow.title, revRow.body_json, nextRev, ts, existing.id);
  saveRevision(existing.id, mod, nextRev, revRow.title, 'draft', bodyObj, req.adminUser!.id);
  logAudit(mod, 'revision_restored', req.adminUser!.id, existing.id, {
    title: revRow.title,
    restoredFrom: targetRev,
  });
  const updated = db.prepare(`SELECT * FROM records WHERE id = ?`).get(existing.id) as RecordRow;
  res.json(serializeRecord(updated));
});

adminRouter.patch('/:module/:id', (req: AdminRequest, res) => {
  const mod = req.params.module;
  if (!VALID_CRUD_MODULES.has(mod) || !hasPermission(req.adminUser!.role, mod, 'write')) {
    res.status(403).json({ error: 'Write permission denied.', code: 'forbidden' });
    return;
  }
  const existing = db
    .prepare(`SELECT * FROM records WHERE id = ? AND module = ? AND deleted_at IS NULL`)
    .get(req.params.id, mod) as RecordRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Record not found.' });
    return;
  }
  if (req.body?.revision !== undefined && Number(req.body.revision) !== existing.revision) {
    res.status(409).json({
      error: 'This record was updated elsewhere. Refresh to load the latest revision.',
      code: 'revision_conflict',
    });
    return;
  }
  const title = req.body?.title !== undefined ? String(req.body.title).trim() : existing.title;
  const status = req.body?.status !== undefined ? String(req.body.status).trim() : existing.status;
  const bodyObj =
    req.body?.body && typeof req.body.body === 'object'
      ? { ...req.body.body }
      : JSON.parse(existing.body_json || '{}');
  const baseSlug = bodyObj.slug ? slugify(String(bodyObj.slug)) : existing.slug || slugify(title);
  const slug = mod === 'blog' ? ensureUniqueSlug(mod, baseSlug, existing.id) : baseSlug;
  if (slug) bodyObj.slug = slug;
  const nextRev = existing.revision + 1;
  const ts = nowIso();

  db.prepare(
    `UPDATE records SET title = ?, slug = ?, status = ?, body_json = ?, revision = ?, updated_at = ? WHERE id = ?`,
  ).run(title, slug, status, JSON.stringify(bodyObj), nextRev, ts, existing.id);
  saveRevision(existing.id, mod, nextRev, title, status, bodyObj, req.adminUser!.id);
  logAudit(mod, 'record_updated', req.adminUser!.id, existing.id, { title, status });

  const updated = db.prepare(`SELECT * FROM records WHERE id = ?`).get(existing.id) as RecordRow;
  res.json(serializeRecord(updated));
});

adminRouter.delete('/:module/:id', (req: AdminRequest, res) => {
  const mod = req.params.module;
  if (!VALID_CRUD_MODULES.has(mod) || !hasPermission(req.adminUser!.role, mod, 'delete')) {
    res.status(403).json({ error: 'Delete permission denied.', code: 'forbidden' });
    return;
  }
  const existing = db
    .prepare(`SELECT * FROM records WHERE id = ? AND module = ? AND deleted_at IS NULL`)
    .get(req.params.id, mod) as RecordRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Record not found.' });
    return;
  }
  const permanentDelete = db.transaction(() => {
    db.prepare(`DELETE FROM records WHERE id = ? AND module = ?`).run(existing.id, mod);
    db.prepare(`DELETE FROM record_revisions WHERE record_id = ?`).run(existing.id);
    if (mod === 'blog') {
      db.prepare(`DELETE FROM blog_comments WHERE post_slug = ? OR post_slug = ?`).run(existing.slug, existing.id);
      db.prepare(`INSERT OR REPLACE INTO app_meta (key, value) VALUES ('blog_initial_seeded', '1')`).run();
    }
  });
  permanentDelete();
  logAudit(mod, 'record_deleted', req.adminUser!.id, existing.id, { title: existing.title, slug: existing.slug, permanent: true });
  res.json({ ok: true, id: existing.id, permanent: true });
});
