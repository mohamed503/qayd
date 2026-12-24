// تشفير مفاتيح المساعد الذكي لكل شركة (AES-256-GCM) بمفتاح مشتق من مجمّع mfaKeys (فصل نطاقات).
import crypto from 'node:crypto';

const deriveKey = (masterKey) =>
  crypto.createHmac('sha256', masterKey).update('qayd:ai-api-key:v1').digest();

export function encryptApiKey(keyring, plaintext) {
  const value = String(plaintext || '').trim();
  if (!value) return null;
  const kid = keyring.current;
  const key = deriveKey(keyring.keys.get(kid));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${kid}:${iv.toString('base64url')}:${tag.toString('base64url')}:${ct.toString('base64url')}`;
}

export function decryptApiKey(keyring, envelope) {
  if (!envelope) return null;
  const parts = String(envelope).split(':');
  if (parts.length !== 5 || parts[0] !== 'v1') throw new Error('AI_KEY_CORRUPT');
  const kid = Number(parts[1]);
  const master = keyring.keys.get(kid);
  if (!master) throw new Error('AI_KEY_KID_MISSING');
  const key = deriveKey(master);
  const iv = Buffer.from(parts[2], 'base64url');
  const tag = Buffer.from(parts[3], 'base64url');
  const ct = Buffer.from(parts[4], 'base64url');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('AI_KEY_CORRUPT');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
