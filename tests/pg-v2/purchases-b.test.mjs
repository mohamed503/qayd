// R6-4 الجزء ب: أوامر الشراء، أذونات الاستلام، المطابقة الثلاثية (§11)، التكاليف الإضافية (IAS 2 + B5 + Q11)، ومرتجع المشتريات.
import assert from 'node:assert/strict';
import test from 'node:test';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const rid = (r) => must(r, 200).body.result.id;
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
const num = (x) => (x === null || x === undefined ? null : Number(x));
const why = (r, status, error) => { const b = must(r, status).body; assert.equal(b.error, error, JSON.stringify(b)); return b.details ?? {}; };
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);

async function fresh(name) {
  const app = await startApp();
  const su = app.su;
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name, ...SPEC }));
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload, extra = {}) => owner.run(type, payload, { company, ...extra });
  const get = (path) => owner.get(`/companies/${company}${path.replace(/[^\x20-\x7e]+/g, encodeURIComponent)}`);
  const one = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows[0];
  const all = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows;
  const branch = (await one('SELECT id FROM app.branches WHERE company_id = $1')).id;
  const wh = (await one('SELECT id FROM app.warehouses WHERE company_id = $1')).id;
  const activity = (await one('SELECT id FROM app.activities WHERE company_id = $1')).id;
  const day = async (offset = 0) => (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [offset])).rows[0].d;
  const today = await day();
  const mfa = (on) => su.query('UPDATE app.sessions SET mfa_at = CASE WHEN $2 THEN now() END, reauth_at = now() WHERE user_id = $1', [owner.id, on]);
  const party = async (pname) => rid(await run('parties.create', { kind: 'organization', name: pname, roles: ['supplier'] }));
  const product = async (pname, extra = {}) => {
    const p = rid(await run('catalog.create_product', { kind: 'goods', name: pname, unit: 'قطعة', activity, price: 10, options: [], variants: [{ values: [] }], ...extra }));
    return (await one('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [p])).id;
  };
  const onHand = async (variant, warehouse = null) => {
    if (warehouse) return num((await one('SELECT coalesce(sum(on_hand), 0) AS q FROM app.stock_balances WHERE company_id = $1 AND variant_id = $2 AND warehouse_id = $3', [variant, warehouse])).q);
    return num((await one('SELECT coalesce(sum(on_hand), 0) AS q FROM app.stock_balances WHERE company_id = $1 AND variant_id = $2', [variant])).q);
  };
  const stockVal = async (variant, warehouse = null) => {
    if (warehouse) return num((await one('SELECT coalesce(sum(value), 0) AS v FROM app.stock_balances WHERE company_id = $1 AND variant_id = $2 AND warehouse_id = $3', [variant, warehouse])).v);
    return num((await one('SELECT coalesce(sum(value), 0) AS v FROM app.stock_balances WHERE company_id = $1 AND variant_id = $2', [variant])).v);
  };
  const accountByRole = async (role) => (await one('SELECT account_id FROM app.account_determination WHERE company_id = $1 AND role = $2 ORDER BY valid_from DESC LIMIT 1', [role])).account_id;
  const netRole = async (role) => {
    const acc = await accountByRole(role);
    return num((await one('SELECT coalesce(sum(amount), 0) AS b FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [acc])).b);
  };
  const usd = async ({ type = 'market', official = 5, market = 7 } = {}) => {
    must(await run('fx.set_policy', { currency: 'USD', rate_type: type, max_deviation_pct: 5, max_age_hours: 720 }), 200);
    for (const [t, r] of [['official', official], ['market', market]]) {
      const id = rid(await run('fx.enter', { currency: 'USD', rate_type: t, rate: String(r), effective_at: new Date(Date.now() - 3 * 86400000).toISOString() }));
      must(await run('fx.approve', { rate: id, decision: 'approve', reason: 'اعتماد سعر اليوم' }), 200);
    }
  };
  /** صرف مخزني سريع (إتلاف/بيع تجريبي) لمحاكاة خروج جزء من الكمية. */
  const issueOut = async (variant, warehouse, qty) => {
    must(await run('stock.dispose', { warehouse, kind: 'damage', lines: [{ variant, qty }], reason: 'صرف اختباري' }), 200);
  };
  return { app, su, owner, company, run, get, one, all, branch, wh, activity, day, today, mfa, party, product, onHand, stockVal, accountByRole, netRole, usd, issueOut };
}

test('PB1 أمر الشراء وأذن الاستلام: الاعتماد بلا قيد/مخزون، الاستلام الجزئي والكلي وإغلاق الأمر تلقائياً ويدوياً، الاستلام المستقل، والعكس بالرمز', async () => {
  const { app, run, get, one, branch, wh, today, mfa, party, product, onHand, stockVal, netRole, usd } = await fresh('مشتريات ب1');
  await usd({ type: 'market', official: 5, market: 7 });
  const sup = await party('مورد الأوامر');
  const v = await product('زيت محرك');

  // 1) أمر شراء مسودة ثم اعتماد
  const poId = rid(await run('po.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 10, price: 20 }] }));
  const poDraft = must(await get(`/purchase-orders/${poId}`), 200).body;
  assert.equal(poDraft.status, 'draft');
  must(await run('po.approve', { order: poId, version: 1 }), 200);
  const poApp = must(await get(`/purchase-orders/${poId}`), 200).body;
  assert.equal(poApp.status, 'approved');
  assert.match(poApp.number, /-PO-\d{4}-000001$/);
  // أمر الشراء لا يُنشئ قيداً ولا حركة مخزون
  assert.equal(await onHand(v), 0);
  assert.equal(await netRole('grni'), 0);

  // 2) استلام جزئي 4 قطع من أصل 10
  const gr1 = rid(await run('gr.save', { branch, warehouse: wh, supplier: sup, order: poId, date: today, lines: [{ variant: v, order_line: 1, qty: 4, price: 20 }] }));
  must(await run('gr.post', { receipt: gr1, version: 1 }), 200);
  assert.equal(await onHand(v), 4);
  assert.equal(await stockVal(v), 80);
  // قيد الاستلام: مدين مخزون 80 / دائن بضاعة لم تُفوتر 80 (رصيد grni الدائن = -80)
  assert.equal(await netRole('grni'), -80);
  { const poPart = must(await get(`/purchase-orders/${poId}`), 200).body; assert.equal(poPart.status, 'approved'); assert.equal(num(poPart.lines[0].received_qty), 4); }

  // 3) تجاوز كمية أمر الشراء (المتبقي 6 والمطلوب 7) يُرفض بـ OVER_RECEIPT
  const grOver = rid(await run('gr.save', { branch, warehouse: wh, supplier: sup, order: poId, date: today, lines: [{ variant: v, order_line: 1, qty: 7, price: 20 }] }));
  assert.equal(why(await run('gr.post', { receipt: grOver, version: 1 }), 409, 'STATE_CONFLICT').reason, 'OVER_RECEIPT');
  must(await run('gr.delete', { receipt: grOver, version: 1 }), 200);

  // 4) استلام الباقي (6 قطع) يُغلق الأمر تلقائياً
  const gr2 = rid(await run('gr.save', { branch, warehouse: wh, supplier: sup, order: poId, date: today, lines: [{ variant: v, order_line: 1, qty: 6, price: 20 }] }));
  must(await run('gr.post', { receipt: gr2, version: 1 }), 200);
  assert.equal(await onHand(v), 10);
  assert.equal(must(await get(`/purchase-orders/${poId}`), 200).body.status, 'closed');

  // 5) عكس الاستلام الثاني: يتطلب رمز MFA ويعيد الأمر إلى partial
  await mfa(false);
  must(await run('gr.reverse', { receipt: gr2, version: 2, reason: 'خطأ في العد' }), 403);
  await mfa(true);
  must(await run('gr.reverse', { receipt: gr2, version: 2, reason: 'خطأ في العد' }), 200);
  assert.equal(await onHand(v), 4);
  assert.equal(await netRole('grni'), -80);
  { const poPart = must(await get(`/purchase-orders/${poId}`), 200).body; assert.equal(poPart.status, 'approved'); assert.equal(num(poPart.lines[0].received_qty), 4); }

  // 6) إغلاق الباقي يدوياً مع سبب
  must(await run('po.close', { order: poId, version: (await one('SELECT version FROM app.purchase_orders WHERE company_id = $1 AND id = $2', [poId])).version, reason: 'المورد اعتذر عن الباقي' }), 200);
  assert.equal(must(await get(`/purchase-orders/${poId}`), 200).body.status, 'closed');

  // 7) استلام مستقل بعملة USD وسعر موازٍ 7
  const grUsd = rid(await run('gr.save', { branch, warehouse: wh, supplier: sup, date: today, currency: 'USD', rate_basis: 'market', lines: [{ variant: v, qty: 2, price: 10 }] }));
  must(await run('gr.post', { receipt: grUsd, version: 1 }), 200);
  const grUsdRead = must(await get(`/purchase-receipts/${grUsd}`), 200).body;
  assert.equal(grUsdRead.currency, 'USD');
  assert.equal(num(grUsdRead.rate), 7);
  assert.equal(num(grUsdRead.total_base), 140);
  assert.equal(await netRole('grni'), -220);

  // 8) بعد فوترته لا يجوز عكس أذن الاستلام (RECEIPT_INVOICED)
  const invId = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 4, price: 20, receipt: gr1, receipt_line: 1 }] }));
  must(await run('purchases.post', { invoice: invId, version: 1 }), 200);
  assert.equal(why(await run('gr.reverse', { receipt: gr1, version: 2, reason: 'محاولة عكس بعد الفوترة' }), 409, 'STATE_CONFLICT').reason, 'RECEIPT_INVOICED');
  no500(app);
});

test('PB2 المطابقة الثلاثية (§11): قائمة السطور المفتوحة، فحص الكمية المجمّعة، سماحية السعر مع السبب والرمز، وفاتورة مختلطة وتوزيع فرق السعر', async () => {
  const { app, run, get, branch, wh, today, mfa, party, product, onHand, stockVal, netRole, issueOut } = await fresh('مشتريات ب2');
  const sup = await party('مورد المطابقة');
  const v1 = await product('مضخة مياه');
  const v2 = await product('فلتر هواء');

  // ضبط سماحية السعر 5%
  must(await run('invoice_settings.set', { kind: 'purchase_invoice', settings: { match_tolerance_pct: 5 } }), 200);

  // استلام 10 مضخات بسعر 100 (إجمالي 1000)
  const grId = rid(await run('gr.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v1, qty: 10, price: 100 }] }));
  must(await run('gr.post', { receipt: grId, version: 1 }), 200);
  assert.equal(await stockVal(v1), 1000);

  // التحقق من list_open_receipt_lines
  const open = must(await get(`/open-receipt-lines?supplier=${sup}`), 200).body.items;
  assert.equal(open.length, 1);
  assert.equal(num(open[0].uninvoiced_qty), 10);

  // فحص RECEIPT_QTY_EXCEEDED حتى لو قُسّمت الكمية على سطرين لنفس receipt_line (6 + 5 = 11 > 10)
  const invOver = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [
    { variant: v1, qty: 6, price: 100, receipt: grId, receipt_line: 1 },
    { variant: v1, qty: 5, price: 100, receipt: grId, receipt_line: 1 },
  ] }));
  assert.equal(why(await run('purchases.post', { invoice: invOver, version: 1 }), 409, 'STATE_CONFLICT').reason, 'RECEIPT_QTY_EXCEEDED');
  must(await run('purchases.delete', { invoice: invOver, version: 1 }), 200);

  // بيع/صرف 4 قطع قبل وصول الفاتورة (يتبقى 6 قطع في المخزون و4 مباعة)
  await issueOut(v1, wh, 4);
  assert.equal(await onHand(v1), 6);
  assert.equal(await stockVal(v1), 600);

  // فاتورة مختلطة: سطر من الاستلام (10 قطع بسعر 110 -> انحراف 10% فوق سماحية 5% -> فرق 100) + سطر مباشر (v2: 2 × 50 = 100)
  const invBad = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [
    { variant: v1, qty: 10, price: 110, receipt: grId, receipt_line: 1 },
    { variant: v2, qty: 2, price: 50 },
  ] }));
  // بلا سبب يُرفض بـ MATCH_PRICE_DEVIATION
  assert.equal(why(await run('purchases.post', { invoice: invBad, version: 1 }), 409, 'STATE_CONFLICT').reason, 'MATCH_PRICE_DEVIATION');

  // مع سبب لكن بلا MFA يُرفض بـ 403
  await mfa(false);
  must(await run('purchases.post', { invoice: invBad, version: 1, reason: 'ارتفاع سعر المصنع المعتمد' }), 403);

  // مع سبب + MFA ينجح الترحيل
  await mfa(true);
  must(await run('purchases.post', { invoice: invBad, version: 1, reason: 'ارتفاع سعر المصنع المعتمد' }), 200);

  // تحقق المحاسبة والمخزون (§11):
  // فرق السعر = 100 (10 × (110-100)). المتبقي 6/10 -> 60 للمخزون (cost_adjust)، المباع 4/10 -> 40 إلى purchase_variance
  assert.equal(await stockVal(v1), 660); // 600 + 60
  assert.equal(await onHand(v1), 6);
  assert.equal(await onHand(v2), 2);
  assert.equal(await netRole('grni'), 0);
  assert.equal(await netRole('purchase_variance'), 40);

  // قراءة الفاتورة تُظهر روابط الاستلام وتفاصيل المطابقة
  const invRead = must(await get(`/purchase-invoices/${invBad}`), 200).body;
  assert.equal(invRead.links.receipts.length, 1);
  assert.equal(invRead.links.receipts[0].id, grId);
  assert.equal(num(invRead.lines[0].price_deviation_pct), 10);
  assert.equal(invRead.lines[0].match_override_reason, 'ارتفاع سعر المصنع المعتمد');
  // لم تعد هناك سطور مفتوحة للاستلام
  assert.equal(must(await get(`/open-receipt-lines?supplier=${sup}`), 200).body.items.length, 0);
  no500(app);
});

