// R6-7 المرتجع والاستبدال والفحص — حالات الخطة 1–17 وضوابط المالك الثلاثة.
// كل اختبار من شركة جديدة فارغة عبر HTTP: المالك من الإدارة، والكاشير من جهاز بيع معتمد بالـPIN.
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
let pins = 500000;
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
  const quarantine = async () => (await one("SELECT id FROM app.warehouses WHERE company_id = $1 AND kind = 'quarantine'"))?.id;
  const qHand = async (variant) => num((await one(`SELECT coalesce(sum(b.on_hand), 0) AS q FROM app.stock_balances b JOIN app.warehouses w ON w.company_id = b.company_id AND w.id = b.warehouse_id
    WHERE b.company_id = $1 AND w.kind = 'quarantine' AND b.variant_id = $2`, [variant])).q);
  const ret = (id) => one('SELECT * FROM app.sales_returns WHERE company_id = $1 AND id = $2', [id]);
  const retLines = (id) => all('SELECT * FROM app.sales_return_lines WHERE company_id = $1 AND return_id = $2 ORDER BY line_no', [id]);
  const retEntries = (id) => all("SELECT * FROM app.journal_entries WHERE company_id = $1 AND source_type = 'sales_return' AND source_id = $2", [id]);
  const balanced = async (entry) => num((await one('SELECT sum(amount) AS s FROM app.journal_lines WHERE company_id = $1 AND entry_id = $2', [entry])).s);
  const roleSum = async (entry, role) => num((await one(`SELECT coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l WHERE l.company_id = $1 AND l.entry_id = $2
    AND l.account_id = (SELECT account_id FROM app.account_determination WHERE company_id = $1 AND role = $3 AND account_id IS NOT NULL ORDER BY valid_from DESC LIMIT 1)`, [entry, role])).s);
  const credit = async (cu) => num((await one(`SELECT coalesce(sum(o.open), 0) AS s FROM app.open_items o JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
    WHERE o.company_id = $1 AND o.party_id = $2 AND o.side = 'credit' AND a.control_kind = 'receivable'`, [cu])).s);
  /** تقادم الفاتورة n يوماً (اختبار فقط): تجاوز ختم المرحَّل بالمشرف العام. */
  const age = async (invoiceId, days) => {
    await su.query('ALTER TABLE app.sales_invoices DISABLE TRIGGER t30_sealed');
    await su.query('UPDATE app.sales_invoices SET doc_date = doc_date - $3::int WHERE company_id = $1 AND id = $2', [company, invoiceId, days]);
    await su.query('ALTER TABLE app.sales_invoices ENABLE TRIGGER t30_sealed');
  };
  /** رصيد نقدي افتتاحي للخزينة أو الدرج قبل الرد النقدي (lock_subledgers يمنع الرصيد السالب بـINSUFFICIENT_CASH). */
  const fund = async (treasury, amount, br = branch) => must(await run('opening.post', { event: 'opening_treasury', branch: br, date: today, amount, treasury_id: treasury }), 200);
  return { app, su, owner, company, run, get, one, all, branch, wh, activity, today, safe, terminal, staff, till, product, stock, customer, net, book, onHand, invoice, entries,
    quarantine, qHand, ret, retLines, retEntries, balanced, roleSum, credit, age, fund };
}


/** موافقة مشرف على فعل مرتجع: طلب من جهاز الكاشير ببصمة المرتجع، ثم إصدار الرمز من جلسة المدير. */
const approve = async (f, t, action, body, extra = {}) => {
  f.sup = f.sup ?? await f.staff('branch_manager');
  const req = rid(await t.dev.op('pos.request_return_approval', { shift: t.shift, action, return: body, ...extra }));
  const code = must(await f.sup.run('pos.issue_approval', { request: req }), 200).body.code;
  return { request: req, code };
};

test('R1 مرتجع سطر من فاتورة نقدية ⇒ مستند SR واحد بقيد واحد متوازن، والنقد من الدرج، والقطعة في الفحص لا في المخزن البيعي، وZ', async () => {
  const f = await fresh('مرتجع 1');
  const dress = await f.product('فستان', 320);
  must(await f.stock(dress, 5, 150), 200);
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: [{ variant: dress, qty: 2 }] }, { cash: 640 }));
  assert.equal(await f.book(t.drawer), 640);
  const res = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 200).body.result;
  const r = await f.ret(res.id);
  assert.equal(r.status, 'posted');
  assert.equal(r.branch_id, f.branch);
  assert.deepEqual([num(r.total), num(r.cash), num(r.credit), num(r.store_credit), num(r.cost)], [320, 320, 0, 0, 150]);
  const es = await f.retEntries(res.id);
  assert.equal(es.length, 1, 'قيد واحد');
  assert.equal(await f.balanced(es[0].id), 0);
  assert.equal(await f.book(t.drawer), 320);
  assert.equal(await f.roleSum(es[0].id, 'sales_returns'), 320);
  assert.equal(await f.onHand(dress), 3, 'لا يعود للرف');
  assert.equal(await f.qHand(dress), 1, 'في مخزن الفحص');
  // Z: المرتجع النقدي يظهر، والمتوقع = الدرج
  const z = must(await t.dev.read(`/shifts/${t.shift}`), 200).body.shift;
  assert.equal(num(z.cashReturns), 320);
  assert.equal(num(z.returns), 1);
  // القراءة وإيصال الجهاز
  const doc = must(await f.get(`/sales-returns/${res.id}`), 200).body.sales_return;
  assert.match(doc.number, /-SR-\d{4}-000001$/);
  assert.equal(doc.invoiceNumber.includes('-SI-'), true);
  must(await t.dev.read(`/return-receipts/${res.id}`), 200);
  no500(f.app);
});

