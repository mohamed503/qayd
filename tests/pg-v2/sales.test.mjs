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
