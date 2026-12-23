import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, count, database, fails, inContext, token, uid, ID, TABLES } from './harness.mjs';

const PLATFORM = ['auth_throttle', 'email_tokens', 'login_devices', 'mfa_recovery_codes', 'mfa_reset_requests', 'mfa_totp', 'password_credentials', 'security_events', 'sessions', 'user_identities', 'users'];
// R3-3: كتالوج بلا شركة (قراءة)، وجداول شركة، وجداول مجموعة ومنصة لـ qayd_auth وحده.
const CATALOG = { command_types: ['catalog_read'], outbox_topics: ['catalog_read'], audit_state: ['catalog_read', 'ops_access'], permissions: ['authz_read', 'catalog_read'], permission_limits: ['authz_read', 'catalog_read'], sod_rules: ['authz_read', 'catalog_read'] };
const RBAC = { roles: ['authz_read', 'template_read', 'tenant'], role_permissions: ['authz_read', 'role_read', 'role_write'], role_limits: ['authz_read', 'role_read', 'role_write'],
  role_grants: ['auth_access', 'authz_read', 'tenant'], permission_exceptions: ['authz_read', 'tenant'], invitation_grants: ['auth_read', 'tenant'], ownership_offers: ['auth_access', 'tenant'],
  group_grants: ['auth_access', 'tenant'], company_transfers: ['auth_access', 'tenant'],
  platform_settings: ['auth_access'], platform_admins: ['auth_access'], group_memberships: ['auth_access'], group_member_permissions: ['auth_access'] };
// R3-4: عمليات وتدقيق وطابور؛ qayd_ops للعامل، وqayd_auth للحساب والبريد وحدهما.
const OPS = { operations: ['ops_access', 'tenant'], account_operations: ['auth_access', 'ops_access'], audit_events: ['auth_insert', 'ops_access', 'tenant'], audit_changes: ['ops_access', 'tenant'],
  audit_seals: ['ops_access'], outbox: ['auth_access', 'ops_access', 'tenant'], outbox_attempts: ['ops_access'], inbox: ['ops_access'], jobs: ['ops_access'], document_counters: ['tenant'] };
// R3-5: أبواب الجهاز لـ qayd_auth، وأوامر المدير في سياق شركته؛ التحدي للجهاز وحده.
const DEVICES = { ...Object.fromEntries(['device_enrollments', 'devices', 'device_assignments', 'device_sessions', 'member_pins', 'operator_sessions'].map((t) => [t, ['auth_access', 'tenant']])),
  device_challenges: ['auth_access'] };
// R4-1: الكتالوج جداول شركة، والقوالب منصة للقراءة.
const KATALOG = Object.fromEntries(['categories', 'attribute_definitions', 'attribute_values', 'products', 'product_options', 'product_variants', 'variant_values', 'variant_units',
  'variant_barcodes', 'variant_reference_costs', 'recipes', 'template_applications'].map((t) => [t, ['tenant']]));
CATALOG.sector_templates = ['catalog_read'];
// R4-2: دفتر المخزون جداول شركة؛ وفحص الثوابت لـ qayd_ops (قراءة، وإيقاف الرصيد، وتسجيل الفرق)، وقائمة الأنواع منصة.
const STOCK = { stock_balances: ['ops_read', 'ops_update', 'tenant'], stock_movements: ['ops_read', 'tenant'], stock_documents: ['tenant'], stock_issues: ['ops_insert', 'tenant'] };
CATALOG.stock_movement_types = ['catalog_read'];
// R4-3: الزبائن والحجوزات جداول شركة؛ ومهمة المهلة لـ qayd_ops (الحجز، أحداثه، سياسته، claims).
const RESERVE = { ...Object.fromEntries(['parties', 'customers', 'customer_branches', 'reservation_lines', 'carts'].map((t) => [t, ['tenant']])),
  reservations: ['ops_read', 'ops_update', 'tenant'], reservation_events: ['ops_insert', 'tenant'], reservation_policies: ['ops_read', 'tenant'], stock_claims: ['ops_read', 'ops_update', 'tenant'] };