test('R2 المعرّف نفسه 100 مرة ⇒ مرتجع واحد؛ ومرتجعان متزامنان على آخر قطعة ⇒ واحد وRETURN_QTY_EXCEEDED', async () => {
  const f = await fresh('مرتجع 2');
  const v = await f.product('قميص', 50);
  must(await f.stock(v, 5, 20), 200);
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 2 }] }, { cash: 100 }));
  const op = v7();
  const body = { operationId: op, version: 1, payload: { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] } };
  const first = must(await t.dev.post('/pos/commands/pos.return', body), 200).body.result.id;
  const again = await Promise.all(Array.from({ length: 99 }, () => t.dev.post('/pos/commands/pos.return', body)));
  for (const r of again) assert.equal(must(r, 200).body.result.id, first);
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.sales_returns WHERE company_id = $1')).n), 1);
  // آخر قطعة: محاولتان متزامنتان من كاشيرين
  const t2 = await f.till('ك2', { card: false });
  const tries = await Promise.all([t, t2].map((x) => x.dev.op('pos.return', { shift: x.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] })));
  assert.equal(tries.filter((r) => r.status === 200).length, 1);
  const lost = tries.find((r) => r.status !== 200);
  assert.equal(why(lost, 409, 'STATE_CONFLICT'), 'RETURN_QTY_EXCEEDED');
  assert.equal(await f.qHand(v), 2);
  no500(f.app);
});

test('R3 أكثر من المتبقي مرفوض، وثلاثة مرتجعات جزئية تستنفد السطر', async () => {
  const f = await fresh('مرتجع 3');
  const v = await f.product('جوارب', 10);
  must(await f.stock(v, 10, 4), 200);
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 3 }] }, { cash: 30 }));
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 4 }] }), 409, 'STATE_CONFLICT'), 'RETURN_QTY_EXCEEDED');
  for (let i = 0; i < 3; i++) must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 200);
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 409, 'STATE_CONFLICT'), 'RETURN_QTY_EXCEEDED');
  const ri = must(await t.dev.read(`/return-invoice?q=${inv}`), 200).body.invoice;
  assert.equal(num(ri.lines[0].remaining), 0);
  assert.equal(num((await f.one("SELECT sum(total) AS s FROM app.sales_returns WHERE company_id = $1", [])).s), 30);
  no500(f.app);
});

test('R4 خصم الفاتورة 10% على ثلاثة سطور: مرتجعات جزئية متتالية ⇒ الأنصبة = خصم الرأس بالضبط، والمردود = صافي الفاتورة، 4102 مدين و4103 دائن', async () => {
  const f = await fresh('مرتجع 4');
  const a = await f.product('أ', 33.333);
  const b = await f.product('ب', 17);
  const c = await f.product('ج', 9.999);
  for (const v of [a, b, c]) must(await f.stock(v, 20, 3), 200);
  const t = await f.till();
  // المالك على الجهاز مدير: الخصم مسموح له؛ الكاشير يحتاج موافقة ⇒ نستعمل مكتب المالك لفاتورة بخصم رأس
  const d = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, date: f.today, discount: 10,
    lines: [{ variant: a, qty: 3 }, { variant: b, qty: 7 }, { variant: c, qty: 1 }], pay: { cash: 0, cash_treasury: f.safe } }));
  // الدفع كله نقداً بعد معرفة الإجمالي
  const inv0 = must(await f.get(`/sales-invoices/${d}`), 200).body.invoice;
  const sub = Math.round(inv0.lines.reduce((s, l) => s + Number(l.net), 0) * 1000) / 1000;
  const totalPre = Math.round((sub - Math.round(sub * 0.1 * 1000) / 1000) * 1000) / 1000;
  must(await f.run('sales.save', { invoice: d, version: 1, branch: f.branch, warehouse: f.wh, date: f.today, discount: 10,
    lines: [{ variant: a, qty: 3 }, { variant: b, qty: 7 }, { variant: c, qty: 1 }], pay: { cash: totalPre, cash_treasury: f.safe } }), 200);
  must(await f.run('sales.post', { invoice: d, version: 2 }), 200);
  const inv = await f.invoice(d);
  const header = num(inv.discount);
  assert.ok(header > 0);
  const parts = [[{ line: 1, qty: 1 }, { line: 2, qty: 3 }], [{ line: 1, qty: 1 }, { line: 3, qty: 1 }], [{ line: 1, qty: 1 }, { line: 2, qty: 4 }]];
  await f.fund(t.drawer, 1000); // الفاتورة قُبضت في الخزنة، والرد من الدرج
  const bookBefore = await f.book(t.drawer);
  const ids = [];
  for (const lines of parts) ids.push(must(await t.dev.op('pos.return', { shift: t.shift, invoice: d, lines }), 200).body.result.id);
  const shares = num((await f.one('SELECT sum(invoice_discount_share) AS s FROM app.sales_return_lines WHERE company_id = $1', [])).s);
  assert.equal(shares, header, 'مجموع الأنصبة = خصم الرأس');
  const refunded = num((await f.one('SELECT sum(total) AS s FROM app.sales_returns WHERE company_id = $1', [])).s);
  assert.equal(refunded, num(inv.total), 'المردود الكلي = صافي الفاتورة');
  const cashOut = num((await f.one('SELECT sum(cash - rounding) AS s FROM app.sales_returns WHERE company_id = $1', [])).s);
  assert.equal(await f.book(t.drawer), Math.round((bookBefore - cashOut) * 1000) / 1000, 'الدرج ناقص المردود نقداً');
  const e = (await f.retEntries(ids[0]))[0];
  assert.ok(await f.roleSum(e.id, 'sales_returns') > 0, '4102 مدين');
  assert.ok(await f.roleSum(e.id, 'sales_discount') < 0, '4103 دائن');
  no500(f.app);
});

