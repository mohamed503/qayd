// R6-6 البيع: الكاشير (pos.checkout) وفاتورة المكتب (sales.save/post) وتسليم الحجز (sales.pickup) — حالات الخطة 1–16.
// كل اختبار من شركة جديدة عبر HTTP: المالك من الإدارة، والكاشير من جهاز بيع معتمد بالـPIN.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { must, startApp } from './app.mjs';
import { enroll } from './device-kit.mjs';
import { person, v7 } from './ops-kit.mjs';

const rid = (r) => must(r, 200).body.result.id;
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
const num = (x) => (x === null || x === undefined ? null : Number(x));
const ROLE_ID = { owner: 1, company_manager: 2, branch_manager: 3, accountant: 4, cashier: 5, warehouse_keeper: 6 };
const roleId = (k) => `00000000-0000-7000-9000-00000000000${ROLE_ID[k]}`;
const why = (r, status, code) => {
  must(r, status);
  assert.equal(r.body.error, code, JSON.stringify(r.body));
  return r.body.details?.reason ?? r.body.field;
};
const no500 = (app) => assert.deepEqual(app.logs.filter((l) => l.status === 500), []);
let pins = 300000;
const nextPin = () => String(++pins * 7 % 900000 + 100000);

async function fresh(name) {
  const app = await startApp();
  const su = app.su;
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name, ...SPEC }));
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload, extra = {}) => owner.run(type, payload, { company, ...extra });
  const get = (path) => owner.get(`/companies/${company}${path}`);
  const one = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows[0];
  const all = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows;
  const branch = (await one('SELECT id FROM app.branches WHERE company_id = $1')).id;
  const wh = (await one('SELECT id FROM app.warehouses WHERE company_id = $1')).id;
  const activity = (await one('SELECT id FROM app.activities WHERE company_id = $1')).id;
  const today = (await su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'الخزنة', branch }));
  const terminal = rid(await run('treasuries.create', { kind: 'terminal', name: 'جهاز البطاقات', branch }));

  const staff = async (role, { pin = nextPin() } = {}) => {
    const c = await app.user(`s${crypto.randomUUID().slice(0, 8)}@x.test`);
    await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES (gen_random_uuid(), $1, $2, 'active')", [company, c.id]);
    await su.query(`INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, warehouse_id, granted_by)
      SELECT gen_random_uuid(), m.company_id, m.id, $3, $4, NULL, $5 FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $2`,
    [company, c.id, roleId(role), branch, owner.id]);
    await su.query('UPDATE app.sessions SET reauth_at = now(), mfa_at = now() WHERE user_id = $1', [c.id]);
    c.membership = (await one('SELECT id FROM app.company_memberships WHERE company_id = $1 AND user_id = $2', [c.id])).id;
    c.run = (type, payload, extra = {}) => c.post(`/companies/${company}/commands/${type}`, { operationId: v7(), version: 1, payload, ...extra });
    c.read = (path) => c.get(`/companies/${company}${path}`);
    must(await c.run('pins.set', { pin }), 200);
    c.pin = pin;
    return c;
  };
  /** نقطة بيع بدرجها وخزينة بطاقتها، وكاشير على جهاز معتمد بوردية مفتوحة. */
  const till = async (rname = `كاشير ${crypto.randomUUID().slice(0, 4)}`, { who, card = true } = {}) => {
    const reg = rid(await run('org.create_register', { branch, warehouse: wh, name: rname }));
    const drawer = rid(await run('treasuries.create', { kind: 'drawer', name: `درج ${rname}`, branch, register: reg }));
    if (card) must(await run('org.set_register_terminal', { register: reg, treasury: terminal }), 200);
    const cashier = who ?? await staff('cashier');
    const code = must(await run('devices.issue_code', { label: `جهاز ${rname}` }), 200).body.code;
    const dev = await enroll(app, code);
    must(await run('devices.approve', { device: dev.id, register: reg }, { expected: 1 }), 200);
    await dev.signIn();
    dev.op = (type, payload, extra = {}) => dev.post(`/pos/commands/${type}`, { operationId: v7(), version: 1, payload, ...extra });
    dev.read = (path) => dev.get(`/pos${path}`);
    must(await dev.pin(cashier.membership, cashier.pin), 200);
    const shift = rid(await dev.op('pos.open_shift', { openingCount: 0 }));
    dev.quote = async (cart) => must(await dev.post('/pos/quote', { cart }), 200).body;
    /** تسعير ثم بيع ببصمة التسعير. */
    dev.sell = async (cart, pay, extra = {}) => {
      const q = await dev.quote(cart);
      return dev.op('pos.checkout', { shift, cart, fingerprint: q.fingerprint, pay, ...extra }, extra.op ? { operationId: extra.op } : {});
    };
    return { reg, drawer, dev, shift, cashier };
  };
  const product = async (pname, price = 45, extra = {}, tracking) => {
    const p = rid(await run('catalog.create_product', { kind: 'goods', name: pname, unit: 'قطعة', activity, price, options: [], variants: [{ values: [], ...extra }], ...(tracking ? { tracking } : {}) }));
    return (await one('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [p])).id;
  };
  const stock = (variant, qty, cost, more = {}) => run('stock.open', { warehouse: wh, lines: [{ variant, qty, cost, ...more }] });
  const customer = async (cname = 'زبون', { limit, terms } = {}) => {
    const id = rid(await run('parties.create', { kind: 'person', name: cname, roles: ['customer'] }));
    if (limit !== undefined) must(await run('credit.set_limit', { party: id, limit }), 200);
    if (terms !== undefined) must(await run('credit.set_terms', { party: id, days: terms }), 200);
    return id;
  };
  const roleAcc = async (role) => (await one('SELECT account_id FROM app.account_determination WHERE company_id = $1 AND role = $2 AND account_id IS NOT NULL ORDER BY valid_from DESC LIMIT 1', [role])).account_id;
  const net = async (role) => num((await one('SELECT coalesce(sum(amount), 0) AS b FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [await roleAcc(role)])).b);
  const book = async (treasury) => num((await one(`SELECT coalesce(sum(l.amount), 0) AS b FROM app.journal_lines l
    JOIN app.treasuries t ON t.company_id = l.company_id AND t.account_id = l.account_id WHERE l.company_id = $1 AND t.id = $2`, [treasury])).b);
  const onHand = async (variant) => num((await one('SELECT coalesce(sum(on_hand), 0) AS q FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3', [wh, variant])).q);
  const invoice = (id) => one('SELECT * FROM app.sales_invoices WHERE company_id = $1 AND id = $2', [id]);
  const entries = (id) => all("SELECT * FROM app.journal_entries WHERE company_id = $1 AND source_type = 'sales_invoice' AND source_id = $2", [id]);
  return { app, su, owner, company, run, get, one, all, branch, wh, activity, today, safe, terminal, staff, till, product, stock, customer, net, book, onHand, invoice, entries };
}

test('S1 قميصان بـ90: 45 نقداً و45 بطاقة ⇒ فاتورة واحدة SI بقيد واحد، والدرج والبطاقة والإيراد والتكلفة صحيحة', async () => {
  const f = await fresh('بيع 1');
  const shirt = await f.product('قميص', 45);
  must(await f.stock(shirt, 10, 20), 200);
  const t = await f.till();
  const res = must(await t.dev.sell({ lines: [{ variant: shirt, qty: 2 }] }, { cash: 45, card: 45 }), 200).body.result;
  const inv = await f.invoice(res.id);
  assert.equal(inv.status, 'posted');
  assert.equal(inv.channel, 'pos');
  assert.deepEqual([num(inv.total), num(inv.cash), num(inv.card), num(inv.credit), num(inv.rounding), num(inv.cost)], [90, 45, 45, 0, 0, 40]);
  assert.equal((await f.entries(res.id)).length, 1, 'قيد واحد');
  assert.equal(await f.book(t.drawer), 45);
  assert.equal(await f.book(f.terminal), 45);
  assert.equal(await f.net('sales_revenue'), -90);
  assert.equal(await f.net('cogs'), 40);
  assert.equal(await f.onHand(shirt), 8);
  const pays = await f.all('SELECT method, amount FROM app.sales_invoice_payments WHERE company_id = $1 AND invoice_id = $2 ORDER BY method', [res.id]);
  assert.deepEqual(pays.map((p) => [p.method, num(p.amount)]), [['card', 45], ['cash', 45]]);
  // الرقم من عدّاد الفواتير SI، والإيصال في outbox بمرجع الفاتورة فقط
  const ob = await f.one("SELECT aggregate_key, entity_id FROM app.outbox WHERE company_id = $1 AND topic = 'sales.receipt'");
  assert.equal(ob.entity_id, res.id);
  no500(f.app);
});

test('S2 الإعادة 100 مرة بالمعرّف نفسه ⇒ فاتورة واحدة وحركة واحدة', async () => {
  const f = await fresh('بيع 2');
  const shirt = await f.product('قميص', 45);
  must(await f.stock(shirt, 10, 20), 200);
  const t = await f.till();
  const cart = { lines: [{ variant: shirt, qty: 1 }] };
  const q = await t.dev.quote(cart);
  const op = v7();
  const body = { operationId: op, version: 1, payload: { shift: t.shift, cart, fingerprint: q.fingerprint, pay: { cash: 50 } } };
  const first = must(await t.dev.post('/pos/commands/pos.checkout', body), 200).body.result.id;
  const again = await Promise.all(Array.from({ length: 99 }, () => t.dev.post('/pos/commands/pos.checkout', body)));
  for (const r of again) assert.equal(must(r, 200).body.result.id, first);
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.sales_invoices WHERE company_id = $1')).n), 1);
  assert.equal(await f.onHand(shirt), 9);
  const inv = await f.invoice(first);
  assert.deepEqual([num(inv.cash), num(inv.tendered), num(inv.change_due)], [45, 50, 5]);
  no500(f.app);
});

test('S3 قطعة أخيرة و50 محاولة بيع متزامنة من 10 كاشيرين ⇒ بيع واحد و49 INSUFFICIENT_STOCK', async () => {
  const f = await fresh('بيع 3');
  const last = await f.product('آخر قطعة', 30);
  must(await f.stock(last, 1, 10), 200);
  const tills = [];
  for (let i = 0; i < 10; i++) tills.push(await f.till(`ك${i}`, { card: false }));
  const cart = { lines: [{ variant: last, qty: 1 }] };
  const quotes = await Promise.all(tills.map((t) => t.dev.quote(cart)));
  const tries = tills.flatMap((t, i) => Array.from({ length: 5 }, () => t.dev.op('pos.checkout', { shift: t.shift, cart, fingerprint: quotes[i].fingerprint, pay: { cash: 30 } })));
  const res = await Promise.all(tries);
  assert.equal(res.filter((r) => r.status === 200).length, 1);
  const lost = res.filter((r) => r.status !== 200);
  assert.equal(lost.length, 49);
  for (const r of lost) assert.equal(why(r, 409, 'STATE_CONFLICT'), 'INSUFFICIENT_STOCK');
  assert.equal(await f.onHand(last), 0);
  assert.equal(Number((await f.one("SELECT count(*) AS n FROM app.sales_invoices WHERE company_id = $1 AND status = 'posted'")).n), 1);
  no500(f.app);
});

test('S4+S5 الأرجل: المدفوع + الآجل = الإجمالي، والآجل بلا زبون مرفوض، والآجل بندٌ مفتوح يستحق بعد مدة الزبون', async () => {
  const f = await fresh('بيع 4');
  const v = await f.product('حذاء', 100);
  must(await f.stock(v, 10, 60), 200);
  const t = await f.till();
  const cart = { lines: [{ variant: v, qty: 1 }] };
  assert.equal(why(await t.dev.sell(cart, { cash: 0, credit: 100 }), 409, 'STATE_CONFLICT'), 'CUSTOMER_REQUIRED');
  assert.equal(why(await t.dev.sell(cart, { card: 60, credit: 50 }), 422, 'VALIDATION'), 'PAYMENT_EXCEEDS');
  assert.equal(why(await t.dev.sell(cart, { cash: 30, card: 60 }), 422, 'VALIDATION'), 'PAYMENT_SHORT');
  const cu = await f.customer('سالم', { limit: 1000, terms: 15 });
  const id = rid(await t.dev.sell({ ...cart, customer: cu }, { cash: 40, credit: 60 }));
  const inv = await f.invoice(id);
  assert.deepEqual([num(inv.cash), num(inv.card), num(inv.credit), num(inv.total)], [40, 0, 60, 100]);
  const due = (await f.su.query("SELECT ($1::date + 15)::text AS d", [f.today])).rows[0].d;
  assert.equal(inv.due_date.toISOString?.().slice(0, 10) ?? inv.due_date, due);
  const item = await f.one("SELECT original, open, due_date::text AS due FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND source_type = 'sales_invoice'", [cu]);
  assert.deepEqual([num(item.original), num(item.open), item.due], [60, 60, due]);
  // بلا مدة للزبون ⇒ افتراض الإعدادات 30 يوماً (O3)
  const cu2 = await f.customer('نوري', { limit: 1000 });
  const id2 = rid(await t.dev.sell({ ...cart, customer: cu2 }, { credit: 100 }));
  assert.equal((await f.one('SELECT due_date::text AS d FROM app.sales_invoices WHERE company_id = $1 AND id = $2', [id2])).d,
    (await f.su.query("SELECT ($1::date + 30)::text AS d", [f.today])).rows[0].d);
  no500(f.app);
});

test('S6 حد الائتمان: بلا حد يمر، والكاشير فوق الحد بموافقة، والمنع ممنوع، والمكتب بصلاحية تجاوز وسبب', async () => {
  const f = await fresh('بيع 6');
  const v = await f.product('معطف', 100);
  must(await f.stock(v, 20, 50), 200);
  const t = await f.till();
  const cart = (cu) => ({ lines: [{ variant: v, qty: 1 }], customer: cu });
  // 1) بلا حد ⇒ آجل كامل بلا سؤال
  must(await t.dev.sell(cart(await f.customer('بلا حد')), { credit: 100 }), 200);
  // 2) حد 50 ⇒ الكاشير يحتاج موافقة على التجاوز (50)، ثم تمر بالموافقة
  const lim = await f.customer('حد 50', { limit: 50 });
  assert.equal(why(await t.dev.sell(cart(lim), { credit: 100 }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');
  const sup = await f.staff('branch_manager');
  const req = rid(await t.dev.op('pos.request_approval', { action: 'credit_over_limit', shift: t.shift, amount: 100, cart: cart(lim) }));
  assert.equal(num((await f.one('SELECT value FROM app.pos_approval_tokens WHERE company_id = $1 AND id = $2', [req])).value), 50);
  const code = must(await sup.run('pos.issue_approval', { request: req }), 200).body.code;
  const ok = rid(await t.dev.sell(cart(lim), { credit: 100 }, { approvals: [{ request: req, code }] }));
  assert.equal(num((await f.invoice(ok)).credit), 100);
  // 3) سياسة منع ⇒ POLICY_DENIED حتى مع موافقة
  must(await f.run('pos.set_policy', { role: roleId('cashier'), action: 'credit_over_limit', mode: 'deny' }), 200);
  assert.equal(why(await t.dev.sell(cart(lim), { credit: 100 }), 409, 'STATE_CONFLICT'), 'POLICY_DENIED');
  // 4) المكتب: فوق الحد مرفوض، والتجاوز بلا صلاحية ممنوع، والمالك بسبب يمر
  const draft = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, customer: lim, date: f.today, lines: [{ variant: v, qty: 1 }] }));
  assert.equal(why(await f.run('sales.post', { invoice: draft, version: 1 }), 409, 'STATE_CONFLICT'), 'CREDIT_LIMIT');
  const acc = await f.staff('accountant');
  must(await acc.run('sales.post', { invoice: draft, version: 1, override: true, reason: 'زبون قديم' }), 403);
  assert.equal(why(await f.run('sales.post', { invoice: draft, version: 1, override: true }), 422, 'VALIDATION'), 'reason');
  must(await f.run('sales.post', { invoice: draft, version: 1, override: true, reason: 'زبون قديم' }), 200);
  assert.equal((await f.invoice(draft)).status, 'posted');
  no500(f.app);
});

test('S7+S8 القيد الواحد: التكلفة = تكلفة حركة المخزون، وتحرير الهبوط بنسبة المباع (100 على 10، بيع 3 ⇒ 30، يبقى 70)', async () => {
  const f = await fresh('بيع 7');
  const v = await f.product('ساعة', 80);
  must(await f.stock(v, 10, 50), 200);
  must(await f.run('stock.writedown', { warehouse: f.wh, variant: v, amount: 100, reason: 'هبوط السعر' }), 200);
  const t = await f.till();
  const id = rid(await t.dev.sell({ lines: [{ variant: v, qty: 3 }] }, { cash: 240 }));
  const inv = await f.invoice(id);
  assert.equal(num(inv.cost), 150);
  assert.equal(num(inv.writedown_release), 30);
  const [e] = await f.entries(id);
  assert.ok(e);
  assert.equal((await f.entries(id)).length, 1);
  assert.equal(num((await f.one('SELECT coalesce(sum(cost), 0) AS c FROM app.sales_invoice_lines WHERE company_id = $1 AND invoice_id = $2', [id])).c), 150);
  assert.equal(num((await f.one('SELECT value FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3', [f.wh, v])).value), 350);
  assert.equal(await f.net('inventory_nrv_allowance'), -70);
  assert.equal(await f.net('cogs'), 150 - 30, 'التكلفة 150 ناقص التحرير 30');
  const lines = await f.all('SELECT count(DISTINCT entry_id) AS n FROM app.journal_lines WHERE company_id = $1 AND entry_id = $2', [e.id]);
  assert.equal(Number(lines[0].n), 1);
  no500(f.app);
});

test('S9 الدفعات بالأقرب انتهاءً (FEFO)، والسيريال بلا رقم مرفوض، والسيريال المباع SERIAL_NOT_IN_STOCK', async () => {
  const f = await fresh('بيع 9');
  const exp = async (d) => (await f.su.query('SELECT ($1::date + $2::int)::text AS d', [f.today, d])).rows[0].d;
  const med = await f.product('دواء', 12, {}, { track_lot: true, track_expiry: true, min_shelf_days: 0 });
  must(await f.stock(med, 10, 5, { lots: [{ lot_no: 'FAR', expiry: await exp(300), qty: 6 }, { lot_no: 'NEAR', expiry: await exp(60), qty: 4 }] }), 200);
  const t = await f.till();
  const id = rid(await t.dev.sell({ lines: [{ variant: med, qty: 5 }] }, { cash: 60 }));
  const used = await f.all(`SELECT l.lot_no, b.on_hand AS qty FROM app.lot_balances b JOIN app.lots l ON l.company_id = b.company_id AND l.id = b.lot_id
    WHERE b.company_id = $1 AND b.variant_id = $2 ORDER BY l.lot_no`, [med]);
  assert.deepEqual(used.map((x) => [x.lot_no, num(x.qty)]), [['FAR', 5], ['NEAR', 0]]);
  assert.ok((await f.one('SELECT stock FROM app.sales_invoice_lines WHERE company_id = $1 AND invoice_id = $2', [id])).stock.lots);

  const phone = await f.product('هاتف', 900, {}, { track_serial: true });
  must(await f.stock(phone, 2, 600, { serials: [{ sn: 'SN-A1' }, { sn: 'SN-A2' }] }), 200);
  assert.equal(why(await t.dev.sell({ lines: [{ variant: phone, qty: 1 }] }, { cash: 900 }), 422, 'VALIDATION'), 'serials');
  must(await t.dev.sell({ lines: [{ variant: phone, qty: 1, serials: ['SN-A1'] }] }, { cash: 900 }), 200);
  assert.equal(why(await t.dev.sell({ lines: [{ variant: phone, qty: 1, serials: ['SN-A1'] }] }, { cash: 900 }), 409, 'STATE_CONFLICT'), 'SERIAL_NOT_IN_STOCK');
  assert.equal(await f.onHand(phone), 1);
  no500(f.app);
});

test('S10 التقريب: مطفأ بلا سطر، وعلى 0.250 النقد 47.380 ⇒ 47.500 والفرق 0.120 في حساب التقريب، والبطاقة لا تُقرَّب', async () => {
  const f = await fresh('بيع 10');
  const v = await f.product('عطر', 47.38);
  must(await f.stock(v, 10, 20), 200);
  const t = await f.till();
  const off = rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { cash: 47.38 }));
  assert.equal(num((await f.invoice(off)).rounding), 0);
  must(await f.run('pos.set_settings', { rounding_step: 0.25, rounding_mode: 'nearest' }), 200);
  const on = rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { cash: 50 }));
  const inv = await f.invoice(on);
  assert.deepEqual([num(inv.total), num(inv.cash), num(inv.rounding), num(inv.change_due)], [47.38, 47.5, 0.12, 2.5]);
  assert.equal(await f.net('rounding'), -0.12);
  const card = rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { card: 47.38 }));
  assert.deepEqual([num((await f.invoice(card)).card), num((await f.invoice(card)).rounding)], [47.38, 0]);
  assert.equal(why(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { cash: 47.38 }), 422, 'VALIDATION'), 'PAYMENT_SHORT');
  no500(f.app);
});

