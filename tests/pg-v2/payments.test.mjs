// الأطراف والخزائن والقبض والصرف والتخصيص والمخصص (R5-04 §7: القيود الذهبية والاختبارات Y).
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, ID, token } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const B2 = ID.branch(1, 2);
const R1 = ID.register(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const rid = (r) => must(r, 200).body.result.id;
const n3 = (x) => (x === null || x === undefined ? null : Number(x));

async function acc(su, code) {
  return (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [C1, code])).rows[0]?.id;
}

async function today(su) {
  return (await su.query('SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM app.companies WHERE id = $1', [C1])).rows[0].d;
}

/** ledger_post مباشرة بسياق u1 (لقيود ليست من أوامر هذه المرحلة، كبيع آجل). */
async function post(su, { event, amounts, attrs = {}, context = {}, branch = B1, sourceType = 'sale' }) {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    const r = await su.query('SELECT app_private.ledger_post($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8::jsonb, $9::jsonb) AS id',
      [v7(), event, sourceType, v7(), await today(su), branch, JSON.stringify(amounts), JSON.stringify(attrs), JSON.stringify(context)]);
    await su.query('COMMIT');
    return r.rows[0].id;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

/** المعالج مباشرة لرؤية DETAIL الذي يخفيه HTTP. */
async function direct(su, handler, payload) {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    const r = await su.query(`SELECT app_private.${handler}($1, $2::jsonb, NULL) AS r`, [v7(), JSON.stringify(payload)]);
    await su.query('COMMIT');
    return r.rows[0].r;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

/** ledger_reverse مباشرة (قيد الحدث يُعكس بمستنده المصدر). */
async function reverse(su, entry) {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    const r = await su.query('SELECT app_private.ledger_reverse($1, $2, $3::date, $4) AS id', [v7(), entry, await today(su), 'عكس اختبار']);
    await su.query('COMMIT');
    return r.rows[0].id;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

async function lines(su, entry) {
  return (await su.query(`SELECT a.code, l.amount, l.treasury_id, l.party_id FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = $1 AND l.entry_id = $2 ORDER BY l.line_no`, [C1, entry])).rows.map((r) => [r.code, n3(r.amount), r.treasury_id, r.party_id]);
}

async function setup() {
  const app = await startApp();
  // R5-6: السياسات الافتراضية (Q15) تحوّل القيد اليدوي والعكس والشطب إلى طلبات؛ هذا الملف يختبر الأمر المباشر (الموافقة في approvals.test.mjs)
  await app.su.query("UPDATE app.approval_policies SET status = 'retired' WHERE status = 'active'");
  const su = app.su;
  const boss = await person(app, 'owner', { mfa: true });
  const a1101 = await acc(su, '1101001');
  const a1102 = await acc(su, '1101002');
  const treasury = async (kind, { branch = B1, register, account = a1101, name = `${kind} ${Math.random().toString(36).slice(2, 7)}` } = {}) =>
    rid(await boss.run('treasuries.create', { kind, name, branch, account, ...(register ? { register } : {}) }));
  const party = async (roles = ['customer'], name = 'عميل') => rid(await boss.run('parties.create', { kind: 'person', name, roles }));
  // بيع آجل للطرف ⇒ بند مدين على الذمم
  const credit = async (p, total, extra = {}) => {
    const e = await post(su, { event: 'sale', amounts: { revenue: total, discount: 0, tax: 0, total, cost: 0 }, attrs: { settlement: 'credit' }, context: { parties: { receivables: p }, ...extra } });
    return { entry: e, item: (await su.query("SELECT id FROM app.open_items WHERE company_id = $1 AND entry_id = $2 AND side = 'debit' ORDER BY installment_no NULLS FIRST", [C1, e])).rows.map((r) => r.id) };
  };
  const tbal = async (t) => n3((await su.query('SELECT balance FROM app.treasury_balances WHERE company_id = $1 AND treasury_id = $2', [C1, t])).rows[0]?.balance);
  const pbal = async (p, code = '1102001') => n3((await su.query(`SELECT coalesce(sum(b.balance), 0) AS s FROM app.party_balances b JOIN app.accounts a ON a.company_id = b.company_id AND a.id = b.account_id
    WHERE b.company_id = $1 AND b.party_id = $2 AND a.code = $3`, [C1, p, code])).rows[0].s);
  const item = async (id) => (await su.query('SELECT * FROM app.open_items WHERE company_id = $1 AND id = $2', [C1, id])).rows[0];
  const splitsOf = async (pay) => (await su.query('SELECT entry_id FROM app.payment_splits WHERE company_id = $1 AND payment_id = $2 ORDER BY line_no', [C1, pay])).rows.map((r) => r.entry_id);
  return { app, su, boss, a1101, a1102, treasury, party, credit, tbal, pbal, item, splitsOf };
}

// ثوابت الدفاتر المساعدة: رصيد الخزينة النقدية = سطورها؛ رصيد الطرف = سطوره؛ Σ المفتوح = رصيد الطرف على كل حساب؛ والتخصيص لا يتجاوز.
async function invariants(su) {
  const t = (await su.query(`SELECT b.treasury_id, b.balance::text AS b, coalesce((SELECT sum(l.amount) FROM app.journal_lines l JOIN app.treasuries x ON x.company_id = l.company_id AND x.id = l.treasury_id
      WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id AND l.book = 'main'), 0)::text AS l
    FROM app.treasury_balances b WHERE b.company_id = $1`, [C1])).rows.filter((r) => Number(r.b) !== Number(r.l));
  assert.deepEqual(t, [], 'رصيد الخزينة = سطورها');
  const p = (await su.query(`SELECT b.party_id, b.account_id, b.balance::text AS b,
      coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = b.company_id AND l.party_id = b.party_id AND l.account_id = b.account_id AND l.book = 'main'), 0)::text AS l,
      coalesce((SELECT sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) FROM app.open_items o WHERE o.company_id = b.company_id AND o.party_id = b.party_id AND o.account_id = b.account_id), 0)::text AS o
    FROM app.party_balances b WHERE b.company_id = $1`, [C1])).rows.filter((r) => Number(r.b) !== Number(r.l) || Number(r.b) !== Number(r.o));
  assert.deepEqual(p, [], 'رصيد الطرف = سطوره = صافي بنوده المفتوحة');
  const a = (await su.query(`SELECT o.id FROM app.open_items o WHERE o.company_id = $1 AND o.original - o.open <>
      coalesce((SELECT sum(x.amount) FROM app.allocations x WHERE x.company_id = o.company_id AND (x.debit_item_id = o.id OR x.credit_item_id = o.id)), 0)`, [C1])).rows;
  assert.deepEqual(a, [], 'المستهلك من كل بند = تخصيصاته');
}

test('T1 الأطراف والخزائن: أدوار، ودرج لكل نقطة، وحساب خزينة فقط، ورصيد صفري للنقدي', async () => {
  const { app, su, boss, a1101, treasury, party } = await setup();
  const p = await party(['customer', 'supplier'], 'طرف مزدوج');
  assert.deepEqual((await su.query('SELECT role, created_by IS NOT NULL AS by FROM app.party_roles WHERE party_id = $1 ORDER BY role', [p])).rows, [{ role: 'customer', by: true }, { role: 'supplier', by: true }]);
  must(await boss.run('parties.add_role', { party: p, role: 'customer' }), 409);
  must(await boss.run('parties.add_role', { party: p, role: 'courier' }), 200);
  must(await boss.run('parties.create', { kind: 'person', name: 'مكرر', roles: ['customer', 'customer'] }), 422);
  must(await boss.run('parties.add_role', { party: v7(), role: 'courier' }), 404);
  const d = await treasury('drawer', { register: R1 });
  assert.equal(await (async () => n3((await su.query('SELECT balance FROM app.treasury_balances WHERE treasury_id = $1', [d])).rows[0].balance))(), 0);
  must(await boss.run('treasuries.create', { kind: 'drawer', name: 'درج ثان', branch: B1, account: a1101, register: R1 }), 409);
  must(await boss.run('treasuries.create', { kind: 'drawer', name: 'بلا نقطة', branch: B1, account: a1101 }), 422);
  must(await boss.run('treasuries.create', { kind: 'safe', name: 'بنقطة', branch: B1, account: a1101, register: R1 }), 422);
  must(await boss.run('treasuries.create', { kind: 'drawer', name: 'نقطة فرع آخر', branch: B2, account: a1101, register: R1 }), 422);
  must(await boss.run('treasuries.create', { kind: 'safe', name: 'حساب إيراد', branch: B1, account: await acc(su, '1102001') }), 422);
  const bank = await treasury('bank', { account: await acc(su, '1101002') });
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.treasury_balances WHERE treasury_id = $1', [bank])).rows[0].n, 0, 'البنك بلا رصيد متزامن');
  // كاشير بلا settings.manage
  const cashier = await person(app, 'cashier', { mfa: true });
  must(await cashier.run('treasuries.create', { kind: 'safe', name: 'ممنوع', branch: B1, account: a1101 }), 403);
  must(await cashier.run('parties.create', { kind: 'person', name: 'مورد', roles: ['supplier'] }), 403);
  must(await cashier.run('parties.create', { kind: 'person', name: 'عميل كاشير', roles: ['customer'] }), 200);
  const list = must(await boss.get(`${P()}/parties?role=supplier`), 200).body.items;
  assert.deepEqual(list.map((x) => x.id), [p]);
  const ts = must(await boss.get(`${P()}/treasuries`), 200).body.items;
  assert.equal(ts.length, 2);
});

test('T2 قبض مقسّم بخزينتين مع تخصيص كامل: القيود الذهبية، والبند صفر، ورصيد الخزينة والطرف', async () => {
  const { su, boss, treasury, party, credit, tbal, pbal, item, splitsOf } = await setup();
  const p = await party();
  const safe = await treasury('safe');
  const bank = await treasury('bank', { account: await acc(su, '1101002') });
  const { item: [d] } = await credit(p, 1000);
  assert.equal(await pbal(p), 1000);
  const date = await today(su);
  const pay = rid(await boss.run('payments.receive', { party: p, branch: B1, date, splits: [{ treasury: safe, amount: 600, channel: 'cash' }, { treasury: bank, amount: 400, channel: 'card', reference: 'POS-9' }], allocations: [{ item: d }] }));
  const [e1, e2] = await splitsOf(pay);
  assert.deepEqual(await lines(su, e1), [['1101001', 600, safe, null], ['1102001', -600, null, p]]);
  assert.deepEqual(await lines(su, e2), [['1101002', 400, bank, null], ['1102001', -400, null, p]]);
  assert.equal(n3((await item(d)).open), 0);
  assert.equal(await pbal(p), 0);
  assert.equal(await tbal(safe), 600);
  const r = must(await boss.get(`${P()}/payments/${pay}`), 200).body;
  assert.equal(n3(r.amount ?? r.items?.[0]?.amount), 1000);
  const oi = must(await boss.get(`${P()}/open-items?party=${p}`), 200).body.items;
  assert.equal(oi.length, 0, 'لا بنود مفتوحة');
  const st = must(await boss.get(`${P()}/parties/${p}/statement`), 200).body;
  assert.equal(n3(st.closing ?? st.items?.[0]?.closing), 0);
  await invariants(su);
});

test('T3 صرف لمورد بعد فاتورة: D 2101 / C 1101، ونقد غير كاف ⇒ 409، وفصل المهام مع منشئ المورد', async () => {
  const { app, su, boss, treasury, party, tbal, pbal } = await setup();
  const safe = await treasury('safe');
  const s = await party(['supplier'], 'مورد');
  must(await boss.run('payments.disburse', { party: s, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 50, channel: 'cash' }], reason: 'سداد مورد' }), 409);
  await assert.rejects(direct(su, 'do_payments_disburse', { party: s, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 50, channel: 'cash' }], reason: 'سداد مورد' }), (e) => e.detail === 'INSUFFICIENT_CASH');
  const cust = await party(['customer'], 'عميل نقدي');
  must(await boss.run('payments.receive', { party: cust, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 300, channel: 'cash' }] }), 200);
  assert.equal(await pbal(cust), -300, 'دفعة مقدمة دائنة');
  const pay = rid(await boss.run('payments.disburse', { party: s, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 120, channel: 'cash' }], reason: 'سداد مورد' }));
  const e = (await su.query('SELECT entry_id FROM app.payment_splits WHERE payment_id = $1', [pay])).rows[0].entry_id;
  assert.deepEqual(await lines(su, e), [['2101001', 120, null, s], ['1101001', -120, safe, null]]);
  assert.equal(await tbal(safe), 180);
  assert.equal(await pbal(s, '2101001'), 120);
  // الصرف لعميل ليس مورداً ⇒ 422
  must(await boss.run('payments.disburse', { party: cust, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 1, channel: 'cash' }], reason: 'سداد مورد' }), 422);
  // فصل المهام (enforced): منشئ المورد لا يصرف له
  await su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [C1]);
  must(await boss.run('payments.disburse', { party: s, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 1, channel: 'cash' }], reason: 'سداد مورد' }), 409);
  const other = await person(app, 'owner', { mfa: true });
  must(await other.run('payments.disburse', { party: s, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 1, channel: 'cash' }], reason: 'سداد مورد' }), 200);
  await invariants(su);
});

