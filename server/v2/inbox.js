// حدث مزود خارجي (R2-03 §8): التوقيع أولاً، ثم الحفظ بحارس التكرار، ثم يُعالَج أمراً بالمعرّف المحفوظ. لا مزود في R3؛ لا مسار HTTP بعد.
import crypto from 'node:crypto';
import { HttpError } from './http/security.js';

/** توقيع HMAC-SHA256 على الجسم الخام ووقته؛ نافذة 5 دقائق ضد إعادة حدث قديم. */
export function verifySignature({ secret, timestamp, raw, signature, now = Date.now() }) {
  if (!/^\d{10}$/.test(String(timestamp)) || Math.abs(now / 1000 - Number(timestamp)) > 300 || !/^[0-9a-f]{64}$/.test(String(signature))) return false;
  const want = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest();
  return crypto.timingSafeEqual(want, Buffer.from(signature, 'hex'));
}

export async function receiveEvent(pool, { provider, account, eventId, secret, timestamp, raw, signature }) {
  if (!verifySignature({ secret, timestamp, raw, signature })) throw new HttpError(403, 'ORIGIN_REFUSED');
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'BAD_JSON');
  }
  const { rows: [r] } = await pool.query('SELECT * FROM app.inbox_receive($1, $2, $3, $4)', [provider, account, eventId, JSON.stringify(payload)]);
  return { inboxId: r.inbox_id, operationId: r.operation, duplicate: r.duplicate };
}