test('S11 المندوب حسب التاريخ ومجمّد في الفاتورة، والتداخل REP_OVERLAP', async () => {
  const f = await fresh('بيع 11');
  const v = await f.product('حقيبة', 70);
  must(await f.stock(v, 10, 30), 200);
  const day = async (d) => (await f.su.query('SELECT ($1::date + $2::int)::text AS d', [f.today, d])).rows[0].d;
  const repA = rid(await f.run('parties.create', { kind: 'person', name: 'المندوب أ', roles: ['employee'] }));
  const repB = rid(await f.run('parties.create', { kind: 'person', name: 'المندوب ب', roles: ['employee'] }));
  const repC = rid(await f.run('parties.create', { kind: 'person', name: 'المندوب ج', roles: ['employee'] }));
  const cu = await f.customer('زبون المندوب', { limit: 1000 });
  must(await f.run('parties.assign_rep', { customer: cu, rep: repA, from: await day(-30) }), 200);
  must(await f.run('parties.assign_rep', { customer: cu, rep: repB, from: f.today }), 200);
  assert.equal(why(await f.run('parties.assign_rep', { customer: cu, rep: repA, from: await day(-40) }), 409, 'STATE_CONFLICT'), 'REP_OVERLAP');
  const t = await f.till();
  const id = rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }], customer: cu }, { cash: 70 }));
  assert.equal((await f.invoice(id)).sales_rep_id, repB);
  // مندوب ثالث للفترة المفتوحة: مندوب التاريخ السابق (أ) يختلف عن المندوب الحالي (ج)
  must(await f.run('parties.assign_rep', { customer: cu, rep: repC, from: await day(1) }), 200);
  assert.equal((await f.invoice(id)).sales_rep_id, repB, 'مجمّد عند الترحيل');
  // فاتورة مكتب بتاريخ سابق تأخذ مندوب ذلك التاريخ
  const old = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, customer: cu, date: await day(-5), lines: [{ variant: v, qty: 1 }], pay: { cash: 70, cash_treasury: f.safe } }));
  must(await f.run('sales.post', { invoice: old, version: 1 }), 200);
  assert.equal((await f.invoice(old)).sales_rep_id, repA);
  no500(f.app);
});