test('R5 الآجل: غير مسدد ⇒ تخفيض الذمة بلا نقد؛ ونقد + آجل ⇒ الذمة أولاً ثم الباقي نقداً', async () => {
  const f = await fresh('مرتجع 5');
  const v = await f.product('بنطال', 100);
  must(await f.stock(v, 10, 40), 200);
  const t = await f.till();
  const cu = await f.customer('محل الأمل', { limit: 5000 });
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 2 }], customer: cu }, { credit: 200 }));
  const drawer0 = await f.book(t.drawer);
  const r1 = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 200).body.result.id;
  const x1 = await f.ret(r1);
  assert.deepEqual([num(x1.credit), num(x1.cash), num(x1.store_credit)], [100, 0, 0]);
  assert.equal(await f.book(t.drawer), drawer0, 'لا نقد');
  const open = await f.one("SELECT sum(open) AS o FROM app.open_items WHERE company_id = $1 AND source_type = 'sales_invoice' AND source_id = $2", [inv]);
  assert.equal(num(open.o), 100);
  assert.equal(await f.credit(cu), 0, 'لا رصيد معلّق');
  // نقد 40 + آجل 60 لقطعة بـ100 ⇒ الذمة 60 أولاً ثم 40 نقداً
  const inv2 = rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }], customer: cu }, { cash: 40, credit: 60 }));
  const r2 = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv2, lines: [{ line: 1, qty: 1 }] }), 200).body.result.id;
  const x2 = await f.ret(r2);
  assert.deepEqual([num(x2.credit), num(x2.cash)], [60, 40]);
  no500(f.app);
});

test('R6 + ضابط 1 رجل البطاقة: نقداً بموافقة refund_card_as_cash أو رصيداً؛ الرصيد في بطاقة الزبون ويُستعمل برجل store_credit (الأقدم أولاً)، والإنفاق المتزامن مرة واحدة', async () => {
  const f = await fresh('مرتجع 6');
  const v = await f.product('حقيبة', 80);
  must(await f.stock(v, 20, 30), 200);
  const t = await f.till();
  const cu = await f.customer('سارة', { limit: 0 });
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 3 }], customer: cu }, { card: 240 }));
  const body = { invoice: inv, lines: [{ line: 1, qty: 1 }] };
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, ...body }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');
  const ap = await approve(f, t, 'refund_card_as_cash', body);
  assert.equal(num((await f.one('SELECT value FROM app.pos_approval_tokens WHERE company_id = $1 AND id = $2', [ap.request])).value), 80);
  await f.fund(t.drawer, 500); // دُفعت الفاتورة بالبطاقة، فالدرج بلا نقد قبل الرد
  const bookBefore = await f.book(t.drawer);
  const r1 = must(await t.dev.op('pos.return', { shift: t.shift, ...body, approvals: [ap] }), 200).body.result.id;
  const x1 = await f.ret(r1);
  assert.equal(await f.book(t.drawer), bookBefore - (num(x1.cash) - num(x1.rounding)));
  // رصيد بلا موافقة
  const r2 = must(await t.dev.op('pos.return', { shift: t.shift, ...body, refund: 'store_credit' }), 200).body.result.id;
  assert.equal(num((await f.ret(r2)).store_credit), 80);
  must(await t.dev.op('pos.return', { shift: t.shift, ...body, refund: 'store_credit' }), 200);
  assert.equal(await f.credit(cu), 160);
  const card = must(await f.get(`/sales-customers/${cu}`), 200).body.customer;
  assert.equal(num(card.storeCredit), 160);
  assert.equal(num(must(await t.dev.read(`/customers/${cu}/credit`), 200).body.store_credit), 160);
  // ضابط 1: بيعتان متزامنتان كل منهما تنفق الرصيد كله ⇒ واحدة وSTORE_CREDIT_SHORT
  const cart = { lines: [{ variant: v, qty: 2 }], customer: cu };
  const t2 = await f.till('ك2', { card: false });
  const [q1, q2] = await Promise.all([t.dev.quote(cart), t2.dev.quote(cart)]);
  const res = await Promise.all([
    t.dev.op('pos.checkout', { shift: t.shift, cart, fingerprint: q1.fingerprint, pay: { store_credit: 160 } }),
    t2.dev.op('pos.checkout', { shift: t2.shift, cart, fingerprint: q2.fingerprint, pay: { store_credit: 160 } })]);
  assert.equal(res.filter((r) => r.status === 200).length, 1);
  assert.equal(why(res.find((r) => r.status !== 200), 409, 'STATE_CONFLICT'), 'STORE_CREDIT_SHORT');
  assert.equal(await f.credit(cu), 0);
  const sold = await f.invoice(res.find((r) => r.status === 200).body.result.id);
  assert.deepEqual([num(sold.store_credit), num(sold.credit), num(sold.total)], [160, 0, 160]);
  const kinds = await f.all("SELECT kind, amount FROM app.allocations WHERE company_id = $1 AND kind = 'store_credit' ORDER BY created_at", []);
  assert.deepEqual(kinds.map((k) => num(k.amount)), [80, 80], 'الأقدم أولاً، بند بعد بند');
  no500(f.app);
});

