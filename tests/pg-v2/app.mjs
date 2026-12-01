// خادم v2 حقيقي داخل الاختبار + عميل بكوكيه.
import crypto from 'node:crypto';
import http from 'node:http';
import { after } from 'node:test';
import { loadConfig } from '../../server/v2/config.js';
import { createHandler } from '../../server/v2/http/router.js';
import { Worker } from '../../server/v2/worker/worker.js';
import { sha256 } from '../../server/v2/auth/tokens.js';
import { totpAt, stepAt } from '../../server/v2/auth/totp.js';
import { database, ID, pool as makePool, ROLE } from './harness.mjs';

export const ORIGIN = 'https://qayd.test';
const b64 = () => crypto.randomBytes(32).toString('base64');
export const env = (extra = {}) => ({ QAYD_ORIGIN: ORIGIN, QAYD_HMAC_KEY: b64(), QAYD_PEPPER_1: b64(), QAYD_MFA_KEY_1: b64(), ...extra });

const servers = [];
after(async () => {
  for (const s of servers) { s.closeAllConnections(); await new Promise((r) => { s.close(r); }); }
});

export async function startApp({ db, environment = env(), config: over = {}, cheap = true, max = 10 } = {}) {
  const d = db || await database();
  const config = { ...loadConfig(environment), ...over };
  if (cheap) config.argon2 = { memory: 256, passes: 1, parallelism: 1 };
  const pool = makePool(d.name, { max, idleTimeoutMillis: 200 });
  const mailer = { sent: [], fail: false, async send(m) { if (this.fail) throw Object.assign(new Error('smtp down'), { code: 'ESMTP' }); this.sent.push(m); } };
  const logs = [];
  const { listener, service } = createHandler({ pool, config, log: (x) => logs.push(x) });
  const worker = new Worker({ pool: makePool(d.name, { user: 'qayd_worker', max: 4, idleTimeoutMillis: 200 }), origin: config.origin, mailer, log: (x) => logs.push(x) });
  const server = http.createServer(listener);
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  servers.push(server);
  const port = server.address().port;
  return {
    ...d, config, environment, pool, mailer, logs, service, worker, port,
    client: (opts) => new Client(port, opts),
    async mails(to) { while (service.background.size) await Promise.all([...service.background]); while (await worker.deliverOnce() > 0); return mailer.sent.filter((m) => !to || m.to === to); },
    async link(to, path) { return new RegExp(`/${path}#([\\w-]{43})`).exec((await this.mails(to)).findLast((m) => m.text.includes(`/${path}#`))?.text)?.[1]; },
    async user(email, password = PW, name = 'سالم') {
      const c = this.client();
      must(await c.post('/auth/register', { email }), 202);
      must(await c.post('/auth/verify-email', { token: await this.link(email, 'verify'), displayName: name, password }), 200);
      c.id = (await c.get('/auth/me')).body.id;
      return c;
    },
    member: (userId, n, status = 'active') => d.su.query(
      `INSERT INTO app.company_memberships (id, company_id, user_id, status, ended_at) VALUES (gen_random_uuid(), $1, $2, $3, CASE WHEN $3 = 'ended' THEN now() END)`,
      [`00000000-0000-7000-8000-${String(n * 1000).padStart(12, '0')}`, userId, status]),
    grant: async (userId, n, role = ROLE.owner, { branch = null, warehouse = null, register = null, activity = null, expires = null } = {}) => (await d.su.query(
      `INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, warehouse_id, register_id, activity_id, granted_by, expires_at)
       SELECT gen_random_uuid(), m.company_id, m.id, $3, $4, $5, $6, $7, $2, $8 FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $2 RETURNING id`,
      [ID.company(n), userId, role, branch, warehouse, register, activity, expires])).rows[0].id,
    revoke: (userId, n) => d.su.query(`UPDATE app.role_grants g SET revoked_at = now() FROM app.company_memberships m
      WHERE g.membership_id = m.id AND m.company_id = $1 AND m.user_id = $2 AND g.revoked_at IS NULL`, [ID.company(n), userId]),
    resetThrottle: () => d.su.query('DELETE FROM app.auth_throttle'),
  };
}
/** حساب بكلمة scrypt قديمة مغلّفة كما ستفعل R3-5. */
export async function legacyUser(app, email, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const stored = `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
  const w = await app.service.hasher.wrapLegacy(stored);
  const { rows: [{ id }] } = await app.su.query("INSERT INTO app.users (id, display_name) VALUES (gen_random_uuid(), 'قديم') RETURNING id");
  await app.su.query("INSERT INTO app.user_identities (id, user_id, provider, subject, verified_at) VALUES (gen_random_uuid(), $1, 'email', $2, now())", [id, email]);
  await app.su.query("INSERT INTO app.password_credentials (user_id, scheme, salt, legacy_salt, memory_kib, passes, parallelism, pepper_kid, verifier) VALUES ($1, 'scrypt_argon2id', $2, $3, $4, $5, $6, $7, $8)",
    [id, w.salt, w.legacySalt, w.memory, w.passes, w.parallelism, w.kid, sha256(w.derived)]);
  return id;
}

export const PW = 'حصان أزرق يمشي ببطء 9';
export const PW2 = 'عبارة أخرى طويلة جدا 77';

export function must(r, status) {
  if (r.status !== status) throw new Error(`expected ${status}, got ${r.status} ${JSON.stringify(r.body)}`);
  return r;
}

export class Client {
  constructor(port, { ip } = {}) {
    Object.assign(this, { port, jar: {}, ip });
  }

  raw(method, path, { body, headers = {}, cookies = this.jar } = {}) {
    return new Promise((resolve, reject) => {
      const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
      const req = http.request({ host: '127.0.0.1', port: this.port, method, path, agent: false, headers: { ...(cookie ? { cookie } : {}), ...(this.ip ? { 'x-forwarded-for': this.ip } : {}), ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const set = (res.headers['set-cookie'] || []).map((x) => /^([^=]+)=([^;]*)/.exec(x)).map((m) => [m[1], m[2]]);
          for (const [k, v] of set) { if (v) this.jar[k] = v; else delete this.jar[k]; }
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try { parsed = JSON.parse(text); } catch { /* ليس JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, text, body: parsed, set: Object.fromEntries(set) });
        });
      });
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  post(path, body = {}, headers = {}) {
    return this.raw('POST', path.startsWith('/api') ? path : `/api/v2${path}`, { body: JSON.stringify(body),
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-qayd-request': '1', ...headers } });
  }

  get(path, headers = {}) { return this.raw('GET', path.startsWith('/api') ? path : `/api/v2${path}`, { headers }); }
  login(email, password = PW) { return this.post('/auth/login', { email, password }); }
  get session() { return this.jar['__Host-qayd'] ? Buffer.from(this.jar['__Host-qayd'], 'base64url') : null; }
}

export function fromBase32(text) {
  const bits = [...text].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)));
}
export const codeFor = (secret, offset = 0) => totpAt(secret, stepAt(Date.now()) + offset);

/** يفعّل MFA على عميل داخل؛ يعيد السر والرموز. last_step يُصفَّر كي لا ينتظر الاختبار 30 ثانية. */
export async function enableMfa(app, c) {
  const e = must(await c.post('/auth/mfa/enroll'), 200).body;
  const secret = fromBase32(e.secret);
  const { recoveryCodes } = must(await c.post('/auth/mfa/confirm', { code: codeFor(secret) }), 200).body;
  await app.su.query('UPDATE app.mfa_totp SET last_step = 0 WHERE user_id = $1', [c.id]);
  return { secret, recoveryCodes };
}

/** عقد R3-4 اختباري (حدث مسجل)؛ والقرار حقيقي. ودوال تنفيذ للأوامر الداخلية: t_<الاسم> لكل cmd_ في السياق. */
export const OPEN_CONTRACTS = `
  CREATE SCHEMA test_fixture;
  CREATE TABLE test_fixture.events (action text, entity uuid);
  GRANT USAGE ON SCHEMA test_fixture TO qayd_owner, qayd_auth;
  GRANT INSERT ON test_fixture.events TO qayd_owner, qayd_auth;
  SET ROLE qayd_owner;
  CREATE OR REPLACE FUNCTION app_private.record_company_event(p_company uuid, p_user uuid, p_action text, p_entity uuid) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS 'INSERT INTO test_fixture.events VALUES (p_action, p_entity)';
  RESET ROLE;
  DO $open$
  DECLARE f record;
  BEGIN
    FOR f IN SELECT p.oid, p.proname, pg_get_userbyid(p.proowner) AS o, pg_get_function_identity_arguments(p.oid) AS args, pg_get_function_result(p.oid) AS res,
        (SELECT string_agg('$' || i, ',') FROM generate_series(1, p.pronargs) i) AS pass
      FROM pg_proc p WHERE p.pronamespace = 'app_private'::regnamespace AND (p.proname LIKE 'cmd\\_%'
        OR p.proname IN ('can', 'can_for_update', 'require', 'scope_branches', 'scope_warehouses', 'scope_registers', 'scope_is_all', 'effective_limit', 'why', 'sod_check_document')) LOOP
      EXECUTE format('SET LOCAL ROLE %I', f.o);
      EXECUTE format('CREATE FUNCTION app.t_%s(%s) RETURNS %s LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS %L',
        regexp_replace(f.proname, '^cmd_', ''), f.args, f.res, format('SELECT app_private.%s(%s)', f.proname, f.pass));
      EXECUTE format('GRANT EXECUTE ON FUNCTION app.t_%s(%s) TO qayd_app', regexp_replace(f.proname, '^cmd_', ''), f.args);
      RESET ROLE;
    END LOOP;
  END $open$`;
