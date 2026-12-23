import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, database, fails, token, ID, TABLES } from './harness.mjs';

test('T1 خصائص الأدوار', async () => {
  const { su } = await database({ seeded: false });
  const { rows } = await su.query(`SELECT rolname AS n, rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication AS power,
    rolbypassrls AS bypass, rolcanlogin AS login, rolpassword IS NOT NULL AS pw FROM pg_authid WHERE rolname LIKE 'qayd%' ORDER BY 1`);
  assert.deepEqual(rows.map((r) => r.n), ['qayd_app', 'qayd_auth', 'qayd_authz', 'qayd_backup', 'qayd_context', 'qayd_migrator', 'qayd_ops', 'qayd_owner', 'qayd_support', 'qayd_worker']);
  assert.ok(rows.every((r) => !r.power && !r.pw));
  assert.deepEqual(rows.filter((r) => r.bypass).map((r) => r.n), ['qayd_backup']);
  assert.deepEqual(rows.filter((r) => !r.login).map((r) => r.n), ['qayd_auth', 'qayd_authz', 'qayd_context', 'qayd_ops', 'qayd_owner', 'qayd_support']);
  const m = await su.query(`SELECT r.rolname AS role, u.rolname AS member, inherit_option AS i, set_option AS s, admin_option AS a
    FROM pg_auth_members JOIN pg_roles r ON r.oid = roleid JOIN pg_roles u ON u.oid = member WHERE u.rolname LIKE 'qayd%' ORDER BY 1`);
  assert.deepEqual(m.rows, ['qayd_auth', 'qayd_authz', 'qayd_context', 'qayd_ops', 'qayd_owner'].map((role) => ({ role, member: 'qayd_migrator', i: false, s: true, a: false })));
  const owners = await su.query(`SELECT DISTINCT pg_get_userbyid(relowner) AS o FROM pg_class WHERE relnamespace = 'app'::regnamespace`);
  assert.deepEqual(owners.rows, [{ o: 'qayd_owner' }]);
});

test('T2 qayd_app بلا أي كتابة أو إنشاء أو تبديل دور', async () => {
  const { name, su } = await database();
  // من الكتالوج: لا امتياز على أي جدول (G13؛ رفض RLS يحمل الرمز نفسه 42501 فلا يكفي)
  const grants = await su.query(`SELECT c.relname AS t, string_agg(p, ',') AS privs FROM pg_class c, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
    WHERE c.relnamespace::regnamespace::text LIKE 'app%' AND c.relkind = 'r' AND (has_table_privilege('qayd_app', c.oid, p)
      OR (p IN ('SELECT','INSERT','UPDATE','REFERENCES') AND has_any_column_privilege('qayd_app', c.oid, p))) GROUP BY 1 ORDER BY 1`);
  assert.deepEqual(grants.rows, []);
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
  for (const r of ['qayd_owner', 'qayd_context', 'qayd_auth', 'qayd_authz', 'qayd_ops', 'qayd_migrator', 'qayd_backup', 'postgres']) await denied(`SET ROLE ${r}`);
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
  const definer = await su.query(`SELECT p.proname AS f, p.prosecdef AS d, has_function_privilege('qayd_app', p.oid, 'EXECUTE') OR has_function_privilege('qayd_worker', p.oid, 'EXECUTE') AS x
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE 'app%' ORDER BY 1`);
  const HELPERS = ['contact_is_member', 'revoke_if_no_membership',
    // R3-3: قرار يقرؤه qayd_authz لغيره، وتوقيع داخلي، وأقفال وفحوص triggers (المؤجل بهوية صاحب COMMIT)
    'can', 'catalog_keys', 'check_default_branch', 'check_owner', 'create_company_rows', 'current_ctx', 'decide', 'drop_session_mfa', 'effective_limit', 'exception_violation',
    'grace_on_grant', 'grace_on_role', 'grant_violation', 'group_member_active', 'guard_exception', 'guard_role_company', 'is_owner_member', 'limit_for', 'lock_company',
    'lock_owner_change', 'member_live', 'member_names', 'my_scopes', 'require', 'require_any', 'require_member', 'role_holders', 'role_is_high', 'role_keys',
    'scope_branches', 'scope_is_all', 'scope_of', 'scope_registers', 'scope_warehouses', 'session_fresh', 'sign_context', 'sod_check_document', 'sod_check_user',
    'sod_conflicts', 'sod_enforce_blockers', 'sod_mode', 'start_mfa_grace', 'why', 'ops_post_restore',
    // R3-5: إيقاف العضوية من أي باب يمسح PIN وينهي جلسات الأجهزة
    'membership_left',
    // R4-1: ثوابت الكتالوج المؤجلة تعمل عند COMMIT بهوية المالك
    'check_variant_shape', 'check_product_variants', 'check_stock_tracking',
    // R5-2: ثابت توازن القيد المؤجل يعمل عند COMMIT بهوية المالك
    'check_journal_balance',
    // R5-4: ثابت مجموع أجزاء السند المؤجل يعمل عند COMMIT بهوية المالك
    'check_payment_splits',
    // R5-7: الضريبة معطّلة: القادح يقرأ الملف المحاسبي أياً كان المُدرِج
    'check_document_tax',
    // R6-2B: ثابت «لا قطعة تبقى في حالة النقل» المؤجل يعمل عند COMMIT بهوية المالك
    'check_serial_moving',
    // R6-2B: التخفيض يسأل qayd_authz هل دخلت الجلسة بالرمز (مثل session_fresh)
    'session_mfa',
    // R6-5: نقطة بيع المشغّل يقرؤها المالك من جلسات المشغّل (جدول qayd_auth) لحصر الأوامر والقراءات بنقطة بيعه
    'operator_register',
    // R6-5: حالة الرمز السري (معيَّن/مقفل) يقرؤها المالك من جدول الرموز (qayd_auth) لشاشة «الرمز السري»، بلا ملح ولا متحقق
    'member_pin_states',
    // R6-5: إصدار رمز الموافقة يستدعيه أيضاً باب الـPIN على الجهاز (pos_pin_approve، ملك qayd_auth) بهوية المالك
    'pos_issue_approval_core'];
  for (const r of definer.rows) assert.equal(r.d, r.x || HELPERS.includes(r.f), r.f);
  // مخالفات متعمدة
  await su.query("CREATE FUNCTION app.bad1() RETURNS int LANGUAGE sql SET search_path = pg_catalog, app AS 'SELECT 1'; REVOKE ALL ON FUNCTION app.bad1() FROM PUBLIC");
  await su.query("CREATE FUNCTION app.bad2() RETURNS int LANGUAGE sql SET search_path = pg_catalog, app, pg_temp AS 'SELECT 1'");
  assert.deepEqual((await su.query(badFunctions)).rows.map((r) => r.f).sort(), ['app.bad1()', 'app.bad2()']);
  // الامتياز الافتراضي يسحب PUBLIC آلياً من دوال المالكين
  for (const r of ['qayd_owner', 'qayd_context', 'qayd_auth', 'qayd_authz', 'qayd_ops']) {
    await su.query(`SET ROLE ${r}; CREATE FUNCTION app.ok_${r}() RETURNS int LANGUAGE sql SET search_path = pg_catalog, app, pg_temp AS 'SELECT 1'; RESET ROLE`);
  }
  assert.equal((await su.query(badFunctions)).rows.length, 2);
});

