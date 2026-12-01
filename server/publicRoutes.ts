import express from 'express';
import { z } from 'zod';
import {
  READER_COOKIE_NAME,
  clearSessionCookie,
  createReaderSession,
  hashPassword,
  hashToken,
  requireCsrfHeader,
  resolveReaderSession,
  setSessionCookie,
  verifyPassword,
} from './auth.ts';
import { handleChatQuestion, synthesizeChatSpeech, transcribeChatAudio } from './chatHandler.ts';
import { classifyGeminiError } from './geminiClient.ts';
import { db, logAudit, newId, nowIso, saveRevision, serializeRecord, type RecordRow } from './db.ts';
import {
  TOOL_MAP,
  analyzePublicWebsite,
  generateSimplePdf,
  listGrowthTools,
  runDeterministicTool,
  runSeoAeoAudit,
  runSeoAeoAuditBatch,
  runWebsiteGrader,
} from './toolsEngine.ts';

export const publicRouter = express.Router();

function detectDevice(ua: string | undefined): string {
  const s = (ua || '').toLowerCase();
  if (/tablet|ipad/.test(s)) return 'tablet';
  if (/mobile|android|iphone/.test(s)) return 'mobile';
  return 'desktop';
}

function buildReportPdfBase64(toolTitle: string, result: Record<string, unknown>): string {
  const lines: string[] = [];
  if (result.currency) lines.push(`Currency: ${result.currency}`);
  if (result.methodologyVersion) lines.push(`Methodology Version: ${result.methodologyVersion}`);
  lines.push('');
  lines.push('KEY METRICS:');
  const metrics = Array.isArray(result.metrics) ? result.metrics : [];
  for (const m of metrics as Array<{ label?: string; value?: unknown; unit?: string }>) {
    const val =
      m.value === null || m.value === undefined
        ? 'Not available'
        : typeof m.value === 'number'
          ? Number(m.value).toLocaleString('en-IN', { maximumFractionDigits: 2 })
          : String(m.value);
    lines.push(`- ${m.label || 'Metric'}: ${val} ${m.unit === 'currency' ? result.currency || '' : m.unit || ''}`.trim());
  }
  const labMetrics = Array.isArray(result.labMetrics) ? result.labMetrics : [];
  if (labMetrics.length) {
    lines.push('');
    lines.push('OBSERVED LAB / DIAGNOSTIC METRICS:');
    for (const lm of labMetrics as Array<{ label?: string; display?: string; value?: unknown; unit?: string }>) {
      lines.push(`- ${lm.label || 'Metric'}: ${lm.display || lm.value || 'N/A'}`);
    }
  }
  const findings = Array.isArray(result.findings) ? result.findings : [];
  if (findings.length) {
    lines.push('');
    lines.push('TOP FINDINGS:');
    for (const f of (findings as Array<{ severity?: string; issue?: string; evidence?: string }>).slice(0, 8)) {
      lines.push(`* [${String(f.severity || 'info').toUpperCase()}] ${f.issue || ''}: ${f.evidence || ''}`.trim());
    }
  }
  const recs = Array.isArray(result.recommendations) ? result.recommendations : [];
  if (recs.length) {
    lines.push('');
    lines.push('RECOMMENDATIONS:');
    recs.forEach((r) => lines.push(`* ${String(r)}`));
  }
  const meth = Array.isArray(result.methodology) ? result.methodology : [];
  if (meth.length) {
    lines.push('');
    lines.push('METHODOLOGY:');
    meth.forEach((m) => lines.push(`- ${String(m)}`));
  }
  return generateSimplePdf(toolTitle, lines).toString('base64');
}

