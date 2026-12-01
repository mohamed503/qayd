import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, count, database, fails, inContext, token, uid, ID, TABLES } from './harness.mjs';

const DENY_ALL = ['company_groups'];
const violations = async (su) => (await su.query(`
  SELECT c.relname AS t FROM pg_class c WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('r', 'p', 'm', 'v', 'f')
  AND NOT (c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity AND CASE WHEN c.relname = ANY ($1)
    THEN NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
    ELSE (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'app' AND p.tablename = c.relname) = CASE WHEN c.relname = 'companies' THEN 2 ELSE 1 END
     AND EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'app' AND p.tablename = c.relname AND p.policyname = 'tenant' AND p.cmd = 'ALL'
       AND p.roles = '{qayd_app,qayd_owner}' AND p.qual = p.with_check
       AND p.qual ~ ('^\\(' || CASE WHEN c.relname = 'companies' THEN 'id' ELSE 'company_id' END || ' = \\( SELECT app\\.company_id\\(\\) AS company_id\\)\\)$')) END)
  ORDER BY 1`, [DENY_ALL])).rows.map((r) => r.t);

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
  const cols = await su.query("SELECT array_agg(column_name::text ORDER BY 1) AS c FROM information_schema.column_privileges WHERE grantee = 'qayd_context' AND table_schema = 'app'");
  assert.deepEqual(cols.rows[0].c, ['id', 'status']);
});

test('T5 بلا سياق ⇒ صفر في كل جدول من الكتالوج، للتطبيق ولدالة المالك', async () => {
  const { name, su } = await database();
  const tables = (await su.query("SELECT relname FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind IN ('r', 'p') ORDER BY 1")).rows.map((r) => r.relname);
  assert.deepEqual(tables, [...TABLES, ...DENY_ALL].sort());
  const app = await connect(name, 'qayd_app');
  for (const t of tables) {
    assert.ok(await count(su, t) > 0, `${t} has rows`);
    if (DENY_ALL.includes(t)) await fails(app.query(`SELECT 1 FROM app.${t}`), '42501');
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
