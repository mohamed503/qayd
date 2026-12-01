import crypto from 'node:crypto';

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();
export const newToken = () => crypto.randomBytes(32);
export const encodeToken = (buf) => buf.toString('base64url');

/** 43 محرفاً base64url قانونياً فقط؛ غيرها null. */
export function decodeToken(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(text)) return null;
  const buf = Buffer.from(text, 'base64url');
  return buf.length === 32 && buf.toString('base64url') === text ? buf : null;
}

/** مفتاح مفصول بالغرض: بصمة لا نص. */
export const keyed = (key, purpose, text) => crypto.createHmac('sha256', key).update(`${purpose}\0${text}`).digest();

/** بريد مطبَّع أو null. */
export function normalizeEmail(text) {
  if (typeof text !== 'string') return null;
  const email = text.normalize('NFKC').trim().toLowerCase();
  return email.length <= 254 && /^[^@\s\p{C}<>"]+@[^@\s\p{C}<>"]+$/u.test(email) && /^[^\s]+@[^\s.]+(\.[^\s.]+)+$/.test(email) ? email : null;
}
