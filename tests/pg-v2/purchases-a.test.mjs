// R6-4 الجزء أ: فاتورة الشراء من الخادم. كل اختبار من شركة جديدة فارغة يؤسسها مالكها.
// المسودة ناقصة تُحفظ ولا تُرحّل؛ الترحيل يُدخل المخزون بوحدة الشراء ومعاملها (والبونص كمية بلا قيمة) ويقيّد الذمة، وحساب «بضاعة لم تُفوتر» يصفو؛
// رقم المورد لا يتكرر للمورد نفسه بعد التطبيع (أرقام عربية ومسافات وحالة)، ولموردين مختلفين يجوز، والترقيم السنوي يفصل السنوات؛
// سعر الصرف لكل فاتورة: رسمي أو موازٍ يُجمَّد على البند، والفعلي فوق حد الانحراف يطلب سبباً ورمزاً؛ الدفعة المقدمة تُخصَّص بسعرها فلا فرق عملة؛
// النقدي يُصرف بسعر الفاتورة؛ العكس بالرمز يعيد المخزون والذمة؛ ونوع الحركة بلا قاعدة ترحيل يُرفض (E7).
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
  const unitOf = async (variant, unit) => (await one('SELECT id FROM app.variant_units WHERE company_id = $1 AND variant_id = $2 AND unit = $3', [variant, unit])).id;
  const onHand = async (variant) => num((await one('SELECT coalesce(sum(on_hand), 0) AS q FROM app.stock_balances WHERE company_id = $1 AND variant_id = $2', [variant])).q);
  const account = async (aname) => (await one('SELECT id FROM app.accounts WHERE company_id = $1 AND name = $2 AND is_posting ORDER BY code LIMIT 1', [aname])).id;
  const net = async (acc) => num((await one('SELECT coalesce(sum(amount), 0) AS b FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [acc])).b);
  /** USD بسياسة نوعها type وحد انحراف 5%، وسعرا اليوم الرسمي والموازي معتمدان. */
  const usd = async ({ type = 'official', official = 5, market = 7 } = {}) => {
    must(await run('fx.set_policy', { currency: 'USD', rate_type: type, max_deviation_pct: 5, max_age_hours: 720 }), 200);
    for (const [t, r] of [['official', official], ['market', market]]) {
      const id = rid(await run('fx.enter', { currency: 'USD', rate_type: t, rate: String(r), effective_at: new Date(Date.now() - 3 * 86400000).toISOString() }));
      must(await run('fx.approve', { rate: id, decision: 'approve', reason: 'اعتماد سعر اليوم' }), 200);
    }
  };
  /** مسودة ثم ترحيل؛ يعيد المعرّف ونتيجة الترحيل. */
  const invoice = async (payload, { post = true, reason } = {}) => {
    const id = rid(await run('purchases.save', { branch, warehouse: wh, date: today, ...payload }));
    if (!post) return { id };
    const r = await run('purchases.post', { invoice: id, version: 1, ...(reason ? { reason } : {}) });
    return { id, r };
  };
  return { app, su, owner, company, run, get, one, all, branch, wh, day, today, mfa, party, product, unitOf, onHand, account, net, usd, invoice };
}

test('PA1 مسودة ناقصة تُحفظ ولا تُرحّل؛ الترحيل بوحدة الشراء والبونص يُدخل المخزون، والذمة بالإجمالي، و«لم تُفوتر» تصفو', async () => {
  const { app, run, get, one, product, unitOf, onHand, account, net, party, invoice, today } = await fresh('مشتريات أ1');
  const sup = await party('مورد الكراتين');
  const v = await product('علبة عصير', { units: [{ unit: 'كرتونة', factor: 12 }] });
  const box = await unitOf(v, 'كرتونة');

  // سطر بلا سعر: يُحفظ، والترحيل يرفضه برقم السطر
  const { id: d } = await invoice({ supplier: sup, lines: [{ variant: v, unit: box, qty: 2 }] }, { post: false });
  const bad = why(await run('purchases.post', { invoice: d, version: 1 }), 422, 'VALIDATION');
  assert.equal(bad.reason, 'LINE_INCOMPLETE');
  must(await run('purchases.save', { invoice: d, version: 1, branch: (await one('SELECT branch_id FROM app.purchase_invoices WHERE company_id = $1 AND id = $2', [d])).branch_id,
    warehouse: (await one('SELECT warehouse_id FROM app.purchase_invoices WHERE company_id = $1 AND id = $2', [d])).warehouse_id, supplier: sup, date: today, supplier_no: 'F-1',
    lines: [{ variant: v, unit: box, qty: 2, bonus: 1, price: 60, discount: 6, tax: 3 }] }), 200);
  must(await run('purchases.post', { invoice: d, version: 2 }), 200);

  // (2 + 1 بونص) كرتونة × 12 = 36 قطعة؛ القيمة 120 − 6 = 114 على كامل الكمية
  assert.equal(await onHand(v), 36);
  const inv = await one('SELECT * FROM app.purchase_invoices WHERE company_id = $1 AND id = $2', [d]);
  assert.deepEqual([inv.status, num(inv.goods_tx), num(inv.tax_tx), num(inv.total_tx), num(inv.total_base)], ['posted', 114, 3, 117, 117]);
  assert.equal(await net(await account('بضاعة مستلمة لم تُفوتر')), 0);
  const item = await one("SELECT * FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND side = 'credit'", [sup]);
  assert.deepEqual([num(item.open), item.source_type, item.rate_type], [117, 'purchase_invoice', null]);

  // القراءة: الرقم بصيغة المستند، والسطور بأسمائها، وقيد بحركتين (استلام + فاتورة)
  const r = must(await get(`/purchase-invoices/${d}`), 200).body;
  assert.match(r.number, /-PI-\d{4}-000001$/);
  assert.deepEqual(r.lines.map((l) => [l.product_name, l.unit_name, num(l.qty), num(l.bonus), num(l.net)]), [['علبة عصير', 'كرتونة', 2, 1, 114]]);
  assert.equal(r.links.entries.length, 2);
  const list = must(await get('/purchase-invoices?q=F-1'), 200).body.items;
  assert.deepEqual(list.map((x) => x.id), [d]);
  const last = must(await get(`/suppliers/${sup}/last-price?variant=${v}`), 200).body;
  assert.deepEqual([num(last.price), last.unit_id, last.invoice_id], [60, box, d]);
  const sum = must(await get(`/suppliers/${sup}/summary`), 200).body;
  assert.equal(num(sum.balance), 117);

  // المرحَّلة لا تُعدَّل ولا تُحذف، والمسودة تُحذف
  assert.equal(why(await run('purchases.delete', { invoice: d, version: 3 }), 409, 'STATE_CONFLICT').reason, 'ALREADY_POSTED');
  const { id: d2 } = await invoice({ supplier: sup, lines: [] }, { post: false });
  assert.equal(why(await run('purchases.post', { invoice: d2, version: 1 }), 422, 'VALIDATION').reason, 'NO_LINES');
  must(await run('purchases.delete', { invoice: d2, version: 1 }), 200);
  assert.equal(must(await get(`/purchase-invoices/${d2}`), 404).body.error, 'NOT_FOUND');
  no500(app);
});

test('PA2 رقم فاتورة المورد: لا يتكرر للمورد بعد التطبيع ولو تزامن الترحيل، ويجوز لمورد آخر، والترقيم السنوي يفصل السنوات، والإلزام بإعداد المدير، ولا تاريخ لاحق', async () => {
  const { app, run, get, one, product, party, invoice, today, day } = await fresh('مشتريات أ2');
  const s1 = await party('مورد أول');
  const s2 = await party('مورد ثانٍ');
  const v = await product('صابون');
  const line = [{ variant: v, qty: 1, price: 5 }];
  must((await invoice({ supplier: s1, supplier_no: 'inv 123', lines: line })).r, 200);
  // «INV  ١٢٣» هو الرقم نفسه بعد التطبيع
  const dup = await invoice({ supplier: s1, supplier_no: 'INV  ١٢٣', lines: line });
  assert.equal(why(dup.r, 409, 'STATE_CONFLICT').reason, 'DUPLICATE_SUPPLIER_INVOICE');
  const chk = must(await get(`/suppliers/${s1}/invoice-no-check?no=Inv%20123&date=${today}`), 200).body;
  assert.equal(chk.duplicate, true);
  assert.equal(chk.nearby.length, 1);
  must((await invoice({ supplier: s2, supplier_no: 'INV 123', lines: line })).r, 200);

  // ترحيلان متزامنان بالرقم نفسه: واحد فقط ينجح
  const a = await invoice({ supplier: s2, supplier_no: 'Z-9', lines: line }, { post: false });
  const b = await invoice({ supplier: s2, supplier_no: 'z-٩', lines: line }, { post: false });
  const [ra, rb] = await Promise.all([run('purchases.post', { invoice: a.id, version: 1 }), run('purchases.post', { invoice: b.id, version: 1 })]);
  assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);

  // المورد يعيد الترقيم كل سنة: الرقم نفسه في سنة سابقة ليس مكرراً
  must(await run('suppliers.set_profile', { party: s1, renumbers_yearly: true, payment_terms_days: 30 }), 200);
  const lastYear = `${Number(today.slice(0, 4)) - 1}-06-01`;
  assert.equal(must(await get(`/suppliers/${s1}/invoice-no-check?no=INV%20123&date=${lastYear}`), 200).body.duplicate, false);
  const yr = await invoice({ supplier: s1, supplier_no: 'Y-1', lines: line });
  must(yr.r, 200);
  assert.equal((await one('SELECT no_year FROM app.purchase_invoices WHERE company_id = $1 AND id = $2', [yr.id])).no_year, Number(today.slice(0, 4)));
  // فاتورة بتاريخ لاحق لليوم لا تُرحَّل (والمسودة تُحفظ)
  const tomorrow = await day(1);
  if (tomorrow.slice(0, 4) === today.slice(0, 4)) {
    assert.equal(why((await invoice({ supplier: s2, supplier_no: 'F-1', date: tomorrow, lines: line })).r, 422, 'VALIDATION').reason, 'FUTURE_DATE');
  }
  // إعداد المدير «رقم المورد إلزامي» يفرضه الخادم عند الترحيل، والمسودة تُحفظ بلا رقم
  must(await run('invoice_settings.set', { kind: 'purchase_invoice', settings: { require_supplier_no: true } }), 200);
  const noNo = await invoice({ supplier: s2, lines: line });
  assert.equal(why(noNo.r, 422, 'VALIDATION').reason, 'SUPPLIER_NO_REQUIRED');
  no500(app);
});

test('PA3 سعر لكل فاتورة: رسمي وموازٍ في اليوم نفسه بنوعيهما، والفعلي فوق الحد يطلب سبباً ورمزاً', async () => {
  const { app, run, one, product, party, invoice, usd, mfa } = await fresh('مشتريات أ3');
  await usd({ type: 'official', official: 5, market: 7 });
  const sup = await party('مورد دولار');
  const v = await product('هاتف');
  const line = [{ variant: v, qty: 1, price: 100 }];
  const off = await invoice({ supplier: sup, currency: 'USD', rate_basis: 'official', lines: line });
  must(off.r, 200);
  const mkt = await invoice({ supplier: sup, currency: 'USD', rate_basis: 'market', lines: line });
  must(mkt.r, 200);
  const items = async (id) => one(`SELECT o.rate, o.rate_type, o.original, o.original_tx FROM app.open_items o WHERE o.company_id = $1 AND o.source_id = $2 AND o.side = 'credit'`, [id]);
  const a = await items(off.id);
  const b = await items(mkt.id);
  assert.deepEqual([num(a.rate), a.rate_type, num(a.original)], [5, 'official', 500]);
  assert.deepEqual([num(b.rate), b.rate_type, num(b.original)], [7, 'market', 700]);
  assert.equal(num((await one('SELECT total_base FROM app.purchase_invoices WHERE company_id = $1 AND id = $2', [mkt.id])).total_base), 700);

  // الفعلي 8 عن مرجع موازٍ 7 = 14.3% فوق حد 5%: بلا سبب يُرفض، وبسبب بلا رمز يُطلب الرمز، وبهما يُرحَّل ويُحفظ الانحراف
  const act = await invoice({ supplier: sup, currency: 'USD', rate_basis: 'actual', rate: 8, rate_reference: 'مصرف التجارة', lines: line }, { post: false });
  assert.equal(why(await run('purchases.post', { invoice: act.id, version: 1 }), 409, 'STATE_CONFLICT').reason, 'FX_RATE_DEVIATION');
  await mfa(false);
  assert.equal(must(await run('purchases.post', { invoice: act.id, version: 1, reason: 'سعر الحوالة الفعلي' }), 403).status, 403);
  await mfa(true);
  must(await run('purchases.post', { invoice: act.id, version: 1, reason: 'سعر الحوالة الفعلي' }), 200);
  const x = await one('SELECT rate, ref_rate, ref_rate_type, deviation_pct, post_reason FROM app.purchase_invoices WHERE company_id = $1 AND id = $2', [act.id]);
  assert.deepEqual([num(x.rate), num(x.ref_rate), x.ref_rate_type, num(x.deviation_pct), x.post_reason], [8, 7, 'market', 14.286, 'سعر الحوالة الفعلي']);
  assert.equal(num((await items(act.id)).rate), 8);
  no500(app);
});

test('PA4 الدفعة المقدمة بسعرها بلا فرق عملة ولا تتجاوز الفاتورة، والنقدي بسعر الفاتورة؛ والعكس بالرمز يعيد المخزون والذمة', async () => {
  const { app, run, one, all, product, party, invoice, usd, onHand, account, net, branch, today, day, mfa } = await fresh('مشتريات أ4');
  await usd({ type: 'market', official: 5, market: 7 });
  const sup = await party('مورد الدفعات');
  const v = await product('شاشة');
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'خزينة الدولار', branch, currency: 'USD' }));
  must(await run('opening.post', { event: 'opening_treasury', branch, date: await day(-1), amount: 1000, currency: 'USD', treasury_id: safe }), 200);

  // دفعة مقدمة 40$ بسعر 7، ثم فاتورة 100$ تستعملها، والباقي 60$ آجل
  must(await run('payments.disburse', { party: sup, branch, date: today, splits: [{ treasury: safe, amount: 40, channel: 'cash' }], reason: 'دفعة مقدمة متفق عليها' }), 200);
  const adv = await one("SELECT id FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND side = 'debit' AND open > 0", [sup]);
  const inv = await invoice({ supplier: sup, currency: 'USD', rate_basis: 'market', advances: [{ item: adv.id, amount: 40 }], lines: [{ variant: v, qty: 2, price: 50 }] });
  must(inv.r, 200);
  const fxLines = await all("SELECT 1 FROM app.journal_entries WHERE company_id = $1 AND event_key LIKE 'fx_realized%'");
  assert.equal(fxLines.length, 0);
  const open = await all("SELECT side, open, open_tx FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND open > 0 ORDER BY side", [sup]);
  assert.deepEqual(open.map((o) => [o.side, num(o.open_tx), num(o.open)]), [['credit', 60, 420]]);
  assert.equal(await net(await account('بضاعة مستلمة لم تُفوتر')), 0);
  assert.equal(await onHand(v), 2);

  // نقدي: يُصرف من خزينة الدولار بسعر الفاتورة، ولا يبقى للمورد شيء من هذه الفاتورة
  const cash = await invoice({ supplier: sup, currency: 'USD', rate_basis: 'market', settlement: 'cash', treasury: safe, lines: [{ variant: v, qty: 1, price: 30 }] });
  must(cash.r, 200);
  assert.equal((await all("SELECT 1 FROM app.open_items WHERE company_id = $1 AND source_id = $2 AND open > 0", [cash.id])).length, 0);
  assert.ok((await one('SELECT payment_id FROM app.purchase_invoices WHERE company_id = $1 AND id = $2', [cash.id])).payment_id);

  // العكس: بلا رمز يُرفض، وبالرمز يعيد المخزون ويغلق البند، ولا يُعكس مرتين
  await mfa(false);
  must(await run('purchases.reverse', { invoice: inv.id, version: 2, reason: 'فاتورة خاطئة' }), 403);
  await mfa(true);
  must(await run('purchases.reverse', { invoice: inv.id, version: 2, reason: 'فاتورة خاطئة' }), 200);
  assert.equal(await onHand(v), 1);
  assert.equal((await all("SELECT 1 FROM app.open_items WHERE company_id = $1 AND source_id = $2 AND open > 0", [inv.id])).length, 0);
  assert.equal(num((await one("SELECT open_tx FROM app.open_items WHERE company_id = $1 AND id = $2", [adv.id])).open_tx), 40);
  assert.equal(await net(await account('بضاعة مستلمة لم تُفوتر')), 0);
  assert.equal(why(await run('purchases.reverse', { invoice: inv.id, version: 3, reason: 'مرة ثانية' }), 409, 'STATE_CONFLICT').reason, 'ALREADY_REVERSED');
  // الدفعة المقدمة لا تتجاوز إجمالي الفاتورة
  const over = await invoice({ supplier: sup, currency: 'USD', rate_basis: 'market', advances: [{ item: adv.id, amount: 40 }], lines: [{ variant: v, qty: 1, price: 30 }] });
  assert.equal(why(over.r, 422, 'VALIDATION').reason, 'ADVANCE_EXCEEDS');
  no500(app);
});