test('T4 تحويل بين خزينتين بمرحلتين مع عجز: out ثم in + عجز، والمستلم غير المرسل', async () => {
  const { app, su, boss, treasury, party, tbal } = await setup();
  const a = await treasury('safe');
  const b = await treasury('safe', { branch: B2 });
  const cust = await party();
  must(await boss.run('payments.receive', { party: cust, branch: B1, date: await today(su), splits: [{ treasury: a, amount: 500, channel: 'cash' }] }), 200);
  must(await boss.run('treasury.transfer', { from: a, to: b, amount: 600 }), 409);
  const tr = rid(await boss.run('treasury.transfer', { from: a, to: b, amount: 200 }));
  const row = (await su.query('SELECT * FROM app.treasury_transfers WHERE id = $1', [tr])).rows[0];
  assert.deepEqual(await lines(su, row.sent_entry_id), [['1101003', 200, b, null], ['1101001', -200, a, null]]);
  assert.equal(await tbal(a), 300);
  must(await boss.run('treasury.receive_transfer', { transfer: tr, counted: 190 }), 409, 'المرسل لا يستلم');
  const keeper = await person(app, 'owner', { mfa: true });
  must(await keeper.run('treasury.receive_transfer', { transfer: tr, counted: 250 }), 422);
  must(await keeper.run('treasury.receive_transfer', { transfer: tr, counted: 190 }), 200);
  must(await keeper.run('treasury.receive_transfer', { transfer: tr, counted: 190 }), 409);
  const es = (await su.query("SELECT id, event_key FROM app.journal_entries WHERE company_id = $1 AND source_type = 'treasury_transfer' AND source_id = $2 ORDER BY entry_seq, id", [C1, tr])).rows;
  assert.deepEqual(es.map((x) => x.event_key), ['treasury_transfer_out', 'treasury_transfer_in', 'treasury_transfer_short']);
  assert.deepEqual(await lines(su, es[1].id), [['1101001', 190, b, null], ['1101003', -190, b, null]]);
  assert.deepEqual(await lines(su, es[2].id), [['5302001', 10, null, null], ['1101003', -10, b, null]]);
  assert.equal(await tbal(b), 190);
  const transit = n3((await su.query(`SELECT coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l JOIN app.accounts x ON x.company_id = l.company_id AND x.id = l.account_id WHERE l.company_id = $1 AND x.code = '1101003'`, [C1])).rows[0].s);
  assert.equal(transit, 0, 'الطريق صفر بعد الاستلام');
  await invariants(su);
});

