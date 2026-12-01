import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db, newId, nowIso } from './db.ts';

export const ADMIN_COOKIE_NAME = 'nd_admin_session';
export const READER_COOKIE_NAME = 'nd_reader_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

export const ALL_MODULES = [
  'dashboard',
  'leads',
  'appointments',
  'availability',
  'pages',
  'services',
  'blog',
  'case-studies',
  'media',
  'free-tools',
  'free-growth-tools',
  'campaigns',
  'seo',
  'analytics',
  'automations',
  'careers',
  'applicants',
  'team',
  'integrations',
  'settings',
] as const;

export type AdminRole =
  | 'super_admin'
  | 'content_editor'
  | 'marketing_manager'
  | 'sales_crm'
  | 'hr_recruiter'
  | 'analyst_viewer';

const ROLE_PERMISSIONS: Record<AdminRole, Record<string, string[]>> = {
  super_admin: Object.fromEntries(
    ALL_MODULES.map((m) => [m, ['read', 'write', 'publish', 'export', 'delete']]),
  ),
  content_editor: {
    dashboard: ['read'],
    pages: ['read', 'write'],
    services: ['read', 'write'],
    blog: ['read', 'write'],
    'case-studies': ['read', 'write'],
    media: ['read', 'write'],
  },
  marketing_manager: {
    dashboard: ['read'],
    campaigns: ['read'],
    seo: ['read', 'write'],
    analytics: ['read'],
    'free-tools': ['read', 'write'],
    'free-growth-tools': ['read', 'write'],
    automations: ['read', 'write'],
    integrations: ['read'],
  },
  sales_crm: {
    dashboard: ['read'],
    leads: ['read', 'write', 'export'],
    appointments: ['read', 'write'],
    availability: ['read', 'write'],
  },
  hr_recruiter: {
    dashboard: ['read'],
    careers: ['read', 'write'],
    applicants: ['read', 'write', 'delete'],
  },
  analyst_viewer: {
    dashboard: ['read'],
    campaigns: ['read'],
    analytics: ['read'],
    seo: ['read'],
  },
};

export function hasPermission(role: string, moduleId: string, action = 'read'): boolean {
  const mappedModule =
    moduleId === 'free-growth-tools'
      ? 'free-tools'
      : moduleId === 'availability'
        ? 'appointments'
        : moduleId;
  const perms = ROLE_PERMISSIONS[role as AdminRole]?.[mappedModule];
  return Array.isArray(perms) && perms.includes(action);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const aBuf = crypto.createHash('sha256').update(a).digest();
  const bBuf = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32).toString('hex');

function getSessionSigningKey(passwordHash: string): Buffer {
  const envSecret = (process.env.SESSION_SECRET || '').trim();
  if (envSecret) {
    return crypto.createHmac('sha256', envSecret).update(passwordHash).digest();
  }
  const deployContext =
    (process.env.ADMIN_PASSWORD || '').trim() ||
    (process.env.VERCEL_PROJECT_ID || '').trim() ||
    (process.env.VERCEL_GIT_COMMIT_SHA || '').trim() ||
    (process.env.VERCEL_URL || '').trim() ||
    EPHEMERAL_FALLBACK_KEY;
  return crypto.createHmac('sha256', deployContext).update(`nd-admin-session:${passwordHash}`).digest();
}

