import 'dotenv/config';
import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { adminRouter } from './adminRoutes.ts';
import { seedInitialContent } from './db.ts';
import { publicRouter } from './publicRoutes.ts';
import { renderHtmlSitemap, renderXmlSitemap } from './sitemap.ts';
import { seedGrowthTools } from './toolsEngine.ts';

seedInitialContent();
seedGrowthTools();

export const app = express();
const siteDir = path.resolve(process.cwd(), 'site');
const indexHtmlPath = path.join(siteDir, 'index.html');
const spaHtmlPath = path.join(siteDir, 'spa.html');

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

// Prevent stale cross-device caching on all API routes
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// API health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'natton-digital-backend', timestamp: new Date().toISOString() });
});

// Mount Admin & Public API routers
app.use('/api/admin', adminRouter);
app.use('/api', publicRouter);

// Catch-all for unknown /api/* routes (always JSON, never HTML)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.', code: 'not_found' });
});

// Express JSON error handler for /api/* (ensures malformed JSON or unexpected errors never return HTML)
app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status =
    typeof (err as { status?: number })?.status === 'number'
      ? (err as { status: number }).status
      : typeof (err as { statusCode?: number })?.statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
  const message = err instanceof Error ? err.message : 'An unexpected server error occurred.';
  if (!res.headersSent) {
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: message, code: 'server_error' });
  }
});

// Permanently removed pages return 404
app.get(['/pricing', '/pricing/*', '/integrations', '/integrations/*', '/case-studies', '/case-studies/*', '/careers', '/careers/*'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  if (fs.existsSync(spaHtmlPath)) {
    res.status(404).sendFile(spaHtmlPath);
    return;
  }
  res.status(404).send('Page not found.');
});

function getRequestOrigin(req: express.Request): string {
  const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'nattondigital.com').split(',')[0].trim();
  return `${proto}://${host}`;
}

app.get('/sitemap', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(renderHtmlSitemap(getRequestOrigin(req)));
});

app.get('/sitemap.xml', (req, res) => {
  const origin = getRequestOrigin(req);
  const wantsRawXml = req.query.raw === '1' || req.query.format === 'xml';
  const acceptHeader = String(req.headers.accept || '');
  const isBrowserNavigation = !wantsRawXml && acceptHeader.includes('text/html');

  if (isBrowserNavigation) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(renderHtmlSitemap(origin));
    return;
  }

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(renderXmlSitemap(origin));
});

// Serve the exact mirrored website static assets (JS chunks, CSS, all images, fonts, icons, robots, sitemap)
app.use(
  express.static(siteDir, {
    index: false,
    maxAge: '1h',
    etag: true,
    setHeaders: (res, filePath) => {
      if (
        filePath.endsWith('.html') ||
        filePath.endsWith('.js') ||
        filePath.endsWith('.css') ||
        filePath.endsWith('.xml')
      ) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
    },
  }),
);

// Serve exact pre-rendered homepage at root
app.get('/', (_req, res) => {
  if (fs.existsSync(indexHtmlPath)) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(indexHtmlPath);
    return;
  }
  res.status(404).send('Homepage bundle not found.');
});

// Ignore Netlify-only platform script probes if cached by a browser
app.all('/.netlify/*', (_req, res) => {
  res.status(204).end();
});

// Serve clean SPA shell for all subroutes (/admin, /services/*, /products/*, /blog, /free-tools, etc.)
const STATIC_EXT_RE = /\.(?:js|mjs|cjs|css|map|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot|json|xml|txt|pdf|mp4|webm)$/i;

app.get('*', (req, res) => {
  const cleanRel = req.path.replace(/^\/+/, '');
  if (cleanRel) {
    const candidate = path.resolve(siteDir, cleanRel);
    if (candidate.startsWith(siteDir + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      res.sendFile(candidate);
      return;
    }
    if (STATIC_EXT_RE.test(req.path) || req.path.startsWith('/assets/') || req.path.startsWith('/redesign/')) {
      res.status(404).type('text/plain').send('Asset not found');
      return;
    }
  }
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  if (fs.existsSync(spaHtmlPath)) {
    res.sendFile(spaHtmlPath);
    return;
  }
  if (fs.existsSync(indexHtmlPath)) {
    res.sendFile(indexHtmlPath);
    return;
  }
  res.status(404).send('Page not found.');
});

export default app;