test('T5 عد الدرج: عجز وزيادة وتساوٍ بلا قيد', async () => {
  const { su, boss, treasury, party, tbal } = await setup();
  const d = await treasury('drawer', { register: R1 });
  const cust = await party();
  must(await boss.run('payments.receive', { party: cust, branch: B1, date: await today(su), splits: [{ treasury: d, amount: 100, channel: 'cash' }] }), 200);
  const n = async () => (await su.query("SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1 AND event_key = 'cash_count_difference'", [C1])).rows[0].n;
  must(await boss.run('treasury.count', { treasury: d, counted: 100, reason: 'عد نهاية الوردية' }), 200);
  assert.equal(await n(), 0);
  must(await boss.run('treasury.count', { treasury: d, counted: 95, reason: 'عد نهاية الوردية' }), 200);
  assert.equal(await tbal(d), 95);
  must(await boss.run('treasury.count', { treasury: d, counted: 97, reason: 'عد نهاية الوردية' }), 200);
  assert.equal(await tbal(d), 97);
  assert.equal(await n(), 2);
  const bank = await treasury('bank', { account: await acc(su, '1101002') });
  must(await boss.run('treasury.count', { treasury: bank, counted: 1, reason: 'عد' }), 422, 'البنك لا يُعد');
  await invariants(su);
});

