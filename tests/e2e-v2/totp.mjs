// TOTP (RFC 6238: SHA-1، 6 أرقام، 30 ثانية) من سر base32 — لاختبار MFA كما يفعل تطبيق المصادقة.
import crypto from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(secret) {
  let bits = '';
  for (const ch of secret.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export const totpStep = (at = Date.now()) => Math.floor(at / 30000);

export function totp(secret, step = totpStep()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', base32(secret)).update(counter).digest();
  const o = mac[19] & 15;
  const n = ((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3];
  return String(n % 1e6).padStart(6, '0');
}

/** رمز لخطوة لم تُستعمل بعد (الخادم يرفض إعادة رمز خطوة مستعملة): ينتظر حتى تتجاوز usedStep. */
export async function freshTotp(secret, usedStep) {
  while (totpStep() <= usedStep) await new Promise((r) => setTimeout(r, 500));
  return { code: totp(secret), step: totpStep() };
}