test('S12 فشل في منتصف البيع ⇒ لا شيء: لا فاتورة ولا رقم ولا قيد ولا حركة ولا إيصال', async () => {
  const f = await fresh('بيع 12');
  const a = await f.product('أ', 10);
  const phone = await f.product('هاتف', 500, {}, { track_serial: true });
  must(await f.stock(a, 5, 4), 200);
  must(await f.stock(phone, 1, 300, { serials: [{ sn: 'ONE-1' }] }), 200);
  const t = await f.till();
  const before = await f.one('SELECT (SELECT count(*) FROM app.journal_entries WHERE company_id = $1) AS e, (SELECT count(*) FROM app.outbox WHERE company_id = $1) AS o');
  assert.equal(why(await t.dev.sell({ lines: [{ variant: a, qty: 2 }, { variant: phone, qty: 1, serials: ['NOPE-9'] }] }, { cash: 520 }), 409, 'STATE_CONFLICT'), 'SERIAL_NOT_IN_STOCK');
  const after = await f.one('SELECT (SELECT count(*) FROM app.journal_entries WHERE company_id = $1) AS e, (SELECT count(*) FROM app.outbox WHERE company_id = $1) AS o');
  assert.deepEqual(after, before);
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.sales_invoices WHERE company_id = $1')).n), 0);
  assert.equal(await f.onHand(a), 5);
  const id = rid(await t.dev.sell({ lines: [{ variant: a, qty: 1 }] }, { cash: 10 }));
  assert.equal(Number((await f.invoice(id)).no), 1, 'الرقم لم يُستهلك');
  no500(f.app);
});