test('T6 حد الائتمان: بيع آجل يتجاوز الحد ⇒ CREDIT_LIMIT، والتجاوز بسياق صريح، وغير العميل ⇒ 422', async () => {
  const { su, boss, party, credit, pbal } = await setup();
  const p = await party();
  must(await boss.run('credit.set_limit', { party: p, limit: 1000 }), 200);
  await credit(p, 800);
  await assert.rejects(credit(p, 300), (e) => e.detail === 'CREDIT_LIMIT');
  assert.equal(await pbal(p), 800);
  await credit(p, 300, { credit_override: true });
  assert.equal(await pbal(p), 1100);
  must(await boss.run('credit.set_limit', { party: p, limit: null }), 200);
  await credit(p, 5000);
  const s = await party(['supplier'], 'مورد');
  must(await boss.run('credit.set_limit', { party: s, limit: 10 }), 422);
  await invariants(su);
});

test('T7 المخصص والشطب والاسترداد: من المخصص حتى رصيده والباقي مصروف، والاسترداد يشترط شطباً', async () => {
  const { su, boss, treasury, party, credit, pbal, item } = await setup();
  const safe = await treasury('safe');
  const p = await party();
  const { item: [d] } = await credit(p, 1000);
  must(await boss.run('payments.receive', { party: p, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 10, channel: 'cash' }], recovery: true }), 422, 'لا شطب سابق');
  must(await boss.run('receivables.set_allowance', { target: 300, reason: 'تقدير ربعي' }), 200);
  const ev = async (k) => (await su.query('SELECT id FROM app.journal_entries WHERE company_id = $1 AND event_key = $2 ORDER BY entry_seq DESC, id DESC LIMIT 1', [C1, k])).rows[0]?.id;
  assert.deepEqual((await lines(su, await ev('credit_loss_provision'))).map((x) => x.slice(0, 2)), [['5301002', 300], ['1102002', -300]]);
  must(await boss.run('receivables.set_allowance', { target: 250, reason: 'تقدير ربعي' }), 200);
  assert.deepEqual((await lines(su, await ev('credit_loss_release'))).map((x) => x.slice(0, 2)), [['1102002', 50], ['5301002', -50]]);
  must(await boss.run('receivables.write_off', { open_item: d, amount: 1001, reason: 'تعذر التحصيل' }), 422);
  must(await boss.run('receivables.write_off', { open_item: d, amount: 400, reason: 'تعذر التحصيل' }), 200);
  assert.deepEqual(await lines(su, await ev('receivable_write_off')), [['1102002', 250, null, null], ['5301002', 150, null, null], ['1102001', -400, null, p]]);
  assert.equal(n3((await item(d)).open), 600);
  assert.equal(await pbal(p), 600);
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.allocations WHERE kind = 'write_off' AND debit_item_id = $1", [d])).rows[0].n, 1);
  const pay = rid(await boss.run('payments.receive', { party: p, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 40, channel: 'cash' }], recovery: true }));
  const e = (await su.query('SELECT entry_id FROM app.payment_splits WHERE payment_id = $1', [pay])).rows[0].entry_id;
  assert.deepEqual(await lines(su, e), [['1101001', 40, safe, null], ['5301002', -40, null, null]]);
  assert.equal(await pbal(p), 600, 'الاسترداد لا يمس الذمة');
  await invariants(su);
});

