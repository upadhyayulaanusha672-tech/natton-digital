import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoDataDir = path.resolve(process.cwd(), 'data');
const repoDbPath = path.join(repoDataDir, 'natton.db');

function resolveWritableDbPath(): string {
  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (!isServerless) {
    try {
      fs.mkdirSync(repoDataDir, { recursive: true });
      fs.accessSync(repoDataDir, fs.constants.W_OK);
      return repoDbPath;
    } catch {
      // Fall through to temporary writable storage
    }
  }
  const tmpDataDir = path.join(os.tmpdir(), 'natton-data');
  fs.mkdirSync(tmpDataDir, { recursive: true });
  const tmpDbPath = path.join(tmpDataDir, 'natton.db');
  if (!fs.existsSync(tmpDbPath) && fs.existsSync(repoDbPath)) {
    try {
      fs.copyFileSync(repoDbPath, tmpDbPath);
    } catch {
      // Seed cleanly below if copying fails
    }
  }
  return tmpDbPath;
}

const dbPath = resolveWritableDbPath();

export const db = new Database(dbPath);
try {
  db.pragma('journal_mode = WAL');
} catch {
  // Ignore WAL errors on ephemeral filesystems
}
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'super_admin',
    active INTEGER NOT NULL DEFAULT 1,
    mfa_configured INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS revoked_sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reader_users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    email_confirmed INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reader_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES reader_users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    module TEXT NOT NULL,
    title TEXT NOT NULL,
    slug TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    body_json TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_records_module ON records(module, deleted_at);
  CREATE INDEX IF NOT EXISTS idx_records_slug ON records(module, slug);

  CREATE TABLE IF NOT EXISTS record_revisions (
    id TEXT PRIMARY KEY,
    record_id TEXT NOT NULL,
    module TEXT NOT NULL,
    revision INTEGER NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    body_json TEXT NOT NULL,
    actor_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_revisions_record ON record_revisions(record_id, revision);

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    module TEXT NOT NULL,
    action TEXT NOT NULL,
    actor_id TEXT,
    record_id TEXT,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

  CREATE TABLE IF NOT EXISTS blog_comments (
    id TEXT PRIMARY KEY,
    post_slug TEXT NOT NULL,
    post_title TEXT NOT NULL DEFAULT '',
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_email TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    revision INTEGER NOT NULL DEFAULT 1,
    request_key TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_comments_slug ON blog_comments(post_slug, status);

  CREATE TABLE IF NOT EXISTS growth_tools (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    category TEXT NOT NULL,
    hub TEXT NOT NULL DEFAULT 'free',
    kind TEXT NOT NULL DEFAULT 'financial_scenario',
    provider TEXT,
    featured INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    visible INTEGER NOT NULL DEFAULT 1,
    display_order INTEGER NOT NULL DEFAULT 0,
    methodology_version TEXT NOT NULL DEFAULT '1.0.0',
    fields_json TEXT NOT NULL DEFAULT '[]',
    config_json TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS growth_tool_methods (
    id TEXT PRIMARY KEY,
    tool_id TEXT NOT NULL,
    version TEXT NOT NULL,
    summary TEXT NOT NULL,
    config_json TEXT NOT NULL,
    changed_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS growth_submissions (
    id TEXT PRIMARY KEY,
    request_id TEXT UNIQUE,
    tool_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'completed',
    inputs_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT,
    error_code TEXT,
    device TEXT NOT NULL DEFAULT 'desktop',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_growth_sub_tool ON growth_submissions(tool_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS growth_leads (
    id TEXT PRIMARY KEY,
    submission_id TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL DEFAULT '',
    delivery_consent INTEGER NOT NULL DEFAULT 0,
    marketing_consent INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'new',
    note TEXT NOT NULL DEFAULT '',
    owner TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS growth_reports (
    id TEXT PRIMARY KEY,
    submission_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready',
    attempts INTEGER NOT NULL DEFAULT 1,
    pdf_base64 TEXT NOT NULL DEFAULT '',
    history_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS automation_jobs (
    id TEXT PRIMARY KEY,
    workflow_id TEXT,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'held',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    revision INTEGER NOT NULL DEFAULT 1,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS integration_states (
    provider TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'not_connected',
    reason TEXT NOT NULL DEFAULT 'No provider secret configured on this server.',
    last_checked TEXT,
    last_sync TEXT,
    currency TEXT,
    timezone TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

export function newId(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function slugify(input: string): string {
  return String(input || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

export function logAudit(
  module: string,
  action: string,
  actorId: string | null,
  recordId: string | null,
  details: Record<string, unknown> = {},
): void {
  db.prepare(
    `INSERT INTO audit_logs (id, module, action, actor_id, record_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(newId(), module, action, actorId, recordId, JSON.stringify(details), nowIso());
}

export interface RecordRow {
  id: string;
  module: string;
  title: string;
  slug: string;
  status: string;
  body_json: string;
  revision: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export function serializeRecord(row: RecordRow) {
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(row.body_json || '{}');
  } catch {
    body = {};
  }
  return {
    id: row.id,
    module: row.module,
    title: row.title,
    slug: row.slug || String(body.slug || ''),
    status: row.status,
    body,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function saveRevision(
  recordId: string,
  module: string,
  revision: number,
  title: string,
  status: string,
  body: Record<string, unknown>,
  actorId: string | null,
): void {
  db.prepare(
    `INSERT INTO record_revisions (id, record_id, module, revision, title, status, body_json, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(newId(), recordId, module, revision, title, status, JSON.stringify(body), actorId, nowIso());
}

export function seedInitialContent(): void {
  // Remove earlier placeholder blog slugs if present so only exact site articles remain
  const placeholderSlugs = [
    'local-seo-google-business-profile-checklist-hubli',
    'whatsapp-automation-crm-workflows-reduce-lead-drop-off',
    'answer-engine-optimization-preparing-website-ai-search',
  ];
  const delPlaceholder = db.prepare(`DELETE FROM records WHERE module = 'blog' AND slug = ?`);
  for (const s of placeholderSlugs) {
    delPlaceholder.run(s);
  }

  // Permanently purge any legacy soft-deleted records so deleted items stay deleted
  db.prepare(`DELETE FROM records WHERE deleted_at IS NOT NULL`).run();

  const blogSeeded = db.prepare(`SELECT value FROM app_meta WHERE key = 'blog_initial_seeded'`).get() as
    | { value: string }
    | undefined;

  const existingPosts = db
    .prepare(`SELECT COUNT(*) as cnt FROM records WHERE module = 'blog'`)
    .get() as { cnt: number };

  if (!blogSeeded && existingPosts.cnt === 0) {
    const seedCandidates = [
      path.resolve(process.cwd(), 'server', 'liveBlogSeed.json'),
      path.resolve(currentDir, 'liveBlogSeed.json'),
    ];
    const seedPath = seedCandidates.find((p) => fs.existsSync(p));
    if (seedPath) {
      const livePosts = JSON.parse(fs.readFileSync(seedPath, 'utf8')) as Array<{
        id: string;
        title: string;
        slug: string;
        body: Record<string, unknown>;
        updated_at: string;
      }>;
      const insertRec = db.prepare(
        `INSERT OR IGNORE INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
         VALUES (?, 'blog', ?, ?, 'published', ?, 1, ?, ?)`,
      );
      for (const p of livePosts) {
        const ts = p.updated_at || nowIso();
        const bodyObj = { slug: p.slug, ...(p.body || {}) };
        const info = insertRec.run(p.id, p.title, p.slug, JSON.stringify(bodyObj), ts, ts);
        if (info.changes > 0) {
          saveRevision(p.id, 'blog', 1, p.title, 'published', bodyObj, null);
        }
      }
    }
  }

  if (!blogSeeded) {
    db.prepare(`INSERT OR REPLACE INTO app_meta (key, value) VALUES ('blog_initial_seeded', '1')`).run();
  }

  // Seed default workspace settings record if empty
  const existingSettings = db
    .prepare(`SELECT COUNT(*) as cnt FROM records WHERE module = 'settings' AND deleted_at IS NULL`)
    .get() as { cnt: number };
  if (existingSettings.cnt === 0) {
    const ts = nowIso();
    const id = newId();
    const bodyObj = {
      organization: 'Natton Digital',
      website: 'https://nattondigital.com',
      timezone: 'Asia/Kolkata',
      brand_color: '#5d65ed',
      retention_days: 365,
      seo_defaults: { titleSuffix: ' | Natton Digital', defaultLocale: 'en_IN' },
      form_routing: { defaultOwner: 'sales@nattondigital.com' },
      notifications: { emailDigest: true },
      feature_flags: { publicToolsEnabled: true, blogCommentsModeration: true },
    };
    db.prepare(
      `INSERT INTO records (id, module, title, slug, status, body_json, revision, created_at, updated_at)
       VALUES (?, 'settings', 'Primary Workspace Configuration', 'workspace-default', 'approved', ?, 1, ?, ?)`,
    ).run(id, JSON.stringify(bodyObj), ts, ts);
    saveRevision(id, 'settings', 1, 'Primary Workspace Configuration', 'approved', bodyObj, null);
  }
}