export function persistToolSubmission(
  toolId: string,
  requestId: string | undefined,
  inputs: Record<string, unknown>,
  result: Record<string, unknown>,
  ua?: string,
) {
  const toolTitle = TOOL_MAP[toolId]?.title || toolId;
  const isLiveTool = toolId === 'website_grader' || toolId === 'seo_aeo_audit';
  const reqId = !isLiveTool && requestId && requestId.trim() ? requestId.trim() : newId();

  const existing = !isLiveTool
    ? (db
        .prepare(`SELECT * FROM growth_submissions WHERE request_id = ?`)
        .get(reqId) as Record<string, unknown> | undefined)
    : undefined;

  if (existing) {
    const rep = db
      .prepare(`SELECT id, status, attempts, created_at FROM growth_reports WHERE submission_id = ?`)
      .get(existing.id) as Record<string, unknown> | undefined;
    return {
      submissionId: String(existing.id),
      result: JSON.parse(String(existing.result_json || '{}')),
      report: rep ? { id: rep.id, status: rep.status, attempts: rep.attempts } : null,
    };
  }

  const ts = nowIso();
  const subId = newId();
  const enrichedResult = {
    ...result,
    requestId: reqId,
    generatedAt: ts,
  };

  db.prepare(
    `INSERT INTO growth_submissions (id, request_id, tool_id, status, inputs_json, result_json, device, created_at)
     VALUES (?, ?, ?, 'completed', ?, ?, ?, ?)`,
  ).run(subId, reqId, toolId, JSON.stringify(inputs), JSON.stringify(enrichedResult), detectDevice(ua), ts);

  const reportId = newId();
  const pdfBase64 = buildReportPdfBase64(toolTitle, enrichedResult);
  const history = [{ at: ts, status: 'ready', attempt: 1, message: 'PDF report generated successfully.' }];
  db.prepare(
    `INSERT INTO growth_reports (id, submission_id, status, attempts, pdf_base64, history_json, created_at, updated_at)
     VALUES (?, ?, 'ready', 1, ?, ?, ?, ?)`,
  ).run(reportId, subId, pdfBase64, JSON.stringify(history), ts, ts);

  return {
    submissionId: subId,
    result: enrichedResult,
    report: { id: reportId, status: 'ready', attempts: 1 },
  };
}

// --- 1. AI Assistant Chat ---
const chatHistoryTurnSchema = z.object({
  sender: z.enum(['user', 'assistant']),
  text: z.string().max(1500),
});

const chatSchema = z.object({
  question: z.string().trim().min(1).max(1500),
  history: z.array(chatHistoryTurnSchema).max(12).optional(),
  previousQuestion: z.string().max(1500).optional(),
  page: z.string().max(300).optional(),
  includeAudio: z.boolean().optional(),
});

publicRouter.post('/chat', async (req, res) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a clear question (1–1500 characters).' });
    return;
  }
  try {
    const reply = await handleChatQuestion(parsed.data);
    res.json(reply);
  } catch (err) {
    const mapped = classifyGeminiError(err);
    console.error('POST /api/chat error:', err instanceof Error ? err.message : err);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
});

const chatAudioSchema = z.object({
  audioBase64: z.string().min(32).max(9_000_000),
  mimeType: z.string().trim().min(5).max(80),
  history: z.array(chatHistoryTurnSchema).max(12).optional(),
  previousQuestion: z.string().max(1500).optional(),
  page: z.string().max(300).optional(),
  includeAudio: z.boolean().optional().default(true),
});

publicRouter.post('/chat/audio', async (req, res) => {
  const parsed = chatAudioSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please record a short audio message before sending.' });
    return;
  }
  try {
    const transcript = await transcribeChatAudio(parsed.data.audioBase64, parsed.data.mimeType);
    if (!transcript || transcript.length < 2) {
      res.status(422).json({
        error: 'I could not clearly hear your message. Please try speaking a little closer to your microphone.',
        code: 'empty_transcript',
      });
      return;
    }
    const reply = await handleChatQuestion({
      question: transcript,
      history: parsed.data.history,
      previousQuestion: parsed.data.previousQuestion,
      page: parsed.data.page,
      includeAudio: parsed.data.includeAudio,
    });
    res.json({
      ...reply,
      transcript,
    });
  } catch (err) {
    const mapped = classifyGeminiError(err);
    console.error('POST /api/chat/audio error:', err instanceof Error ? err.message : err);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
});

const chatTtsSchema = z.object({
  text: z.string().trim().min(1).max(1200),
});

publicRouter.post('/chat/tts', async (req, res) => {
  const parsed = chatTtsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Text is required for audio playback.' });
    return;
  }
  try {
    const speech = await synthesizeChatSpeech(parsed.data.text);
    if (!speech) {
      res.json({ audioBase64: null, audioFallback: 'browser' });
      return;
    }
    res.json(speech);
  } catch (err) {
    const mapped = classifyGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
});