function isHttpsRequest(res: Response): boolean {
  const fwdProto = String(res.req?.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return Boolean(
    res.req?.secure ||
      fwdProto === 'https' ||
      process.env.VERCEL ||
      process.env.APP_URL?.startsWith('https://'),
  );
}

export function setSessionCookie(res: Response, name: string, token: string): void {
  // Emit HttpOnly; SameSite=None; Secure; Partitioned when served over HTTPS (AI Studio iframe / Vercel),
  // and HttpOnly; SameSite=Lax on plain local HTTP so local dev testing also works smoothly.
  if (isHttpsRequest(res)) {
    const cookieVal = `${name}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
    res.append('Set-Cookie', cookieVal);
  } else {
    res.cookie(name, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_TTL_MS,
    });
  }
}

export function clearSessionCookie(res: Response, name: string): void {
  if (isHttpsRequest(res)) {
    res.append('Set-Cookie', `${name}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`);
  } else {
    res.clearCookie(name, { path: '/' });
  }
}

export interface AdminUserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: AdminRole;
  active: number;
  mfa_configured: number;
  created_at: string;
  updated_at: string;
}

export interface AuthenticatedAdmin {
  id: string;
  email: string;
  displayName: string;
  role: AdminRole;
  mfaConfigured: boolean;
}

export interface AdminRequest extends Request {
  adminUser?: AuthenticatedAdmin;
  adminSessionToken?: string;
  readerUser?: { id: string; email: string; displayName: string };
}

export function extractAdminToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookieToken = req.cookies?.[ADMIN_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return cookieToken.trim();
  }
  return null;
}

export function createAdminSession(userId: string): string {
  const user = db
    .prepare(`SELECT id, email, display_name, password_hash, role, active, mfa_configured FROM admin_users WHERE id = ?`)
    .get(userId) as AdminUserRow | undefined;

  const nowMs = Date.now();
  const expMs = nowMs + SESSION_TTL_MS;
  const now = new Date(nowMs).toISOString();
  const expiresAt = new Date(expMs).toISOString();

  let rawToken: string;
  if (user) {
    const payload = Buffer.from(
      JSON.stringify({
        sid: crypto.randomBytes(16).toString('hex'),
        uid: user.id,
        exp: expMs,
      }),
      'utf8',
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', getSessionSigningKey(user.password_hash))
      .update(payload)
      .digest('base64url');
    rawToken = `nd1.${payload}.${sig}`;
  } else {
    rawToken = crypto.randomBytes(32).toString('hex');
  }

  const tokenHash = hashToken(rawToken);
  db.prepare(
    `INSERT OR REPLACE INTO admin_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
  ).run(tokenHash, userId, expiresAt, now);
  return rawToken;
}

export function revokeAdminSession(req: Request): void {
  const tokens = new Set<string>();
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) tokens.add(bearer);
  }
  const cookieToken = req.cookies?.[ADMIN_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    tokens.add(cookieToken.trim());
  }
  const expIso = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  for (const token of tokens) {
    const tokenHash = hashToken(token);
    db.prepare(`DELETE FROM admin_sessions WHERE token_hash = ?`).run(tokenHash);
    db.prepare(`INSERT OR REPLACE INTO revoked_sessions (token_hash, expires_at) VALUES (?, ?)`).run(tokenHash, expIso);
  }
}

function verifySignedAdminToken(token: string): AuthenticatedAdmin | null {
  if (!token.startsWith('nd1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const tokenHash = hashToken(token);
  const revoked = db.prepare(`SELECT 1 FROM revoked_sessions WHERE token_hash = ? LIMIT 1`).get(tokenHash);
  if (revoked) return null;

  let parsed: { uid?: unknown; exp?: unknown };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed.uid !== 'string' || typeof parsed.exp !== 'number') return null;
  if (parsed.exp <= Date.now()) return null;

  const user = db
    .prepare(`SELECT id, email, display_name, password_hash, role, active, mfa_configured FROM admin_users WHERE id = ?`)
    .get(parsed.uid) as AdminUserRow | undefined;
  if (!user || !user.active) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey(user.password_hash))
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    mfaConfigured: Boolean(user.mfa_configured),
  };
}

export function resolveAdminSession(req: Request): AuthenticatedAdmin | null {
  const token = extractAdminToken(req);
  if (!token) return null;

  if (token.startsWith('nd1.')) {
    const signedUser = verifySignedAdminToken(token);
    if (signedUser) return signedUser;
  }

  const tokenHash = hashToken(token);
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.display_name, u.role, u.active, u.mfa_configured, s.expires_at
       FROM admin_sessions s
       JOIN admin_users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as
    | {
        id: string;
        email: string;
        display_name: string;
        role: AdminRole;
        active: number;
        mfa_configured: number;
        expires_at: string;
      }
    | undefined;

  if (!row || !row.active) return null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    db.prepare(`DELETE FROM admin_sessions WHERE token_hash = ?`).run(tokenHash);
    return null;
  }

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    mfaConfigured: Boolean(row.mfa_configured),
  };
}

export function requireCsrfHeader(req: Request, res: Response, next: NextFunction): void {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    const customHdr = req.headers['x-nd-request'];
    const hasBearer = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ');
    const origin = req.headers.origin;
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
    let originOk = false;
    if (origin && host) {
      try {
        originOk = new URL(origin).host === host;
      } catch {
        originOk = false;
      }
    }
    if (customHdr !== 'admin' && !hasBearer && !originOk) {
      res.status(403).json({ error: 'Cross-site request validation failed.', code: 'csrf_rejected' });
      return;
    }
  }
  next();
}