test('T8 التخصيص اليدوي والعكس: نفس الطرف والحساب، ولا تجاوز، وعكس قيد مخصص ⇒ 409', async () => {
  const { su, boss, treasury, party, credit, item } = await setup();
  const safe = await treasury('safe');
  const p = await party();
  const q = await party(['customer'], 'آخر');
  const { item: [d], entry } = await credit(p, 500);
  const { item: [dq] } = await credit(q, 100);
  const pay = rid(await boss.run('payments.receive', { party: p, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 300, channel: 'cash' }] }));
  const k = (await su.query("SELECT o.id FROM app.open_items o JOIN app.payment_splits s ON s.company_id = o.company_id AND s.entry_id = o.entry_id WHERE s.payment_id = $1 AND o.side = 'credit'", [pay])).rows[0].id;
  must(await boss.run('payments.allocate', { debit_item: dq, credit_item: k, amount: 50 }), 422, 'طرف آخر');
  must(await boss.run('payments.allocate', { debit_item: d, credit_item: k, amount: 301 }), 422);
  must(await boss.run('payments.allocate', { debit_item: k, credit_item: d, amount: 10 }), 422, 'الجهتان معكوستان');
  must(await boss.run('payments.allocate', { debit_item: d, credit_item: k, amount: 120 }), 200);
  must(await boss.run('payments.allocate', { debit_item: d, credit_item: k, amount: 180 }), 200);
  assert.deepEqual([n3((await item(d)).open), n3((await item(k)).open)], [200, 0]);
  must(await boss.run('payments.allocate', { debit_item: d, credit_item: k, amount: 1 }), 422);
  must(await boss.run('payments.allocate', { debit_item: v7(), credit_item: k, amount: 1 }), 404);
  must(await boss.run('journal.reverse', { entry, reason: 'عكس بيع مخصص' }), 409); // قيد حدث ⇒ يُعكس بمستنده
  await assert.rejects(reverse(su, entry), (e) => e.detail === 'OPEN_ITEM_ALLOCATED');
  // عكس بيع غير مخصص: بند مقابل وصفر
  const { item: [d2], entry: e2 } = await credit(p, 70);
  await reverse(su, e2);
  assert.equal(n3((await item(d2)).open), 0);
  await invariants(su);
});

