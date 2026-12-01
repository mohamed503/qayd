// npm run perf:authz — كلفة القرار على 10 آلاف شركة و75 ألف منح، وعضو بـ50 منحاً (R3-03 §9).
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { connect, database, ID, pool, uid } from './harness.mjs';
import { attach } from './authz.mjs';
import { OPEN_CONTRACTS } from './app.mjs';

const { name, su } = await database();
await su.query(OPEN_CONTRACTS);
// plpgsql كما تستدعيه دوال القراءة والأوامر (دالة SQL غلاف تُخطَّط كل مرة فتفسد القياس)
await su.query(`SET ROLE qayd_owner;
  CREATE FUNCTION app.b_can(p text, b uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS 'BEGIN RETURN app_private.can(p, b); END';
  CREATE FUNCTION app.b_scope(p text) RETURNS uuid[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS 'BEGIN RETURN app_private.scope_branches(p); END';
  GRANT EXECUTE ON FUNCTION app.b_can(text, uuid), app.b_scope(text) TO qayd_app; RESET ROLE`);
await su.query('SET session_replication_role = replica'); // بذور قياس فقط
await su.query(`
  INSERT INTO app.companies (id, group_id, name, base_currency, timezone) SELECT md5('c' || i)::uuid, '${uid(1)}', 'c' || i, 'LYD', 'Africa/Tripoli' FROM generate_series(1, 10000) i;
  INSERT INTO app.branches (id, company_id, code, name) SELECT md5('b' || i || '-' || j)::uuid, md5('c' || i)::uuid, 'B' || j, 'x' FROM generate_series(1, 10000) i, generate_series(1, 3) j;
  INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) SELECT md5('w' || i || '-' || j)::uuid, md5('c' || i)::uuid, md5('b' || i || '-' || j)::uuid, 'W' || j, 'x', 'sales' FROM generate_series(1, 10000) i, generate_series(1, 3) j;
  INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) SELECT company_id, home_branch_id, id FROM app.warehouses WHERE code LIKE 'W_' AND company_id NOT IN (SELECT company_id FROM app.branch_warehouses);
  INSERT INTO app.users (id, display_name) SELECT md5('u' || i)::uuid, 'u' FROM generate_series(1, 25000) i;
  INSERT INTO app.sessions (id, user_id, token_hash, pending_mfa, expires_at) SELECT md5('s' || i)::uuid, md5('u' || (i % 25000 + 1))::uuid, sha256(('s' || i)::bytea), false, now() + interval '7 days' FROM generate_series(1, 100000) i;
  INSERT INTO app.company_memberships (id, company_id, user_id) SELECT md5('m' || i)::uuid, md5('c' || (i % 10000 + 1))::uuid, md5('u' || i)::uuid FROM generate_series(1, 25000) i;
  INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, granted_by)
    SELECT md5('g' || i || '-' || j)::uuid, md5('c' || (i % 10000 + 1))::uuid, md5('m' || i)::uuid, ('00000000-0000-7000-9000-00000000000' || (j + 2))::uuid, md5('b' || (i % 10000 + 1) || '-' || j)::uuid, md5('u1')::uuid
    FROM generate_series(1, 25000) i, generate_series(1, 3) j;
  INSERT INTO app.branches (id, company_id, code, name) SELECT md5('x' || i)::uuid, '${ID.company(1)}', 'X' || i, 'x' FROM generate_series(1, 60) i;`);
await su.query('RESET session_replication_role');
const w = await attach({ name, su });
const heavy = await w.user();
for (let i = 1; i <= 50; i += 1) await w.grant(heavy, 'cashier', { branch: (await su.query("SELECT md5('x' || $1)::uuid AS id", [String(i)])).rows[0].id });
await w.exception(heavy, 'pos.sell', 'deny', { branch: (await su.query("SELECT md5('x60')::uuid AS id")).rows[0].id });
const light = await w.user();
await w.grant(light, 'cashier', { branch: ID.branch(1) });
await su.query('VACUUM ANALYZE');
const target = (await su.query("SELECT md5('x25')::uuid AS id")).rows[0].id;

const pct = (a, q) => +[...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))].toFixed(3);
const stat = (a) => ({ p50: pct(a, 0.5), p95: pct(a, 0.95), n: a.length });

// داخل القاعدة: زمن التنفيذ بلا رحلة، في السياق (توقيع واحد لكل استدعاء كما في العمل)
async function inDb(u, sql, n = 1500) {
  const c = await connect(name, 'qayd_app');
  const t = [];
  for (let i = 0; i < n + 100; i += 1) {
    await c.query('BEGIN');
    await c.query('SELECT * FROM app.begin_context($1, $2)', [u.token, ID.company(1)]);
    const { rows } = await c.query(`EXPLAIN (ANALYZE, FORMAT JSON) SELECT ${sql}`);
    if (i >= 100) t.push(rows[0]['QUERY PLAN'][0]['Execution Time']);
    await c.query('ROLLBACK');
  }
  await c.end();
  return stat(t);
}
// جلسة + سياق + قرار: رحلتان فعليتان كما في المسار، ومجموع زمن القاعدة
async function full(u, n = 1500) {
  const p = pool(name, { max: 1 });
  const c = await p.connect();
  const t = [];
  for (let i = 0; i < n + 100; i += 1) {
    const s = performance.now();
    await c.query({ name: 'me', text: 'SELECT user_id FROM app.auth_me($1)', values: [u.token] });
    await c.query('BEGIN READ ONLY');
    await c.query({ name: 'ctx', text: 'SELECT * FROM app.begin_context($1, $2)', values: [u.token, ID.company(1)] });
    await c.query({ name: 'can', text: "SELECT app.b_can('pos.sell', $1)", values: [target] });
    await c.query('COMMIT');
    if (i >= 100) t.push(performance.now() - s);
  }
  c.release();
  return stat(t);
}

const out = { pg: (await su.query('SHOW server_version')).rows[0].server_version, cpus: os.cpus().length, grants: (await su.query('SELECT count(*)::int AS n FROM app.role_grants')).rows[0].n };
out.can = { light: await inDb(light, `app.b_can('pos.sell', '${ID.branch(1)}')`), heavy: await inDb(heavy, `app.b_can('pos.sell', '${target}')`) };
out.scopeBranches50 = await inDb(heavy, "app.b_scope('pos.sell')");
out.owner = await inDb(w.OWNER, "app.b_can('pos.sell', NULL)");
out.sessionContextDecision = await full(heavy);
const myPerm = async (u) => inDb(u, 'app.read_my_permissions()', 200);
out.myPermissions = { light: await myPerm(light), heavy: await myPerm(heavy), owner: await myPerm(w.OWNER) };
out.targets = { canP95le1ms: out.can.heavy.p95 <= 1 && out.can.light.p95 <= 1, scope50P95le2ms: out.scopeBranches50.p95 <= 2, sessionContextDecisionP95le5ms: out.sessionContextDecision.p95 <= 5 };
console.log(JSON.stringify(out, null, 2));
process.exit(Object.values(out.targets).every(Boolean) ? 0 : 1);
