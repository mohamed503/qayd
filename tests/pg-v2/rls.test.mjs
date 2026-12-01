import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, count, database, fails, inContext, token, uid, ID, TABLES } from './harness.mjs';

const PLATFORM = ['auth_throttle', 'email_tokens', 'login_devices', 'mfa_recovery_codes', 'mfa_reset_requests', 'mfa_totp', 'password_credentials', 'security_events', 'sessions', 'user_identities', 'users'];
const EXPECTED = {
  company_groups: [],
  ...Object.fromEntries(TABLES.map((t) => [t, ['tenant']])),
  ...Object.fromEntries(PLATFORM.map((t) => [t, ['auth_only']])),
  companies: ['auth_read', 'context_bootstrap', 'tenant'],
  company_memberships: ['auth_access', 'context_bootstrap', 'tenant'], // بلا منح لـ qayd_app
  invitations: ['auth_access', 'tenant'],
  sessions: ['auth_only', 'context_bootstrap'],
  users: ['auth_only', 'context_bootstrap'],
};
const ROLES = { tenant: '{qayd_app,qayd_owner}', auth_only: '{qayd_auth}', auth_access: '{qayd_auth}', auth_read: '{qayd_auth}', context_bootstrap: '{qayd_context}' };
async function violations(su) {
  const tables = (await su.query(`SELECT c.relname AS t, c.relkind AS k, c.relrowsecurity AS e, c.relforcerowsecurity AS f FROM pg_class c
    WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('r', 'p', 'm', 'v', 'f') ORDER BY 1`)).rows;
  const policies = (await su.query("SELECT tablename AS t, policyname AS n, roles::text AS r, cmd, qual, with_check AS w FROM pg_policies WHERE schemaname = 'app' ORDER BY 1, 2")).rows;
  const good = (p) => p.r === ROLES[p.n] && (p.n === 'tenant'
    ? p.cmd === 'ALL' && p.qual === p.w && p.qual === `(${p.t === 'companies' ? 'id' : 'company_id'} = ( SELECT app.company_id() AS company_id))`
    : p.cmd === (['auth_read', 'context_bootstrap'].includes(p.n) ? 'SELECT' : 'ALL'));
  return tables.filter((x) => {
    const mine = policies.filter((p) => p.t === x.t);
    return !(x.k === 'r' && x.e && x.f && EXPECTED[x.t] && mine.map((p) => p.n).join() === EXPECTED[x.t].join() && mine.every(good));
  }).map((x) => x.t);
}

test('T4 كل جدول ENABLE+FORCE بسياسة معتمدة، والفاحص يكشف المخالف', async () => {
  const { su } = await database({ seeded: false });
  assert.deepEqual(await violations(su), []);
  await su.query(`CREATE TABLE app.z1 (company_id uuid);
    CREATE TABLE app.z2 (company_id uuid); ALTER TABLE app.z2 ENABLE ROW LEVEL SECURITY; ALTER TABLE app.z2 FORCE ROW LEVEL SECURITY;
    CREATE POLICY tenant ON app.z2 FOR ALL TO qayd_app, qayd_owner USING (true) WITH CHECK (true);
    CREATE VIEW app.z3 AS SELECT 1 AS x;
    CREATE POLICY extra ON app.branches FOR SELECT TO qayd_app USING (true);
    ALTER TABLE app.warehouses NO FORCE ROW LEVEL SECURITY;`);
  assert.deepEqual(await violations(su), ['branches', 'warehouses', 'z1', 'z2', 'z3']);
  const cols = await su.query("SELECT table_name AS t, string_agg(column_name, ',' ORDER BY column_name) AS c FROM information_schema.column_privileges WHERE grantee = 'qayd_context' AND table_schema = 'app' GROUP BY 1 ORDER BY 1");
  assert.deepEqual(cols.rows, [{ t: 'companies', c: 'id,status' }, { t: 'company_memberships', c: 'company_id,status,user_id' },
    { t: 'sessions', c: 'expires_at,id,last_seen_at,pending_mfa,revoked_at,token_hash,user_id' }, { t: 'users', c: 'id,status' }]);
});

