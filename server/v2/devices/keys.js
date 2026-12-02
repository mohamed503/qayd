// مفتاح الجهاز (ECDSA P-256، WebCrypto) ورمز التسجيل (R2-06 §5، R3-05 §3–4). بلا تبعية.
import crypto from 'node:crypto';
import { keyed, sha256 } from '../auth/tokens.js';

// بلا I وO و0 و1: يُكتب من الشاشة بلا لبس. 12 حرفاً = 60 بت.
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** حتمي من (المفتاح، الشركة، معرّف العملية): إعادة الأمر بالمعرّف نفسه تعيد الرمز نفسه، ولا يُخزَّن الرمز. */
export function enrollmentCode(hmacKey, companyId, operationId) {
  let n = keyed(hmacKey, 'device-enroll', `${companyId}:${operationId}`).readBigUInt64BE(0) >> 4n;
  let out = '';
  for (let i = 0; i < 12; i += 1) {
    out = CODE_ALPHABET[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}

export const formatCode = (code) => code.match(/.{4}/g).join('-');

/** ما يكتبه الإنسان: مسافات وشرطات وحالة أحرف مقبولة. */
export function normalizeCode(text) {
  if (typeof text !== 'string' || text.length > 40) return null;
  const s = text.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJ-NP-Z2-9]{12}$/.test(s) ? s : null;
}

export const codeHash = (code) => sha256(Buffer.from(`device-code\0${code}`, 'utf8'));

/** SPKI DER لـ P-256 غير مضغوط (91 بايتاً) أو null. */
export function publicKeyDer(text) {
  if (typeof text !== 'string' || text.length > 200) return null;
  const buf = Buffer.from(text, 'base64');
  if (buf.toString('base64') !== text) return null;
  try {
    const key = crypto.createPublicKey({ key: buf, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    const der = key.export({ format: 'der', type: 'spki' });
    return der.length === 91 && der.equals(buf) ? der : null;
  } catch {
    return null;
  }
}

export const fingerprint = (der) => sha256(der).subarray(0, 8).toString('hex');

/** النص الموقّع: الشركة والجهاز والتحدي معاً، فلا يُنقل توقيع إلى جهاز أو شركة أخرى. */
export const signedMessage = (companyId, deviceId, nonce) => Buffer.from(`qayd-device-v1|${companyId}|${deviceId}|${nonce.toString('base64url')}`, 'utf8');

/** توقيع WebCrypto (IEEE P1363، 64 بايتاً). */
export function verifyDevice(der, message, signature) {
  if (!Buffer.isBuffer(signature) || signature.length !== 64) return false;
  try {
    return crypto.verify('sha256', message, { key: crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }), dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
}