// --- 2. Public Appointment Requests & Lead Capture ---
const appointmentSchema = z.object({
  requestId: z.string().max(120).optional(),
  name: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().max(40).optional().default(''),
  company: z.string().trim().max(160).optional().default(''),
  service: z.string().trim().max(240).optional().default(''),
  solution: z.string().trim().max(240).optional().default(''),
  industry: z.string().trim().max(240).optional().default(''),
  preferredDate: z.string().max(80).optional(),
  preferredTime: z.string().max(80).optional(),
  startsAt: z.string().max(80).optional(),
  timezone: z.string().max(80).optional().default('Asia/Kolkata'),
  notes: z.string().max(5000).optional().default(''),
  message: z.string().max(5000).optional().default(''),
  source: z.string().max(120).optional().default('website_enquiry'),
  page: z.string().max(300).optional().default('/contact'),
  consent: z.boolean().optional().default(true),
  marketingConsent: z.boolean().optional().default(false),
  website: z.string().max(200).optional().default(''),
  details: z.record(z.string(), z.unknown()).optional().default({}),
});

publicRouter.post('/public/appointment-requests', (req, res) => {
  const parsed = appointmentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid name and email address.', code: 'validation_error' });
    return;
  }
  const d = parsed.data;
  const requiresPhone =
    d.page === '/contact' ||
    d.page === '/book-demo' ||
    d.source === 'contact_page' ||
    d.source === 'book_demo';
  const phoneDigits = (d.phone || '').replace(/\D/g, '');
  if (requiresPhone && (phoneDigits.length < 8 || phoneDigits.length > 15)) {
    res.status(400).json({
      error: 'Please provide a valid name, email address, and phone number (8–15 digits).',
      code: 'validation_error',
    });
    return;
  }

  // Silent honeypot protection
  if (d.website && d.website.trim().length > 0) {
    const fakeId = newId();
    res.status(201).json({
      ok: true,
      saved: true,
      id: fakeId,
      appointmentId: fakeId,
      status: 'requested',
      message: 'Your appointment request has been received. Our team will confirm your slot shortly.',
    });
    return;
  }

  // Idempotent lookup by requestId
  const reqId = d.requestId && d.requestId.trim() ? d.requestId.trim() : '';
  if (reqId) {
    const existingRows = db
      .prepare(`SELECT id, status, body_json FROM records WHERE module = 'appointments' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 100`)
      .all() as Array<{ id: string; status: string; body_json: string }>;
    for (const row of existingRows) {
      try {
        const parsedBody = JSON.parse(row.body_json || '{}');
        if (parsedBody.request_id === reqId) {
          res.status(200).json({
            ok: true,
            saved: true,
            id: row.id,
            appointmentId: row.id,
            status: row.status || 'requested',
            message: 'Your appointment request has already been saved.',
          });
          return;
        }
      } catch {
        // ignore malformed json
      }
    }
  }

  const ts = nowIso();
  const apptId = newId();
  const preferredDate =
    d.preferredDate ||
    (typeof d.details?.preferredDate === 'string' ? d.details.preferredDate.trim() : '');
  const serviceLabel = d.service || d.solution || 'General Consultation';
  const startsAt =
    d.startsAt || (preferredDate ? `${preferredDate}T${d.preferredTime || '10:00'}` : ts);

  const apptBody = {
    name: d.name,
    email: d.email,
    phone: d.phone,
    company: d.company,
    service: serviceLabel,
    solution: d.solution,
    industry: d.industry,
    preferred_date: preferredDate,
    starts_at: startsAt,
    timezone: d.timezone,
    source: d.source || d.page || 'website_enquiry',
    page: d.page || '/contact',
    reminder_consent: Boolean(d.consent),
    marketing_consent: Boolean(d.marketingConsent),
    notes: d.notes || d.message || '',
    details: d.details || {},
    request_id: reqId || apptId,
  };

  db.prepare(
    `INSERT INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
     VALUES (?, 'appointments', ?, '', 'requested', ?, 1, ?, ?)`,
  ).run(apptId, `${d.name} — ${serviceLabel}`, JSON.stringify(apptBody), ts, ts);
  saveRevision(apptId, 'appointments', 1, `${d.name} — ${serviceLabel}`, 'requested', apptBody, null);

  // Also record as a CRM lead
  const leadId = newId();
  const leadBody = {
    name: d.name,
    email: d.email,
    phone: d.phone,
    company: d.company,
    service: serviceLabel,
    solution: d.solution,
    industry: d.industry,
    source: d.source || d.page || 'appointment_request',
    page: d.page || '/contact',
    notes: d.notes || d.message || '',
    preferred_date: preferredDate,
    appointment_id: apptId,
  };
  db.prepare(
    `INSERT INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
     VALUES (?, 'leads', ?, '', 'new', ?, 1, ?, ?)`,
  ).run(leadId, d.name, JSON.stringify(leadBody), ts, ts);
  saveRevision(leadId, 'leads', 1, d.name, 'new', leadBody, null);
  logAudit('appointments', 'public_request_created', null, apptId, { title: `${d.name} — ${serviceLabel}` });

  res.status(201).json({
    ok: true,
    saved: true,
    id: apptId,
    appointmentId: apptId,
    leadId,
    status: 'requested',
    message: 'Your appointment request has been received. Our team will confirm your slot shortly.',
  });
});