test('R7 التقريب: مطفأ ⇒ بلا فرق؛ مفعّل 0.250 ⇒ النقد المردود مقرّب والفرق على 5180؛ الرصيد لا يُقرّب', async () => {
  const f = await fresh('مرتجع 7');
  const v = await f.product('قلم', 2.33);
  must(await f.stock(v, 50, 1), 200);
  const t = await f.till();
  const cu = await f.customer('علي', { limit: 0 });
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 6 }], customer: cu }, { cash: 13.98 }));
  const r0 = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 200).body.result.id;
  assert.deepEqual([num((await f.ret(r0)).cash), num((await f.ret(r0)).rounding)], [2.33, 0]);
  must(await f.run('pos.set_settings', { rounding_step: 0.25, rounding_mode: 'nearest' }), 200);
  const r1 = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 200).body.result.id;
  const x1 = await f.ret(r1);
  assert.deepEqual([num(x1.cash), num(x1.rounding), num(x1.total)], [2.25, -0.08, 2.33]);
  const e = (await f.retEntries(r1))[0];
  assert.equal(await f.roleSum(e.id, 'rounding'), -0.08, 'ربح التقريب دائن 5180');
  const r2 = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }], refund: 'store_credit' }), 200).body.result.id;
  assert.deepEqual([num((await f.ret(r2)).store_credit), num((await f.ret(r2)).rounding)], [2.33, 0]);
  no500(f.app);
});

test('R8 خارج المهلة ⇒ APPROVAL_REQUIRED، والموافقة مربوطة بالبصمة (تغيير الكمية يبطلها)، ومهلة الاستبدال مستقلة', async () => {
  const f = await fresh('مرتجع 8');
  const v = await f.product('حذاء', 60);
  const w = await f.product('حذاء آخر', 60);
  for (const x of [v, w]) must(await f.stock(x, 10, 25), 200);
  must(await f.run('returns.set_policy', { return_days: 14, exchange_days: 30 }), 200);
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 3 }] }, { cash: 180 }));
  await f.age(inv, 20);
  const body = { invoice: inv, lines: [{ line: 1, qty: 1 }] };
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, ...body }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');
  const ap = await approve(f, t, 'return_late', body);
  assert.equal(num((await f.one('SELECT value FROM app.pos_approval_tokens WHERE company_id = $1 AND id = $2', [ap.request])).value), 6, 'ستة أيام تأخير');
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 2 }], approvals: [ap] }), 409, 'STATE_CONFLICT'), 'APPROVAL_CART_CHANGED');
  const rid1 = must(await t.dev.op('pos.return', { shift: t.shift, ...body, approvals: [ap] }), 200).body.result.id;
  assert.equal((await f.ret(rid1)).late, true);
  // الاستبدال بعد 20 يوماً ضمن مهلته 30 ⇒ بلا موافقة
  const cart = { lines: [{ variant: w, qty: 1 }] };
  const q = await t.dev.quote(cart);
  must(await t.dev.op('pos.exchange', { shift: t.shift, return: body, cart, fingerprint: q.fingerprint, pay: {} }), 200);
  no500(f.app);
});

test('R9 بلا فاتورة: بلا موافقة مرفوض؛ بموافقة رصيد فقط بأقل سعر 90 يوماً، والتكلفة من المتوسط ثم آخر حركة وإلا RETURN_COST_UNKNOWN', async () => {
  const f = await fresh('مرتجع 9');
  const v = await f.product('كوب', 15);
  must(await f.stock(v, 10, 6), 200);
  const t = await f.till();
  const cu = await f.customer('بلا فاتورة', { limit: 0 });
  const body = { customer: cu, lines: [{ variant: v, qty: 1 }] };
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, ...body, refund: 'cash' }), 422, 'VALIDATION'), 'NO_INVOICE_CREDIT_ONLY');
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, ...body }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');
  // بيع بسعر 15 ثم المرتجع بلا فاتورة: أقل سعر مرحّل في 90 يوماً = 15، ورصيد فقط
  must(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { cash: 15 }), 200);
  const ap = await approve(f, t, 'return_without_invoice', body);
  const r = must(await t.dev.op('pos.return', { shift: t.shift, ...body, approvals: [ap] }), 200).body.result.id;
  const x = await f.ret(r);
  assert.deepEqual([num(x.total), num(x.store_credit), num(x.cash), num(x.cost)], [15, 15, 0, 6]);
  assert.equal((await f.retLines(r))[0].price_source, 'min90');
  // صنف بلا رصيد ولا حركة ⇒ RETURN_COST_UNKNOWN
  const ghost = await f.product('شبح', 5);
  const g = { customer: cu, lines: [{ variant: ghost, qty: 1 }] };
  const ap2 = await approve(f, t, 'return_without_invoice', g).catch(() => null);
  assert.equal(ap2, null, 'لا يُطلب إذن لما لا تُعرف تكلفته');
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, ...g }), 409, 'STATE_CONFLICT'), 'RETURN_COST_UNKNOWN');
  no500(f.app);
});

