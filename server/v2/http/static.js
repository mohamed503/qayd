// تقديم الواجهة الجديدة من خادم v2 (R6-0 T1). GET/HEAD فقط، خارج /api/، بقائمة جذور ومسارات مغلقة.
// لا قراءة لأي ملف بلا تحقّق realpath داخل جذر معلوم: لا مسار رمزي ولا ../ يخرج منه.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERRORS } from '../errors.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
// server/v2/http/ -> جذر المستودع
const REPO_ROOT = path.resolve(HERE, '../../..');
export const APP_ROOT = path.join(REPO_ROOT, 'frontend', 'app');
const TOKENS_FILE = path.join(REPO_ROOT, 'frontend', 'design-system', 'tokens.css');

// هذه المسارات وحدها تقدّم index.html (روابط البريد + الصفحة الرئيسية). قائمة مغلقة.
const HTML_ROUTES = new Set(['/', '/verify', '/reset', '/mfa-reset', '/mfa-cancel', '/invitation']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

const MAX_STATIC_CACHE = 256;
const staticCache = new Map();

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; manifest-src 'self'";

/** خطأ نظير HttpError دون الاعتماد على محوّل security.js (استقلال الوحدة). */
class StaticError extends Error {
  constructor(status) {
    super('NOT_FOUND');
    this.status = status;
  }
}

// فحص خام قبل أي فك ترميز: أي إشارة إلى تصعيد مسار أو بايت صفري تُرفض فوراً، مُرمَّزة أو لا.
function looksUnsafe(raw) {
  return /\.\.|%2e|%2f|%5c|\\|\x00/i.test(raw);
}

/** يحدد الملف المطلوب ضمن جذره، أو null إن كان الطلب غير معروف شكلاً. لا فحص وجود هنا. */
function resolveTarget(pathname) {
  if (looksUnsafe(pathname)) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (looksUnsafe(decoded) || !decoded.startsWith('/')) return null;
  if (HTML_ROUTES.has(decoded)) return { file: path.join(APP_ROOT, 'index.html'), root: APP_ROOT };
  if (decoded === '/design-system/tokens.css') return { file: TOKENS_FILE, root: path.dirname(TOKENS_FILE) };
  const rel = decoded.slice(1);
  if (!rel) return null;
  const segments = rel.split('/');
  // اسم مخفي في أي جزء من المسار (يبدأ بنقطة) يُرفض
  if (segments.some((seg) => seg === '' || seg.startsWith('.'))) return null;
  const ext = path.extname(rel).toLowerCase();
  if (!Object.hasOwn(MIME, ext)) return null;
  return { file: path.join(APP_ROOT, ...segments), root: APP_ROOT };
}

/** يقدّم طلب GET/HEAD خارج /api/. يرمي StaticError(404) على أي رفض أو عدم وجود. */
export function serveStatic(req, res, pathname, { https = false } = {}) {
  const target = resolveTarget(pathname);
  if (!target) throw new StaticError(404);
  let real;
  let rootReal;
  try {
    real = fs.realpathSync.native(target.file);
    rootReal = fs.realpathSync.native(target.root);
  } catch {
    throw new StaticError(404);
  }
  const rel = path.relative(rootReal, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new StaticError(404);
  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new StaticError(404);
  }
  if (!stat.isFile()) throw new StaticError(404);
  const ext = path.extname(real).toLowerCase();
  const mime = MIME[ext];
  if (!mime) throw new StaticError(404);
  const cached = staticCache.get(real);
  let body;
  let etag;
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    body = cached.body;
    etag = cached.etag;
  } else {
    body = fs.readFileSync(real);
    etag = `"${crypto.createHash('sha256').update(body).digest('base64url')}"`;
    if (staticCache.size >= MAX_STATIC_CACHE) {
      staticCache.delete(staticCache.keys().next().value);
    }
    staticCache.set(real, { mtimeMs: stat.mtimeMs, size: stat.size, body, etag });
  }
  const cacheControl = ext === '.html'
    ? 'no-cache'
    : (ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'public, max-age=300, must-revalidate');
  const headers = {
    'Content-Type': mime,
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...(https ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    ETag: etag,
    'Cache-Control': cacheControl,
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** يُستدعى من المستمع لأي GET/HEAD خارج /api/؛ لا يرمي، يكتب الرد (200/304/404) بنفسه. */
export function handleStatic(req, res, pathname, requestId, opts = {}) {
  try {
    serveStatic(req, res, pathname, opts);
  } catch {
    const body = JSON.stringify({ error: 'NOT_FOUND', message: ERRORS.NOT_FOUND.ar, requestId });
    res.writeHead(404, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Request-Id': requestId,
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }
}