// --- 3. Public CMS Content Lookup ---
const SECTION_TO_MODULE: Record<string, string> = {
  pages: 'pages',
  services: 'services',
  blog: 'blog',
  'case-studies': 'case-studies',
  careers: 'careers',
};

publicRouter.get('/public/content/:section', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const mod = SECTION_TO_MODULE[req.params.section];
  if (!mod) {
    res.json({ rows: [], total: 0 });
    return;
  }
  const slug = String(req.query.slug || '').trim();
  if (slug) {
    const row = db
      .prepare(
        `SELECT * FROM records WHERE module = ? AND slug = ? AND status = 'published' AND deleted_at IS NULL LIMIT 1`,
      )
      .get(mod, slug) as RecordRow | undefined;
    res.json({ rows: row ? [serializeRecord(row)] : [], total: row ? 1 : 0 });
    return;
  }
  const rows = db
    .prepare(
      `SELECT * FROM records WHERE module = ? AND status = 'published' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 50`,
    )
    .all(mod) as RecordRow[];
  res.json({ rows: rows.map(serializeRecord), total: rows.length });
});

// --- 4. Public Blog Posts, Reader Auth & Comments ---
publicRouter.use('/public/blog', requireCsrfHeader);

publicRouter.get('/public/blog/posts', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = Math.min(50, Math.max(1, Number(req.query.size) || 12));
  const q = String(req.query.q || '').trim().toLowerCase();
  const category = String(req.query.category || '').trim().toLowerCase();
  const article = String(req.query.article || req.query.slug || '').trim();

  const rows = db
    .prepare(
      `SELECT * FROM records WHERE module = 'blog' AND status = 'published' AND deleted_at IS NULL ORDER BY updated_at DESC`,
    )
    .all() as RecordRow[];

  const allSerialized = rows.map(serializeRecord);
  const categories = [
    ...new Set(
      allSerialized
        .map((r) => String(r.body.category || '').trim())
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));

  let serialized = allSerialized;
  if (article) {
    serialized = serialized.filter((r) => r.slug === article || r.id === article);
  }
  if (category && category !== 'all') {
    serialized = serialized.filter((r) => String(r.body.category || '').toLowerCase() === category);
  }
  if (q) {
    serialized = serialized.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        String(r.body.summary || '').toLowerCase().includes(q) ||
        String(r.body.body || '').toLowerCase().includes(q) ||
        String(r.body.tags || '').toLowerCase().includes(q),
    );
  }

  const total = serialized.length;
  const paged = serialized.slice((page - 1) * size, page * size);
  res.json({ rows: paged, total, page, size, categories });
});

publicRouter.get('/public/blog/session', (req, res) => {
  const user = resolveReaderSession(req);
  res.json({ user: user ? { ...user, emailConfirmed: true } : null });
});

const readerSignupSchema = z.object({
  email: z.string().trim().email().max(200),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(2).max(100),
});