test('PA5 E7: من يرحّل كل نوع حركة معلن، والنوع الذي يرحّله المشغّل بلا قاعدة يُرفض لا يمر صامتاً', async () => {
  const { su, company, branch } = await fresh('مشتريات أ5');
  const by = Object.fromEntries((await su.query('SELECT key, posted_by FROM app.stock_movement_types')).rows.map((k) => [k.key, k.posted_by]));
  assert.deepEqual([by.purchase_receipt, by.purchase_return, by.adjustment], ['owner_document', 'owner_document', 'trigger']);
  const c = su;
  try {
    await c.query('BEGIN');
    await c.query("DELETE FROM app.stock_posting_rules WHERE stock_type = 'adjustment'");
    await assert.rejects(c.query(`SELECT app_private.post_stock_document(jsonb_populate_record(NULL::app.stock_documents, jsonb_build_object('company_id', $1::uuid,
      'id', gen_random_uuid(), 'type', 'adjustment', 'branch_id', $2::uuid, 'year', 2026, 'no', 1, 'occurred_at', now(), 'actor_id', gen_random_uuid(), 'operation_id', gen_random_uuid())))`,
      [company, branch]), (e) => e.code === 'QDSTA' && e.detail === 'NO_POSTING_RULE');
  } finally { await c.query('ROLLBACK'); }
});