test('R10 السيريال: بلا رقم مرفوض، ورقم من فاتورة أخرى SERIAL_NOT_SOLD_HERE، وبلا فاتورة مرفوض، ويعود بتكلفته', async () => {
  const f = await fresh('مرتجع 10');
  const phone = await f.product('هاتف', 900, {}, { track_serial: true });
  must(await f.stock(phone, 3, 600, { serials: [{ sn: 'SN-1' }, { sn: 'SN-2' }, { sn: 'SN-3' }] }), 200);
  const t = await f.till();
  const i1 = rid(await t.dev.sell({ lines: [{ variant: phone, qty: 1, serials: ['SN-1'] }] }, { cash: 900 }));
  const i2 = rid(await t.dev.sell({ lines: [{ variant: phone, qty: 1, serials: ['SN-2'] }] }, { cash: 900 }));
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, invoice: i1, lines: [{ line: 1, qty: 1 }] }), 422, 'VALIDATION'), 'SERIAL_REQUIRED');
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, invoice: i1, lines: [{ line: 1, qty: 1, serials: ['SN-2'] }] }), 409, 'STATE_CONFLICT'), 'SERIAL_NOT_SOLD_HERE');
  const cu = await f.customer('ز', { limit: 0 });
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, customer: cu, lines: [{ variant: phone, qty: 1 }] }), 409, 'STATE_CONFLICT'), 'SERIAL_NOT_SOLD_HERE');
  const r = must(await t.dev.op('pos.return', { shift: t.shift, invoice: i1, lines: [{ line: 1, qty: 1, serials: ['SN-1'] }] }), 200).body.result.id;
  assert.equal(num((await f.ret(r)).cost), 600);
  const unit = await f.one("SELECT u.disposition, w.kind FROM app.serial_units u JOIN app.serial_identifiers s ON s.company_id = u.company_id AND s.unit_id = u.id JOIN app.warehouses w ON w.company_id = u.company_id AND w.id = u.warehouse_id WHERE u.company_id = $1 AND s.value = 'SN1'", []);
  assert.deepEqual([unit.disposition, unit.kind], ['stock', 'quarantine']);
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, invoice: i1, lines: [{ line: 1, qty: 1, serials: ['SN-1'] }] }), 409, 'STATE_CONFLICT'), 'RETURN_QTY_EXCEEDED');
  assert.ok(i2);
  no500(f.app);
});

test('R11 + ضابط 3 قابلية الإرجاع: الفئة «لا» يرثها الصنف، والصنف يستثني نفسه، وتغيير العلم بعد البيع لا يغيّر حق الفاتورة، وغير القابل عند الكاشير مرفوض', async () => {
  const f = await fresh('مرتجع 11');
  const cat = rid(await f.run('catalog.create_category', { name: 'ملابس داخلية' }));
  const pid = rid(await f.run('catalog.create_product', { kind: 'goods', name: 'طقم', unit: 'قطعة', activity: f.activity, price: 40, category: cat, options: [], variants: [{ values: [] }] }));
  const v = (await f.one('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [pid])).id;
  must(await f.stock(v, 10, 10), 200);
  const t = await f.till();
  const before = rid(await t.dev.sell({ lines: [{ variant: v, qty: 2 }] }, { cash: 80 }));
  must(await f.run('returns.set_returnable', { category: cat, returnable: false }), 200);
  const after = rid(await t.dev.sell({ lines: [{ variant: v, qty: 2 }] }, { cash: 80 }));
  assert.equal((await f.one('SELECT returnable FROM app.sales_invoice_lines WHERE company_id = $1 AND invoice_id = $2', [before])).returnable, true);
  assert.equal((await f.one('SELECT returnable FROM app.sales_invoice_lines WHERE company_id = $1 AND invoice_id = $2', [after])).returnable, false, 'يرث من الفئة');
  must(await t.dev.op('pos.return', { shift: t.shift, invoice: before, lines: [{ line: 1, qty: 1 }] }), 200);
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, invoice: after, lines: [{ line: 1, qty: 1 }] }), 409, 'STATE_CONFLICT'), 'POLICY_DENIED');
  // المدير مسموح له، والصنف يستثني نفسه من فئته
  must(await f.run('returns.set_returnable', { product: pid, returnable: true }), 200);
  const third = rid(await t.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { cash: 40 }));
  assert.equal((await f.one('SELECT returnable FROM app.sales_invoice_lines WHERE company_id = $1 AND invoice_id = $2', [third])).returnable, true);
  const settings = must(await f.get('/return-settings'), 200).body;
  assert.equal(settings.categories.find((c) => c.id === cat).returnable, false);
  assert.equal(settings.products.find((p) => p.id === pid).returnable, true);
  no500(f.app);
});