test('S13 إعادة الطباعة «نسخة 2» بالسياسة، وفتح الدرج بلا بيع بموافقة ويُعدّ في الوردية، والإيصال في outbox مرجع فقط', async () => {
  const f = await fresh('بيع 13');
  const v = await f.product('كوب', 15);
  must(await f.stock(v, 10, 5), 200);
  const t = await f.till();
  const id = rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { cash: 15 }));
  const ev = rid(await t.dev.op('pos.reprint', { shift: t.shift, invoice: id }));
  assert.equal((await f.one('SELECT copy_no FROM app.pos_events WHERE company_id = $1 AND id = $2', [ev])).copy_no, 2);
  must(await t.dev.op('pos.reprint', { shift: t.shift, invoice: id }), 200);
  assert.equal((await f.invoice(id)).reprints, 2);
  // فتح الدرج: الكاشير يحتاج موافقة، والسبب لازم
  assert.equal(why(await t.dev.op('pos.open_drawer', { shift: t.shift, reason: 'فكّة' }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');
  const sup = await f.staff('branch_manager');
  const req = rid(await t.dev.op('pos.request_approval', { action: 'open_drawer', shift: t.shift }));
  // قائمة المشرف تعرض الطلب المعلّق فعلاً وباسم طالبه (الاسم من member_names، لا من app.users المحجوب بـRLS)
  const cashierName = (await f.su.query('SELECT display_name AS n FROM app.users WHERE id = $1', [t.cashier.id])).rows[0].n;
  const pending = must(await sup.read('/pos-approval-requests'), 200).body.items.find((x) => x.id === req);
  assert.ok(pending, 'الطلب المعلّق في قائمة المشرف');
  assert.ok(pending.requested_by);
  assert.equal(pending.requested_by, cashierName);
  const code = must(await sup.run('pos.issue_approval', { request: req }), 200).body.code;
  must(await t.dev.op('pos.open_drawer', { shift: t.shift, reason: 'فكّة', approval: { request: req, code } }), 200);
  assert.equal(Number((await f.one("SELECT count(*) AS n FROM app.pos_events WHERE company_id = $1 AND shift_id = $2 AND kind = 'drawer_open'", [t.shift])).n), 1);
  // الإيصال: مفتاح الفاتورة ومعرّفها، بلا بيانات زبون أو مبالغ
  const ob = await f.all("SELECT aggregate_key, entity_id FROM app.outbox WHERE company_id = $1 AND topic = 'sales.receipt'");
  assert.deepEqual(ob.map((x) => [x.aggregate_key, x.entity_id]), [[id, id]]);
  // فاتورة من نقطة أخرى لا تُطبع هنا
  const t2 = await f.till();
  must(await t2.dev.op('pos.reprint', { shift: t2.shift, invoice: id }), 404);
  no500(f.app);
});

test('S14 تغيّر السعر بعد التسعير ⇒ QUOTE_STALE، والوردية المغلقة SHIFT_CLOSED، والمشغّل لا يرحّل فاتورة مكتب OPERATOR_SCOPE', async () => {
  const f = await fresh('بيع 14');
  const v = await f.product('قلم', 5);
  must(await f.stock(v, 50, 2), 200);
  const t = await f.till();
  const cart = { lines: [{ variant: v, qty: 2 }] };
  const q = await t.dev.quote(cart);
  const p = (await f.one('SELECT product_id FROM app.product_variants WHERE company_id = $1 AND id = $2', [v])).product_id;
  await f.su.query('UPDATE app.product_variants SET price = 6 WHERE company_id = $1 AND id = $2', [f.company, v]);
  assert.ok(p);
  assert.equal(why(await t.dev.op('pos.checkout', { shift: t.shift, cart, fingerprint: q.fingerprint, pay: { cash: 10 } }), 409, 'STATE_CONFLICT'), 'QUOTE_STALE');
  assert.equal(why(await t.dev.op('pos.checkout', { shift: t.shift, cart, fingerprint: 'f'.repeat(64), pay: { cash: 12 } }), 409, 'STATE_CONFLICT'), 'QUOTE_STALE');
  must(await t.dev.sell(cart, { cash: 12 }), 200);
  const draft = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, date: f.today, lines: [{ variant: v, qty: 1 }], pay: { cash: 6, cash_treasury: f.safe } }));
  assert.equal(why(await t.dev.op('sales.post', { invoice: draft, version: 1 }), 403, 'OPERATOR_SCOPE'), undefined);
  must(await t.dev.op('pos.close_shift', { shift: t.shift, count: 12 }), 200);
  assert.equal(why(await t.dev.sell(cart, { cash: 12 }), 409, 'STATE_CONFLICT'), 'SHIFT_CLOSED');
  // حالة الدرج بعد الإغلاق: الوردية السابقة باسم كاشيرها غير فارغ
  const prev = must(await f.get(`/pos-drawer?register=${t.reg}`), 200).body.previous;
  const cashierName = (await f.su.query('SELECT display_name AS n FROM app.users WHERE id = $1', [t.cashier.id])).rows[0].n;
  assert.ok(prev.cashier);
  assert.equal(prev.cashier, cashierName);
  no500(f.app);
});

