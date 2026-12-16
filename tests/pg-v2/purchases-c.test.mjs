// R6-4 الجزء ج: مزوّد Dinarix (C1–C5)، تكلفة الإحلال وتنبيه الهامش (C6–C8)، تقارير المشتريات (C9)، وتقسيم مفاتيح procurement.* (C10).
// كل اختبار من شركة جديدة فارغة، والمزوّد بمحوّل وهمي (لا شبكة).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';
import { runFeed } from '../../server/v2/integrations/fx-feed/feed.js';
import { MATRIX, PROCUREMENT_KEYS } from '../../frontend/app/js/permission-matrix.js';

const rid = (r) => must(r, 200).body.result.id;
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
const num = (x) => (x === null || x === undefined ? null : Number(x));
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const ROLE_ID = { owner: 1, company_manager: 2, branch_manager: 3, accountant: 4, cashier: 5, warehouse_keeper: 6, purchasing_officer: 9 };
const roleId = (k) => `00000000-0000-7000-9000-00000000000${ROLE_ID[k]}`;

async function fresh(name) {
  const app = await startApp();
  const su = app.su;
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name, ...SPEC }));
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload, extra = {}) => owner.run(type, payload, { company, ...extra });
  const get = (path) => owner.get(`/companies/${company}${path}`);
  const one = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows[0];
  const branch = (await one('SELECT id FROM app.branches WHERE company_id = $1')).id;
  const wh = (await one('SELECT id FROM app.warehouses WHERE company_id = $1')).id;
  const activity = (await one('SELECT id FROM app.activities WHERE company_id = $1')).id;
  const day = async (offset = 0) => (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [offset])).rows[0].d;
  const today = await day();
  const party = async (pname) => rid(await run('parties.create', { kind: 'organization', name: pname, roles: ['supplier'] }));
  const product = async (pname, price = 10) => {
    const p = rid(await run('catalog.create_product', { kind: 'goods', name: pname, unit: 'قطعة', activity, price, options: [], variants: [{ values: [] }] }));
    return (await one('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [p])).id;
  };
  const netRole = async (role) => {
    const acc = (await one('SELECT account_id FROM app.account_determination WHERE company_id = $1 AND role = $2 ORDER BY valid_from DESC LIMIT 1', [role])).account_id;
    return num((await one('SELECT coalesce(sum(amount), 0) AS b FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [acc])).b);
  };
  const counts = async () => one(`SELECT (SELECT count(*) FROM app.journal_entries WHERE company_id = $1)::int AS entries,
    (SELECT count(*) FROM app.stock_movements WHERE company_id = $1)::int AS moves, (SELECT count(*) FROM app.audit_events WHERE company_id = $1)::int AS audit`);
  /** مستخدم بدور جاهز في هذه الشركة (عضوية + منح بنطاق اختياري). */
  const staff = async (role, scope = {}) => {
    const c = await app.user(`s${crypto.randomUUID().slice(0, 8)}@x.test`);
    await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES (gen_random_uuid(), $1, $2, 'active')", [company, c.id]);
    await su.query(`INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, warehouse_id, granted_by)
      SELECT gen_random_uuid(), m.company_id, m.id, $3, $4, $5, $6 FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $2`,
    [company, c.id, roleId(role), scope.branch ?? null, scope.warehouse ?? null, owner.id]);
    await su.query('UPDATE app.sessions SET reauth_at = now(), mfa_at = now() WHERE user_id = $1', [c.id]);
    c.run = (type, payload) => c.post(`/companies/${company}/commands/${type}`, { operationId: v7(), version: 1, payload });
    c.read = (path) => c.get(`/companies/${company}${path}`);
    return c;
  };
  const usd = async (market = 7, currency = 'USD') => {
    must(await run('fx.set_policy', { currency, rate_type: 'market', max_deviation_pct: 5, max_age_hours: 720 }), 200);
    if (market === null) return;
    const id = rid(await run('fx.enter', { currency, rate_type: 'market', rate: String(market), effective_at: new Date(Date.now() - 6 * 86400000).toISOString() }));
    must(await run('fx.approve', { rate: id, decision: 'approve', reason: 'اعتماد سعر' }), 200);
  };
  return { app, su, owner, company, run, get, one, branch, wh, activity, day, today, party, product, netRole, counts, staff, usd };
}

/** محوّل وهمي: يعيد ما يُعطى له، أو يرمي بالرمز المعطى. */
const fake = (reply) => ({ source: 'dinarix', fetchDaily: async () => { if (reply instanceof Error) throw reply; return reply; } });
const at = (date, hm = '08:00') => new Date(`${date}T${hm}:00+02:00`);

test('PC1 Dinarix: بلا مفتاح لا شيء ينكسر، الخطة المدفوعة تضيف EUR/GBP، المعدن في الكاش لا في fx_rates، والمقترح بسعر البيع معلّق بلا قيد ويحلّ محل الأقدم', async () => {
  const { app, su, company, run, get, one, day, counts, usd } = await fresh('مشتريات ج1');
  await usd(7);
  await usd(null, 'EUR');
  const pool = app.worker.pool;
  const d = [await day(-4), await day(-3), await day(-2), await day(-1)];
  const before = await counts();

  // 1) قبل 06:00 لا جلب، وبلا مفتاح: لقطة no_key ولا مقترح ولا خطأ
  assert.equal(await runFeed({ pool, adapter: fake(null), apiKey: 'k', now: at(d[0], '05:30') }), null);
  assert.deepEqual(await runFeed({ pool, adapter: fake(null), now: at(d[0]) }), { status: 'no_key', proposals: 0 });
  assert.equal(await runFeed({ pool, adapter: fake(null), now: at(d[0], '09:00') }), null, 'لا إعادة في اليوم نفسه بعد no_key');
  {
    const feed = must(await get('/fx-feed'), 200).body;
    assert.equal(feed.last_attempt.status, 'no_key');
    assert.equal(feed.snapshot, null);
  }

  // 2) الخطة المجانية: USD وذهب. المقترح = سعر البيع، market، معلّق بلا مدخِل، والذهب لا يدخل fx_rates
  const free = { asOf: d[1], quotes: [{ code: 'USD', kind: 'currency', buy: 7.1, sell: 7.2 }, { code: 'XAU', kind: 'metal', buy: 400, sell: 410 }] };
  assert.deepEqual(await runFeed({ pool, adapter: fake(free), apiKey: 'k', now: at(d[1]) }), { status: 'ok', proposals: 1 });
  {
    const r = await one("SELECT * FROM app.fx_rates WHERE company_id = $1 AND source = 'dinarix'");
    assert.equal(r.currency, 'USD');
    assert.equal(r.rate_type, 'market');
    assert.equal(num(r.rate), 7.2);
    assert.equal(r.status, 'pending');
    assert.equal(r.entered_by, null);
    assert.equal(r.source_ref.side, 'sell');
    assert.equal(r.second_required, false, 'فرق 2.9% تحت حد السياسة 5%');
    assert.equal((await one("SELECT count(*)::int AS n FROM app.fx_rates WHERE company_id = $1 AND currency IN ('XAU', 'XAG')")).n, 0);
    assert.equal((await su.query("SELECT count(*)::int AS n FROM app.fx_feed_quotes WHERE code = 'XAU' AND kind = 'metal'")).rows[0].n, 1);
  }
  // اليوم نفسه بالتاريخ نفسه لا يُعاد
  assert.equal(await runFeed({ pool, adapter: fake(free), apiKey: 'k', now: at(d[1], '12:00') }), null);

  // 3) فشل المصدر لا يرمي: لقطة failed برمزها، والمحاولة تعود في اليوم نفسه
  const err = Object.assign(new Error('boom'), { code: 'http_503' });
  assert.deepEqual(await runFeed({ pool, adapter: fake(err), apiKey: 'k', now: at(d[2]) }), { status: 'failed', proposals: 0 });
  assert.equal((await su.query("SELECT error_code FROM app.fx_feed_snapshots WHERE status = 'failed' ORDER BY fetched_at DESC LIMIT 1")).rows[0].error_code, 'HTTP_503');
  // رد مشوّه (رمز مكرر) يُرفض قبل الحفظ
  const dup = { asOf: d[2], quotes: [{ code: 'USD', kind: 'currency', sell: 7 }, { code: 'USD', kind: 'currency', sell: 8 }] };
  assert.deepEqual(await runFeed({ pool, adapter: fake(dup), apiKey: 'k', now: at(d[2], '08:30') }), { status: 'failed', proposals: 0 });

  // 4) الخطة المدفوعة: EUR وGBP جديدتان. EUR لها سياسة ⇒ مقترح؛ GBP بلا سياسة ⇒ في الكاش فقط. USD الجديد يحل محل المعلّق
  const paid = { asOf: d[2], quotes: [{ code: 'USD', kind: 'currency', buy: 7.25, sell: 7.3 }, { code: 'EUR', kind: 'currency', buy: 7.9, sell: 8 },
    { code: 'GBP', kind: 'currency', buy: 9, sell: 9.1 }, { code: 'XAU', kind: 'metal', buy: 401, sell: 411 }] };
  assert.deepEqual(await runFeed({ pool, adapter: fake(paid), apiKey: 'k', now: at(d[2], '09:00') }), { status: 'ok', proposals: 2 });
  {
    const pend = (await su.query("SELECT currency, rate FROM app.fx_rates WHERE company_id = $1 AND source = 'dinarix' AND status = 'pending' ORDER BY currency", [company])).rows;
    assert.deepEqual(pend.map((r) => [r.currency, num(r.rate)]), [['EUR', 8], ['USD', 7.3]], 'مقترح معلّق واحد لكل عملة');
    assert.equal((await one("SELECT count(*)::int AS n FROM app.fx_rates WHERE company_id = $1 AND source = 'dinarix' AND status = 'rejected'")).n, 1);
    const feed = must(await get('/fx-feed'), 200).body;
    assert.equal(feed.snapshot.as_of, d[2]);
    const q = Object.fromEntries(feed.quotes.map((x) => [x.code, x]));
    assert.equal(q.GBP.has_policy, false);
    assert.equal(q.GBP.pending, null);
    assert.equal(q.EUR.has_policy, true);
    assert.equal(num(q.EUR.pending.rate), 8);
    assert.equal(q.XAU.kind, 'metal');
  }

  // 5) إيقاف المقترح للشركة: يوم جديد بلا مقترحات
  const settingsV = (await one('SELECT version FROM app.fx_feed_settings WHERE company_id = $1'))?.version;
  must(await run('fx.feed_settings', { enabled: false, ...(settingsV ? { version: settingsV } : {}) }), 200);
  const next = { ...paid, asOf: d[3], quotes: paid.quotes.map((x) => ({ ...x, sell: x.sell + 0.1 })) };
  assert.deepEqual(await runFeed({ pool, adapter: fake(next), apiKey: 'k', now: at(d[3]) }), { status: 'ok', proposals: 0 });
  // المعدن ليس عملة: XAU مطلوبة عملةً ⇒ 422
  must(await run('fx.feed_settings', { enabled: true, currencies: ['XAU'], version: (await one('SELECT version FROM app.fx_feed_settings WHERE company_id = $1')).version }), 422);

  // 6) الاعتماد يمر بشاشة العملات: المقترح يصير السعر المعتمد بمصدره، ولا قيد ولا حركة مخزون طوال الدورة
  const usdPending = (await one("SELECT id FROM app.fx_rates WHERE company_id = $1 AND source = 'dinarix' AND status = 'pending' AND currency = 'USD'")).id;
  must(await run('fx.approve', { rate: usdPending, decision: 'approve', reason: 'سعر السوق اليوم' }), 200);
  const feed = must(await get('/fx-feed'), 200).body;
  const usdQ = feed.quotes.find((x) => x.code === 'USD');
  assert.equal(usdQ.approved.source, 'dinarix');
  assert.equal(num(usdQ.approved.rate), 7.3);
  const after = await counts();
  assert.equal(after.entries, before.entries, 'المزوّد لا يمس القيود');
  assert.equal(after.moves, before.moves);
  // لا مفتاح ولا نص خطأ في القاعدة
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.fx_feed_snapshots WHERE error_code !~ '^[A-Z0-9_]+$'")).rows[0].n, 0);
  no500(app);
});

test('PC2 تكلفة الإحلال: آخر شراء × سعر الموازي المعتمد + نصيب التكاليف الإضافية، التنبيه تحت الحد، وبلا شراء no_purchase، والقراءة لا تكتب شيئاً', async () => {
  const { app, run, get, one, branch, wh, today, party, product, counts, usd } = await fresh('مشتريات ج2');
  await usd(7);
  const sup = await party('مورد الإحلال');
  const ship = await party('ناقل');
  const vUsd = await product('شاحن', 20);
  const vLyd = await product('سماعة', 150);
  const vNone = await product('حافظة', 5);

  // فاتورة USD بسعر موازٍ (الأساس market = 7): 10 × 2$ ⇒ تكلفة الإحلال 14 والسعر 20 ⇒ هامش 30% فوق 25%
  must(await run('purchases.post', { invoice: rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, currency: 'USD', rate_basis: 'market', lines: [{ variant: vUsd, qty: 10, price: 2 }] })), version: 1 }), 200);
  // فاتورة دينار 10 × 100 + تكلفة إضافية 200 بالقيمة ⇒ 100 + 20 = 120 والسعر 150 ⇒ هامش 20% تحت 25% ⇒ تنبيه
  const inv = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: vLyd, qty: 10, price: 100 }] }));
  must(await run('purchases.post', { invoice: inv, version: 1 }), 200);
  must(await run('lc.post', { landed_cost: rid(await run('lc.save', { branch, date: today, invoices: [inv], lines: [{ cost_type: 'freight', party: ship, settlement: 'credit', currency: 'LYD', amount: 200, method: 'value' }] })), version: 1 }), 200);

  const before = await counts();
  const all = must(await get('/replacement-costs'), 200).body;
  const by = Object.fromEntries(all.items.map((r) => [r.id, r]));
  assert.equal(by[vUsd].status, 'ok');
  assert.equal(num(by[vUsd].unit_tx), 2);
  assert.equal(num(by[vUsd].rate_used), 7);
  assert.equal(num(by[vUsd].replacement), 14);
  assert.equal(num(by[vUsd].margin_pct), 30);
  assert.equal(by[vUsd].alert, false);
  assert.equal(num(by[vLyd].landed_unit), 20);
  assert.equal(num(by[vLyd].replacement), 120);
  assert.equal(num(by[vLyd].margin_pct), 20);
  assert.equal(by[vLyd].alert, true);
  assert.equal(by[vNone].status, 'no_purchase');
  assert.equal(by[vNone].replacement, null);
  assert.equal(by[vNone].alert, false);

  // فلتر التنبيهات وحده، والبحث بالاسم
  assert.deepEqual(must(await get('/replacement-costs?alerts=only'), 200).body.items.map((r) => r.id), [vLyd]);
  assert.deepEqual(must(await get(`/replacement-costs?q=${encodeURIComponent('شاحن')}`), 200).body.items.map((r) => r.id), [vUsd]);
  must(await get('/replacement-costs?alerts=all'), 422);

  // ارتفاع الموازي إلى 7.3 (داخل حد الانحراف) بعد اعتماده ⇒ 14.6 وهامش 27% بلا تنبيه؛ ورفع حد التنبيه في إعدادات الفاتورة إلى 30% ⇒ تنبيه
  const r73 = rid(await run('fx.enter', { currency: 'USD', rate_type: 'market', rate: '7.3', effective_at: new Date(Date.now() - 3600000).toISOString() }));
  must(await run('fx.approve', { rate: r73, decision: 'approve', reason: 'اعتماد' }), 200);
  { const r = must(await get(`/replacement-costs?variant=${vUsd}`), 200).body.items[0]; assert.equal(num(r.replacement), 14.6); assert.equal(num(r.margin_pct), 27); assert.equal(r.alert, false); }
  must(await run('invoice_settings.set', { kind: 'purchase_invoice', settings: { margin_alert_pct: 30 } }), 200);
  { const r = must(await get(`/replacement-costs?variant=${vUsd}`), 200).body.items[0]; assert.equal(num(r.alert_pct), 30); assert.equal(r.alert, true); }
  must(await run('invoice_settings.set', { kind: 'purchase_invoice', version: (await one("SELECT version FROM app.document_ui_settings WHERE company_id = $1 AND doc_kind = 'purchase_invoice'")).version, settings: { margin_alert_pct: 101 } }), 422);

  // القراءة لا تكتب قيداً ولا حركة (الاعتماد والإعداد فقط يكتبان أثراً تدقيقياً)
  const after = await counts();
  assert.equal(after.entries, before.entries);
  assert.equal(after.moves, before.moves);
  no500(app);
});