test('R12 + R13 عكس التحرير وE7: تخفيض 100 على 10، بيع 3 (تحرير 30)، مرتجع 1 ⇒ عكس 10 في القيد نفسه وصف على الفحص، وقيد واحد بتكلفة الأصل', async () => {
  const f = await fresh('مرتجع 12');
  const v = await f.product('ساعة', 80);
  must(await f.stock(v, 10, 50), 200);
  must(await f.run('stock.writedown', { warehouse: f.wh, variant: v, amount: 100, reason: 'هبوط السعر' }), 200);
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 3 }] }, { cash: 240 }));
  assert.equal(num((await f.invoice(inv)).writedown_release), 30);
  const r = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 200).body.result.id;
  const x = await f.ret(r);
  assert.deepEqual([num(x.reinstate), num(x.cost)], [10, 50]);
  const es = await f.retEntries(r);
  assert.equal(es.length, 1);
  assert.equal(await f.roleSum(es[0].id, 'inventory_nrv_allowance'), -10);
  const q = await f.quarantine();
  const wd = await f.all('SELECT kind, amount FROM app.inventory_writedowns WHERE company_id = $1 AND warehouse_id = $2', [q]);
  assert.deepEqual(wd.map((w) => [w.kind, num(w.amount)]), [['return_reinstate', 10]]);
  // E7: مستند المخزون sale_return بلا قيد من القادح
  assert.equal(Number((await f.one("SELECT count(*) AS n FROM app.journal_entries WHERE company_id = $1 AND source_type = 'stock_document' AND source_id = $2", [x.stock_document_id])).n), 0);
  assert.equal((await f.su.query("SELECT posted_by FROM app.stock_movement_types WHERE key = 'sale_return'")).rows[0].posted_by, 'owner_document');
  no500(f.app);
});

test('R14 الفحص: سليم ⇒ للمتاح بتكلفته ومخصصه؛ مخفّض ⇒ تخفيض بالتحقق الثنائي؛ هالك ⇒ damage بقيده؛ أكثر من الموجود مرفوض', async () => {
  const f = await fresh('مرتجع 14');
  const v = await f.product('معطف', 200);
  must(await f.stock(v, 10, 100), 200);
  must(await f.run('stock.writedown', { warehouse: f.wh, variant: v, amount: 100, reason: 'موسم منتهٍ' }), 200);
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 5 }] }, { cash: 1000 }));
  const r = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 4 }] }), 200).body.result.id;
  const q = await f.quarantine();
  const keeper = await f.staff('warehouse_keeper');
  const list = must(await keeper.read('/quarantine'), 200).body.items;
  assert.equal(list.length, 1);
  assert.equal(num(list[0].remaining), 4);
  const net = async (w) => num((await f.one(`SELECT coalesce(sum(CASE WHEN kind IN ('writedown','return_reinstate','move_in') THEN amount ELSE -amount END), 0) AS n
    FROM app.inventory_writedowns WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3`, [w, v])).n);
  assert.equal(await net(q), 40, 'أُعيد 40 (4 من 5 بيعت بتحرير 50)');
  // سليم: قطعة إلى المخزن البيعي بتكلفة 100 ونصيب 10 من المخصص
  const sales0 = await f.onHand(v);
  must(await keeper.run('returns.inspect', { return: r, line: 1, qty: 1, decision: 'sound' }), 200);
  assert.equal(await f.onHand(v), sales0 + 1);
  assert.equal(await f.qHand(v), 3);
  assert.equal(await net(q), 30);
  // مخفّض: يحتاج صلاحية التخفيض (المالك) والتحقق الثنائي وسبباً
  assert.equal(why(await f.run('returns.inspect', { return: r, line: 1, qty: 1, decision: 'discounted', amount: 20 }), 422, 'VALIDATION'), 'reason');
  must(await f.run('returns.inspect', { return: r, line: 1, qty: 1, decision: 'discounted', amount: 20, reason: 'خدش في الكم' }), 200);
  assert.equal(await f.qHand(v), 2);
  // هالك: damage بقيد خسارة
  const d = must(await f.run('returns.inspect', { return: r, line: 1, qty: 1, decision: 'scrap', reason: 'ممزق' }), 200).body.result.id;
  const doc = (await f.one('SELECT stock_document_id FROM app.return_inspections WHERE company_id = $1 AND id = $2', [d])).stock_document_id;
  assert.equal((await f.one('SELECT type FROM app.stock_documents WHERE company_id = $1 AND id = $2', [doc])).type, 'damage');
  assert.equal(Number((await f.one("SELECT count(*) AS n FROM app.journal_entries WHERE company_id = $1 AND source_type = 'stock_document' AND source_id = $2", [doc])).n), 1);
  assert.equal(why(await keeper.run('returns.inspect', { return: r, line: 1, qty: 2, decision: 'sound' }), 409, 'STATE_CONFLICT'), 'INSPECT_QTY_EXCEEDED');
  must(await keeper.run('returns.inspect', { return: r, line: 1, qty: 1, decision: 'sound' }), 200);
  assert.equal(await f.qHand(v), 0);
  assert.equal(await net(q), 0, 'لا مخصص يتيم في الفحص');
  assert.equal(must(await keeper.read('/quarantine'), 200).body.items.length, 0);
  // الكاشير لا يفحص
  must(await t.cashier.run('returns.inspect', { return: r, line: 1, qty: 1, decision: 'sound' }), 403);
  no500(f.app);
});