test('S15 تسليم الحجز يستهلك الكمية المحجوزة ويغلق الحجز، ولا بيع مزدوج', async () => {
  const f = await fresh('بيع 15');
  const v = await f.product('فستان', 120);
  must(await f.stock(v, 3, 70), 200);
  const cu = rid(await f.run('customers.create', { name: 'هدى', phone: '0912345670', branch: f.branch }));
  const r = rid(await f.run('reservations.reserve', { branch: f.branch, warehouse: f.wh, customer: cu, source: 'phone', lines: [{ variant: v, qty: 2 }] }));
  must(await f.run('reservations.confirm', { reservation: r }), 200);
  const pick = (op) => f.run('sales.pickup', { reservation: r, pay: { cash: 240, cash_treasury: f.safe } }, op ? { operationId: op } : {});
  const both = await Promise.all([pick(), pick()]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.equal(why(both.find((x) => x.status === 409), 409, 'STATE_CONFLICT'), 'RESERVATION_CLOSED');
  const id = both.find((x) => x.status === 200).body.result.id;
  const inv = await f.invoice(id);
  assert.deepEqual([inv.reservation_id, num(inv.total), inv.channel], [r, 240, 'office']);
  const rs = await f.one('SELECT hold_status, closed_at FROM app.reservations WHERE company_id = $1 AND id = $2', [r]);
  assert.equal(rs.hold_status, 'fulfilled');
  assert.ok(rs.closed_at);
  assert.equal(Number((await f.one('SELECT coalesce(sum(open), 0) AS n FROM app.stock_claims WHERE company_id = $1 AND reservation_id = $2', [r])).n), 0);
  assert.equal(await f.onHand(v), 1);
  assert.equal(num((await f.one("SELECT price FROM app.sales_invoice_lines WHERE company_id = $1 AND invoice_id = $2", [id])).price), 120);
  no500(f.app);
});

test('S16 فاتورة المكتب: مسودة ثم ترحيل بالتسعير من الخادم، والمرحّلة مختومة، والحذف للمسودة فقط', async () => {
  const f = await fresh('بيع 16م');
  const v = await f.product('طاولة', 300);
  must(await f.stock(v, 5, 200), 200);
  const cu = await f.customer('شركة النور', { limit: 5000, terms: 45 });
  const d = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, customer: cu, date: f.today, discount: 10, lines: [{ variant: v, qty: 2 }],
    pay: { cash: 100, cash_treasury: f.safe, card: 50, card_treasury: f.terminal } }));
  assert.equal((await f.invoice(d)).status, 'draft');
  assert.equal((await f.invoice(d)).no, null);
  must(await f.run('sales.save', { invoice: d, version: 1, branch: f.branch, warehouse: f.wh, customer: cu, date: f.today, discount: 10, lines: [{ variant: v, qty: 2 }],
    pay: { cash: 100, cash_treasury: f.safe, card: 50, card_treasury: f.terminal } }), 200);
  assert.equal(why(await f.run('sales.post', { invoice: d, version: 1 }), 409, 'VERSION_CONFLICT'), undefined);
  must(await f.run('sales.post', { invoice: d, version: 2 }), 200);
  const inv = await f.invoice(d);
  assert.deepEqual([num(inv.subtotal), num(inv.discount), num(inv.total), num(inv.cash), num(inv.card), num(inv.credit)], [600, 60, 540, 100, 50, 390]);
  assert.equal(await f.net('sales_discount'), 60);
  assert.equal(why(await f.run('sales.post', { invoice: d, version: 3 }), 409, 'STATE_CONFLICT'), 'ALREADY_POSTED');
  assert.equal(why(await f.run('sales.delete', { invoice: d, version: 3 }), 409, 'STATE_CONFLICT'), 'ALREADY_POSTED');
  // الختم بالمحفّز نفسه: تعديل حقل لا يمسّه قيد آخر يُرفض بـINVOICE_POSTED، وعدّاد إعادة الطباعة وحده مسموح
  await assert.rejects(f.su.query("UPDATE app.sales_invoices SET note = 'تعديل بعد الترحيل' WHERE company_id = $1 AND id = $2", [f.company, d]), (err) => err.detail === 'INVOICE_POSTED');
  await assert.rejects(f.su.query("UPDATE app.sales_invoices SET total = 1 WHERE company_id = $1 AND id = $2", [f.company, d]));
  await f.su.query('UPDATE app.sales_invoices SET reprints = reprints WHERE company_id = $1 AND id = $2', [f.company, d]);
  const e = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, date: f.today, lines: [] }));
  must(await f.run('sales.delete', { invoice: e, version: 1 }), 200);
  assert.equal(why(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, date: f.today, lines: [{ variant: v, qty: 1 }], pay: { card: 10, card_treasury: f.safe } }), 422, 'VALIDATION'), 'card_treasury');
  no500(f.app);
});