test('PB3 التكاليف الإضافية (IAS 2 + B5): منع غير الرسملة، الآجل يلزم مورداً والنقدي يقبل بلا جهة أو بجهة، طرق التوزيع الخمس، وتصفير clearing', async () => {
  const { app, run, get, one, branch, wh, today, day, party, product, stockVal, netRole, usd } = await fresh('مشتريات ب3');
  await usd({ type: 'market', official: 5, market: 7 });
  const supGoods = await party('مورد البضاعة');
  const supBroker = await party('مخلص جمركي');
  const safeLyd = rid(await run('treasuries.create', { kind: 'safe', name: 'خزينة دينار', branch, currency: 'LYD' }));
  must(await run('opening.post', { event: 'opening_treasury', branch, date: await day(-1), amount: 5000, currency: 'LYD', treasury_id: safeLyd }), 200);

  const vA = await product('صنف أ');
  const vB = await product('صنف ب');

  // فاتورتان مرحّلتان: الفاتورة 1 (vA: 2 × 100 = 200)، الفاتورة 2 (vB: 3 × 200 = 600)
  const inv1 = rid(await run('purchases.save', { branch, warehouse: wh, supplier: supGoods, date: today, lines: [{ variant: vA, qty: 2, price: 100 }] }));
  must(await run('purchases.post', { invoice: inv1, version: 1 }), 200);
  const inv2 = rid(await run('purchases.save', { branch, warehouse: wh, supplier: supGoods, date: today, lines: [{ variant: vB, qty: 3, price: 200 }] }));
  must(await run('purchases.post', { invoice: inv2, version: 1 }), 200);

  // أنواع التكاليف مزروعة
  const types = must(await get('/landed-cost-types'), 200).body.items;
  assert.ok(types.some((t) => t.code === 'customs' && t.capitalizable === true));
  assert.ok(types.some((t) => t.code === 'storage' && t.capitalizable === false));

  // 1) رفض نوع غير قابل للرسملة (storage) بـ LC_NOT_CAPITALIZABLE
  const lcBadType = rid(await run('lc.save', { branch, date: today, invoices: [inv1], lines: [
    { cost_type: 'storage', party: supBroker, settlement: 'credit', currency: 'LYD', amount: 50, method: 'value' },
  ] }));
  assert.equal(why(await run('lc.post', { landed_cost: lcBadType, version: 1 }), 409, 'STATE_CONFLICT').reason, 'LC_NOT_CAPITALIZABLE');
  must(await run('lc.delete', { landed_cost: lcBadType, version: 1 }), 200);

  // 2) B5: بند آجل بلا مورد يُرفض بـ PARTY_REQUIRED
  const lcNoParty = rid(await run('lc.save', { branch, date: today, invoices: [inv1], lines: [
    { cost_type: 'customs', settlement: 'credit', currency: 'LYD', amount: 100, method: 'value' },
  ] }));
  assert.equal(must(await run('lc.post', { landed_cost: lcNoParty, version: 1 }), 422).body.error, 'VALIDATION');
  must(await run('lc.delete', { landed_cost: lcNoParty, version: 1 }), 200);

  // 3) توزيع بالوزن قبل تعيين الأبعاد يُرفض بـ MEASURE_MISSING
  const lcNoWeight = rid(await run('lc.save', { branch, date: today, invoices: [inv1, inv2], lines: [
    { cost_type: 'freight', party: supBroker, settlement: 'credit', currency: 'LYD', amount: 100, method: 'weight' },
  ] }));
  assert.equal(why(await run('lc.post', { landed_cost: lcNoWeight, version: 1 }), 409, 'STATE_CONFLICT').reason, 'MEASURE_MISSING');
  must(await run('lc.delete', { landed_cost: lcNoWeight, version: 1 }), 200);

  // تعيين الوزن والحجم للمتغيرين
  must(await run('catalog.set_variant_measures', { variant: vA, weight_kg: 10, volume_m3: 1 }), 200);
  must(await run('catalog.set_variant_measures', { variant: vB, weight_kg: 20, volume_m3: 2 }), 200);

  // 4) التوزيع اليدوي بمجموع لا يساوي مبلغ البند يُرفض بـ MANUAL_SUM_MISMATCH
  const lcBadManual = rid(await run('lc.save', { branch, date: today, invoices: [inv1, inv2], lines: [
    { cost_type: 'handling', settlement: 'cash', treasury: safeLyd, currency: 'LYD', amount: 100, method: 'manual',
      manual: [{ invoice: inv1, line_no: 1, amount: 40 }, { invoice: inv2, line_no: 1, amount: 50 }] },
  ] }));
  assert.equal(why(await run('lc.post', { landed_cost: lcBadManual, version: 1 }), 409, 'STATE_CONFLICT').reason, 'MANUAL_SUM_MISMATCH');
  must(await run('lc.delete', { landed_cost: lcBadManual, version: 1 }), 200);

  // 5) سند تكاليف شامل على فاتورتين بكل الحالات:
  // - بند 1: جمرك آجل بجهة (80 LYD) توزيع بالقيمة (200 vs 600 -> 20 & 60)
  // - بند 2: شحن نقدي بلا جهة (100 LYD) توزيع بالكمية (2 vs 3 -> 40 & 60)
  // - بند 3: تخليص نقدي بجهة (80 LYD) توزيع بالوزن (2×10=20 vs 3×20=60 -> 20 & 60)
  // - بند 4: مناولة آجل بجهة (80 LYD) توزيع بالحجم (2×1=2 vs 3×2=6 -> 20 & 60)
  // - بند 5: جمرك نقدي بلا جهة (50 LYD) توزيع يدوي (30 & 20)
  const lcId = rid(await run('lc.save', { branch, date: today, invoices: [inv1, inv2], lines: [
    { cost_type: 'customs', party: supBroker, settlement: 'credit', currency: 'LYD', amount: 80, method: 'value' },
    { cost_type: 'freight', settlement: 'cash', treasury: safeLyd, currency: 'LYD', amount: 100, method: 'qty' },
    { cost_type: 'clearing', party: supBroker, settlement: 'cash', treasury: safeLyd, currency: 'LYD', amount: 80, method: 'weight' },
    { cost_type: 'handling', party: supBroker, settlement: 'credit', currency: 'LYD', amount: 80, method: 'volume' },
    { cost_type: 'customs', settlement: 'cash', treasury: safeLyd, currency: 'LYD', amount: 50, method: 'manual',
      manual: [{ invoice: inv1, line_no: 1, amount: 30 }, { invoice: inv2, line_no: 1, amount: 20 }] },
  ] }));
  must(await run('lc.post', { landed_cost: lcId, version: 1 }), 200);

  // إجمالي الموزع: vA = 20+40+20+20+30 = 130 (200+130=330)، vB = 60+60+60+60+20 = 260 (600+260=860)
  assert.equal(await stockVal(vA), 330);
  assert.equal(await stockVal(vB), 860);
  // حساب وسيط التكاليف الإضافية يصفو إلى 0
  assert.equal(await netRole('landed_cost_clearing'), 0);
  // ذمة المخلص الجمركي المفتوحة = البندان الآجلان فقط (80 + 80 = 160)، والنقدي بجهة صُرف تلقائياً
  const brokerOpen = num((await one("SELECT coalesce(sum(open), 0) AS o FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND side = 'credit'", [supBroker])).o);
  assert.equal(brokerOpen, 160);
  // فاتورة الشراء تعرض رابط سند التكاليف
  const inv1Read = must(await get(`/purchase-invoices/${inv1}`), 200).body;
  assert.equal(inv1Read.links.landed_costs, 1);
  assert.equal(inv1Read.links.landed_cost_list[0].id, lcId);
  no500(app);
});