test('R15 الاستبدال: أغلى ⇒ يدفع الفرق، أرخص ⇒ يُرد الفرق؛ قيدان مرتبطان بexchange_id؛ وفشل البيع ⇒ لا مرتجع ولا فاتورة ولا حركة', async () => {
  const f = await fresh('مرتجع 15');
  const shirt = await f.product('قميص', 60);
  const jeans = await f.product('جينز', 100);
  const cap = await f.product('قبعة', 25);
  const rare = await f.product('نادر', 30);
  for (const x of [shirt, jeans, cap]) must(await f.stock(x, 10, 20), 200);
  must(await f.stock(rare, 1, 10), 200);
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: [{ variant: shirt, qty: 3 }] }, { cash: 180 }));
  const drawer0 = await f.book(t.drawer);
  // أغلى: قميص (60) بجينز (100) ⇒ يدفع 40
  const c1 = { lines: [{ variant: jeans, qty: 1 }] };
  const q1 = await t.dev.quote(c1);
  const x1 = must(await t.dev.op('pos.exchange', { shift: t.shift, return: { invoice: inv, lines: [{ line: 1, qty: 1 }] }, cart: c1, fingerprint: q1.fingerprint, pay: { cash: 40 } }), 200).body.result;
  assert.ok(x1.id && !('invoice' in x1) && !('exchange' in x1)); // النتيجة القياسية وحدها (إعادة الأمر بالمعرّف نفسه تطابقها)
  assert.equal(await f.book(t.drawer), drawer0 + 40);
  const r1 = await f.ret(x1.id);
  assert.ok(r1.exchange_id);
  const [{ id: sid }] = await f.all('SELECT id FROM app.sales_invoices WHERE company_id = $1 AND exchange_id = $2', [r1.exchange_id]);
  const s1 = await f.invoice(sid);
  assert.equal(s1.exchange_id, r1.exchange_id);
  assert.equal((await f.retEntries(x1.id)).length, 1);
  assert.equal((await f.entries(sid)).length, 1);
  // إيصال المرتجع يحمل فاتورة الاستبدال (تقرؤها شاشة الكاشير بدل نتيجة الأمر)
  const rc1 = must(await t.dev.read(`/return-receipts/${x1.id}`), 200).body.receipt;
  assert.equal(rc1.exchangeInvoice.id, sid);
  // أرخص: قميص (60) بقبعة (25) ⇒ يُرد 35 نقداً
  const c2 = { lines: [{ variant: cap, qty: 1 }] };
  const q2 = await t.dev.quote(c2);
  must(await t.dev.op('pos.exchange', { shift: t.shift, return: { invoice: inv, lines: [{ line: 1, qty: 1 }] }, cart: c2, fingerprint: q2.fingerprint, pay: {} }), 200);
  assert.equal(await f.book(t.drawer), drawer0 + 40 - 35);
  // فشل وسط الأمر (نفاد الصنف الجديد) ⇒ لا شيء
  const c3 = { lines: [{ variant: rare, qty: 2 }] };
  const q3 = await t.dev.quote(c3);
  const n0 = Number((await f.one('SELECT count(*) AS n FROM app.sales_returns WHERE company_id = $1')).n);
  assert.equal(why(await t.dev.op('pos.exchange', { shift: t.shift, return: { invoice: inv, lines: [{ line: 1, qty: 1 }] }, cart: c3, fingerprint: q3.fingerprint, pay: { cash: 0 } }), 409, 'STATE_CONFLICT'), 'INSUFFICIENT_STOCK');
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.sales_returns WHERE company_id = $1')).n), n0);
  assert.equal(await f.qHand(shirt), 2);
  no500(f.app);
});

test('R16 المندوب يُورث ويُجمَّد؛ المشغّل لا يرحّل مرتجع مكتب (OPERATOR_SCOPE)؛ الوردية المغلقة SHIFT_CLOSED؛ ومرتجع المكتب بإشعار A4', async () => {
  const f = await fresh('مرتجع 16');
  const v = await f.product('عطر', 150);
  must(await f.stock(v, 10, 70), 200);
  const rep = rid(await f.run('parties.create', { kind: 'person', name: 'المندوب', roles: ['employee'] }));
  const cu = await f.customer('زبون المندوب', { limit: 5000 });
  must(await f.run('parties.assign_rep', { customer: cu, rep, from: f.today }), 200);
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: [{ variant: v, qty: 2 }], customer: cu }, { cash: 300 }));
  await f.fund(f.safe, 1000); // مرتجع المكتب يُرد من الخزنة
  const safeBefore = await f.book(f.safe);
  const rep2 = rid(await f.run('parties.create', { kind: 'person', name: 'مندوب جديد', roles: ['employee'] }));
  const tomorrow = (await f.su.query('SELECT ($1::date + 1)::text AS d', [f.today])).rows[0].d;
  must(await f.run('parties.assign_rep', { customer: cu, rep: rep2, from: tomorrow }), 200);
  const r = must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 200).body.result.id;
  assert.equal((await f.ret(r)).sales_rep_id, rep);
  // مرتجع المكتب: مسودة ثم ترحيل، والمشغّل لا يرحّله
  const d = rid(await f.run('sales.return_save', { branch: f.branch, warehouse: f.wh, invoice: inv, date: f.today, lines: [{ line: 1, qty: 1 }], cash_treasury: f.safe }));
  assert.equal(why(await t.dev.op('sales.return_post', { return: d, version: 1 }), 403, 'OPERATOR_SCOPE'), undefined);
  must(await f.run('sales.return_post', { return: d, version: 1 }), 200);
  const doc = must(await f.get(`/sales-returns/${d}`), 200).body.sales_return;
  assert.equal(doc.channel, 'office');
  assert.equal(doc.refunds[0].method, 'cash');
  assert.equal(await f.book(f.safe), safeBefore - 150);
  must(await f.get('/sales-returns?kind=invoice'), 200);
  // الوردية المغلقة
  must(await t.dev.op('pos.close_shift', { shift: t.shift, count: await f.book(t.drawer) }), 200);
  assert.equal(why(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }), 409, 'STATE_CONFLICT'), 'SHIFT_CLOSED');
  no500(f.app);
});