test('S18 القراءات: الإيصال باسم المتجر، وZ بأرقام الوردية الحقيقية (التقريب ليس صفراً)، وسعر سطر المكتب يتغير بالزبون، وبطاقة الزبون بالأعمار', async () => {
  const f = await fresh('متجر الأمل');
  const v = await f.product('عطر', 47.38);
  must(await f.stock(v, 20, 20), 200);
  must(await f.run('pos.set_settings', { rounding_step: 0.25, rounding_mode: 'nearest', receipt_footer: 'شكراً لزيارتكم' }), 200);
  const cust = await f.customer('سالم', { terms: 10 });
  const t = await f.till();
  const a = rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { cash: 50 }));
  rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { card: 47.38 }));
  rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }], customer: cust }, { credit: 47.38 }));
  // الإيصال لنقطة البيع نفسها فقط
  const rc = must(await t.dev.read(`/receipts/${a}`), 200).body.receipt;
  assert.equal(rc.store.name, 'متجر الأمل');
  assert.equal(rc.store.footer, 'شكراً لزيارتكم');
  assert.equal(rc.lines[0].name, 'عطر');
  assert.ok(rc.number);
  assert.deepEqual([num(rc.total), num(rc.cash), num(rc.rounding)], [47.38, 47.5, 0.12]);
  // اسم الكاشير من جدول المستخدمين (المالك لا يقرؤه مباشرة): غير فارغ ويساوي اسم من رحّل الفاتورة
  const cashierName = (await f.su.query('SELECT u.display_name AS n FROM app.sales_invoices i JOIN app.users u ON u.id = i.posted_by WHERE i.company_id = $1 AND i.id = $2', [f.company, a])).rows[0].n;
  assert.ok(cashierName);
  assert.equal(rc.cashier, cashierName);
  const t2 = await f.till();
  must(await t2.dev.read(`/receipts/${a}`), 404);
  // Z: النقد والبطاقة والآجل والتقريب والعدد من فواتير الوردية المرحّلة
  const z = must(await t.dev.read(`/shifts/${t.shift}`), 200).body.shift;
  assert.deepEqual([num(z.cashSales), num(z.cardSales), num(z.creditSales), num(z.rounding), Number(z.invoices)], [47.5, 47.38, 47.38, 0.12, 3]);
  const openerName = (await f.su.query('SELECT u.display_name AS n FROM app.pos_shifts s JOIN app.users u ON u.id = s.opened_by WHERE s.company_id = $1 AND s.id = $2', [f.company, t.shift])).rows[0].n;
  assert.ok(z.openedBy.name);
  assert.equal(z.openedBy.name, openerName);
  // بحث الكاشير عن الزبون
  const found = must(await t.dev.read(`/customers?q=${encodeURIComponent('سالم')}`), 200).body.items;
  assert.deepEqual(found.map((x) => [x.id, num(x.balance)]), [[cust, 47.38]]);
  // المكتب: القائمة والتفاصيل، وسعر السطر يتغير بالزبون
  const listed = must(await f.get('/sales-invoices?channel=pos'), 200).body.items;
  assert.equal(listed.length, 3);
  const one = must(await f.get(`/sales-invoices/${a}`), 200).body.invoice;
  assert.equal(one.status, 'posted');
  assert.equal(one.payments[0].method, 'cash');
  const pl = rid(await f.run('prices.create_list', { name: 'جملة سالم' }));
  must(await f.run('prices.set_items', { list: pl, items: [{ variant: v, unit: 'قطعة', price: 40 }] }), 200);
  must(await f.run('prices.assign', { list: pl, scope: 'customer', customer: cust }), 200);
  const base = must(await f.get(`/sales-price?variant=${v}&branch=${f.branch}&date=${f.today}`), 200).body;
  const forCust = must(await f.get(`/sales-price?variant=${v}&branch=${f.branch}&date=${f.today}&customer=${cust}`), 200).body;
  assert.deepEqual([num(base.price), num(forCust.price)], [47.38, 40]);
  assert.notEqual(base.source, forCust.source);
  // مسودة المكتب تُعرض بسعر اليوم للزبون
  const draft = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, date: f.today, customer: cust, lines: [{ variant: v, qty: 2 }] }));
  const d = must(await f.get(`/sales-invoices/${draft}`), 200).body.invoice;
  assert.deepEqual([d.status, num(d.lines[0].price), num(d.lines[0].net), d.number], ['draft', 40, 80, null]);
  // بطاقة الزبون: الرصيد والمدة والأعمار وآخر الفواتير
  const card = must(await f.get(`/sales-customers/${cust}`), 200).body.customer;
  assert.deepEqual([num(card.balance), card.paymentTermsDays, num(card.aging.current), card.invoices.length], [47.38, 10, 47.38, 1]);
  must(await f.get(`/sales-customers?q=${encodeURIComponent('سالم')}`), 200);
  must(await f.get(`/sales-customers/${v}`), 404);
  // المحاسب يقرأ الفواتير، والكاشير بجلسة كاملة بلا صلاحيات المبيعات لا يقرؤها
  must(await (await f.staff('accountant')).read('/sales-invoices'), 200);
  must(await t.cashier.read('/sales-invoices'), 403);
  no500(f.app);
});

test('S17 الأداء: p95 لبيع 10 سطور ≤ 65ms', async () => {
  const f = await fresh('بيع أداء');
  const vs = [];
  for (let i = 0; i < 10; i++) {
    const v = await f.product(`صنف ${i}`, 10 + i);
    must(await f.stock(v, 1000, 5), 200);
    vs.push(v);
  }
  const t = await f.till();
  const cart = { lines: vs.map((variant) => ({ variant, qty: 1 })) };
  const times = [];
  for (let i = 0; i < 60; i++) {
    const q = await t.dev.quote(cart);
    const t0 = performance.now();
    must(await t.dev.op('pos.checkout', { shift: t.shift, cart, fingerprint: q.fingerprint, pay: { cash: 145 } }), 200);
    if (i >= 10) times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  console.log(`pos.checkout 10 lines: p50 ${times[Math.floor(times.length / 2)].toFixed(1)}ms p95 ${p95.toFixed(1)}ms`);
  assert.ok(p95 <= 65, `p95 ${p95.toFixed(1)}ms`);
  no500(f.app);
});