test('T9 أقساط: بند لكل قسط بتاريخه، ومجموعها = السطر، والأعمار بحسب الاستحقاق', async () => {
  const { su, boss, party, credit, item } = await setup();
  const p = await party();
  const t = await today(su);
  const plus = (n) => new Date(Date.parse(t + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  await assert.rejects(credit(p, 300, { installments: [{ due_date: plus(30), amount: 100 }, { due_date: plus(60), amount: 100 }] }));
  const { item: its } = await credit(p, 300, { installments: [{ due_date: plus(-100), amount: 100 }, { due_date: plus(-40), amount: 100 }, { due_date: plus(30), amount: 100 }] });
  assert.equal(its.length, 3);
  assert.deepEqual(await Promise.all(its.map(async (i) => (await item(i)).installment_no)), [1, 2, 3]);
  const ag = must(await boss.get(`${P()}/aging?as_of=${t}`), 200).body.items.find((x) => x.party_id === p);
  assert.deepEqual([n3(ag.d0_30), n3(ag.d31_60), n3(ag.d61_90), n3(ag.d90_plus), n3(ag.total)], [100, 100, 0, 100, 300]);
  await invariants(su);
});

test('Y3 تزامن الدرج: صرفان متزامنان يتجاوز مجموعهما الرصيد ⇒ ينجح واحد فقط، والرصيد لا يسلب', async () => {
  const { app, su, boss, treasury, party, tbal } = await setup();
  const safe = await treasury('safe');
  const cust = await party();
  const s = await party(['supplier'], 'مورد');
  must(await boss.run('payments.receive', { party: cust, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 100, channel: 'cash' }] }), 200);
  const other = await person(app, 'owner', { mfa: true });
  const d = await today(su);
  const rs = await Promise.all([boss, other].map((x) => x.run('payments.disburse', { party: s, branch: B1, date: d, splits: [{ treasury: safe, amount: 70, channel: 'cash' }], reason: 'سداد مورد' })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  assert.equal(await tbal(safe), 30);
  await invariants(su);
});

test('Y5 تزامن التخصيص: تخصيصان متزامنان لبند واحد لا يتجاوزان المفتوح', async () => {
  const { app, su, boss, treasury, party, credit, item } = await setup();
  const safe = await treasury('safe');
  const p = await party();
  const { item: [d] } = await credit(p, 100);
  const pay = rid(await boss.run('payments.receive', { party: p, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 150, channel: 'cash' }] }));
  const k = (await su.query("SELECT o.id FROM app.open_items o JOIN app.payment_splits s ON s.company_id = o.company_id AND s.entry_id = o.entry_id WHERE s.payment_id = $1 AND o.side = 'credit'", [pay])).rows[0].id;
  const other = await person(app, 'owner', { mfa: true });
  const rs = await Promise.all([boss, other].map((x) => x.run('payments.allocate', { debit_item: d, credit_item: k, amount: 70 })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 422]);
  assert.equal(n3((await item(d)).open), 30);
  await invariants(su);
});

test('Y4 تزامن حد الائتمان: بيعان آجلان متزامنان لا يتجاوزان الحد معاً', async () => {
  const { app, su, boss, party, pbal } = await setup();
  const p = await party();
  must(await boss.run('credit.set_limit', { party: p, limit: 1000 }), 200);
  const c1 = await connect(app.name);
  const c2 = await connect(app.name);
  const one = (c) => post(c, { event: 'sale', amounts: { revenue: 600, discount: 0, tax: 0, total: 600, cost: 0 }, attrs: { settlement: 'credit' }, context: { parties: { receivables: p } } }).then(() => 'ok', (e) => e.detail);
  const rs = await Promise.all([one(c1), one(c2)]);
  assert.deepEqual(rs.sort(), ['CREDIT_LIMIT', 'ok']);
  assert.equal(await pbal(p), 600);
  await invariants(su);
});

test('Y9 عشوائي: 400 عملية متنوعة ثم الثوابت كلها', async () => {
  const { su, boss, treasury, party, credit } = await setup();
  const safe = await treasury('safe');
  const ps = [await party(['customer', 'supplier'], 'أ'), await party(['customer', 'supplier'], 'ب'), await party(['customer', 'supplier'], 'ج')];
  const d = await today(su);
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 400; i++) {
    const p = ps[rnd(3)];
    const amt = 1 + rnd(200);
    const op = rnd(5);
    if (op === 0) await credit(p, amt);
    else if (op === 1) await boss.run('payments.receive', { party: p, branch: B1, date: d, splits: [{ treasury: safe, amount: amt, channel: 'cash' }] });
    else if (op === 2) await boss.run('payments.disburse', { party: p, branch: B1, date: d, splits: [{ treasury: safe, amount: amt, channel: 'cash' }], reason: 'سداد عشوائي' });
    else {
      const its = (await su.query("SELECT id, side, open FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND open > 0 AND account_id = (SELECT id FROM app.accounts WHERE company_id = $1 AND code = '1102001') ORDER BY id", [C1, p])).rows;
      const dd = its.find((x) => x.side === 'debit');
      const kk = its.find((x) => x.side === 'credit');
      if (dd && kk) must(await boss.run('payments.allocate', { debit_item: dd.id, credit_item: kk.id, amount: Math.min(Number(dd.open), Number(kk.open), amt) }), 200);
    }
  }
  await invariants(su);
});