test('R16ب + ضابط 2 مرتجع في فرع آخر: المستند والقيد بفرع الاستلام ومخزن فحصه ودرجه، فيتوازن قيد كل فرع بذاته', async () => {
  const f = await fresh('مرتجع فرعين');
  const v = await f.product('ساعة يد', 120);
  must(await f.stock(v, 5, 60), 200);
  const tA = await f.till('طرابلس');
  const inv = rid(await tA.dev.sell({ lines: [{ variant: v, qty: 1 }] }, { cash: 120 }));
  const b2 = rid(await f.run('org.create_branch', { name: 'بنغازي' }));
  const w2 = rid(await f.run('org.create_warehouse', { branch: b2, name: 'محل بنغازي', kind: 'sales' }));
  const reg = rid(await f.run('org.create_register', { branch: b2, warehouse: w2, name: 'كاشير بنغازي' }));
  const drawer = rid(await f.run('treasuries.create', { kind: 'drawer', name: 'درج بنغازي', branch: b2, register: reg }));
  const code = must(await f.run('devices.issue_code', { label: 'جهاز بنغازي' }), 200).body.code;
  const dev = await enroll(f.app, code);
  must(await f.run('devices.approve', { device: dev.id, register: reg }, { expected: 1 }), 200);
  await dev.signIn();
  // المالك نفسه مشغّل الجهاز (له الصلاحية في الفرعين)
  const ownerMember = (await f.one('SELECT id FROM app.company_memberships WHERE company_id = $1 AND user_id = $2', [f.owner.id])).id;
  must(await f.owner.post(`/companies/${f.company}/commands/pins.set`, { operationId: v7(), version: 1, payload: { pin: '482915' } }), 200);
  must(await dev.pin(ownerMember, '482915'), 200);
  const op = (type, payload) => dev.post(`/pos/commands/${type}`, { operationId: v7(), version: 1, payload });
  const shift = rid(await op('pos.open_shift', { openingCount: 0 }));
  await f.fund(drawer, 500, b2); // درج بنغازي بلا نقد قبل الرد
  const drawerBefore = await f.book(drawer);
  const r = rid(await op('pos.return', { shift, invoice: inv, lines: [{ line: 1, qty: 1 }] }));
  const x = await f.ret(r);
  assert.equal(x.branch_id, b2);
  const q2 = (await f.one("SELECT id FROM app.warehouses WHERE company_id = $1 AND home_branch_id = $2 AND kind = 'quarantine'", [b2])).id;
  assert.equal(x.quarantine_id, q2);
  const e = (await f.retEntries(r))[0];
  assert.equal(e.branch_id, b2);
  assert.equal(num((await f.one('SELECT sum(amount) AS s FROM app.journal_lines WHERE company_id = $1 AND branch_id = $2', [b2])).s), 0, 'قيد بنغازي متوازن بذاته');
  assert.equal(await f.book(drawer), drawerBefore - 120);
  no500(f.app);
});

test('R17 الأداء: p95 لمرتجع بخمسة سطور ≤ 65ms', async () => {
  const f = await fresh('مرتجع أداء');
  const vs = [];
  for (let i = 0; i < 5; i++) {
    const v = await f.product(`صنف ${i}`, 10 + i);
    must(await f.stock(v, 2000, 5), 200);
    vs.push(v);
  }
  const t = await f.till();
  const inv = rid(await t.dev.sell({ lines: vs.map((variant) => ({ variant, qty: 100 })) }, { cash: 6000 }));
  const times = [];
  for (let i = 0; i < 60; i++) {
    const t0 = performance.now();
    must(await t.dev.op('pos.return', { shift: t.shift, invoice: inv, lines: vs.map((_, k) => ({ line: k + 1, qty: 1 })) }), 200);
    if (i >= 10) times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  console.log(`pos.return 5 lines: p50 ${times[Math.floor(times.length / 2)].toFixed(1)}ms p95 ${p95.toFixed(1)}ms`);
  assert.ok(p95 <= 65, `p95 ${p95.toFixed(1)}ms`);
  no500(f.app);
});