// R4-4: التحويلات والجرد والتجميد؛ qayd_ops يقرأ التحويلات لفحص ثابت العبور.
const MOVES = { stock_transfers: ['ops_read', 'tenant'], stock_transfer_lines: ['ops_read', 'tenant'], count_sessions: ['tenant'], count_lines: ['tenant'], warehouse_freezes: ['tenant'] };
// R4-5A: الدفعات والبدائل وقالب التتبع؛ qayd_ops يقرأ/يحدّث lot_balances وclaim_lots ويقرأ أعلام التتبع من products/product_variants.
const LOTS = { lots: ['tenant'], lot_balances: ['ops_read', 'ops_update', 'tenant'], movement_lots: ['tenant'], claim_lots: ['ops_read', 'ops_update', 'tenant'], substitution_groups: ['tenant'], substitution_members: ['tenant'] };
CATALOG.template_tracking = ['catalog_read'];
KATALOG.products = ['ops_read', 'tenant'];
KATALOG.product_variants = ['ops_read', 'tenant'];
// R4-5B: السيريال وIMEI؛ qayd_ops يقرأ serial_units ويحدّث claim_serials.
const SERIALS = { serial_units: ['ops_read', 'tenant'], serial_identifiers: ['tenant'], movement_serials: ['tenant'], claim_serials: ['ops_read', 'ops_update', 'tenant'] };
// R4-6: طلبات الفروع وإعدادات التوفر؛ qayd_ops ينهي الطلبات المنتهية.
const REQUESTS = { branch_availability_settings: ['tenant'], stock_requests: ['ops_read', 'ops_update', 'tenant'], stock_request_lines: ['tenant'] };
CATALOG.template_attributes = ['catalog_read'];
// R5-1: الدليل والقواعد والاشتقاق جداول شركة؛ والقوالب والأدوار والأحداث منصة للقراءة.
const LEDGER = Object.fromEntries(['accounting_profiles', 'accounts', 'cost_centers', 'dimension_definitions', 'dimension_values', 'posting_rule_sets',
  'posting_rule_lines', 'posting_conditions', 'account_determination',
  'fiscal_years', 'periods', 'branch_locks', 'dimension_sets', 'dimension_set_items', 'account_dimension_rules', 'journal_entries', 'journal_lines',
  'inventory_writedowns', // R5-3
  'party_roles', 'treasuries', 'treasury_balances', 'party_balances', 'open_items', 'allocations', 'payments', 'payment_splits', 'treasury_transfers', // R5-4
  'fx_rate_policies', 'fx_rates', 'fx_revaluations', // R5-5
  'approval_policies', 'approval_steps', 'approval_requests', 'approval_decisions', 'expenses', 'payroll_runs', 'payroll_lines', 'employee_advances', // R5-6
].map((t) => [t, ['tenant']]));
for (const t of ['accounting_templates', 'posting_roles', 'accounting_event_types', 'accounting_event_sources', 'accounting_event_identities',
  'template_accounts', 'template_role_accounts', 'template_rule_sets', 'template_rule_lines', 'template_rule_conditions',
  'stock_posting_rules', 'template_kind_accounts']) CATALOG[t] = ['catalog_read']; // R5-3
CATALOG.default_approval_policies = ['catalog_read']; // R5-6
// R5-7: اللقطة والضريبة جداول شركة؛ والتجميع والعلامة والختم والقائمة يكتبها العامل؛ وقراءة العامل لمصادر قائمة الإقفال
for (const t of ['period_balances', 'tax_codes', 'tax_rates', 'tax_groups', 'tax_rules', 'document_taxes']) LEDGER[t] = ['tenant'];
for (const t of ['account_daily_totals', 'ledger_watermarks', 'ledger_seals', 'close_checks']) LEDGER[t] = ['ops_access', 'tenant'];
for (const t of ['journal_entries', 'journal_lines', 'periods', 'accounts', 'treasuries', 'treasury_balances', 'party_balances', 'open_items',
  'treasury_transfers', 'fx_revaluations', 'approval_requests']) LEDGER[t] = ['ops_read', 'tenant'];
