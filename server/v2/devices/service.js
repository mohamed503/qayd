// أبواب الجهاز بلا جلسة مستخدم (R3-05 §4): تسجيل بالرمز، دخول بتوقيع المفتاح، ودخول الكاشير بالـPIN.
// القاعدة تقرر وتعدّ؛ هنا التحقق من التوقيع واشتقاق Argon2 فقط.
import crypto from 'node:crypto';
import { AuthError } from '../auth/service.js';
import { keyed, newToken, sha256 } from '../auth/tokens.js';
import { codeHash, fingerprint, normalizeCode, publicKeyDer, signedMessage, verifyDevice } from './keys.js';

const fail = (status, code, extra) => new AuthError(status, code, extra);

export class DeviceService {
  constructor({ pool, config, hasher }) {
    Object.assign(this, { pool, config, hasher });
  }

  async #one(sql, params) {
    return (await this.pool.query(sql, params)).rows[0];
  }

  async enroll({ code, publicKey, ip }) {
    const der = publicKeyDer(publicKey);
    if (!der) throw fail(422, 'DEVICE_KEY_INVALID');
    const norm = normalizeCode(code);
    // رمز بشكل خاطئ يُعدّ على العنوان كالخاطئ بشكل صحيح.
    const hash = norm ? codeHash(norm) : sha256(Buffer.from(String(code)));
    const r = await this.#one('SELECT * FROM app.device_enroll($1, $2, $3)', [hash, der, keyed(this.config.hmacKey, 'ip', ip)]);
    if (r.wait_s > 0) throw fail(429, 'TOO_MANY', { retryAfter: r.wait_s });
    if (r.duplicate) throw fail(409, 'CONFLICT');
    if (!r.device_id) throw fail(422, 'CODE_INVALID');
    return { deviceId: r.device_id, companyId: r.company_id, fingerprint: fingerprint(der) };
  }

  async challenge({ companyId, deviceId }) {
    const nonce = crypto.randomBytes(32);
    const { ok } = await this.#one('SELECT app.device_challenge($1, $2, $3) AS ok', [companyId, deviceId, nonce]);
    if (!ok) throw fail(403, 'DEVICE_NOT_ACTIVE');
    return { nonce: nonce.toString('base64url') };
  }

  async openSession({ companyId, deviceId, nonce, signature }) {
    const { key } = await this.#one('SELECT app.device_key($1, $2, $3) AS key', [companyId, deviceId, nonce]);
    if (!key || !verifyDevice(key, signedMessage(companyId, deviceId, nonce), signature)) throw fail(401, 'AUTH_FAILED');
    const token = newToken();
    const { id } = await this.#one('SELECT app.device_open_session($1, $2, $3, $4) AS id', [companyId, deviceId, nonce, sha256(token)]);
    if (!id) throw fail(401, 'AUTH_FAILED');
    return { token };
  }

  async me(token, operator) {
    const r = await this.#one('SELECT * FROM app.device_me($1, $2)', [token, operator]);
    return r?.device_id ? r : null;
  }

  async operators(token) {
    return (await this.pool.query('SELECT membership_id AS "membershipId", display_name AS "displayName", locked FROM app.device_operators($1)', [token])).rows;
  }

  async pinLogin({ token, membershipId, pin }) {
    const c = await this.#one('SELECT * FROM app.pin_challenge($1, $2)', [token, membershipId]);
    if (c.state === 'wait') throw fail(429, 'TOO_MANY', { retryAfter: c.wait_s });
    if (c.state === 'device') throw fail(403, 'DEVICE_NOT_READY');
    if (c.state === 'locked') throw fail(403, 'PIN_LOCKED');
    if (c.state !== 'ok') throw fail(401, 'AUTH_FAILED');
    const derived = await this.hasher.derive(pin, { scheme: 'argon2id', salt: c.salt, memory: c.p_memory, passes: c.p_passes, parallelism: c.p_parallelism, kid: c.p_kid });
    const operator = newToken();
    const r = await this.#one('SELECT * FROM app.pin_complete($1, $2, $3, $4)', [token, membershipId, derived, sha256(operator)]);
    if (!r.ok) throw r.locked ? fail(403, 'PIN_LOCKED') : fail(401, 'AUTH_FAILED');
    return { operator };
  }

  /**
   * R6-5: موافقة المشرف بإدخال رمزه على جهاز الكاشير. الاشتقاق كدخول الـPIN، ثم الإصدار في سياق المشرف داخل القاعدة.
   * الرمز (6 أرقام) عشوائي، ولا يُخزَّن إلا بصمته مربوطة بالطلب؛ يعود للجهاز ليرفقه بالأمر المحمي خلال 120 ثانية.
   */
  async pinApprove({ pos, operator, request, membershipId, pin, hash }) {
    const c = await this.#one('SELECT * FROM app.pin_challenge($1, $2)', [pos, membershipId]);
    if (c.state === 'wait') throw fail(429, 'TOO_MANY', { retryAfter: c.wait_s });
    if (c.state === 'device') throw fail(403, 'DEVICE_NOT_READY');
    if (c.state === 'locked') throw fail(403, 'PIN_LOCKED');
    if (c.state !== 'ok') throw fail(401, 'AUTH_FAILED');
    const derived = await this.hasher.derive(pin, { scheme: 'argon2id', salt: c.salt, memory: c.p_memory, passes: c.p_passes, parallelism: c.p_parallelism, kid: c.p_kid });
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const r = await this.#one('SELECT * FROM app.pos_pin_approve($1, $2, $3, $4, $5, $6)', [pos, operator, membershipId, derived, request, Buffer.from(hash(request, code), 'hex')]);
    if (r.ok) return { request, code };
    if (r.reason === 'PIN') throw r.locked ? fail(403, 'PIN_LOCKED') : fail(401, 'AUTH_FAILED');
    if (r.reason === 'DEVICE' || r.reason === 'NO_CHALLENGE') throw fail(403, 'DEVICE_NOT_READY');
    if (r.reason === 'NOT_FOUND') throw fail(404, 'NOT_FOUND');
    if (r.reason === 'FORBIDDEN') throw fail(403, 'FORBIDDEN');
    throw fail(409, 'STATE_CONFLICT', { details: { reason: r.reason } });
  }

  async pinLogout(token, operator) {
    await this.#one('SELECT app.pin_logout($1, $2)', [token, operator]);
  }

  async logout(token) {
    await this.#one('SELECT app.device_logout($1)', [token]);
  }
}
