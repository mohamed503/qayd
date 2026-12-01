import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, database, fails, token, ID, TABLES } from './harness.mjs';

test('T1 خصائص الأدوار', async () => {
  const { su } = await database({ seeded: false });
  const { rows } = await su.query(`SELECT rolname AS n, rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication AS power,
    rolbypassrls AS bypass, rolcanlogin AS login, rolpassword IS NOT NULL AS pw FROM pg_authid WHERE rolname LIKE 'qayd%' ORDER BY 1`);
  assert.deepEqual(rows.map((r) => r.n), ['qayd_app', 'qayd_auth', 'qayd_backup', 'qayd_context', 'qayd_migrator', 'qayd_owner', 'qayd_support', 'qayd_worker']);
  assert.ok(rows.every((r) => !r.power && !r.pw));
  assert.deepEqual(rows.filter((r) => r.bypass).map((r) => r.n), ['qayd_backup']);
  assert.deepEqual(rows.filter((r) => !r.login).map((r) => r.n), ['qayd_auth', 'qayd_context', 'qayd_owner', 'qayd_support']);
  const m = await su.query(`SELECT r.rolname AS role, u.rolname AS member, inherit_option AS i, set_option AS s, admin_option AS a
    FROM pg_auth_members JOIN pg_roles r ON r.oid = roleid JOIN pg_roles u ON u.oid = member WHERE u.rolname LIKE 'qayd%' ORDER BY 1`);
  assert.deepEqual(m.rows, ['qayd_auth', 'qayd_context', 'qayd_owner'].map((role) => ({ role, member: 'qayd_migrator', i: false, s: true, a: false })));
  const owners = await su.query(`SELECT DISTINCT pg_get_userbyid(relowner) AS o FROM pg_class WHERE relnamespace = 'app'::regnamespace`);
  assert.deepEqual(owners.rows, [{ o: 'qayd_owner' }]);
});

test('T2 qayd_app بلا أي كتابة أو إنشاء أو تبديل دور', async () => {
  const { name, su } = await database();
  // من الكتالوج: SELECT فقط على السبعة، ولا شيء غيرها (رفض RLS يحمل الرمز نفسه 42501 فلا يكفي)
  const grants = await su.query(`SELECT c.relname AS t, string_agg(p, ',') AS privs FROM pg_class c, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
    WHERE c.relnamespace::regnamespace::text LIKE 'app%' AND c.relkind = 'r' AND (has_table_privilege('qayd_app', c.oid, p)
      OR (p IN ('SELECT','INSERT','UPDATE','REFERENCES') AND has_any_column_privilege('qayd_app', c.oid, p))) GROUP BY 1 ORDER BY 1`);
  assert.deepEqual(grants.rows, [...TABLES].sort().map((t) => ({ t, privs: 'SELECT' })));
  const app = await connect(name, 'qayd_app');
  await app.query('BEGIN');
  await app.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), ID.company(1)]);
  await app.query('SAVEPOINT s');
  const denied = async (sql) => {
    await fails(app.query(sql), '42501');
    await app.query('ROLLBACK TO s');
  };
  for (const t of [...TABLES, 'company_groups']) {
    const col = t.startsWith('branch_') ? 'created_at' : 'name';
    await denied(`INSERT INTO app.${t} DEFAULT VALUES`);
    await denied(`UPDATE app.${t} SET ${col} = ${col}`);
    await denied(`DELETE FROM app.${t}`);
    await denied(`TRUNCATE app.${t}`);
    await denied(`LOCK TABLE app.${t} IN EXCLUSIVE MODE`);
    await denied(`CREATE TRIGGER x BEFORE INSERT ON app.${t} FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()`);
  }
  await denied('SELECT 1 FROM app.company_groups');
  await denied('CREATE TEMP TABLE companies (id int)');
  await denied('CREATE TABLE app.x (id int)');
  await denied('CREATE TABLE public.x (id int)');
  await denied('CREATE SCHEMA x');
  await denied("CREATE FUNCTION app.x() RETURNS int LANGUAGE sql AS 'SELECT 1'");
  await denied('SELECT 1 FROM app_migrations.ledger');
  await denied("SELECT ext.hmac('a'::bytea, 'b'::bytea, 'sha256')");
  for (const r of ['qayd_owner', 'qayd_context', 'qayd_auth', 'qayd_migrator', 'qayd_backup', 'postgres']) await denied(`SET ROLE ${r}`);
  await app.query('ROLLBACK');
});

const badFunctions = `SELECT p.oid::regprocedure::text AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname LIKE 'app%' AND (
    NOT coalesce(p.proconfig, '{}') @> ARRAY['search_path=pg_catalog, app, pg_temp']
    OR EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0))`;

test('T3 كل دالة: search_path بـ pg_temp أخيراً وبلا PUBLIC، والفاحص يكشف المخالف', async () => {
  const { su } = await database({ seeded: false });
  const total = await su.query("SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE 'app%'");
  assert.ok(total.rows[0].n >= 15, `functions: ${total.rows[0].n}`);
  assert.deepEqual((await su.query(badFunctions)).rows, []);
  // DEFINER = بالضبط ما ينفذه qayd_app، ومساعدان يستدعيهما المالك
  const definer = await su.query(`SELECT p.proname AS f, p.prosecdef AS d, has_function_privilege('qayd_app', p.oid, 'EXECUTE') AS x
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE 'app%' ORDER BY 1`);
  const HELPERS = ['contact_is_member', 'revoke_if_no_membership'];
  for (const r of definer.rows) assert.equal(r.d, r.x || HELPERS.includes(r.f), r.f);
  // مخالفات متعمدة
  await su.query("CREATE FUNCTION app.bad1() RETURNS int LANGUAGE sql SET search_path = pg_catalog, app AS 'SELECT 1'; REVOKE ALL ON FUNCTION app.bad1() FROM PUBLIC");
  await su.query("CREATE FUNCTION app.bad2() RETURNS int LANGUAGE sql SET search_path = pg_catalog, app, pg_temp AS 'SELECT 1'");
  assert.deepEqual((await su.query(badFunctions)).rows.map((r) => r.f).sort(), ['app.bad1()', 'app.bad2()']);
  // الامتياز الافتراضي يسحب PUBLIC آلياً من دوال المالكين
  for (const r of ['qayd_owner', 'qayd_context', 'qayd_auth']) {
    await su.query(`SET ROLE ${r}; CREATE FUNCTION app.ok_${r}() RETURNS int LANGUAGE sql SET search_path = pg_catalog, app, pg_temp AS 'SELECT 1'; RESET ROLE`);
  }
  assert.equal((await su.query(badFunctions)).rows.length, 2);
});

test('T20 qayd_worker وqayd_support بلا وصول', async () => {
  const { name, su } = await database();
  const worker = await connect(name, 'qayd_worker');
  for (const t of [...TABLES, 'company_groups']) await fails(worker.query(`SELECT 1 FROM app.${t}`), '42501');
  await fails(worker.query('SELECT app.company_id()'), '42501');
  await fails(connect(name, 'qayd_support'));
  await su.query('SET ROLE qayd_support');
  for (const t of TABLES) await fails(su.query(`SELECT 1 FROM app.${t}`), '42501');
  await su.query('RESET ROLE');
});