test('PC3 التقارير: مستلَم لم يُفوتر = رصيد grni، الفروق مع مرتجع = حركة purchase_variance، التكاليف الإضافية، الموردون والأصناف والأوامر المفتوحة', async () => {
  const { app, run, get, branch, wh, today, party, product, netRole } = await fresh('مشتريات ج3');
  const sup = await party('مورد التقارير');
  const ship = await party('ناقل');
  const v = await product('كابل', 200);
  const w = await product('مقبس', 50);

  // أمر شراء 10 واستلام 4 دون فاتورة ⇒ أمر مفتوح بباقي 6، ومستلم غير مفوتر 4 × 20 = 80
  const po = rid(await run('po.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: w, qty: 10, price: 20 }] }));
  must(await run('po.approve', { order: po, version: 1 }), 200);
  const gr = rid(await run('gr.save', { branch, warehouse: wh, supplier: sup, order: po, date: today, lines: [{ variant: w, order_line: 1, qty: 4, price: 20 }] }));
  must(await run('gr.post', { receipt: gr, version: 1 }), 200);

  // فاتورة 10 × 100 + تكلفة 200 ثم مرتجع قطعتين ⇒ فرق 40 على purchase_variance
  const inv = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 10, price: 100 }] }));
  must(await run('purchases.post', { invoice: inv, version: 1 }), 200);
  const lc = rid(await run('lc.save', { branch, date: today, invoices: [inv], lines: [{ cost_type: 'freight', party: ship, settlement: 'credit', currency: 'LYD', amount: 200, method: 'value' }] }));
  must(await run('lc.post', { landed_cost: lc, version: 1 }), 200);
  const pr = rid(await run('purchase_returns.save', { invoice: inv, date: today, reason: 'عيب', lines: [{ invoice_line_no: 1, qty: 2 }] }));
  must(await run('purchase_returns.post', { return: pr, version: 1 }), 200);

  const rep = async (k, qs = '') => must(await get(`/purchase-reports/${k}${qs}`), 200).body;
  const sum = (items, f) => Math.round(items.reduce((s, r) => s + Number(r[f]), 0) * 1000) / 1000;

  const grni = await rep('grni');
  assert.equal(grni.items.length, 1);
  assert.equal(num(grni.items[0].open_qty), 4);
  assert.equal(grni.items[0].bucket, '0-30');
  assert.equal(sum(grni.items, 'open_base'), -(await netRole('grni')), 'مجموع التقرير = رصيد بضاعة مستلمة لم تُفوتر');

  const vars = await rep('variances', `?from=${today}&to=${today}`);
  assert.equal(sum(vars.items, 'amount'), await netRole('purchase_variance'));
  assert.equal(sum(vars.items, 'amount'), 40);
  assert.deepEqual(vars.items.map((r) => r.source_type), ['purchase_return']);

  const lcs = await rep('landed-costs');
  assert.equal(lcs.items.length, 1);
  assert.equal(num(lcs.items[0].total_base), 200);

  const bySup = await rep('by-supplier', `?from=${today}&to=${today}`);
  assert.equal(bySup.items.length, 1);
  assert.equal(bySup.items[0].id, sup);
  assert.equal(num(bySup.items[0].total_base), 1000);
  assert.equal(num(bySup.items[0].returns_base), 200);
  assert.equal(num(bySup.items[0].net_base), 800);

  const byItem = await rep('by-item', `?supplier=${sup}`);
  assert.deepEqual(byItem.items.map((r) => [r.id, num(r.qty_base)]), [[v, 10]]);

  const open = await rep('open-orders');
  assert.equal(open.items.length, 1);
  assert.equal(num(open.items[0].remaining_qty), 6);
  assert.equal(num(open.items[0].remaining_tx), 120);
  assert.equal(open.next, null);

  // فوترة قطعة من الإذن ⇒ يبقى 3 بقيمة 60 (القيمة بنسبة غير المفوتر لا كاملة)، والمجموع ما زال رصيد grni
  must(await run('purchases.post', { invoice: rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today,
    lines: [{ variant: w, qty: 1, price: 20, receipt: gr, receipt_line: 1 }] })), version: 1 }), 200);
  const grni2 = await rep('grni');
  assert.deepEqual(grni2.items.map((r) => [num(r.open_qty), num(r.open_base)]), [[3, 60]]);
  assert.equal(sum(grni2.items, 'open_base'), -(await netRole('grni')));

  // فلتر خاطئ ⇒ 422
  must(await get('/purchase-reports/by-supplier?from=2026-02-30'), 422);
  no500(app);
});

