// خدمة الدخول: لا ترى بصمة مرور ولا رمز جلسة مخزناً (R3-02 §6–9).
import crypto from 'node:crypto';
import { PasswordHasher, passwordProblem } from './passwords.js';
import { base32, matchTotp, newRecoveryCodes, openSecret, recoveryBytes, sealSecret } from './totp.js';
import { encodeToken, keyed, newToken, sha256 } from './tokens.js';

export class AuthError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}
const denied = () => new AuthError(401, 'AUTH_FAILED');
const wait = (s) => new AuthError(429, 'TOO_MANY', { retryAfter: s });

export class AuthService {
  constructor({ pool, config, mailer, onError = () => {} }) {
    Object.assign(this, { pool, config, mailer, onError });
    this.hasher = new PasswordHasher(config);
    this.background = new Set();
  }

  async #one(sql, params) {
    return (await this.pool.query(sql, params)).rows[0];
  }

  accountKey(email) { return keyed(this.config.hmacKey, 'account', email); }
  ipKey(ip) { return keyed(this.config.hmacKey, 'ip', ip); }

  /** بعد الرد لا قبله: زمن الإرسال لا يكشف وجود الحساب. */
  #mail(to, kind, link = null) {
    const texts = {
      verify: ['تأكيد بريدك في قيد', `أكمل إنشاء حسابك (صالح 24 ساعة):\n${link}`],
      exists: ['لديك حساب في قيد', 'طُلب إنشاء حساب بهذا البريد، وهو مسجل فعلاً. استعمل الدخول أو استعادة كلمة المرور.'],
      reset: ['استعادة كلمة المرور', `ضع كلمة جديدة (صالح 15 دقيقة، مرة واحدة):\n${link}`],
      changed: ['تغيّرت كلمة المرور', 'إن لم تكن أنت فاستعد كلمة المرور فوراً.'],
      attack: ['محاولات دخول كثيرة', 'رُصدت محاولات دخول كثيرة على حسابك. لم يُقفل الحساب. فعّل رمز الهاتف إن لم تفعل.'],
      mfaOn: ['فُعّل رمز الهاتف', 'إن لم تكن أنت فاستعد كلمة المرور فوراً.'],
      mfaOff: ['أُوقف رمز الهاتف', 'إن لم تكن أنت فاستعد كلمة المرور فوراً.'],
      mfaReset: ['طلب إزالة رمز الهاتف', link],
      mfaResetOn: ['ستُزال حماية رمز الهاتف بعد 48 ساعة', 'إن لم تكن أنت فاستعمل رابط الإلغاء في الرسالة السابقة وغيّر كلمة المرور.'],
    };
    const [subject, text] = texts[kind];
    this.#later(() => this.mailer.send({ to, subject, text }));
  }

  #later(work) {
    const job = new Promise((resolve) => { setImmediate(resolve); })
      .then(work)
      .catch((err) => this.onError(err))
      .finally(() => this.background.delete(job));
    this.background.add(job);
  }

  #link(path, token) { return `${this.config.origin}/${path}#${encodeToken(token)}`; }

  async #challenge(email) {
    const d = this.hasher.defaults;
    const r = await this.#one('SELECT * FROM app.auth_challenge($1, $2, $3, $4, $5, $6, $7)',
      [email, this.hasher.fakeSalt(email), this.hasher.fakeLegacySalt(email), d.memory, d.passes, d.parallelism, d.kid]);
    return { scheme: r.scheme, salt: r.salt, legacySalt: r.legacy_salt, memory: r.p_memory, passes: r.p_passes, parallelism: r.p_parallelism, kid: r.p_kid };
  }

  /** ترقية متزامنة تبدّل الملح بين السؤال والجواب: يُعاد مرة واحدة إن تغيّر فعلاً، وإلا رُفضت كلمة صحيحة. */
  async #prove(email, password, check) {
    let challenge = await this.#challenge(email);
    let derived = await this.hasher.derive(password, challenge);
    let r = await check(derived);
    if (!r.ok) {
      const again = await this.#challenge(email);
      if (!again.salt.equals(challenge.salt)) {
        challenge = again;
        derived = await this.hasher.derive(password, challenge);
        r = await check(derived);
      }
    }
    return { r, derived, challenge };
  }

  async login({ email, password, ip, device, label }) {
    const accountKey = this.accountKey(email);
    const ipKey = this.ipKey(ip);
    const reserve = await this.#one('SELECT * FROM app.auth_reserve($1, $2, $3, $4)', [email, accountKey, ipKey, device]);
    if (reserve.alert) this.#mail(email, 'attack');
    if (reserve.wait_s > 0) throw wait(reserve.wait_s);
    const session = newToken();
    const newDevice = newToken();
    const { r, derived, challenge } = await this.#prove(email, password, (x) => this.#one('SELECT * FROM app.auth_complete($1, $2, $3, $4, $5, $6, $7, $8)',
      [email, x, accountKey, ipKey, device, sha256(session), sha256(newDevice), label]));
    if (!r.ok) {
      this.#later(() => this.#one('SELECT app.auth_note_failure($1)', [email]));
      throw denied();
    }
    if (this.hasher.needsRehash(challenge)) {
      const n = await this.hasher.create(password);
      await this.#one('SELECT app.auth_rehash($1, $2, $3, $4, $5, $6, $7, $8)',
        [email, derived, n.salt, n.memory, n.passes, n.parallelism, n.kid, n.derived]);
    }
    return { session, mfaRequired: r.mfa_required, device: r.mfa_required ? null : newDevice };
  }

  async #requestEmail(purpose, email, ip, path) {
    const { w } = await this.#one('SELECT app.auth_mail_gate($1) AS w', [this.ipKey(ip)]);
    if (w > 0) throw wait(w);
    this.#later(async () => {
      const token = newToken();
      const { send } = await this.#one('SELECT app.auth_request_email($1, $2, $3, $4) AS send',
        [purpose, email, sha256(token), keyed(this.config.hmacKey, `mail-${purpose}`, email)]);
      if (send !== 'none') this.#mail(email, send, this.#link(path, token));
    });
  }

  register({ email, ip }) { return this.#requestEmail('verify', email, ip, 'verify'); }
  forgot({ email, ip }) { return this.#requestEmail('reset', email, ip, 'reset'); }

  async #newPassword(password, who) {
    const problem = passwordProblem(password, who);
    if (problem) throw new AuthError(422, problem);
    return this.hasher.create(password);
  }

  async #signup(kind, { token, name, password, label }) {
    const peek = kind === 'invited' ? ['SELECT app.peek_invitation($1) AS email', [token]] : ['SELECT app.auth_peek_email($1, $2) AS email', ['verify', token]];
    const { email } = await this.#one(...peek);
    if (!email) throw new AuthError(400, 'LINK_INVALID');
    const n = await this.#newPassword(password, { email, name });
    const session = newToken();
    const device = newToken();
    const fn = kind === 'invited' ? 'app.auth_signup_invited' : 'app.auth_signup';
    try {
      const r = await this.#one(`SELECT ${fn}($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) AS id`,
        [token, name, n.salt, n.memory, n.passes, n.parallelism, n.kid, n.derived, sha256(session), sha256(device), label]);
      if (!r.id) throw new AuthError(400, 'LINK_INVALID');
      return { session, device };
    } catch (err) {
      if (['23505', '28000'].includes(err.code)) throw new AuthError(400, 'LINK_INVALID');
      throw err;
    }
  }

  verifyEmail(input) { return this.#signup('email', input); }
  registerInvited(input) { return this.#signup('invited', input); }

  async reset({ token, password }) {
    const { email } = await this.#one('SELECT app.auth_peek_email($1, $2) AS email', ['reset', token]);
    if (!email) throw new AuthError(400, 'LINK_INVALID');
    const n = await this.#newPassword(password, { email });
    const r = await this.#one('SELECT app.auth_reset($1, $2, $3, $4, $5, $6, $7, $8) AS email',
      [token, n.salt, n.memory, n.passes, n.parallelism, n.kid, n.derived, this.accountKey(email)]);
    if (!r.email) throw new AuthError(400, 'LINK_INVALID');
    this.#mail(r.email, 'changed');
  }

  async me(session) {
    const r = session && await this.#one('SELECT * FROM app.auth_me($1)', [session]);
    return r?.user_id ? r : null;
  }

  touch(session) { return this.#one('SELECT app.auth_touch($1)', [session]); }

  /** خطوة TOTP صحيحة أو null؛ المحاولة محجوزة قبل الحساب. */
  async #totp(session, code) {
    const w = (await this.#one('SELECT app.mfa_attempt($1) AS w', [session])).w;
    if (w === null) throw denied();
    if (w > 0) throw wait(w);
    const m = await this.#one('SELECT * FROM app.mfa_secret($1)', [session]);
    if (!m.user_id) return { step: null, m };
    return { step: matchTotp(openSecret(this.config.mfaKeys, m.user_id, m.key_kid, m.secret_enc), code), m };
  }

  async loginMfa({ session, code, recoveryCode }) {
    const next = newToken();
    const device = newToken();
    let ok = false;
    let m = null;
    if (recoveryCode) {
      const w = (await this.#one('SELECT app.mfa_attempt($1) AS w', [session])).w;
      if (w === null) throw denied();
      if (w > 0) throw wait(w);
      ok = (await this.#one('SELECT app.mfa_login_recovery($1, $2, $3, $4) AS ok', [session, recoveryBytes(recoveryCode), sha256(next), sha256(device)])).ok;
    } else {
      const t = await this.#totp(session, code);
      m = t.m;
      ok = t.step !== null && (await this.#one('SELECT app.mfa_login($1, $2, $3, $4) AS ok', [session, t.step, sha256(next), sha256(device)])).ok;
    }
    if (!ok) throw denied();
    if (m && m.key_kid !== this.config.mfaKeys.current) {
      const sealed = sealSecret(this.config.mfaKeys, m.user_id, openSecret(this.config.mfaKeys, m.user_id, m.key_kid, m.secret_enc));
      await this.#one('SELECT app.mfa_reencrypt($1, $2, $3, $4)', [next, m.secret_enc, sealed.enc, sealed.kid]);
    }
    return { session: next, device };
  }

  async reauth({ session, me, password, code }) {
    const { w } = await this.#one('SELECT app.auth_reauth_reserve($1) AS w', [session]);
    if (w === null) throw denied();
    if (w > 0) throw wait(w);
    let step = null;
    if (me.mfa) ({ step } = await this.#totp(session, code));
    const next = newToken();
    const { r } = await this.#prove(me.email, password, (x) => this.#one('SELECT app.auth_reauth($1, $2, $3, $4) AS ok', [session, x, step, sha256(next)]));
    if (!r.ok) throw denied();
    return { session: next };
  }

  #requireFresh(me) { if (!me.fresh) throw new AuthError(403, 'REAUTH_REQUIRED'); }

  async changePassword({ session, me, password }) {
    this.#requireFresh(me);
    const n = await this.#newPassword(password, { email: me.email, name: me.display_name });
    const next = newToken();
    const { ok } = await this.#one('SELECT app.auth_set_password($1, $2, $3, $4, $5, $6, $7, $8) AS ok',
      [session, n.salt, n.memory, n.passes, n.parallelism, n.kid, n.derived, sha256(next)]);
    if (!ok) throw denied();
    this.#mail(me.email, 'changed');
    return { session: next };
  }

  async mfaEnroll({ session, me }) {
    this.#requireFresh(me);
    const secret = crypto.randomBytes(20);
    const sealed = sealSecret(this.config.mfaKeys, me.user_id, secret);
    const { ok } = await this.#one('SELECT app.mfa_begin($1, $2, $3) AS ok', [session, sealed.enc, sealed.kid]);
    if (!ok) throw new AuthError(409, 'MFA_ALREADY_ON');
    const text = base32(secret);
    return { secret: text, uri: `otpauth://totp/${encodeURIComponent(`Qayd:${me.email}`)}?secret=${text}&issuer=Qayd` };
  }

  #codes() {
    const codes = newRecoveryCodes();
    return { codes, hashes: codes.map((c) => sha256(recoveryBytes(c))) };
  }

  async mfaConfirm({ session, me, code }) {
    this.#requireFresh(me);
    const { step, m } = await this.#totp(session, code);
    if (step === null || m.confirmed) throw new AuthError(422, 'CODE_INVALID');
    const { codes, hashes } = this.#codes();
    const next = newToken();
    const { ok } = await this.#one('SELECT app.mfa_confirm($1, $2, $3, $4) AS ok', [session, step, hashes, sha256(next)]);
    if (!ok) throw denied();
    this.#mail(me.email, 'mfaOn');
    return { session: next, codes };
  }

  async mfaCodes({ session, me }) {
    this.#requireFresh(me);
    const { codes, hashes } = this.#codes();
    const { ok } = await this.#one('SELECT app.mfa_new_codes($1, $2) AS ok', [session, hashes]);
    if (!ok) throw new AuthError(409, 'MFA_OFF');
    return { codes };
  }

  async mfaDisable({ session, me }) {
    this.#requireFresh(me);
    const { ok } = await this.#one('SELECT app.mfa_disable($1) AS ok', [session]);
    if (!ok) throw new AuthError(409, 'MFA_OFF');
    this.#mail(me.email, 'mfaOff');
  }

  async mfaResetRequest({ session }) {
    const [confirm, cancel] = [newToken(), newToken()];
    const { email } = await this.#one('SELECT app.mfa_reset_request($1, $2, $3) AS email', [session, sha256(confirm), sha256(cancel)]);
    if (email) this.#mail(email, 'mfaReset', `للتأكيد (تُزال الحماية بعد 48 ساعة):\n${this.#link('mfa-reset', confirm)}\nإن لم تكن أنت، ألغِ الآن:\n${this.#link('mfa-cancel', cancel)}`);
  }

  async mfaResetConfirm({ token }) {
    const { email } = await this.#one('SELECT app.mfa_reset_confirm($1) AS email', [token]);
    if (!email) throw new AuthError(400, 'LINK_INVALID');
    this.#mail(email, 'mfaResetOn');
  }

  async mfaResetCancel({ token }) {
    const { ok } = await this.#one('SELECT app.mfa_reset_cancel($1) AS ok', [token]);
    if (!ok) throw new AuthError(400, 'LINK_INVALID');
  }

  logout(session, all) { return this.#one('SELECT app.auth_logout($1, $2)', [session, all]); }

  async sessions(session) {
    return (await this.pool.query('SELECT * FROM app.auth_sessions($1)', [session])).rows;
  }

  async revokeSession(session, id) {
    const { ok } = await this.#one('SELECT app.auth_revoke_session($1, $2) AS ok', [session, id]);
    if (!ok) throw new AuthError(404, 'NOT_FOUND');
  }

  async companies(session, after) {
    return (await this.pool.query('SELECT * FROM app.my_companies($1, $2)', [session, after ?? null])).rows;
  }

  async acceptInvitation(session, token) {
    const { id } = await this.#one('SELECT app.accept_invitation($1, $2) AS id', [session, token]);
    if (!id) throw new AuthError(400, 'LINK_INVALID');
    return id;
  }
}