test('PB4 التكاليف الإضافية: توزيع Q11 على مخزنين وحصة المباع إلى COGS وتحديث تكلفة السيريال والعكس مع STOCK_CHANGED_SINCE', async () => {
  const { app, run, one, branch, wh, activity, today, mfa, party, product, stockVal, netRole, issueOut } = await fresh('مشتريات ب4');
  const sup = await party('مورد المخازن');
  const supShip = await party('شركة شحن');
  const wh2 = rid(await run('org.create_warehouse', { branch, name: 'المخزن الفرعي', kind: 'sales' }));
  const v = await product('بطارية شمسية');
  const pSer = rid(await run('catalog.create_product', { kind: 'goods', name: 'لابتوب', unit: 'قطعة', activity, price: 1000, options: [], variants: [{ values: [] }],
    tracking: { track_serial: true, valuation: 'specific' } }));
  const vSer = (await one('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [pSer])).id;

  // شراء 10 بطاريات بسعر 100 (1000) في wh + شراء لابتوبين بسيريالين بسعر 500 (1000) في wh
  const inv = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [
    { variant: v, qty: 10, price: 100 },
    { variant: vSer, qty: 2, price: 500, serials: ['SN-001', 'SN-002'] },
  ] }));
  must(await run('purchases.post', { invoice: inv, version: 1 }), 200);

  // نقل 4 بطاريات إلى wh2، وصرف 2 بطارية من wh -> المتبقي 4 في wh و 4 في wh2 والمباع 2
  const tr = rid(await run('transfers.create', { from: wh, to: wh2, lines: [{ variant: v, qty: 4 }] }));
  must(await run('transfers.approve', { transfer: tr, reason: 'نقل اختباري للمخزن الفرعي' }), 200);
  must(await run('transfers.dispatch', { transfer: tr }), 200);
  must(await run('transfers.receive', { transfer: tr, lines: [{ line: 1, qty: 4 }], final: true }), 200);
  await issueOut(v, wh, 2);

  assert.equal(await stockVal(v, wh), 400);
  assert.equal(await stockVal(v, wh2), 400);

  // سند تكاليف 200 دينار بالقيمة (1000 للبطاريات و 1000 للابتوبات -> 100 لكل سطر)
  // للبطاريات (100): المباع 2/10 = 20 -> cogs؛ المتبقي 80 يُقسم على wh (4) و wh2 (4) -> 40 لكل مخزن
  // للابتوبات (100): 50 لكل سيريال -> unit_cost يصبح 550
  const lcId = rid(await run('lc.save', { branch, date: today, invoices: [inv], lines: [
    { cost_type: 'freight', party: supShip, settlement: 'credit', currency: 'LYD', amount: 200, method: 'value' },
  ] }));
  must(await run('lc.post', { landed_cost: lcId, version: 1 }), 200);

  assert.equal(await stockVal(v, wh), 440);
  assert.equal(await stockVal(v, wh2), 440);
  assert.equal(await stockVal(vSer, wh), 1100);
  const snCost = num((await one("SELECT unit_cost FROM app.serial_units WHERE company_id = $1 AND variant_id = $2 ORDER BY id LIMIT 1", [vSer])).unit_cost);
  assert.equal(snCost, 550);
  assert.equal(await netRole('cogs'), 20);
  assert.equal(await netRole('landed_cost_clearing'), 0);

  // عكس سند التكاليف بالرمز ينجح ويعيد القيم كما كانت
  await mfa(false);
  must(await run('lc.reverse', { landed_cost: lcId, version: 2, reason: 'خطأ في قيمة الشحن' }), 403);
  await mfa(true);
  must(await run('lc.reverse', { landed_cost: lcId, version: 2, reason: 'خطأ في قيمة الشحن' }), 200);
  assert.equal(await stockVal(v, wh), 400);
  assert.equal(await stockVal(v, wh2), 400);
  assert.equal(await stockVal(vSer, wh), 1000);
  assert.equal(await netRole('cogs'), 0);

  // اختبار STOCK_CHANGED_SINCE: نرحّل سند تكاليف كبير ثم نصرف كامل مخزون wh بحيث تقل القيمة عن مبلغ العكس
  const lc2 = rid(await run('lc.save', { branch, date: today, invoices: [inv], lines: [
    { cost_type: 'customs', party: supShip, settlement: 'credit', currency: 'LYD', amount: 1000, method: 'value' },
  ] }));
  must(await run('lc.post', { landed_cost: lc2, version: 1 }), 200);
  await issueOut(v, wh, 4); // المخزون في wh أصبح صفراً بعد التكلفة
  assert.equal(why(await run('lc.reverse', { landed_cost: lc2, version: 2, reason: 'عكس متأخر' }), 409, 'STATE_CONFLICT').reason, 'STOCK_CHANGED_SINCE');
  no500(app);
});

