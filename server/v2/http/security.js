// العنوان الحقيقي، الكوكي، CSRF، الجسم (R3-02 §7، §10).
import net from 'node:net';
import { decodeToken, encodeToken } from '../auth/tokens.js';

export const SESSION_COOKIE = '__Host-qayd';
export const DEVICE_COOKIE = '__Host-qd';
// جهاز البيع ومشغّله (R3-05): رمزان منفصلان، والمشغّل أقصر عمراً.
export const POS_COOKIE = '__Host-qpos';
export const OPERATOR_COOKIE = '__Host-qop';
const COOKIES = [SESSION_COOKIE, DEVICE_COOKIE, POS_COOKIE, OPERATOR_COOKIE];
const MAX_BODY = 16 * 1024;
const MAX_DEPTH = 8;

export class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function canonicalIp(text) {
  const raw = String(text || '').trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const ip = /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(raw) ? raw.slice(7) : raw;
  const kind = net.isIP(ip);
  if (kind === 4) return ip;
  if (kind !== 6) return null;
  // /64: المشترك يملك النطاق كله
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = ip.includes('::') && tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return `${full.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':')}::/64`;
}

/** من اليمين بعدد الوكلاء المعلن فقط؛ 0 = عنوان الاتصال. */
export function clientIp(req, trustedProxies) {
  const remote = canonicalIp(req.socket.remoteAddress) || 'unknown';
  if (trustedProxies === 0) return remote;
  const chain = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  return canonicalIp(chain[chain.length - trustedProxies]) || remote;
}

export function readCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (!COOKIES.includes(name)) continue;
    out[name] = name in out ? null : decodeToken(part.slice(i + 1).trim()); // مكرر ⇒ مرفوض
  }
  return { session: out[SESSION_COOKIE] ?? null, device: out[DEVICE_COOKIE] ?? null, pos: out[POS_COOKIE] ?? null, operator: out[OPERATOR_COOKIE] ?? null };
}

const cookie = (name, value, age) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;
export const sessionCookie = (token) => (token ? cookie(SESSION_COOKIE, encodeToken(token), 7 * 86400) : cookie(SESSION_COOKIE, '', 0));
export const deviceCookie = (token) => cookie(DEVICE_COOKIE, encodeToken(token), 180 * 86400);
export const posCookie = (token) => (token ? cookie(POS_COOKIE, encodeToken(token), 86400) : cookie(POS_COOKIE, '', 0));
export const operatorCookie = (token) => (token ? cookie(OPERATOR_COOKIE, encodeToken(token), 12 * 3600) : cookie(OPERATOR_COOKIE, '', 0));

export function checkCsrf(req, origin) {
  if (req.headers.origin !== origin || req.headers['x-qayd-request'] !== '1') throw new HttpError(403, 'ORIGIN_REFUSED');
  if (!/^application\/json(;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON_ONLY');
}

function depth(v, d = 0) {
  if (d > MAX_DEPTH) return d;
  return v && typeof v === 'object' ? Math.max(d + 1, ...Object.values(v).map((x) => depth(x, d + 1))) : d;
}

export async function readJson(req, max = MAX_BODY) {
  if (Number(req.headers['content-length'] || 0) > max) throw new HttpError(413, 'BODY_TOO_LARGE');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, 'BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  // العمق قبل التحليل: يمنع استنزاف المكدس
  let level = 0;
  for (const ch of text) {
    if (ch === '{' || ch === '[') level += 1;
    if (ch === '}' || ch === ']') level -= 1;
    if (level > 64) throw new HttpError(400, 'BAD_JSON');
  }
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, 'BAD_JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || depth(body) > MAX_DEPTH) throw new HttpError(400, 'BAD_JSON');
  return body;
}