test('T5 بلا سياق ⇒ صفر في كل جدول من الكتالوج، للتطبيق ولدالة المالك', async () => {
  const { name, su } = await database();
  const tables = (await su.query("SELECT relname FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind IN ('r', 'p') ORDER BY 1")).rows.map((r) => r.relname);
  assert.deepEqual(tables, Object.keys(EXPECTED).sort());
  const app = await connect(name, 'qayd_app');
  for (const t of tables) {
    assert.ok(await count(su, t) > 0 || PLATFORM.includes(t) || t === 'invitations', `${t} has rows`);
    if (!TABLES.includes(t)) await fails(app.query(`SELECT 1 FROM app.${t}`), '42501');
    else assert.equal(await count(app, t), 0, t);
    await su.query(`SET ROLE qayd_owner;
      CREATE FUNCTION app.probe_${t}() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS 'SELECT count(*)::int FROM app.${t}';
      GRANT EXECUTE ON FUNCTION app.probe_${t}() TO qayd_app; RESET ROLE`);
    assert.equal((await app.query(`SELECT app.probe_${t}() AS n`)).rows[0].n, 0, `owner ${t}`);
  }
});

test('T6 كل سياق يرى شركته وحدها في كل جدول', async () => {
  const { name, su } = await database();
  const app = await connect(name, 'qayd_app');
  for (const n of [1, 2]) {
    await inContext(app, token('u1'), ID.company(n), async () => {
      for (const t of TABLES) {
        const key = t === 'companies' ? 'id' : 'company_id';
        const expected = (await su.query(`SELECT count(*)::int AS n FROM app.${t} WHERE ${key} = $1`, [ID.company(n)])).rows[0].n;
        const seen = (await app.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE ${key} = $1)::int AS own FROM app.${t}`, [ID.company(n)])).rows[0];
        assert.ok(expected > 0);
        assert.deepEqual(seen, { n: expected, own: expected }, t);
        assert.equal((await app.query(`SELECT count(*)::int AS n FROM app.${t} WHERE ${key} = $1`, [ID.company(3 - n)])).rows[0].n, 0);
      }
    });
  }
  await app.query('BEGIN');
  await app.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), ID.company(1)]);
  await fails(app.query('SELECT name FROM app.company_groups'), '42501');
  await app.query('ROLLBACK');
  await fails(app.query('SET row_security = off; SELECT count(*) FROM app.branches'), '42501');
});

test('T8 دالة يملكها المالك لا تكتب خارج السياق (FORCE)', async () => {
  const { name, su } = await database();
  await su.query(`SET ROLE qayd_owner;
    CREATE FUNCTION app.put(p_id uuid, p_company uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $f$
      BEGIN INSERT INTO app.branches (id, company_id, code, name) VALUES (p_id, p_company, left(p_id::text, 8) || right(p_id::text, 6), 'x'); END $f$;
    CREATE FUNCTION app.touch(p_company uuid) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $f$
      DECLARE n int; BEGIN UPDATE app.branches SET name = 'y' WHERE company_id = p_company; GET DIAGNOSTICS n = ROW_COUNT; RETURN n; END $f$;
    GRANT EXECUTE ON FUNCTION app.put(uuid, uuid), app.touch(uuid) TO qayd_app; RESET ROLE`);
  const app = await connect(name, 'qayd_app');
  await fails(app.query('SELECT app.put($1, $2)', [uid(500000), ID.company(1)]), '42501');
  await fails(inContext(app, token('u1'), ID.company(1), () => app.query('SELECT app.put($1, $2)', [uid(500001), ID.company(2)])), '42501');
  await inContext(app, token('u1'), ID.company(1), async () => {
    await app.query('SELECT app.put($1, $2)', [uid(500002), ID.company(1)]); // ضابط
    assert.equal((await app.query('SELECT app.touch($1) AS n', [ID.company(2)])).rows[0].n, 0);
    assert.equal((await app.query('SELECT app.touch($1) AS n', [ID.company(1)])).rows[0].n, 3);
  });
});