STOCK.stock_documents = ['ops_read', 'tenant'];
CATALOG.stock_posting_rules = ['catalog_read', 'ops_read'];
// R6-1: العروض الافتراضية للمنصة؛ عروض الشركة وعدّاداتها جداول شركة
CATALOG.numbering_defaults = ['catalog_read'];
CATALOG.document_types = ['catalog_read'];
for (const t of ['numbering_schemes', 'code_counters']) LEDGER[t] = ['tenant'];
// R6-2: مسودات أول المدة جدول شركة
STOCK.stock_drafts = ['tenant'];
// R6-2B: البراندات جدول شركة
KATALOG.brands = ['tenant'];
// R6-2B: قطع التحويل جدول شركة
STOCK.stock_transfer_units = ['tenant'];
// R6-3: مسودات القيد اليدوي والأرصدة الافتتاحية جداول شركة
for (const t of ['journal_drafts', 'opening_drafts']) LEDGER[t] = ['tenant'];
// R6-3B: عكس السندات وسندات الحساب العام وصرف العملة وسداد السلف ومسودات السندات والمصروفات جداول شركة
for (const t of ['payment_reversals', 'account_vouchers', 'treasury_exchanges', 'advance_repayments', 'finance_drafts']) LEDGER[t] = ['tenant'];
// R6-3C: تسوية المصرف (الرأس والمطابقات وسطور الكشف وسطور الدفتر المطابَقة) جداول شركة
for (const t of ['bank_reconciliations', 'bank_matches', 'bank_statement_lines', 'bank_match_lines']) LEDGER[t] = ['tenant'];
// R6-4A: فواتير الشراء وملفات الموردين وتخصيص الأعمدة
for (const t of ['supplier_profiles', 'purchase_invoices', 'purchase_invoice_lines', 'user_ui_prefs', 'document_ui_settings']) LEDGER[t] = ['tenant'];
// R6-4B: أوامر الشراء، أذونات الاستلام، التكاليف الإضافية، ومرتجع المشتريات
for (const t of ['purchase_orders', 'purchase_order_lines', 'purchase_receipts', 'purchase_receipt_lines', 'landed_cost_types', 'landed_costs', 'landed_cost_invoices', 'landed_cost_lines', 'landed_cost_allocations', 'purchase_returns', 'purchase_return_lines']) LEDGER[t] = ['tenant'];
// R6-4C: كاش Dinarix منصة (قراءة للمالك وكتابة العامل)، وإعداد الشركة، ومقترح العامل المعلّق في fx_rates (C1–C5)
const FEED = ['fx_feed_snapshots', 'fx_feed_quotes']; // R6-4C: كاش المنصة تملؤه مهمة الجلب وحدها، فهو فارغ في القاعدة الجديدة
for (const t of FEED) CATALOG[t] = ['catalog_read', 'ops_access'];
LEDGER.fx_feed_settings = ['ops_read', 'tenant'];
LEDGER.fx_rates = ['ops_insert', 'ops_read', 'ops_update', 'tenant'];
LEDGER.fx_rate_policies = ['ops_read', 'tenant'];
// R6-4 الكتالوج الاحترافي: قاموس الوحدات، فروق أسعار القيم، الحقول المخصصة وقيمها، ومطابقة أعمدة الاستيراد — جداول شركة
for (const t of ['unit_names', 'product_value_extras', 'item_field_definitions', 'product_field_values', 'catalog_import_mappings']) KATALOG[t] = ['tenant'];
// R6-5: إعدادات نقطة البيع ومجموعاتها السريعة وسياسات الإجراءات ورموز الموافقة والورديات وقوائم الأسعار جداول شركة؛ والعامل يقرأ الورديات لبند الإقفال
for (const t of ['pos_settings', 'pos_quick_groups', 'pos_quick_group_items', 'pos_action_policies', 'pos_approval_tokens', 'pos_shift_counts', 'pos_shift_moves',
  'price_lists', 'price_list_items', 'price_list_assignments']) LEDGER[t] = ['tenant'];