test('PC4 تقسيم المفاتيح: أمين المخزن يستلم ويحفظ مسودة المرتجع ولا يرحّلها ولا يفوتر، ومسؤول المشتريات يرحّل، وكل أمر بمفتاحه', async () => {
  const { app, run, branch, wh, today, party, product, staff, one } = await fresh('مشتريات ج4');
  const sup = await party('مورد الصلاحيات');
  const v = await product('مسمار', 5);
  const inv = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 10, price: 3 }] }));
  must(await run('purchases.post', { invoice: inv, version: 1 }), 200);

  const keeper = await staff('warehouse_keeper', { warehouse: wh });
  const buyer = await staff('purchasing_officer');

  // أمين المخزن: مسودة المرتجع نعم، الترحيل لا، والفاتورة وأمر الشراء لا، والاستلام نعم
  const draft = rid(await keeper.run('purchase_returns.save', { invoice: inv, date: today, reason: 'كسر في النقل', lines: [{ invoice_line_no: 1, qty: 1 }] }));
  must(await keeper.run('purchase_returns.post', { return: draft, version: 1 }), 403);
  must(await keeper.run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 1, price: 3 }] }), 403);
  must(await keeper.run('po.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 1, price: 3 }] }), 403);
  must(await keeper.run('gr.post', { receipt: rid(await keeper.run('gr.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 2, price: 3 }] })), version: 1 }), 200);
  // ويرى المرتجعات والفواتير (لاختيار ما يُرجع) ولا يرى تقارير المشتريات ولا تكلفة الإحلال
  must(await keeper.read('/purchase-returns'), 200);
  must(await keeper.read('/purchase-invoices'), 200); // يختار الفاتورة ليُرجع منها
  must(await keeper.read('/purchase-reports/grni'), 403);
  must(await keeper.read('/replacement-costs'), 403);

  // مسؤول المشتريات يرحّل مسودة أمين المخزن، ويفوتر، ويرى التقارير وتكلفة الإحلال، ولا يغيّر إعداد الموازي
  must(await buyer.run('purchase_returns.post', { return: draft, version: 1 }), 200);
  assert.equal((await one('SELECT status FROM app.purchase_returns WHERE company_id = $1 AND id = $2', [draft])).status, 'posted');
  must(await buyer.run('purchases.post', { invoice: rid(await buyer.run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 1, price: 3 }] })), version: 1 }), 200);
  must(await buyer.read('/purchase-reports/by-supplier'), 200);
  must(await buyer.read('/replacement-costs'), 200);
  must(await buyer.run('fx.feed_settings', { enabled: false }), 403);

  // كل أمر مشتريات مسجّل بمفتاحه الوظيفي
  const keys = Object.fromEntries((await app.su.query("SELECT type, permission FROM app.command_types WHERE type ~ '^(po|gr|purchases|lc|purchase_returns)\\.'")).rows.map((r) => [r.type, r.permission]));
  for (const [t, k] of Object.entries(keys)) {
    const want = { po: 'procurement.order', gr: 'procurement.receive', purchases: 'procurement.invoice', lc: 'procurement.landed_cost' }[t.split('.')[0]]
      ?? (/\.(post|reverse)$/.test(t) ? 'procurement.return' : 'procurement.return_draft');
    assert.equal(k, want, t);
  }
  no500(app);
});

test('PC5 مصفوفة الواجهة = قوالب الأدوار في القاعدة، والمفاتيح الجديدة بنطاقها', async () => {
  const app = await startApp();
  const rows = (await app.su.query(`SELECT r.key AS role, rp.permission_key AS k FROM app.roles r JOIN app.role_permissions rp ON rp.role_id = r.id
    WHERE r.key = ANY ($1) AND rp.permission_key = ANY ($2)`, [Object.keys(MATRIX), PROCUREMENT_KEYS.map(([k]) => k)])).rows;
  const db = {};
  for (const r of rows) (db[r.role] ??= []).push(r.k);
  for (const [role, keys] of Object.entries(MATRIX)) assert.deepEqual([...(db[role] ?? [])].sort(), [...keys].sort(), role);
  const scope = Object.fromEntries((await app.su.query("SELECT key, finest_scope FROM app.permissions WHERE key ~ '^procurement\\.(order|receive|invoice|landed_cost|return_draft)$'")).rows.map((r) => [r.key, r.finest_scope]));
  assert.deepEqual(scope, { 'procurement.order': 'branch', 'procurement.receive': 'warehouse', 'procurement.invoice': 'branch', 'procurement.landed_cost': 'branch', 'procurement.return_draft': 'warehouse' });
});
