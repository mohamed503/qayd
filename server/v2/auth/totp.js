// TOTP (RFC 6238): SHA-1، 6 أرقام، 30 ثانية، ±1. السر AES-256-GCM بمفتاح البيئة مربوط بالمستخدم.
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(buf) {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{1,5}/g).map((x) => ALPHABET[parseInt(x.padEnd(5, '0'), 2)]).join('');
}

export function totpAt(secret, step, digits = 6) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', secret).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

export const stepAt = (ms) => Math.floor(ms / 30000);

/** خطوة الرمز الصحيح أو null. */
export function matchTotp(secret, code, now = Date.now()) {
  if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return null;
  let found = null;
  for (let d = -1; d <= 1; d += 1) {
    const step = stepAt(now) + d;
    if (crypto.timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(code))) found = step;
  }
  return found;
}

export function sealSecret({ keys, current }, userId, secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keys.get(current), iv);
  c.setAAD(Buffer.from(`mfa:${current}:${userId}`));
  const body = Buffer.concat([c.update(secret), c.final()]);
  return { kid: current, enc: Buffer.concat([iv, c.getAuthTag(), body]) };
}

export function openSecret({ keys }, userId, kid, enc) {
  const key = keys.get(kid);
  if (!key) throw new Error(`MFA_KEY_MISSING: ${kid}`);
  const d = crypto.createDecipheriv('aes-256-gcm', key, enc.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(`mfa:${kid}:${userId}`));
  d.setAuthTag(enc.subarray(12, 28));
  return Buffer.concat([d.update(enc.subarray(28)), d.final()]);
}

/** 10 رموز × 80 بت، 16 محرف base32. */
export const newRecoveryCodes = () => Array.from({ length: 10 }, () => base32(crypto.randomBytes(10)));
export const recoveryBytes = (code) => Buffer.from(String(code).toUpperCase().replace(/[^A-Z2-7]/g, ''), 'utf8');