test('Y3b تزامن التحويل: تحويلان متزامنان من خزنة واحدة يتجاوزان رصيدها ⇒ ينجح واحد فقط', async () => {
  const { app, su, boss, treasury, party, tbal } = await setup();
  const a = await treasury('safe');
  const b = await treasury('safe', { branch: B2 });
  const cust = await party();
  must(await boss.run('payments.receive', { party: cust, branch: B1, date: await today(su), splits: [{ treasury: a, amount: 100, channel: 'cash' }] }), 200);
  const other = await person(app, 'owner', { mfa: true });
  const rs = await Promise.all([boss, other].map((x) => x.run('treasury.transfer', { from: a, to: b, amount: 70 })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  assert.equal(await tbal(a), 30);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
  await invariants(su);
});

test('Y7 القاعدة: أجزاء سند لا تساوي مبلغه ⇒ رفض عند الالتزام، ودرج بلا نقطة ⇒ رفض', async () => {
  const { su, boss, treasury, party } = await setup();
  const safe = await treasury('safe');
  const p = await party();
  const pay = rid(await boss.run('payments.receive', { party: p, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 40, channel: 'cash' }] }));
  const e = (await su.query('SELECT entry_id FROM app.payment_splits WHERE payment_id = $1', [pay])).rows[0].entry_id;
  await su.query('BEGIN');
  await su.query(`INSERT INTO app.payments (company_id, id, direction, party_id, branch_id, payment_date, amount, currency, year, no, actor_id, operation_id)
    SELECT company_id, $2, direction, party_id, branch_id, payment_date, 50, currency, year, 999, actor_id, operation_id FROM app.payments WHERE id = $1`, [pay, v7()]);
  await su.query("INSERT INTO app.payment_splits (company_id, payment_id, line_no, treasury_id, amount, channel, entry_id) SELECT company_id, $2, 1, $3, 40, 'cash', $4 FROM app.payments WHERE id = $1", [pay, (await su.query('SELECT id FROM app.payments WHERE no = 999')).rows[0].id, safe, e]);
  await assert.rejects(su.query('COMMIT'), (err) => err.code === '23514');
  await assert.rejects(su.query("INSERT INTO app.treasuries (company_id, id, kind, name, branch_id, account_id, currency) SELECT company_id, $2, 'drawer', 'درج', branch_id, account_id, currency FROM app.treasuries WHERE id = $1", [safe, v7()]), (err) => err.code === '23514');
});

test('Y10 القراءات تحصر الفروع: محاسب فرع 1 لا يرى خزائن فرع 2 ولا سنداته', async () => {
  const { app, su, boss, treasury, party } = await setup();
  const a = await treasury('safe');
  const b = await treasury('safe', { branch: B2 });
  const p = await party();
  const pay2 = rid(await boss.run('payments.receive', { party: p, branch: B2, date: await today(su), splits: [{ treasury: b, amount: 10, channel: 'cash' }] }));
  const acc1 = await person(app, 'accountant', { scope: { branch: B1 }, mfa: true });
  const ts = must(await acc1.get(`${P()}/treasuries`), 200).body.items.map((x) => x.id);
  assert.deepEqual(ts, [a]);
  const r = await acc1.get(`${P()}/payments/${pay2}`);
  assert.ok([403, 404].includes(r.status) || (r.status === 200 && (r.body.items ?? [r.body]).filter((x) => x && x.id).length === 0), `${r.status} ${r.text}`);
  const oi = must(await acc1.get(`${P()}/open-items?party=${p}`), 200).body.items;
  assert.equal(oi.length, 0, 'بند فرع 2 لا يظهر');
});

/** تداخل حتمي: الأولى تنفذ وتمسك أقفالها دون التزام، والثانية تبدأ ثم تلتزم الأولى. يعيد [نتيجة الأولى، DETAIL الثانية أو 'ok']. */
async function overlap(app, first, second) {
  const c1 = await connect(app.name);
  const c2 = await connect(app.name);
  for (const c of [c1, c2]) {
    await c.query('BEGIN');
    await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  }
  await first(c1);
  const p2 = second(c2).then(async () => { await c2.query('COMMIT'); return 'ok'; }, async (e) => { await c2.query('ROLLBACK'); return e.detail ?? e.code; });
  await new Promise((r) => setTimeout(r, 300));
  await c1.query('COMMIT');
  return p2;
}

