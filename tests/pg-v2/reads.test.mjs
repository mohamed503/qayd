import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { cleanEnv } from '../pg/lib.mjs';
import { adminCommand } from '../../database/v2/migrate.mjs';
import { COMPANY_ACTIONS, COMPANY_READS, MEMBERSHIP, readSql } from '../../server/v2/authz/registry.js';
import { COMMANDS, commandPath } from '../../server/v2/commands/registry.js';
import { ROUTES } from '../../server/v2/http/router.js';
import { connect, database, fails, HOST, ID, PORT, ROLE, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { attach, rng, sleep, world } from './authz.mjs';

const A = ID.branch(1, 1);
const B = ID.branch(1, 2);
const base = (n = 1) => `/companies/${ID.company(n)}`;
const fill = (p, o = {}) => p.replace('{id}', o.id ?? ID.company(1)).replace('{member}', o.member ?? uid(1051)).replace('{role}', o.role ?? ROLE.cashier).replace('{product}', o.product ?? uid(1)).replace('{warehouse}', o.warehouse ?? ID.warehouse(1)).replace('{document}', o.document ?? uid(1)).replace('{reservation}', o.reservation ?? uid(1)).replace('{transfer}', o.transfer ?? uid(1)).replace('{count}', o.count ?? uid(1)).replace('{lot}', o.lot ?? uid(1)).replace('{unit}', o.unit ?? uid(1)).replace('{request}', o.request ?? uid(1)).replace('{account}', o.account ?? uid(1)).replace('{entry}', o.entry ?? uid(1)).replace('{party}', o.party ?? uid(1)).replace('{payment}', o.payment ?? uid(1)).replace('{period}', o.period ?? uid(1)).replace('{draft}', o.draft ?? uid(1)).replace('{run}', o.run ?? uid(1)).replace('{reconciliation}', o.reconciliation ?? uid(1)).replace('{invoice}', o.invoice ?? uid(1)).replace('{supplier}', o.supplier ?? uid(1)).replace('{order}', o.order ?? uid(1)).replace('{receipt}', o.receipt ?? uid(1)).replace('{landed_cost}', o.landed_cost ?? uid(1)).replace('{return}', o.return ?? uid(1)).replace('{shift}', o.shift ?? uid(1)).replace('{list}', o.list ?? uid(1)).replace('{manifest}', o.manifest ?? uid(1)).replace('{remittance}', o.remittance ?? uid(1)); // R6-9: + التوريد
async function site() {
  const w = await world();
  const app = await startApp({ db: { name: w.name, su: w.su } });
  let i = 0;
  const member = async (role, scope = {}, n = 1) => {
    i += 1;
    const c = await app.user(`r${i}-${crypto.randomUUID().slice(0, 6)}@x.test`);
    await app.member(c.id, n);
    if (role) c.grantId = await app.grant(c.id, n, ROLE[role] ?? role, scope);
    c.user = c.id;
    c.session_id = (await w.su.query('SELECT id FROM app.sessions WHERE user_id = $1', [c.id])).rows[0].id;
    c.membership = (await w.su.query('SELECT id FROM app.company_memberships WHERE user_id = $1 AND company_id = $2', [c.id, ID.company(n)])).rows[0].id;
    return c;
  };
  return { w, app, member };
}

const companyRoutes = (routes) => routes.filter((r) => r.path.includes('/companies/'));
const COMMAND_PATHS = Object.entries(COMMANDS).filter(([, c]) => c.scope === 'company').map(([t, c]) => commandPath(t, c));
const undeclared = (routes, reads, actions = COMPANY_ACTIONS) => companyRoutes(routes).filter((r) => !(r.method === 'POST' && COMMAND_PATHS.includes(r.path)) && !(r.method === 'POST' && actions[r.path]?.permissions?.length && actions[r.path].scope) && !(r.method === 'GET' && reads[r.path]?.permissions?.length && reads[r.path].scope)).map((r) => r.path);

/** مسارات تعلن صلاحية ولا تفحصها: عضو يملك كل شيء إلا المعلن يجب أن يُرفض، وصاحب المعلن وحده يُقبل. */
async function unchecked(w, reads) {
  const keys = (await w.su.query("SELECT key FROM app.permissions WHERE NOT owner_only AND NOT starts_with(key, 'group.')")).rows.map((r) => r.key);
  const bad = [];
  for (const [p, r] of Object.entries(reads)) {
    const args = [...(r.param ? [r.param === 'member' ? uid(1051) : r.param === 'role' ? ROLE.cashier : uid(1)] : []), ...(r.query ? ['X'] : []), ...(r.filters ? r.filters.map(() => null) : []), ...(r.page > 1 ? [null] : [])];
    const ask = async (u) => w.tx(u, 1, (c) => c.query(readSql(r), args), { commit: false }).then(() => 'ok', (e) => e.code);
    if (r.permissions[0] === MEMBERSHIP) {
      await w.su.query("UPDATE app.companies SET status = 'suspended' WHERE id = $1", [ID.company(1)]);
      if (await ask(w.OWNER) !== '28000') bad.push(p);
      await w.su.query("UPDATE app.companies SET status = 'active' WHERE id = $1", [ID.company(1)]);
      if (await ask(await w.user()) !== 'ok') bad.push(p);
      continue;
    }
    const without = await w.user({ 1: 'active' }, { mfa: true });
    await w.grant(without, await w.role(keys.filter((k) => !r.permissions.includes(k))));
    const only = [];
    for (const k of r.permissions) { if (k === 'ai.settings.manage') { only.push(await ask(w.OWNER)); continue; } const u = await w.user({ 1: 'active' }, { mfa: true }); await w.grant(u, await w.role([k])); only.push(await ask(u)); }
    // R6-2B (0068): مسار بمعرّف مجهول قد يرد «غير موجود» (P0002) بعد اجتياز الصلاحية، كجلسة الجرد؛ والرفض بلا الصلاحية يبقى 42501 شرطاً
    if (await ask(without) !== '42501' || await ask(await w.user()) !== '42501' || only.some((x) => x !== 'ok' && !(r.param && x === 'P0002'))) bad.push(p);
  }
  return bad;
}

test('P26 كل مسار شركة يعلن صلاحية ونطاقاً ويفحصها فعلاً، والفاحص يكشف المخالفين', async () => {
  const w = await world();
  assert.deepEqual(undeclared(ROUTES, COMPANY_READS), []);
  assert.equal(companyRoutes(ROUTES).length, Object.keys(COMPANY_READS).length + COMMAND_PATHS.length + Object.keys(COMPANY_ACTIONS).length);
  assert.ok(companyRoutes(ROUTES).every((r) => r.auth === 'session'));
  assert.deepEqual(await unchecked(w, COMPANY_READS), []);
  // مخالفات محقونة
  const p = '/api/v2/companies/{id}/leak';
  assert.deepEqual(undeclared([...ROUTES, { method: 'GET', path: p }], COMPANY_READS), [p]);
  assert.deepEqual(undeclared([...ROUTES, { method: 'GET', path: p }], { ...COMPANY_READS, [p]: { permissions: ['branches.view'] } }), [p]);
  assert.deepEqual(undeclared([...ROUTES, { method: 'POST', path: p }], { ...COMPANY_READS, [p]: { permissions: ['branches.view'], scope: 'branch' } }), [p]);
  await w.su.query(`SET ROLE qayd_owner; CREATE FUNCTION app.list_leak(p uuid) RETURNS TABLE (id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS 'SELECT b.id FROM app.branches b';
    GRANT EXECUTE ON FUNCTION app.list_leak(uuid) TO qayd_app;
    CREATE FUNCTION app.list_wrong(p uuid) RETURNS TABLE (id uuid) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $f$ BEGIN PERFORM app_private.require_any('catalog.view'); RETURN QUERY SELECT b.id FROM app.branches b; END $f$;
    GRANT EXECUTE ON FUNCTION app.list_wrong(uuid) TO qayd_app; RESET ROLE`);
  for (const fn of ['app.list_leak', 'app.list_wrong']) assert.deepEqual(await unchecked(w, { [p]: { permissions: ['branches.view'], scope: 'branch', fn, page: 100 } }), [p], fn);
});

const UNGUARDED = `SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'app' AND p.proowner = 'qayd_owner'::regrole AND has_function_privilege('qayd_app', p.oid, 'EXECUTE')
    AND p.proname NOT LIKE 't\\_%' AND p.proname <> 'permission_keys'
    AND p.prosrc !~ 'app_private\\.(require|require_any|require_member|member_scope)\\(' ORDER BY 1`;
test('P27 qayd_app بلا SELECT على أي جدول، وكل دالة قراءة تفحص القرار', async () => {
  const { su } = await database();
  const priv = `SELECT n.nspname || '.' || c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname LIKE 'app%' AND c.relkind IN ('r','v','m','p','S','f')
    AND (has_table_privilege('qayd_app', c.oid, 'SELECT') OR (c.relkind <> 'S' AND has_any_column_privilege('qayd_app', c.oid, 'SELECT'))) ORDER BY 1`;
  assert.deepEqual((await su.query(priv)).rows, []);
  assert.deepEqual((await su.query(UNGUARDED)).rows, []);
  const reads = (await su.query("SELECT count(*)::int AS n FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proowner = 'qayd_owner'::regrole AND has_function_privilege('qayd_app', p.oid, 'EXECUTE')")).rows[0].n;
  assert.equal(reads, 181); // 0121: +1 (ai_test_config) // AI-1..AI-3 + 0120: +4 دوال قراءة للمساعد (read_ai_settings, list_ai_audit_log, ai_daily_tokens_used, list_ai_draft_proposals) // R6-9: +6 (قائمة التوريدات، التوريد، الاستثناءات، أحداث المندوب، كشف حساب المندوب، المطالبات المفتوحة) // R6-8: +13 (ومنها pos_find_order لسند العربون في الكاشير)؛ الأصل +12 (الطلبات وعدّادها والطلب، الكشف، المناديب ومطابقتهم والمندوب، العربون المفتوح ومطابقته، المدن، إعداد الطلبات، مطابقات الهاتف) // R6-7: +8 (فاتورة المرتجع للمكتب والكاشير، المرتجعات والمرتجع، إيصال المرتجع، مخزن الفحص، رصيد الزبون، سياسة المرتجع) // R6-6: +7 (فواتير البيع وفاتورة واحدة وسعر المكتب والزبائن وبطاقة الزبون، وبحث الزبون وإيصال الكاشير) // R6-5: +18 (17 قراءة لنقطة البيع وقوائم الأسعار وحالة الرمز السري، وباب أوامر المشغّل run_operator_command) // R6-4 الكتالوج: +3 قراءات (قاموس الوحدات، الحقول المخصصة، مطابقة الاستيراد) // R6-4C: +8 قراءات (fx-feed، تكلفة الإحلال، 6 تقارير مشتريات) // R6-4B: +10 قراءات (PO×2، GR×2، open_receipt_lines، LC×3، PR×2) // R6-4A: ‏7 (فواتير الشراء، الفاتورة، ملخص المورد، فحص رقم فاتورة المورد، آخر سعر، تفضيلات الأعمدة، إعدادات الفاتورة) · R6-3C: ‏5 (الميزان الشجري، كشف الحساب، أعمار الذمم، قائمة تسويات المصرف، التسوية) · R6-3B: ‏9 (السندات، المصروفات، حركات الخزائن، التخصيص اللاحق، المسيرات، المسير، السلف، السياسات، المسودة المالية) · R6-3: ‏7 (قواعد الأبعاد، أقفال الفروع، مسودات القيد والمسودة، دفتر القيود، مسودات الافتتاح والمسودة) + 1 (الملف المحاسبي) · R6-2B: list_brands، وفاتورة المناقلة (القائمة، الفاتورة)، ومسودات الطلب (القائمة، المسودة) · R6-2: ‏6 (الأصناف، الصنف، الأرصدة، الحركات، فواتير أول المدة، الفاتورة) · R6-1: list_numbering · R5-7: ‏6 (الميزان، الأرباح، المركز، الخزينة، موافقاتي، قائمة الإقفال) · R5-6: list_approval_requests · R5-5: list_fx_rates · R5-4: ‏6 للأطراف والخزائن والسندات · R5-1: ‏4 للدليل والقواعد · R3-5: list_devices · R4-1: ‏5 للكتالوج · R4-2: ‏2 للمخزون · R4-3: ‏4 للزبائن والحجوزات
  // member_scope نفسها تفحص
  assert.match((await su.query("SELECT prosrc FROM pg_proc WHERE proname = 'member_scope'")).rows[0].prosrc, /can\('members\.suspend'\)[\s\S]*require_any\('members\.invite'\)/);
  await su.query("GRANT SELECT (name) ON app.branches TO qayd_app; SET ROLE qayd_owner; CREATE FUNCTION app.naked() RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS 'SELECT 1'; GRANT EXECUTE ON FUNCTION app.naked() TO qayd_app; RESET ROLE");
  assert.deepEqual((await su.query(priv)).rows, [{ t: 'app.branches' }]);
  assert.deepEqual((await su.query(UNGUARDED)).rows, [{ f: 'naked' }]);
});

test('P28 IDOR: كل مسار × معرّفات شركة أخرى وخارج النطاق ⇒ رد موحد', async () => {
  const { w, member } = await site();
  const cashier = await member('cashier', { branch: A });
  const admin = await member(await w.role(['members.invite', 'roles.manage']), { branch: A });
  const owner = await member('owner');
  const shape = (r) => JSON.stringify([r.status, r.body.error, Object.keys(r.body)]);
  // شركة أخرى = شركة مجهولة، لكل مسار
  for (const p of Object.keys(COMPANY_READS)) {
    const seen = new Set();
    for (const id of [ID.company(2), ID.company(3), crypto.randomUUID(), uid(0)]) for (const c of [cashier, owner]) seen.add(shape(await c.get(fill(p, { id }))));
    assert.deepEqual([...seen], [JSON.stringify([403, 'COMPANY_FORBIDDEN', ['error', 'message', 'requestId']])], p);
  }
  // معرّف داخلي: عضو شركة أخرى = مجهول = خارج النطاق
  const inB = await member('cashier', { branch: B });
  const other = await member('cashier', {}, 2);
  const foreignRole = await w.role(['orders.view'], { n: 2 });
  const same = async (c, urls, want) => { const s = new Set(); for (const u of urls) s.add(shape(await c.get(u))); assert.deepEqual([...s], [JSON.stringify(want)]); };
  const nf = [404, 'NOT_FOUND', ['error', 'message', 'requestId']];
  await same(owner, [other.membership, crypto.randomUUID(), uid(2051)].map((m) => `${base()}/members/${m}/grants`), nf);
  await same(admin, [other.membership, inB.membership, uid(1051), crypto.randomUUID()].map((m) => `${base()}/members/${m}/grants`), nf);
  await same(owner, [foreignRole, crypto.randomUUID()].map((m) => `${base()}/roles/${m}/holders`), nf);
  must(await owner.get(`${base()}/members/${inB.membership}/grants`), 200); // ضوابط
  // الكاشير: لا أعضاء ولا أدوار، والرد نفسه لموجود ومجهول
  await same(cashier, [`${base()}/members`, `${base()}/roles`, ...[inB.membership, uid(1051), crypto.randomUUID()].map((m) => `${base()}/members/${m}/grants`), `${base()}/roles/${ROLE.cashier}/holders`], [403, 'FORBIDDEN', ['error', 'message', 'requestId']]);
  // نطاق فرع أ: أعضاء ومنح وحاملون في أ فقط
  const both = await member('cashier', { branch: A });
  await w.grant({ membership: both.membership }, 'cashier', { branch: B });
  const ids = (r) => must(r, 200).body.items.map((x) => x.membership_id ?? x.id).sort();
  assert.deepEqual(ids(await admin.get(`${base()}/members`)), [cashier.membership, admin.membership, both.membership].sort());
  const g = must(await admin.get(`${base()}/members/${both.membership}/grants`), 200).body.items;
  assert.deepEqual(g.map((x) => x.branch_id), [A]);
  assert.equal(must(await owner.get(`${base()}/members/${both.membership}/grants`), 200).body.items.length, 2);
  assert.deepEqual(ids(await admin.get(`${base()}/roles/${ROLE.cashier}/holders`)), [cashier.membership, both.membership].sort());
  assert.equal(ids(await owner.get(`${base()}/roles/${ROLE.cashier}/holders`)).length, 4);
  const roles = must(await admin.get(`${base()}/roles`), 200).body.items;
  assert.ok(roles.some((x) => x.id === ROLE.owner && x.system) && !roles.some((x) => x.id === foreignRole));
  assert.deepEqual(roles.find((x) => x.id === ROLE.company_manager).limits['pos.discount_max_pct'], { value: 15, currency: null });
  // لا بريد ولا رمز في أي رد
  for (const u of ['/members', `/members/${both.membership}/grants`, `/roles/${ROLE.cashier}/holders`, '/roles']) assert.doesNotMatch((await owner.get(`${base()}${u}`)).text, /@|hash|token|user_id/);
});

test('P29 القوائم: ترقيم كامل تحت تعديل متزامن، وETag يتغير عند التغيير وعند سحب الصلاحية', async () => {
  const { w, member } = await site();
  const { su } = w;
  await su.query("INSERT INTO app.branches (id, company_id, code, name) SELECT app_private.new_id(), $1, 'P' || i, 'ف' FROM generate_series(1, 350) i", [ID.company(1)]);
  const owner = await member('owner');
  const limited = await member(null);
  const mine = (await su.query('SELECT id FROM app.branches WHERE company_id = $1 ORDER BY random() LIMIT 45', [ID.company(1)])).rows.map((r) => r.id);
  for (const id of mine) await w.grant({ membership: limited.membership }, 'cashier', { branch: id });
  const walk = async (c, url) => {
    const all = [];
    let next = null;
    do {
      const r = must(await c.get(`${base()}${url}${next ? `?after=${next}` : ''}`), 200).body;
      assert.ok(r.items.length <= 100);
      assert.deepEqual(r.items.map((x) => x.id), r.items.map((x) => x.id).sort());
      all.push(...r.items.map((x) => x.id));
      next = r.next;
    } while (next);
    return all;
  };
  const start = (await su.query('SELECT id FROM app.branches WHERE company_id = $1', [ID.company(1)])).rows.map((r) => r.id);
  let stop = false;
  const writer = (async () => {
    const c = await connect(w.name);
    for (let i = 0; !stop; i += 1) {
      await c.query("INSERT INTO app.branches (id, company_id, code, name) VALUES (app_private.new_id(), $1, $2, 'ن')", [ID.company(1), `N${i}`]);
      await c.query("UPDATE app.branches SET name = 'ف' || $2, status = CASE WHEN is_default THEN status ELSE 'inactive' END WHERE company_id = $1 AND id IN (SELECT id FROM app.branches WHERE company_id = $1 ORDER BY random() LIMIT 5)", [ID.company(1), String(i)]);
    }
  })();
  for (let k = 0; k < 5; k += 1) {
    const got = await walk(owner, '/branches');
    assert.equal(new Set(got).size, got.length, 'بلا تكرار');
    assert.deepEqual(start.filter((x) => !got.includes(x)), [], 'بلا فقد');
    assert.deepEqual((await walk(limited, '/branches')).sort(), [...mine].sort());
  }
  stop = true;
  await writer;
  // 101 بالضبط: الصفحة الأخيرة لا تعلن صفحة وهمية
  for (let i = 0; i < 90; i += 1) await w.role(['orders.view']);
  for (const extra of [1, 2, 3]) {
    const n = (await su.query('SELECT count(*)::int AS n FROM app.roles WHERE company_id IS NULL OR company_id = $1', [ID.company(1)])).rows[0].n;
    assert.equal((await walk(owner, '/roles')).length, n, `${extra}`);
    await w.role(['orders.view']);
  }
  // 50 منحاً للعضو بصفحاتها
  assert.equal((await walk(owner, `/members/${limited.membership}/grants`)).length, 45);
  // ETag
  const r1 = must(await limited.get(`${base()}/branches`), 200);
  assert.match(r1.headers.etag, /^"[\w-]{43}"$/);
  assert.equal(r1.headers['cache-control'], 'private, no-cache');
  const again = () => limited.get(`${base()}/branches`, { 'if-none-match': r1.headers.etag });
  const r2 = must(await again(), 304);
  assert.equal(r2.text, '');
  await su.query("UPDATE app.branches SET name = 'تغيّر' WHERE id = $1", [mine[0]]);
  const r3 = must(await again(), 200);
  assert.notEqual(r3.headers.etag, r1.headers.etag);
  // منع جزئي يغيّر المحتوى، وسحب كامل ⇒ 403 لا 304
  await w.exception({ membership: limited.membership }, 'branches.view', 'deny', { branch: mine[1] });
  const r4 = must(await limited.get(`${base()}/branches`, { 'if-none-match': r3.headers.etag }), 200);
  assert.equal(r4.body.items.length, 44);
  await su.query('UPDATE app.role_grants SET revoked_at = now() WHERE membership_id = $1', [limited.membership]);
  must(await limited.get(`${base()}/branches`, { 'if-none-match': r4.headers.etag }), 403);
  // ETag عضو لا يفيد غيره، والرفض بلا ETag
  assert.equal((await limited.get(`${base()}/branches`)).headers.etag, undefined);
});

test('P30 my-permissions = القرار لكل مفتاح وهدف (20 عضواً)', async () => {
  const { w, member } = await site();
  const g = rng(30);
  const keys = (await w.su.query('SELECT key FROM app.permissions')).rows.map((r) => r.key);
  const acts = [null, ID.activity(1, 1), ID.activity(1, 2)];
  const targets = [{}, ...[A, B].map((branch) => ({ branch })), ...[1, 2, 3, 4].map((i) => ({ warehouse: ID.warehouse(1, i) })), ...[1, 2].map((i) => ({ register: ID.register(1, i) }))];
  const custom = [];
  for (let i = 0; i < 5; i += 1) custom.push(await w.role(keys.filter((k) => !/^(group\.|branches\.manage|coa\.|payroll\.manage|ai\.settings\.manage)/.test(k) && g.bool(0.3))));
  const entryAllows = (e, t) => e && (e.all === true || (t.branch ? e.branches : t.warehouse ? e.warehouses : t.register ? e.registers : [true])?.includes(t.branch ?? t.warehouse ?? t.register ?? e.company));
  let yes = 0;
  for (let i = 0; i < 20; i += 1) {
    const c = await member(i === 0 ? 'owner' : null);
    const scopes = [{}, { branch: A }, { branch: B }, { warehouse: ID.warehouse(1, 2) }, { register: ID.register(1) }, { activity: ID.activity(1) }, { branch: A, activity: ID.activity(1, 2) }];
    for (let j = 0; i > 0 && j < 3; j += 1) await w.grant({ membership: c.membership }, g.pick([...custom, 'cashier', 'branch_manager', 'warehouse_keeper']), g.pick(scopes)).catch((e) => assert.equal(e.code, '23505'));
    for (let j = 0; i > 1 && j < 3; j += 1) await w.exception({ membership: c.membership }, g.pick(['pos.sell', 'inventory.view', 'orders.view', 'branches.view']), g.bool(0.7) ? 'deny' : 'allow', g.pick(scopes)).catch((e) => assert.equal(e.code, '23505'));
    const mine = must(await c.get(`${base()}/my-permissions`), 200).body.permissions;
    const cases = keys.flatMap((key) => targets.flatMap((t) => acts.map((a) => ({ key, t, a }))));
    const { rows } = await w.su.query(`SELECT app_private.decide($1, $2, $3, x.k, x.b, x.w, x.r, CASE WHEN x.a IS NULL THEN NULL ELSE ARRAY[x.a] END, true) = 'ok' AS ok
      FROM unnest($4::text[], $5::uuid[], $6::uuid[], $7::uuid[], $8::uuid[]) WITH ORDINALITY AS x (k, b, w, r, a, i) ORDER BY x.i`,
    [ID.company(1), c.id, c.session_id, cases.map((x) => x.key), cases.map((x) => x.t.branch ?? null), cases.map((x) => x.t.warehouse ?? null), cases.map((x) => x.t.register ?? null), cases.map((x) => x.a)]);
    rows.forEach((r, k) => {
      const { key, t, a } = cases[k];
      const e = mine[key];
      const said = Boolean(a && e?.activities ? entryAllows(e.activities[a], t) : entryAllows(e, t));
      if (said) yes += 1;
      assert.equal(said, r.ok, `${i} ${key} ${JSON.stringify(t)} ${a}`);
    });
  }
  assert.ok(yes > 3000, `${yes}`);
});

test('P31 قالب القراءة على مليوني صف: محصور ≤ 500 صفحة، والكل بفهرس بلا فرز كامل', async () => {
  const w = await world();
  const { su } = w;
  await su.query(`INSERT INTO app.branches (id, company_id, code, name) SELECT md5('big' || i)::uuid, '${ID.company(1)}', 'G' || i, 'x' FROM generate_series(1, 48) i`);
  await su.query(`SET maintenance_work_mem = '512MB'; CREATE UNLOGGED TABLE test_fixture.docs (company_id uuid NOT NULL, branch_id uuid NOT NULL, id uuid NOT NULL, at timestamptz NOT NULL, body text NOT NULL);
    WITH b AS (SELECT id, (row_number() OVER ()) - 1 AS n FROM app.branches WHERE company_id = '${ID.company(1)}')
    INSERT INTO test_fixture.docs SELECT CASE WHEN i % 5 = 0 THEN '${ID.company(1)}'::uuid ELSE md5('co' || (i % 2000))::uuid END, CASE WHEN i % 5 = 0 THEN b.id ELSE md5('br' || (i % 2000))::uuid END,
      md5('d' || i)::uuid, timestamptz '2026-01-01' + make_interval(secs => i), repeat('x', 60) FROM generate_series(1, 2000000) i JOIN b ON b.n = (i / 5) % 50;
    CREATE INDEX docs_company ON test_fixture.docs (company_id, at DESC, id DESC);
    CREATE INDEX docs_branch ON test_fixture.docs (company_id, branch_id, at DESC, id DESC);
    GRANT SELECT ON test_fixture.docs TO qayd_owner; SET ROLE qayd_owner;
    CREATE FUNCTION app.t_docs(p_at timestamptz, p_id uuid) RETURNS TABLE (id uuid, branch_id uuid, at timestamptz)
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $f$
    DECLARE v_company uuid := app.company_id(); v_scope uuid[];
    BEGIN
      PERFORM app_private.require_any('invoices.view');
      IF app_private.scope_is_all('invoices.view') THEN
        RETURN QUERY SELECT d.id, d.branch_id, d.at FROM test_fixture.docs d WHERE d.company_id = v_company AND (d.at, d.id) < (p_at, p_id) ORDER BY d.at DESC, d.id DESC LIMIT 101;
      ELSE
        v_scope := app_private.scope_branches('invoices.view');
        RETURN QUERY SELECT x.id, x.branch_id, x.at FROM unnest(v_scope) s CROSS JOIN LATERAL (
          SELECT d.id, d.branch_id, d.at FROM test_fixture.docs d WHERE d.company_id = v_company AND d.branch_id = s AND (d.at, d.id) < (p_at, p_id) ORDER BY d.at DESC, d.id DESC LIMIT 101) x
        ORDER BY x.at DESC, x.id DESC LIMIT 101;
      END IF;
    END $f$; GRANT EXECUTE ON FUNCTION app.t_docs(timestamptz, uuid) TO qayd_app; RESET ROLE`);
  await su.query('VACUUM ANALYZE test_fixture.docs');
  const one = await w.user();
  await w.grant(one, 'cashier', { branch: A });
  const fifty = await w.user();
  const ids = (await su.query('SELECT id FROM app.branches WHERE company_id = $1', [ID.company(1)])).rows.map((r) => r.id);
  for (const id of ids.slice(0, 49)) await w.grant(fifty, 'cashier', { branch: id });
  const measure = async (u, at = '2100-01-01', id = 'ffffffff-ffff-ffff-ffff-ffffffffffff') => w.tx(u, 1, async (c) => {
    await c.query('SELECT * FROM app.t_docs($1, $2)', [at, id]); // إحماء الكتالوج
    const t = process.hrtime.bigint();
    const { rows } = await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM app.t_docs('${at}', '${id}')`);
    const p = rows[0]['QUERY PLAN'][0].Plan;
    return { pages: p['Shared Hit Blocks'] + p['Shared Read Blocks'], rows: p['Actual Rows'], ms: Number(process.hrtime.bigint() - t) / 1e6 };
  }, { commit: false });
  const out = { one: await measure(one), all: await measure(w.OWNER), fifty: await measure(fifty) };
  console.log(`P31 ${JSON.stringify(out)}`);
  assert.ok(Object.values(out).every((x) => x.rows === 101));
  assert.ok(out.one.pages <= 500, `${out.one.pages}`);
  assert.ok(out.all.pages <= 500, `${out.all.pages}`); // فهرس الشركة: لا فرز 400 ألف
  assert.ok(out.fifty.pages <= 8000, `${out.fifty.pages}`);
  // صحة الدمج: = الاستعلام المباشر، وصفحة عميقة بالكلفة نفسها
  const page = async (u) => w.tx(u, 1, async (c) => (await c.query("SELECT id FROM app.t_docs('2026-01-15', 'ffffffff-ffff-ffff-ffff-ffffffffffff')")).rows.map((r) => r.id), { commit: false });
  const direct = async (list) => (await su.query("SELECT id FROM test_fixture.docs WHERE company_id = $1 AND branch_id = ANY ($2) AND at <= '2026-01-15' ORDER BY at DESC, id DESC LIMIT 101", [ID.company(1), list])).rows.map((r) => r.id);
  assert.deepEqual(await page(fifty), await direct(ids.slice(0, 49)));
  assert.deepEqual(await page(one), await direct([A]));
  assert.deepEqual(await page(w.OWNER), await direct(ids));
  assert.ok((await measure(one, '2026-01-15')).pages <= 500);
});

test('P33 السحب يسري في الطلب التالي عبر HTTP بلا cache، من كل طريق', async () => {
  const { w, member } = await site();
  const c = await member('cashier', { branch: A });
  const list = async () => (await c.get(`${base()}/branches`)).status;
  const flip = async (off, on) => { assert.equal(await list(), 200); await off(); assert.equal(await list(), 403); await on(); assert.equal(await list(), 200); };
  const q = (sql, p) => w.su.query(sql, p);
  await flip(() => q('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [c.grantId]), async () => { c.grantId = await w.grant({ membership: c.membership }, 'cashier', { branch: A }); });
  let ex;
  await flip(async () => { ex = await w.exception({ membership: c.membership }, 'branches.view', 'deny'); }, () => q('UPDATE app.permission_exceptions SET revoked_at = now() WHERE id = $1', [ex]));
  await flip(() => q("UPDATE app.company_memberships SET status = 'suspended' WHERE id = $1", [c.membership]), () => q("UPDATE app.company_memberships SET status = 'active' WHERE id = $1", [c.membership]));
  await flip(() => q("UPDATE app.companies SET status = 'suspended' WHERE id = $1", [ID.company(1)]), () => q("UPDATE app.companies SET status = 'active' WHERE id = $1", [ID.company(1)]));
  const role = await w.role(['branches.view']);
  await q('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [c.grantId]);
  await w.grant({ membership: c.membership }, role);
  await flip(() => q("UPDATE app.roles SET status = 'inactive' WHERE id = $1", [role]), () => q("UPDATE app.roles SET status = 'active' WHERE id = $1", [role]));
  await flip(() => q('DELETE FROM app.role_permissions WHERE role_id = $1', [role]), () => q("INSERT INTO app.role_permissions VALUES ($1, 'branches.view')", [role]));
  // منح ينتهي وحده
  const soon = await member(null);
  await w.grant({ membership: soon.membership }, 'cashier', { branch: A, expires: new Date(Date.now() + 1500) });
  assert.equal((await soon.get(`${base()}/branches`)).status, 200);
  await sleep(1700);
  assert.equal((await soon.get(`${base()}/branches`)).status, 403);
});

test('P34 لا أمر كتابة متاح لـ qayd_app إلا بابا الغلاف', async () => {
  const { name, su } = await database();
  const cmds = (await su.query("SELECT p.oid::regprocedure::text AS f, p.prosecdef AS d, has_function_privilege('qayd_app', p.oid, 'EXECUTE') AS x, has_function_privilege('qayd_worker', p.oid, 'EXECUTE') AS y FROM pg_proc p WHERE p.pronamespace = 'app_private'::regnamespace AND p.proname LIKE 'cmd\\_%'")).rows;
  assert.equal(cmds.length, 22);
  assert.deepEqual(cmds.filter((c) => c.x || c.y || c.d), []);
  assert.equal((await su.query("SELECT count(*)::int AS n FROM pg_proc p WHERE p.pronamespace = 'app_private'::regnamespace AND (has_function_privilege('qayd_app', p.oid, 'EXECUTE') OR has_function_privilege('qayd_worker', p.oid, 'EXECUTE'))")).rows[0].n, 0);
  // ما ينفذه qayd_app من هذه الدفعة قراءة: STABLE، ويعمل في معاملة READ ONLY، ولا نص كتابة
  const reads = (await su.query("SELECT p.proname AS f, p.provolatile AS v, p.prosrc AS s FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.proowner = 'qayd_owner'::regrole AND has_function_privilege('qayd_app', p.oid, 'EXECUTE')")).rows;
  // R6-5: باب أوامر المشغّل run_operator_command نظير run_command
  for (const r of reads.filter((x) => x.f !== 'run_command' && x.f !== 'run_operator_command')) { assert.equal(r.v, 's', r.f); assert.doesNotMatch(r.s, /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i, r.f); }
  // قائمة كاملة بما يكتب: دوال R3-2، وأبواب الجهاز وPIN (R3-5، qayd_auth) وحدها
  const writers = (await su.query("SELECT p.proname AS f FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace AND p.provolatile = 'v' AND has_function_privilege('qayd_app', p.oid, 'EXECUTE') ORDER BY 1")).rows.map((r) => r.f);
  assert.ok(writers.every((f) => /^(auth_|mfa_|device_|pin_|begin_context$|accept_invitation$|run_command$|run_account_command$|inbox_receive$|begin_operator_context$|pos_pin_approve$|run_operator_command$)/.test(f)), writers.join());
  const app = await connect(name, 'qayd_app');
  for (const c of cmds) await fails(app.query(`SELECT ${c.f.replace(/\(.*\)/, '')}(${c.f.match(/\((.*)\)/)[1].split(',').filter(Boolean).map((t) => `NULL::${t}`).join(',')})`), '42501');
  // بلا سياق لا يكتب المالك تدقيقاً
  await fails(su.query("SET ROLE qayd_owner; SELECT app_private.record_company_event(gen_random_uuid(), gen_random_uuid(), 'xxx', gen_random_uuid())"), '42501');
  await su.query('RESET ROLE');
});

test('P35 نسخة واستعادة: القرار نفسه لعينة، والقيود والمحركات تعمل بعدها', async () => {
  const w = await world();
  const g = rng(35);
  const keys = ['pos.sell', 'inventory.view', 'orders.view', 'roles.manage', 'journal.reverse', 'branches.view'];
  const people = [];
  for (let i = 0; i < 15; i += 1) {
    const u = await w.user();
    for (const s of [{}, { branch: A }, { activity: ID.activity(1) }]) if (g.bool()) await w.grant(u, await w.role(keys.filter(() => g.bool())), s);
    if (g.bool()) await w.exception(u, g.pick(['pos.sell', 'orders.view']), 'deny', { branch: B });
    people.push(u);
  }
  const answers = async (x) => {
    const out = [];
    for (const u of [w.OWNER, ...people]) for (const k of keys) for (const t of [{}, { branch: A }, { branch: B }, { warehouse: ID.warehouse(1) }]) out.push(await x.decide(u, k, t));
    return out;
  };
  const before = await answers(w);
  assert.ok(new Set(before).size >= 3);
  const run = (bin, args) => {
    const r = spawnSync(path.join(process.env.PGV2_BIN, process.platform === 'win32' ? `${bin}.exe` : bin), args, { env: cleanEnv(), encoding: 'utf8', maxBuffer: 64 << 20 });
    assert.equal(r.status, 0, r.stderr);
  };
  const file = path.join(process.env.PGV2_TMP, 'p35.sql');
  run('pg_dump', ['-h', HOST, '-p', String(PORT), '-U', 'qayd_backup', '--exclude-schema=app_secret', '--exclude-schema=ext', '--exclude-schema=test_fixture', '-f', file, w.name]);
  const dst = await database({ bare: true });
  run('psql', ['-h', HOST, '-p', String(PORT), '-U', 'postgres', '-d', dst.name, '-Xq', '-f', file]);
  await adminCommand('ensure-key', { port: PORT, database: dst.name });
  const r = await attach(dst);
  assert.deepEqual(await answers(r), before);
  for (const t of ['permissions', 'roles', 'role_permissions', 'role_limits', 'role_grants', 'permission_exceptions', 'sod_rules']) {
    const sum = async (c) => (await c.query(`SELECT count(*)::int AS n, md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM app.${t} x`)).rows[0];
    assert.deepEqual(await sum(dst.su), await sum(w.su), t);
  }
  assert.equal(await r.can(people[0], 'pos.sell', { branch: A }), before[keys.length * 4 + 1] === 'ok');
  await fails(dst.su.query('UPDATE app.role_grants SET revoked_at = now() WHERE company_id = $1 AND role_id = $2', [ID.company(1), ROLE.owner]), '23514', 'company_has_owner');
  await fails(dst.su.query("UPDATE app.roles SET name = 'x' WHERE company_id IS NULL"), '42501');
  // عروض ملكية ونقل مفتوحة تُغلق
  const u = people[0];
  await dst.su.query("INSERT INTO app.ownership_offers (id, company_id, from_membership_id, to_membership_id, expires_at) VALUES (gen_random_uuid(), $1, $2, $3, now() + interval '1 hour')", [ID.company(1), w.OWNER.membership, u.membership]);
  await dst.su.query("INSERT INTO app.company_transfers (id, company_id, from_group_id, to_group_id, requested_by, expires_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, now() + interval '1 hour')", [ID.company(1), uid(1), uid(2), ID.user(1)]);
  await adminCommand('post-restore', { port: PORT, database: dst.name });
  assert.deepEqual((await dst.su.query("SELECT (SELECT count(*) FROM app.ownership_offers WHERE cancelled_at IS NULL)::int AS o, (SELECT count(*) FROM app.company_transfers WHERE status = 'pending')::int AS t")).rows[0], { o: 0, t: 0 });
});

test('P36 حقن ونصوص غريبة في مسارات GET ومعاملاتها', async () => {
  const { w, member } = await site();
  const c = await member('owner');
  const evil = ["'; DROP TABLE app.branches; --", "' OR '1'='1", '%00', '%27%20OR%201=1', '../../etc/passwd', '%2e%2e%2f', '${7*7}', '$1', 'null', 'undefined', '[object Object]', 'A'.repeat(300), '%F0%9F%98%80', uid(1).toUpperCase(), `{${uid(1)}}`, uid(1).replaceAll('-', ''), '00000000-0000-0000-0000-000000000000'];
  const dump = async () => (await w.su.query('SELECT (SELECT count(*) FROM app.branches)::int AS b, (SELECT count(*) FROM app.role_grants)::int AS g, (SELECT count(*) FROM app.permissions)::int AS p')).rows[0];
  const before = await dump();
  let n = 0;
  for (const p of Object.keys(COMPANY_READS)) {
    for (const v of evil) {
      const urls = [`${fill(p).replace(ID.company(1), encodeURIComponent(v))}`, `${fill(p)}?after=${v}`, `${fill(p)}?after=${encodeURIComponent(v)}&after=${uid(1)}`, `${fill(p)}?x=${encodeURIComponent(v)}`];
      if (p.includes('{member}')) urls.push(fill(p, { member: encodeURIComponent(v) }));
      if (p.includes('{role}')) urls.push(fill(p, { role: encodeURIComponent(v) }));
      if (p.includes('{product}')) urls.push(fill(p, { product: encodeURIComponent(v) }));
      if (p.includes('{warehouse}')) urls.push(fill(p, { warehouse: encodeURIComponent(v) }));
      if (p.includes('{document}')) urls.push(fill(p, { document: encodeURIComponent(v) }));
      if (p.includes('{reservation}')) urls.push(fill(p, { reservation: encodeURIComponent(v) }));
      if (p.includes('/customer-lookup')) urls.push(`${fill(p)}?phone=${encodeURIComponent(v)}`);
      if (p.includes('/barcodes')) urls.push(`${fill(p)}?code=${encodeURIComponent(v)}`);
      for (const u of urls) {
        const r = await c.get(u.replace(/ /g, '%20'), { 'if-none-match': v.replace(/[^\x20-\x7e]/g, '') });
        assert.ok(r.status < 500, `${u}: ${r.status}`);
        assert.doesNotMatch(r.text, /syntax|relation|PL\/pgSQL|node_modules|at .*\.js|invalid input/i, u);
        n += 1;
      }
    }
  }
  assert.ok(n > 600, `${n}`);
  assert.deepEqual(await dump(), before);
  must(await c.get(`${base()}/branches?after=x`), 422);
  must(await c.get(`${base()}/members/x/grants`), 404);
  assert.equal(must(await c.get('/companies/x/branches'), 403).body.error, 'COMPANY_FORBIDDEN');
  must(await c.post(`${base()}/branches`), 404); // لا كتابة بعد
  must(await w && await c.raw('HEAD', `/api/v2${base()}/branches`), 404);
  const anon = await startApp({ db: { name: w.name, su: w.su } });
  for (const p of Object.keys(COMPANY_READS)) must(await anon.client().get(fill(p)), 401);
});