LEDGER.pos_shifts = ['ops_read', 'tenant'];
// R6-6: فواتير البيع وسطورها ودفعاتها وتعيينات المندوب وأحداث نقطة البيع جداول شركة
for (const t of ['sales_invoices', 'sales_invoice_lines', 'sales_invoice_payments', 'party_rep_assignments', 'pos_events']) LEDGER[t] = ['tenant'];
// R6-7: المرتجع وسطوره وأرجل استرداده وسياسة المرتجع وقرارات الفحص جداول شركة
for (const t of ['sales_returns', 'sales_return_lines', 'sales_return_refunds', 'return_policies', 'return_inspections']) LEDGER[t] = ['tenant'];
// R6-8: ملف المندوب وسياسة الطلبات وحركات العربون والكشف والشحنات وسطورها والمحاولات جداول شركة؛ والمدن الليبية منصة للقراءة
for (const t of ['courier_profiles', 'order_policies', 'order_deposits', 'courier_manifests', 'shipments', 'shipment_lines', 'delivery_attempts']) LEDGER[t] = ['tenant'];
// وقراءة العامل لمصادر بنود الإقفال الثلاثة (العربون والعهدة ومخزن الطريق)
for (const t of ['account_determination', 'party_roles', 'courier_profiles', 'shipments', 'shipment_lines']) LEDGER[t] = ['ops_read', 'tenant'];
// R6-9: أحداث المندوب وسطور التوريد جداول شركة؛ وكشف التوريد والاستثناءات لها قراءة عامل للإقفال
for (const t of ['courier_events', 'remittance_lines']) LEDGER[t] = ['tenant'];
for (const t of ['courier_remittances', 'remittance_exceptions']) LEDGER[t] = ['ops_read', 'tenant'];
// AI-1 + AI-2: جداول المساعد الذكي معزولة بالشركة
for (const t of ['ai_settings', 'ai_audit_log', 'ai_draft_proposals']) LEDGER[t] = ['tenant'];
CATALOG.template_rule_lines = ['catalog_read', 'ops_read'];
CATALOG.cities = ['catalog_read'];
const EXPECTED = {
  ...CATALOG, ...RBAC, ...OPS, ...DEVICES, ...KATALOG, ...STOCK, ...RESERVE, ...MOVES, ...LOTS, ...SERIALS, ...REQUESTS, ...LEDGER,
  company_groups: ['auth_access'],
  ...Object.fromEntries(TABLES.map((t) => [t, ['tenant']])),
  ...Object.fromEntries(PLATFORM.map((t) => [t, ['auth_only']])),
  ...Object.fromEntries(['activities', 'branches', 'warehouses', 'branch_warehouses', 'pos_registers'].map((t) => [t, ['authz_read', 'tenant']])),
  warehouses: ['authz_read', 'ops_read', 'tenant'], // R5-7
  companies: ['auth_read', 'auth_update', 'authz_read', 'context_bootstrap', 'ops_read', 'tenant'],
  company_memberships: ['auth_access', 'authz_read', 'context_bootstrap', 'tenant'],
  invitations: ['auth_access', 'tenant'],
  sessions: ['auth_only', 'authz_read', 'context_bootstrap'],
  users: ['auth_only', 'authz_read', 'context_bootstrap', 'ops_read'],
};
const ROLES = { tenant: '{qayd_app,qayd_owner}', auth_only: '{qayd_auth}', auth_access: '{qayd_auth}', auth_read: '{qayd_auth}', auth_update: '{qayd_auth}', authz_read: '{qayd_authz}', catalog_read: '{qayd_owner}', auth_insert: '{qayd_auth}', ops_access: '{qayd_ops}', ops_read: '{qayd_ops}', ops_update: '{qayd_ops}', ops_insert: '{qayd_ops}', template_read: '{qayd_owner}', role_read: '{qayd_owner}', role_write: '{qayd_owner}', context_bootstrap: '{qayd_context}' };
async function violations(su) {
  const tables = (await su.query(`SELECT c.relname AS t, c.relkind AS k, c.relrowsecurity AS e, c.relforcerowsecurity AS f FROM pg_class c
    WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('r', 'p', 'm', 'v', 'f') ORDER BY 1`)).rows;
  const policies = (await su.query("SELECT tablename AS t, policyname AS n, roles::text AS r, cmd, qual, with_check AS w FROM pg_policies WHERE schemaname = 'app' ORDER BY 1, 2")).rows;
  const CATALOG_ROLES = { command_types: '{qayd_auth,qayd_owner}', audit_state: '{qayd_auth,qayd_owner}', outbox_topics: '{qayd_auth,qayd_ops,qayd_owner}' };
  const roleSet = (r) => `{${r.slice(1, -1).split(',').sort().join()}}`;
  const good = (p) => roleSet(p.r) === roleSet((p.n === 'catalog_read' && CATALOG_ROLES[p.t]) || ROLES[p.n]) && (p.n === 'tenant'
    ? p.cmd === 'ALL' && p.qual === p.w && p.qual === `(${p.t === 'companies' ? 'id' : 'company_id'} = ( SELECT app.company_id() AS company_id))`
    : p.cmd === ({ auth_update: 'UPDATE', auth_insert: 'INSERT', ops_update: 'UPDATE', ops_insert: 'INSERT' }[p.n] ?? (/_read$|^context_bootstrap$/.test(p.n) ? 'SELECT' : 'ALL')) && (p.n !== 'role_write' || p.qual === p.w && /app\.company_id\(\)/.test(p.qual)));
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
  // qayd_authz: قراءة فقط، وأعمدة محددة خارج جداول الصلاحيات (K1)
  const az = await su.query("SELECT table_name AS t, string_agg(DISTINCT column_name, ',' ORDER BY column_name) AS c, string_agg(DISTINCT privilege_type, ',') AS p FROM information_schema.column_privileges WHERE grantee = 'qayd_authz' AND table_schema = 'app' GROUP BY 1 ORDER BY 1");
  assert.ok(az.rows.every((r) => r.p === 'SELECT'));
  assert.deepEqual(az.rows.filter((r) => ['companies', 'company_memberships', 'sessions', 'users'].includes(r.t)).map((r) => r.c),
    ['base_currency,id,sod_mode,status', 'company_id,id,status,user_id', 'id,mfa_at,reauth_at,user_id', 'id,mfa_grace_started_at,status']);
  assert.ok(!az.rows.some((r) => /password|mfa_totp|recovery|identit|email|invitation/.test(r.t)));
});