publicRouter.post('/public/blog/auth/signup', (req, res) => {
  const parsed = readerSignupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide your name, a valid email, and a password of at least 8 characters.' });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const existing = db.prepare(`SELECT id FROM reader_users WHERE email = ?`).get(email);
  if (existing) {
    res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    return;
  }
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO reader_users (id, email, display_name, password_hash, email_confirmed, created_at)
     VALUES (?, ?, ?, ?, 1, ?)`,
  ).run(id, email, parsed.data.displayName, hashPassword(parsed.data.password), ts);

  const token = createReaderSession(id);
  setSessionCookie(res, READER_COOKIE_NAME, token);
  res.status(201).json({
    ok: true,
    message: 'Reader account created and signed in. You can now submit comments for moderation.',
    user: { id, email, displayName: parsed.data.displayName, emailConfirmed: true },
  });
});

const readerLoginSchema = z.object({
  email: z.string().trim().email().max(200),
  password: z.string().min(1).max(128),
});

publicRouter.post('/public/blog/auth/login', (req, res) => {
  const parsed = readerLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter your email and password.' });
    return;
  }
  const user = db
    .prepare(`SELECT * FROM reader_users WHERE email = ?`)
    .get(parsed.data.email.toLowerCase()) as
    | { id: string; email: string; display_name: string; password_hash: string }
    | undefined;
  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  const token = createReaderSession(user.id);
  setSessionCookie(res, READER_COOKIE_NAME, token);
  res.json({
    ok: true,
    user: { id: user.id, email: user.email, displayName: user.display_name, emailConfirmed: true },
  });
});

publicRouter.post('/public/blog/auth/logout', (req, res) => {
  const token = req.cookies?.[READER_COOKIE_NAME];
  if (token && typeof token === 'string') {
    db.prepare(`DELETE FROM reader_sessions WHERE token_hash = ?`).run(hashToken(token));
  }
  clearSessionCookie(res, READER_COOKIE_NAME);
  res.json({ ok: true });
});

function resolveBlogPost(slugOrId: string): { id: string; slug: string; title: string } | undefined {
  return db
    .prepare(
      `SELECT id, slug, title FROM records WHERE module = 'blog' AND (slug = ? OR id = ?) AND deleted_at IS NULL LIMIT 1`,
    )
    .get(slugOrId, slugOrId) as { id: string; slug: string; title: string } | undefined;
}

publicRouter.get('/public/blog/posts/:slug/comments', (req, res) => {
  const post = resolveBlogPost(req.params.slug);
  const keySlug = post?.slug || req.params.slug;
  const keyId = post?.id || req.params.slug;
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = 20;
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM blog_comments WHERE (post_slug = ? OR post_slug = ?) AND status = 'approved'`,
      )
      .get(keySlug, keyId) as { cnt: number }
  ).cnt;
  const rows = db
    .prepare(
      `SELECT id, post_slug, author_name, content, status, created_at
       FROM blog_comments
       WHERE (post_slug = ? OR post_slug = ?) AND status = 'approved'
       ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(keySlug, keyId, size, (page - 1) * size);
  res.json({ rows, total, page, size });
});

const commentBodySchema = z.object({
  content: z.string().trim().min(3).max(2000),
  website: z.string().max(200).optional(), // honeypot
  requestKey: z.string().max(120).optional(),
});

publicRouter.post('/public/blog/posts/:slug/comments', (req, res) => {
  const user = resolveReaderSession(req);
  if (!user) {
    res.status(401).json({ error: 'Sign in with a reader account to post a comment.' });
    return;
  }
  const parsed = commentBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Comment must be between 3 and 2000 characters.' });
    return;
  }
  if (parsed.data.website && parsed.data.website.trim().length > 0) {
    res.status(200).json({ ok: true, message: 'Thank you. Your comment has been queued for review.' });
    return;
  }
  const post = resolveBlogPost(req.params.slug);
  const slug = post?.slug || req.params.slug;

  const reqKey = parsed.data.requestKey || newId();
  const existing = db.prepare(`SELECT id FROM blog_comments WHERE request_key = ?`).get(reqKey);
  if (existing) {
    res.json({ ok: true, message: 'Your comment has already been submitted for moderation.' });
    return;
  }

  const ts = nowIso();
  const id = newId();
  db.prepare(
    `INSERT INTO blog_comments (id, post_slug, post_title, author_id, author_name, author_email, content, status, revision, request_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?)`,
  ).run(id, slug, post?.title || slug, user.id, user.displayName, user.email, parsed.data.content, reqKey, ts, ts);

  logAudit('blog', 'comment_submitted', user.id, id, { title: post?.title || slug });
  res.status(201).json({
    ok: true,
    id,
    message: 'Thank you! Your comment has been submitted and will appear once approved by our team.',
  });
});

// --- 5. Public Free Growth Tools APIs ---
publicRouter.get('/tools', (_req, res) => {
  res.json({ tools: listGrowthTools(false) });
});

function persistFailedToolSubmission(
  toolId: string,
  requestId: string | undefined,
  inputs: Record<string, unknown>,
  errorMessage: string,
  ua?: string,
) {
  try {
    const ts = nowIso();
    const subId = newId();
    const reqId = requestId && requestId.trim() ? `${requestId.trim()}-err-${subId.slice(0, 6)}` : newId();
    db.prepare(
      `INSERT INTO growth_submissions (id, request_id, tool_id, status, inputs_json, result_json, error_code, device, created_at)
       VALUES (?, ?, ?, 'failed', ?, NULL, ?, ?, ?)`,
    ).run(subId, reqId, toolId, JSON.stringify(inputs || {}), errorMessage.slice(0, 240), detectDevice(ua), ts);
  } catch {
    // Best-effort failure logging
  }
}

publicRouter.post('/tools/website-grader/analyze', async (req, res) => {
  const url = String(req.body?.url || req.body?.inputs?.url || '');
  try {
    const result = await analyzePublicWebsite(url);
    const saved = persistToolSubmission(
      'website_grader',
      req.body?.requestId,
      { url },
      result as Record<string, unknown>,
      req.headers['user-agent'],
    );
    res.json(saved);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to inspect that URL.';
    persistFailedToolSubmission('website_grader', req.body?.requestId, { url }, message, req.headers['user-agent']);
    res.status(400).json({ error: message });
  }
});

publicRouter.post('/tools/website-grader/lighthouse', async (req, res) => {
  const inputs = (req.body?.inputs && typeof req.body.inputs === 'object' ? req.body.inputs : req.body) || {};
  try {
    const resultPayload = await runWebsiteGrader(inputs);
    const saved = persistToolSubmission(
      'website_grader',
      req.body?.requestId,
      inputs,
      resultPayload,
      req.headers['user-agent'],
    );
    res.json(saved);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to grade that website.';
    persistFailedToolSubmission('website_grader', req.body?.requestId, inputs, message, req.headers['user-agent']);
    res.status(400).json({ error: message });
  }
});

publicRouter.post('/tools/seo-aeo-audit/analyze', async (req, res) => {
  const inputs = (req.body?.inputs && typeof req.body.inputs === 'object' ? req.body.inputs : req.body) || {};
  try {
    const resultPayload = await runSeoAeoAudit(inputs);
    const saved = persistToolSubmission(
      'seo_aeo_audit',
      req.body?.requestId,
      inputs,
      resultPayload,
      req.headers['user-agent'],
    );
    res.json(saved);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to audit that website.';
    persistFailedToolSubmission('seo_aeo_audit', req.body?.requestId, inputs, message, req.headers['user-agent']);
    res.status(400).json({ error: message });
  }
});

publicRouter.post('/tools/seo-aeo-audit/batch', async (req, res) => {
  try {
    const inputs = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const batch = await runSeoAeoAuditBatch(inputs);
    res.json(batch);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to continue website audit.' });
  }
});

publicRouter.post('/tools/seo-aeo-audit/sync', (req, res) => {
  try {
    const submissionId = String(req.body?.submissionId || '').trim();
    const result = req.body?.result;
    if (!submissionId || !result || typeof result !== 'object') {
      res.status(400).json({ error: 'Missing submissionId or result.' });
      return;
    }
    const existing = db
      .prepare(`SELECT id, tool_id FROM growth_submissions WHERE id = ? AND tool_id = 'seo_aeo_audit'`)
      .get(submissionId) as { id: string; tool_id: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Audit submission not found.' });
      return;
    }
    const ts = nowIso();
    db.prepare(`UPDATE growth_submissions SET result_json = ? WHERE id = ?`).run(JSON.stringify(result), submissionId);
    const pdfBase64 = buildReportPdfBase64(TOOL_MAP.seo_aeo_audit?.title || 'SEO + AEO Audit', result as Record<string, unknown>);
    db.prepare(`UPDATE growth_reports SET pdf_base64 = ?, updated_at = ? WHERE submission_id = ?`).run(
      pdfBase64,
      ts,
      submissionId,
    );
    res.json({ ok: true, submissionId });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sync audit result.' });
  }
});

publicRouter.post('/tools/:id/run', async (req, res) => {
  const toolId = req.params.id;
  const toolRow = db.prepare(`SELECT * FROM growth_tools WHERE id = ?`).get(toolId) as Record<string, unknown> | undefined;
  if (!toolRow || !toolRow.enabled) {
    res.status(404).json({ error: 'This tool is currently unavailable.' });
    return;
  }
  const inputs = (req.body?.inputs && typeof req.body.inputs === 'object' ? req.body.inputs : req.body) || {};
  try {
    const config = JSON.parse(String(toolRow.config_json || '{}'));
    let result: Record<string, unknown>;
    if (toolId === 'website_grader') {
      result = await runWebsiteGrader(inputs);
    } else if (toolId === 'seo_aeo_audit') {
      result = await runSeoAeoAudit(inputs);
    } else {
      result = runDeterministicTool(toolId, inputs, config);
    }
    const saved = persistToolSubmission(toolId, req.body?.requestId, inputs, result, req.headers['user-agent']);
    res.status(201).json(saved);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Calculation failed.';
    persistFailedToolSubmission(toolId, req.body?.requestId, inputs, message, req.headers['user-agent']);
    res.status(400).json({ error: message });
  }
});

const toolLeadSchema = z.object({
  name: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(40).optional().default(''),
  company: z.string().trim().max(160).optional().default(''),
  purpose: z.string().trim().max(2000).optional().default(''),
  message: z.string().trim().max(2000).optional().default(''),
  deliveryConsent: z.boolean().optional().default(false),
  marketingConsent: z.boolean().optional().default(false),
});

publicRouter.post('/tools/results/:submissionId/lead', (req, res) => {
  const sub = db
    .prepare(`SELECT id, tool_id FROM growth_submissions WHERE id = ?`)
    .get(req.params.submissionId) as { id: string; tool_id: string } | undefined;
  if (!sub) {
    res.status(404).json({ error: 'Tool result not found.' });
    return;
  }
  const parsed = toolLeadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide your name and a valid email address.' });
    return;
  }
  const d = parsed.data;
  const leadNote = d.message || d.purpose || '';
  const ts = nowIso();
  const id = newId();
  db.prepare(
    `INSERT INTO growth_leads
     (id, submission_id, name, email, phone, company, message, delivery_consent, marketing_consent, status, note, owner, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', '', '', 1, ?, ?)`,
  ).run(
    id,
    sub.id,
    d.name,
    d.email,
    d.phone,
    d.company,
    leadNote,
    d.deliveryConsent ? 1 : 0,
    d.marketingConsent ? 1 : 0,
    ts,
    ts,
  );

  // Also add to CRM leads module
  const crmId = newId();
  const crmBody = {
    name: d.name,
    email: d.email,
    phone: d.phone,
    company: d.company,
    service: TOOL_MAP[sub.tool_id]?.title || sub.tool_id,
    source: `growth_tool:${sub.tool_id}`,
    notes: leadNote,
  };
  db.prepare(
    `INSERT INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
     VALUES (?, 'leads', ?, '', 'new', ?, 1, ?, ?)`,
  ).run(crmId, d.name, JSON.stringify(crmBody), ts, ts);
  saveRevision(crmId, 'leads', 1, d.name, 'new', crmBody, null);
  logAudit('free-tools', 'growth_lead_captured', null, id, { title: `${d.name} (${sub.tool_id})` });

  res.status(201).json({ ok: true, id, message: 'Thank you. Our team has received your enquiry.' });
});

publicRouter.get('/reports/:id/download', (req, res) => {
  const rep = db
    .prepare(
      `SELECT r.id, r.status, r.pdf_base64, s.tool_id
       FROM growth_reports r
       JOIN growth_submissions s ON s.id = r.submission_id
       WHERE r.id = ?`,
    )
    .get(req.params.id) as { id: string; status: string; pdf_base64: string; tool_id: string } | undefined;

  if (!rep || rep.status !== 'ready' || !rep.pdf_base64) {
    res.status(404).json({ error: 'Report PDF not available.' });
    return;
  }
  const buf = Buffer.from(rep.pdf_base64, 'base64');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="natton-${rep.tool_id}-${rep.id.slice(0, 8)}.pdf"`);
  res.send(buf);
});