export function requireAdminAuth(req: AdminRequest, res: Response, next: NextFunction): void {
  const user = resolveAdminSession(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.', code: 'unauthenticated' });
    return;
  }
  req.adminUser = user;
  next();
}

export function requireModulePerm(moduleId: string, action = 'read') {
  return (req: AdminRequest, res: Response, next: NextFunction): void => {
    if (!req.adminUser) {
      res.status(401).json({ error: 'Authentication required.', code: 'unauthenticated' });
      return;
    }
    if (!hasPermission(req.adminUser.role, moduleId, action)) {
      res.status(403).json({
        error: 'Your role does not have access to this action.',
        code: 'forbidden',
      });
      return;
    }
    next();
  };
}

export function authenticateOrClaimAdmin(
  emailInput: string,
  passwordInput: string,
): { ok: true; user: AdminUserRow; claimed?: boolean } | { ok: false; status: number; error: string } {
  const email = emailInput.trim().toLowerCase();
  const password = passwordInput;
  if (!email || !password) {
    return { ok: false, status: 400, error: 'Work email and password are required.' };
  }

  const envPassword = (process.env.ADMIN_PASSWORD || '').trim();
  const envEmail = (process.env.ADMIN_EMAIL || 'admin@nattondigital.com').trim().toLowerCase();

  // Configured server-side ADMIN_PASSWORD always takes precedence
  if (envPassword) {
    if (email === envEmail && timingSafeStringEqual(password, envPassword)) {
      let user = db.prepare(`SELECT * FROM admin_users WHERE email = ?`).get(email) as AdminUserRow | undefined;
      if (!user) {
        const ts = nowIso();
        const id = newId();
        const displayName = email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        db.prepare(
          `INSERT INTO admin_users (id, email, display_name, password_hash, role, active, mfa_configured, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'super_admin', 1, 0, ?, ?)`,
        ).run(id, email, displayName, hashPassword(envPassword), ts, ts);
        user = db.prepare(`SELECT * FROM admin_users WHERE id = ?`).get(id) as AdminUserRow;
      }
      if (!user.active) {
        return { ok: false, status: 403, error: 'This admin account is inactive.' };
      }
      return { ok: true, user };
    }
  }

  // Check existing admin_users table
  const totalAdmins = (db.prepare(`SELECT COUNT(*) as cnt FROM admin_users`).get() as { cnt: number }).cnt;
  if (totalAdmins === 0 && !envPassword) {
    // First-run workspace claim: atomically hash and persist the first user-chosen password
    if (password.length < 8) {
      return {
        ok: false,
        status: 400,
        error: 'First-time admin setup requires a password of at least 8 characters.',
      };
    }
    const ts = nowIso();
    const id = newId();
    const displayName = email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    db.prepare(
      `INSERT INTO admin_users (id, email, display_name, password_hash, role, active, mfa_configured, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'super_admin', 1, 0, ?, ?)`,
    ).run(id, email, displayName, hashPassword(password), ts, ts);
    const created = db.prepare(`SELECT * FROM admin_users WHERE id = ?`).get(id) as AdminUserRow;
    return { ok: true, user: created, claimed: true };
  }

  const user = db.prepare(`SELECT * FROM admin_users WHERE email = ?`).get(email) as AdminUserRow | undefined;
  if (!user || !verifyPassword(password, user.password_hash)) {
    return { ok: false, status: 401, error: 'Invalid work email or password.' };
  }
  if (!user.active) {
    return { ok: false, status: 403, error: 'This admin account is inactive.' };
  }
  return { ok: true, user };
}

export function createReaderSession(userId: string): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS * 14).toISOString();
  db.prepare(
    `INSERT INTO reader_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
  ).run(tokenHash, userId, expiresAt, now);
  return rawToken;
}

export function resolveReaderSession(req: Request): { id: string; email: string; displayName: string } | null {
  const token = req.cookies?.[READER_COOKIE_NAME];
  if (!token || typeof token !== 'string') return null;
  const tokenHash = hashToken(token);
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.display_name, s.expires_at
       FROM reader_sessions s
       JOIN reader_users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as
    | { id: string; email: string; display_name: string; expires_at: string }
    | undefined;
  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    db.prepare(`DELETE FROM reader_sessions WHERE token_hash = ?`).run(tokenHash);
    return null;
  }
  return { id: row.id, email: row.email, displayName: row.display_name };
}
