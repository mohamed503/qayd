// عالم اختبار الصلاحيات: قاعدة ببذورها، أعضاء بجلسات بلا HTTP، وأوامر عبر دوال t_ (OPEN_CONTRACTS).
import crypto from 'node:crypto';
import { connect, database, fails, uid, ID, ROLE } from './harness.mjs';
import { OPEN_CONTRACTS } from './app.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest();
let seq = 0;

export async function world(options = {}) {
  const db = await database(options);
  await db.su.query(OPEN_CONTRACTS);
  return attach(db);
}

export async function attach({ name, su }) {
  const app = await connect(name, 'qayd_app');
  await su.query('UPDATE app.sessions SET reauth_at = now() WHERE id = $1', [uid(950001)]);
  const w = { name, su, app, OWNER: { user: ID.user(1), membership: uid(1051), token: sha('seed-token:u1'), session: uid(950001) } };
  /** مستخدم بجلسة كاملة؛ companies: {رقم الشركة: حالة العضوية} */
  w.user = async (companies = { 1: 'active' }, { mfa = false, fresh = true } = {}) => {
    seq += 1;
    const u = { user: uid(2000000 + seq), session: uid(3000000 + seq), token: crypto.randomBytes(32), m: {} };
    await su.query("INSERT INTO app.users (id, display_name) VALUES ($1, 'عضو')", [u.user]);
    await su.query("INSERT INTO app.user_identities (id, user_id, provider, subject, verified_at) VALUES (gen_random_uuid(), $1, 'email', $2, now())", [u.user, `w${seq}@x.test`]);
    u.email = `w${seq}@x.test`;
    await su.query("INSERT INTO app.sessions (id, user_id, token_hash, pending_mfa, expires_at, reauth_at, mfa_at) VALUES ($1, $2, $3, false, now() + interval '7 days', CASE WHEN $4 THEN now() END, CASE WHEN $5 THEN now() END)",
      [u.session, u.user, sha(u.token), fresh, mfa]);
    for (const [n, st] of Object.entries(companies)) {
      u.m[n] = uid(4000000 + seq * 10 + Number(n));
      await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status, ended_at) VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'ended' THEN now() END)", [u.m[n], ID.company(Number(n)), u.user, st]);
    }
    u.membership = u.m[1];
    return u;
  };
  w.grant = async (u, role, { branch = null, warehouse = null, register = null, activity = null, expires = null, n = 1 } = {}) => {
    const id = crypto.randomUUID();
    await su.query('INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, warehouse_id, register_id, activity_id, granted_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [id, ID.company(n), u.m ? u.m[n] : u.membership, ROLE[role] ?? role, branch, warehouse, register, activity, ID.user(1), expires]);
    return id;
  };
  w.exception = async (u, permission, effect, { branch = null, warehouse = null, register = null, activity = null, expires = null, n = 1 } = {}) => {
    const id = crypto.randomUUID();
    await su.query(`INSERT INTO app.permission_exceptions (id, company_id, membership_id, permission_key, effect, reason, branch_id, warehouse_id, register_id, activity_id, granted_by, expires_at)
      VALUES ($1,$2,$3,$4,$5,'سبب اختبار',$6,$7,$8,$9,$10, coalesce($11, CASE WHEN $5 = 'allow' THEN now() + interval '1 day' END))`,
    [id, ID.company(n), u.m ? u.m[n] : u.membership, permission, effect, branch, warehouse, register, activity, ID.user(1), expires]);
    return id;
  };
  w.role = async (permissions, { n = 1, limits = {}, key } = {}) => {
    const id = crypto.randomUUID();
    await su.query('INSERT INTO app.roles (id, company_id, key, name) VALUES ($1, $2, $3, $3)', [id, ID.company(n), key ?? `r${id.replaceAll('-', '').slice(0, 12)}`]);
    await su.query('INSERT INTO app.role_permissions (role_id, permission_key) SELECT $1, unnest($2::text[])', [id, permissions]);
    for (const [k, v] of Object.entries(limits)) await su.query('INSERT INTO app.role_limits (role_id, limit_key, value, currency) VALUES ($1, $2, $3, $4)', [id, k, Array.isArray(v) ? v[0] : v, Array.isArray(v) ? v[1] : null]);
    return id;
  };
  w.tx = async (u, n, fn, { client = app, commit = true } = {}) => {
    await client.query('BEGIN');
    try {
      if (n) await client.query('SELECT * FROM app.begin_context($1, $2)', [u.token, ID.company(n)]);
      const out = await fn(client);
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    }
  };
  /** أمر داخلي في سياق الشركة */
  w.cmd = (u, name, args, { n = 1, client } = {}) => w.tx(u, n, async (c) =>
    (await c.query(`SELECT app.t_${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) AS r`, args)).rows[0].r, { client });
  const target = ({ branch = null, warehouse = null, register = null, activities = null } = {}) => [branch, warehouse, register, activities];
  w.can = (u, permission, t = {}, n = 1) => w.tx(u, n, async (c) => (await c.query('SELECT app.t_can($1,$2,$3,$4,$5) AS r', [permission, ...target(t)])).rows[0].r);
  w.decide = async (u, permission, t = {}, n = 1) => (await su.query('SELECT app_private.decide($1,$2,$3,$4,$5,$6,$7,$8,true) AS r', [ID.company(n), u.user, u.session, permission, ...target(t)])).rows[0].r;
  w.limit = (u, key, t = {}, n = 1) => w.tx(u, n, async (c) => Number((await c.query('SELECT app.t_effective_limit($1,$2,$3,$4,$5) AS r', [key, ...target(t)])).rows[0].r));
  w.grantCmd = (u, membership, role, { branch = null, warehouse = null, register = null, activity = null, expires = null, reason = null, n = 1, id = crypto.randomUUID(), client } = {}) =>
    w.cmd(u, 'grant_role', [id, membership, ROLE[role] ?? role, branch, warehouse, register, activity, expires, reason], { n, client });
  w.exceptionCmd = (u, membership, permission, effect, { reason = 'سبب كاف', branch = null, warehouse = null, register = null, activity = null, expires = new Date(Date.now() + 86400e3), n = 1 } = {}) =>
    w.cmd(u, 'set_exception', [crypto.randomUUID(), membership, permission, effect, reason, branch, warehouse, register, activity, effect === 'allow' ? expires : null], { n });
  w.violates = async (promise, text) => {
    const e = await fails(promise, 'QDVIO');
    if (!new RegExp(text).test(e.detail)) throw new Error(`expected ${text}, got ${e.detail}`);
    return e;
  };
  w.version = async (table, id) => (await su.query(`SELECT version FROM app.${table} WHERE id = $1`, [id])).rows[0].version;
  return w;
}

export const roleVersion = async (w, id) => w.version('roles', id);
export const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** مولّد عشوائي ثابت كي يُعاد الفشل. */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, pick: (arr) => arr[Math.floor(next() * arr.length)], bool: (p = 0.5) => next() < p };
}