test('Y3c تداخل حتمي على الخزنة: الثانية ترى رصيد الأولى بعد قفله ⇒ INSUFFICIENT_CASH (لا خرق قيد CHECK)', async () => {
  const { app, su, boss, treasury, party, tbal } = await setup();
  const a = await treasury('safe');
  const b = await treasury('safe', { branch: B2 });
  const cust = await party();
  must(await boss.run('payments.receive', { party: cust, branch: B1, date: await today(su), splits: [{ treasury: a, amount: 100, channel: 'cash' }] }), 200);
  const tr = (c) => c.query('SELECT app_private.do_treasury_transfer($1, $2::jsonb, NULL)', [v7(), JSON.stringify({ from: a, to: b, amount: 70 })]);
  assert.equal(await overlap(app, tr, tr), 'INSUFFICIENT_CASH');
  assert.equal(await tbal(a), 30);
  await invariants(su);
});

test('Y4b تداخل حتمي على حد الائتمان: رصيد قائم والثانية تنتظر قفله ⇒ CREDIT_LIMIT', async () => {
  const { app, su, boss, party, credit, pbal } = await setup();
  const p = await party();
  must(await boss.run('credit.set_limit', { party: p, limit: 1000 }), 200);
  await credit(p, 100);
  const sale = (c) => c.query(`SELECT app_private.ledger_post($1, 'sale', 'sale', $2, (now() AT TIME ZONE 'Africa/Tripoli')::date, $3,
    '{"revenue":500,"discount":0,"tax":0,"total":500,"cost":0}', '{"settlement":"credit"}', $4::jsonb)`, [v7(), v7(), B1, JSON.stringify({ parties: { receivables: p } })]);
  assert.equal(await overlap(app, sale, sale), 'CREDIT_LIMIT');
  assert.equal(await pbal(p), 600);
  await invariants(su);
});

test('Y5b تداخل حتمي على التخصيص: الثانية تنتظر قفل البندين فترى المفتوح الجديد ⇒ invalid amount (لا خرق قيد CHECK)', async () => {
  const { app, su, boss, treasury, party, credit, item } = await setup();
  const safe = await treasury('safe');
  const p = await party();
  const { item: [d] } = await credit(p, 100);
  const pay = rid(await boss.run('payments.receive', { party: p, branch: B1, date: await today(su), splits: [{ treasury: safe, amount: 150, channel: 'cash' }] }));
  const k = (await su.query("SELECT o.id FROM app.open_items o JOIN app.payment_splits s ON s.company_id = o.company_id AND s.entry_id = o.entry_id WHERE s.payment_id = $1 AND o.side = 'credit'", [pay])).rows[0].id;
  const al = (c) => c.query('SELECT app_private.do_payments_allocate($1, $2::jsonb, NULL)', [v7(), JSON.stringify({ debit_item: d, credit_item: k, amount: 70 })]);
  assert.equal(await overlap(app, al, al), 'amount');
  assert.equal(n3((await item(d)).open), 30);
  await invariants(su);
});

test('Y7b قادح السطر: حساب ذمم بلا طرف أو خزينة بلا خزينة ⇒ رفض فوري', async () => {
  const { su, treasury, party } = await setup();
  const safe = await treasury('safe');
  const p = await party();
  const d = await today(su);
  const per = (await su.query('SELECT id FROM app.periods WHERE company_id = $1 AND $2::date BETWEEN start_date AND end_date', [C1, d])).rows[0].id;
  const [a1101, a1110] = [await acc(su, '1101001'), await acc(su, '1102001')];
  const attempt = async (lines) => {
    const e = v7();
    await su.query('BEGIN');
    try {
      await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
      await su.query(`INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, reason)
        VALUES ($1, $2, 'main', 'manual', $3, $4, 9100 + $5::int, $6::date, $7, $8, $9, 'قادح السطر')`, [C1, e, B1, Number(d.slice(0, 4)), Math.floor(Math.random() * 800), d, per, ID.user(1), v7()]);
      for (const [i, [a, amt, t, pt]] of lines.entries()) {
        await su.query(`INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id, treasury_id, party_id)
          SELECT $1, $2, $3, 'main', $4::date, $5, $6, base_currency, $6, 1, $7, $8, $9 FROM app.companies WHERE id = $1`, [C1, e, i + 1, d, a, amt, B1, t, pt]);
      }
      await su.query('COMMIT');
      return 'ok';
    } catch (err) {
      await su.query('ROLLBACK');
      return err.code;
    }
  };
  assert.equal(await attempt([[a1101, 10, safe, null], [a1110, -10, null, null]]), '23514', 'ذمم بلا طرف');
  assert.equal(await attempt([[a1101, 10, null, null], [a1110, -10, null, p]]), '23514', 'خزينة بلا خزينة');
  assert.equal(await attempt([[a1101, 10, safe, p], [a1110, -10, null, p]]), '23514', 'طرف على حساب خزينة');
  assert.equal(await attempt([[a1101, 10, safe, null], [a1110, -10, null, p]]), 'ok', 'ضابط');
});