test('PB5 مرتجع المشتريات: فحص الكمية، السعر المجمد والضريبة النسبية، الإشعار الدائن وفرق التكلفة، منع عكس الفاتورة المرتبطة، وعكس المرتجع بالرمز', async () => {
  const { app, run, get, one, branch, wh, today, day, mfa, party, product, onHand, stockVal, netRole } = await fresh('مشتريات ب5');
  const sup = await party('مورد المرتجعات');
  const supShip = await party('مورد شحن');
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'خزينة رئيسية', branch, currency: 'LYD' }));
  must(await run('opening.post', { event: 'opening_treasury', branch, date: await day(-1), amount: 5000, currency: 'LYD', treasury_id: safe }), 200);
  const v = await product('كابل كهرباء');

  // فاتورة شراء: 10 قطع بسعر 100 + ضريبة 50 -> صافي 1000، ضريبة 50، إجمالي 1050
  const inv = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, supplier_no: 'SUP-77', lines: [
    { variant: v, qty: 10, price: 100, tax: 50 },
  ] }));
  must(await run('purchases.post', { invoice: inv, version: 1 }), 200);

  // نضيف تكلفة إضافية 200 على الفاتورة لتصبح تكلفة الوحدة في المخزون 120 (تختلف عن سعر الفاتورة 100)
  const lcId = rid(await run('lc.save', { branch, date: today, invoices: [inv], lines: [
    { cost_type: 'freight', party: supShip, settlement: 'credit', currency: 'LYD', amount: 200, method: 'value' },
  ] }));
  must(await run('lc.post', { landed_cost: lcId, version: 1 }), 200);
  assert.equal(await stockVal(v), 1200);

  // منع عكس الفاتورة لوجود تكلفة إضافية مرحّلة عليها
  assert.equal(why(await run('purchases.reverse', { invoice: inv, version: 2, reason: 'محاولة عكس' }), 409, 'STATE_CONFLICT').reason, 'INVOICE_HAS_LANDED_COSTS');

  // محاولة إرجاع 11 قطعة (أكثر من 10) يُرفض بـ RETURN_EXCEEDS
  const prOver = rid(await run('purchase_returns.save', { invoice: inv, date: today, reason: 'تالف', lines: [{ invoice_line_no: 1, qty: 11 }] }));
  assert.equal(why(await run('purchase_returns.post', { return: prOver, version: 1 }), 409, 'STATE_CONFLICT').reason, 'RETURN_EXCEEDS');
  must(await run('purchase_returns.delete', { return: prOver, version: 1 }), 200);

  // سداد 900 من الفاتورة (المتبقي المفتوح على الفاتورة = 150)
  const invOpenItem = (await one("SELECT id FROM app.open_items WHERE company_id = $1 AND source_id = $2 AND side = 'credit'", [inv])).id;
  must(await run('payments.disburse', { party: sup, branch, date: today, splits: [{ treasury: safe, amount: 900, channel: 'cash' }], allocations: [{ item: invOpenItem, amount: 900 }], reason: 'دفعة جزئية' }), 200);

  // إرجاع 2 قطعة: بضاعة = 200، ضريبة نسبية = 10، إجمالي الإشعار = 210
  // يخصّص 150 لإغلاق بند الفاتورة المفتوح ويبقى 60 رصيداً مديناً على المورد!
  // خروج المخزون بتكلفة فعلية 2 × 120 = 240 مقابل سعر الفاتورة 200 -> فرق 40 يذهب إلى purchase_variance
  const prId = rid(await run('purchase_returns.save', { invoice: inv, date: today, reason: 'عيب تصنيعي', lines: [{ invoice_line_no: 1, qty: 2 }] }));
  must(await run('purchase_returns.post', { return: prId, version: 1 }), 200);

  const prRead = must(await get(`/purchase-returns/${prId}`), 200).body;
  assert.match(prRead.number, /-PR-\d{4}-000001$/);
  assert.equal(num(prRead.goods_tx), 200);
  assert.equal(num(prRead.tax_tx), 10);
  assert.equal(num(prRead.total_tx), 210);
  assert.equal(await onHand(v), 8);
  assert.equal(await stockVal(v), 960);
  assert.equal(await netRole('grni'), 0);
  assert.equal(await netRole('purchase_variance'), 40);

  // بند الفاتورة أغلق (0) وبقي رصيد مدين 60 على المورد
  assert.equal(num((await one('SELECT open FROM app.open_items WHERE company_id = $1 AND id = $2', [invOpenItem])).open), 0);
  const debitBal = num((await one("SELECT coalesce(sum(open), 0) AS o FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND side = 'debit'", [sup])).o);
  assert.equal(debitBal, 60);

  // قراءة الفاتورة تُظهر المرتجع والكمية المرتجعة على السطر
  const invRead = must(await get(`/purchase-invoices/${inv}`), 200).body;
  assert.equal(invRead.links.returns, 1);
  assert.equal(num(invRead.lines[0].returned_qty), 2);

  // عكس التكلفة ثم محاولة عكس الفاتورة: يُمنع بـ INVOICE_HAS_RETURNS
  // (نختبر عكس المرتجع أولاً بالرمز)
  await mfa(false);
  must(await run('purchase_returns.reverse', { return: prId, version: 2, reason: 'خطأ في المرتجع' }), 403);
  await mfa(true);
  must(await run('purchase_returns.reverse', { return: prId, version: 2, reason: 'خطأ في المرتجع' }), 200);
  assert.equal(await onHand(v), 10);
  assert.equal(await stockVal(v), 1200);
  assert.equal(await netRole('grni'), 0);
  assert.equal(await netRole('purchase_variance'), 0);
  assert.equal(num((await one('SELECT open FROM app.open_items WHERE company_id = $1 AND id = $2', [invOpenItem])).open), 150);

  // اختبار INVOICE_HAS_RETURNS على فاتورة ثانية بلا تكاليف إضافية
  const inv2 = rid(await run('purchases.save', { branch, warehouse: wh, supplier: sup, date: today, lines: [{ variant: v, qty: 3, price: 100 }] }));
  must(await run('purchases.post', { invoice: inv2, version: 1 }), 200);
  const pr2 = rid(await run('purchase_returns.save', { invoice: inv2, date: today, reason: 'إرجاع قطعة', lines: [{ invoice_line_no: 1, qty: 1 }] }));
  must(await run('purchase_returns.post', { return: pr2, version: 1 }), 200);
  assert.equal(why(await run('purchases.reverse', { invoice: inv2, version: 2, reason: 'محاولة عكس' }), 409, 'STATE_CONFLICT').reason, 'INVOICE_HAS_RETURNS');
  no500(app);
});