test('T20 qayd_worker دوال worker_ وحدها، وqayd_support بلا وصول، وqayd_ops لا يرى هوية ولا عملاً', async () => {
  const { name, su } = await database();
  const worker = await connect(name, 'qayd_worker');
  for (const t of [...TABLES, 'company_groups']) await fails(worker.query(`SELECT 1 FROM app.${t}`), '42501');
  await fails(worker.query('SELECT app.company_id()'), '42501');
  const own = (await su.query("SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE 'app%' AND has_function_privilege('qayd_worker', p.oid, 'EXECUTE')")).rows;
  assert.ok(own.length >= 8 && own.every((r) => r.f.startsWith('worker_')));
  const ops = (await su.query("SELECT DISTINCT table_name AS t, string_agg(DISTINCT column_name, ',') AS c FROM information_schema.column_privileges WHERE grantee = 'qayd_ops' AND table_schema = 'app' GROUP BY 1 ORDER BY 1")).rows;
  assert.deepEqual(ops.map((r) => r.t), ['account_daily_totals', 'account_determination', 'account_operations', 'accounts', 'approval_requests', 'audit_changes', 'audit_events', 'audit_seals', 'audit_state', 'claim_lots', 'claim_serials', 'close_checks', 'companies', 'courier_profiles', 'courier_remittances', 'fx_feed_quotes', 'fx_feed_settings', 'fx_feed_snapshots', 'fx_rate_policies', 'fx_rates', 'fx_revaluations', 'inbox', 'jobs', 'journal_entries', 'journal_lines', 'ledger_seals', 'ledger_watermarks', 'lot_balances', 'open_items', 'operations', 'outbox', 'outbox_attempts', 'outbox_topics', 'party_balances', 'party_roles', 'periods', 'pos_shifts', 'product_variants', 'products', 'remittance_exceptions', 'reservation_events', 'reservation_policies', 'reservations', 'serial_units', 'shipment_lines', 'shipments', 'stock_balances', 'stock_claims', 'stock_documents', 'stock_issues', 'stock_movements', 'stock_posting_rules', 'stock_requests', 'stock_transfer_lines', 'stock_transfers', 'template_rule_lines', 'treasuries', 'treasury_balances', 'treasury_transfers', 'users', 'warehouses'] /* R5-7: قراءة الأستاذ ومصادر قائمة الإقفال، وكتابة التجميع والعلامة والختم والقائمة؛ R6-4C: كاش Dinarix وإعداد الشركة وسياسة الصرف ومقترحها المعلّق؛ R6-5: الورديات المفتوحة لبند الإقفال */); // R6-8: + مصادر بنود الإقفال الثلاثة
  assert.deepEqual(ops.filter((r) => ['companies', 'users'].includes(r.t)).map((r) => r.c), ['base_currency,id,timezone', 'id']); // R5-7: عملة الشركة ومنطقتها الزمنية لقائمة الإقفال
  await fails(connect(name, 'qayd_support'));
  await su.query('SET ROLE qayd_support');
  for (const t of TABLES) await fails(su.query(`SELECT 1 FROM app.${t}`), '42501');
  await su.query('RESET ROLE');
});