test('T5 بلا سياق ⇒ صفر في كل جدول من الكتالوج، للتطبيق ولدالة المالك', async () => {
  const { name, su } = await database();
  const tables = (await su.query("SELECT relname FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind IN ('r', 'p') ORDER BY 1")).rows.map((r) => r.relname);
  assert.deepEqual(tables, Object.keys(EXPECTED).sort());
  const app = await connect(name, 'qayd_app');
  for (const t of tables) {
    assert.ok(await count(su, t) > 0 || PLATFORM.includes(t) || t === 'invitations' || t in RBAC || t in OPS || t in DEVICES || t in KATALOG || t in STOCK || t in RESERVE || t in MOVES || t in LOTS || t in SERIALS || t in REQUESTS || t in LEDGER || FEED.includes(t), `${t} has rows`);
    await fails(app.query(`SELECT 1 FROM app.${t}`), '42501');
    await su.query('GRANT SELECT ON app.' + t + ' TO qayd_app'); // جدار RLS وحده، ثم نسحبه
    assert.equal(await count(app, t), 0, t);
    await su.query('REVOKE SELECT ON app.' + t + ' FROM qayd_app');
    await su.query(`SET ROLE qayd_owner;
      CREATE FUNCTION app.probe_${t}() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS 'SELECT count(*)::int FROM app.${t}';
      GRANT EXECUTE ON FUNCTION app.probe_${t}() TO qayd_app; RESET ROLE`);
    // الكتالوج عام للمالك (لا بيانات شركة)؛ وكل ما عداه صفر
    assert.equal((await app.query(`SELECT app.probe_${t}() AS n`)).rows[0].n, t in CATALOG ? await count(su, t) : 0, `owner ${t}`);
  }
});

test('T6 كل سياق يرى شركته وحدها في كل جدول', async () => {
  const { name, su } = await database({ direct: true });
  const app = await connect(name, 'qayd_app');
  // دوال القراءة نفسها: صفوف الشركة كلها لمالكها ولا صف لغيرها
  for (const n of [1, 2]) {
    await inContext(app, token('u1'), ID.company(n), async () => {
      for (const [fn, t] of [['branches', 'branches'], ['warehouses', 'warehouses'], ['registers', 'pos_registers'], ['activities', 'activities'], ['members', 'company_memberships']]) {
        const want = (await su.query(`SELECT id FROM app.${t} WHERE company_id = $1 ORDER BY id`, [ID.company(n)])).rows;
        assert.ok(want.length > 0);
        assert.deepEqual((await app.query(`SELECT id FROM app.list_${fn}(NULL)`)).rows, want, fn);
      }
    });
  }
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
      BEGIN INSERT INTO app.branches (id, company_id, name) VALUES (p_id, p_company, 'x'); END $f$;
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
