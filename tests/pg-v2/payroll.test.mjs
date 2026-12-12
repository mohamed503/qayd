// المصروفات والرواتب والسلف (R5-06 §5 و§6: القيود الذهبية W1–W5 والاختبارات R1–R7).
// الدرج D1 على 1101 بنقطة البيع الأولى، يُموَّل ببيع نقدي مباشر. الموظف E1 والمورد V1 طرفان. المُعد boss والمعتمد other (مالكان).
import assert from 'node:assert/strict';
import test from 'node:test';
import { fails, ID, token } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const R1 = ID.register(1);
const rid = (r) => must(r, 200).body.result.id;
const n3 = (x) => (x === null || x === undefined ? null : Number(x));
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const acc = async (su, code) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [C1, code])).rows[0]?.id;
const today = async (su) => (await su.query('SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM app.companies WHERE id = $1', [C1])).rows[0].d;
const month = async (su, plus = 0) => (await su.query("SELECT (date_trunc('month', (now() AT TIME ZONE timezone)::date) + make_interval(months => $2::int))::date::text AS d FROM app.companies WHERE id = $1", [C1, plus])).rows[0].d;

async function lines(su, entry) {
  return (await su.query(`SELECT a.code, l.amount, l.treasury_id, l.party_id, l.rule_line FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = $1 AND l.entry_id = $2 ORDER BY l.line_no`, [C1, entry])).rows;
}
const brief = (rows) => rows.map((r) => [r.code, n3(r.amount)]);

/** ledger_post مباشرة بسياق u1. */
async function post(su, { event, amounts, attrs = {}, context = {}, sourceType = 'sale' }) {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    const r = await su.query('SELECT app_private.ledger_post($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8::jsonb, $9::jsonb) AS id',
      [v7(), event, sourceType, v7(), await today(su), B1, JSON.stringify(amounts), JSON.stringify(attrs), JSON.stringify(context)]);
    await su.query('COMMIT');
    return r.rows[0].id;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

/** المعالج مباشرة بسياق u1 لرؤية DETAIL. */
async function direct(su, handler, payload) {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    const op = v7();
    await su.query("SELECT set_config('app.op', $1, true)", [op]);
    const r = await su.query(`SELECT app_private.${handler}($1, $2::jsonb, NULL) AS r`, [op, JSON.stringify(payload)]);
    await su.query('COMMIT');
    return r.rows[0].r;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

// F46: رصيد كل خزينة نقدية = سطورها على حسابها، ورصيد كل طرف = سطوره
async function invariants(su) {
  const t = (await su.query(`SELECT b.treasury_id FROM app.treasury_balances b WHERE b.company_id = $1 AND b.balance <> coalesce((SELECT sum(l.amount) FROM app.journal_lines l
      JOIN app.treasuries x ON x.company_id = l.company_id AND x.id = l.treasury_id WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id AND l.book = 'main'), 0)`, [C1])).rows;
  assert.deepEqual(t, [], 'رصيد الخزينة = سطورها');
  const p = (await su.query(`SELECT b.party_id FROM app.party_balances b WHERE b.company_id = $1 AND b.balance <> coalesce((SELECT sum(l.amount) FROM app.journal_lines l
      WHERE l.company_id = b.company_id AND l.party_id = b.party_id AND l.account_id = b.account_id AND l.book = 'main'), 0)`, [C1])).rows;
  assert.deepEqual(p, [], 'رصيد الطرف = سطوره');
}

async function setup() {
  const app = await startApp();
  const su = app.su;
  const boss = await person(app, 'owner', { mfa: true });
  const other = await person(app, 'owner', { mfa: true });
  // لا موافقات في هذا الملف إلا ما يضعه الاختبار
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [C1]);
  const D1 = rid(await boss.run('treasuries.create', { kind: 'drawer', name: 'درج 1', branch: B1, account: await acc(su, '1101001'), register: R1 }));
  await post(su, { event: 'sale', amounts: { revenue: 5000, discount: 0, tax: 0, total: 5000, cost: 0 }, attrs: { settlement: 'cash' }, context: { treasuries: { treasury: D1 } } });
  const E1 = rid(await boss.run('parties.create', { kind: 'person', name: 'موظف 1', roles: ['employee'] }));
  const V1 = rid(await boss.run('parties.create', { kind: 'organization', name: 'مورد 1', roles: ['supplier'] }));
  const tbal = async (t) => n3((await su.query('SELECT balance FROM app.treasury_balances WHERE company_id = $1 AND treasury_id = $2', [C1, t])).rows[0]?.balance);
  const run = async (id) => (await su.query('SELECT * FROM app.payroll_runs WHERE company_id = $1 AND id = $2', [C1, id])).rows[0];
  const advances = async (emp) => (await su.query('SELECT amount, recovered FROM app.employee_advances WHERE company_id = $1 AND employee_id = $2 ORDER BY granted_at, id', [C1, emp])).rows
    .map((r) => [n3(r.amount), n3(r.recovered)]);
  return { app, su, boss, other, D1, E1, V1, tbal, run, advances };
}

test('R1 (3) القيود الذهبية W1–W5 بأرقامها', async () => {
  const { app, su, boss, other, D1, E1, V1, tbal, run, advances } = await setup();
  const d = await today(su);
  const m = await month(su);
  const t0 = await tbal(D1);
  // W1 سلفة 200
  const adv = rid(await boss.run('advances.grant', { employee: E1, amount: 200, treasury: D1, date: d }));
  const a = (await su.query('SELECT entry_id FROM app.employee_advances WHERE id = $1', [adv])).rows[0];
  const w1 = await lines(su, a.entry_id);
  assert.deepEqual(brief(w1), [['1105002', 200], ['1101001', -200]]);
  assert.equal(w1[1].treasury_id, D1);
  // W2 الإعداد بلا قيد ثم الاعتماد
  const before = (await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C1])).rows[0].n;
  const r = rid(await boss.run('payroll.prepare', { branch: B1, month: m, lines: [{ employee: E1, base: 1000, allowances: 100, deductions: 50, advance_deduction: 200 }] }));
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C1])).rows[0].n, before, 'الإعداد بلا قيد');
  const ln = (await su.query('SELECT payable, net FROM app.payroll_lines WHERE company_id = $1 AND run_id = $2', [C1, r])).rows[0];
  assert.deepEqual([n3(ln.payable), n3(ln.net)], [1050, 850]);
  must(await other.run('payroll.approve', { run: r }), 200);
  const r2 = await run(r);
  assert.deepEqual([r2.status, r2.approved_by, n3(r2.gross_total)], ['approved', other.id, 1050]);
  assert.deepEqual(brief(await lines(su, r2.accrual_entry_id)), [['5201001', 1050], ['2103002', -1050]]);
  // W3 الصرف
  must(await other.run('payroll.pay', { run: r, treasury: D1, date: d }), 200);
  const r3 = await run(r);
  assert.equal(r3.status, 'paid');
  const w3 = await lines(su, r3.payment_entry_id);
  assert.deepEqual(brief(w3), [['2103002', 1050], ['1101001', -850], ['1105002', -200]]);
  assert.equal(w3.find((x) => x.code === '1101001').treasury_id, D1);
  assert.deepEqual(await advances(E1), [[200, 200]]);
  assert.equal(await tbal(D1), t0 - 200 - 850);
  // W4 مصروف نقدي
  const e4 = (await su.query('SELECT entry_id FROM app.expenses WHERE id = $1', [rid(await boss.run('expenses.create', { branch: B1, date: d, net: 40, settlement: 'cash', treasury: D1, description: 'قرطاسية' }))])).rows[0];
  const w4 = await lines(su, e4.entry_id);
  assert.deepEqual(brief(w4), [['5202001', 40], ['1101001', -40]]);
  assert.equal(w4[1].treasury_id, D1);
  // W5 مصروف آجل ⇒ بند دائن مفتوح 70 للمورد
  const e5 = (await su.query('SELECT entry_id FROM app.expenses WHERE id = $1', [rid(await boss.run('expenses.create', { branch: B1, date: d, net: 70, settlement: 'credit', party: V1, description: 'صيانة مكيف' }))])).rows[0];
  const w5 = await lines(su, e5.entry_id);
  assert.deepEqual(brief(w5), [['5202001', 70], ['2101001', -70]]);
  assert.equal(w5[1].party_id, V1);
  const oi = (await su.query('SELECT side, open FROM app.open_items WHERE company_id = $1 AND entry_id = $2', [C1, e5.entry_id])).rows;
  assert.deepEqual(oi.map((x) => [x.side, n3(x.open)]), [['credit', 70]]);
  await invariants(su);
  no500(app);
});

test('R2 (25) راتب الشهر نفسه مرتين لنفس الموظف ⇒ 409', async () => {
  const { app, su, boss, E1 } = await setup();
  const m = await month(su);
  rid(await boss.run('payroll.prepare', { branch: B1, month: m, lines: [{ employee: E1, base: 500 }] }));
  assert.equal(must(await boss.run('payroll.prepare', { branch: B1, month: m, lines: [{ employee: E1, base: 600 }] }), 409).body.error, 'STATE_CONFLICT');
  assert.equal((await fails(direct(su, 'do_payroll_prepare', { branch: B1, month: m, lines: [{ employee: E1, base: 600 }] }), 'QDSTA')).detail, 'PAYROLL_DUPLICATE');
  // شهر آخر يقبل، وتكرار الموظف في المسير نفسه ⇒ 422، وشهر بغير اليوم الأول ⇒ 422
  must(await boss.run('payroll.prepare', { branch: B1, month: await month(su, -1), lines: [{ employee: E1, base: 600 }] }), 200);
  must(await boss.run('payroll.prepare', { branch: B1, month: await month(su, -2), lines: [{ employee: E1, base: 1 }, { employee: E1, base: 2 }] }), 422);
  must(await boss.run('payroll.prepare', { branch: B1, month: `${m.slice(0, 8)}15`, lines: [{ employee: E1, base: 1 }] }), 422);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.payroll_runs WHERE company_id = $1', [C1])).rows[0].n, 2);
  no500(app);
});

test('R3 (R2-04 §9) فصل مهام الرواتب: المُعد يعتمد في enforced ⇒ رفض؛ وفي self_approval_logged بسبب فقط', async () => {
  const { app, su, boss, other, E1 } = await setup();
  await su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [C1]);
  const r = rid(await boss.run('payroll.prepare', { branch: B1, month: await month(su), lines: [{ employee: E1, base: 500 }] }));
  assert.equal(must(await boss.run('payroll.approve', { run: r, reason: 'أعتمد مسيري' }), 409).body.error, 'SOD_CONFLICT');
  assert.equal((await su.query('SELECT status FROM app.payroll_runs WHERE id = $1', [r])).rows[0].status, 'draft');
  must(await other.run('payroll.approve', { run: r }), 200);
  must(await other.run('payroll.approve', { run: r }), 409);
  // self_approval_logged: بلا سبب ⇒ رفض، وبسبب ⇒ ينجح ويُسجَّل
  await su.query("UPDATE app.companies SET sod_mode = 'self_approval_logged' WHERE id = $1", [C1]);
  const r2 = rid(await boss.run('payroll.prepare', { branch: B1, month: await month(su, -1), lines: [{ employee: E1, base: 500 }] }));
  assert.equal(must(await boss.run('payroll.approve', { run: r2 }), 409).body.error, 'SOD_CONFLICT');
  must(await boss.run('payroll.approve', { run: r2, reason: 'لا معتمد غيري' }), 200);
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.audit_events WHERE company_id = $1 AND entity_id = $2 AND action = 'payroll_self_approved'", [C1, r2])).rows[0].n, 1);
  // المحاسب بلا payroll.manage لا يعدّ
  const accountant = await person(app, 'accountant', { mfa: true });
  must(await accountant.run('payroll.prepare', { branch: B1, month: await month(su, -2), lines: [{ employee: E1, base: 1 }] }), 403);
  no500(app);
});

test('R4 خصم سلفة أكبر من المتبقي ⇒ 422؛ سلفتان تُستردان بالأقدم أولاً', async () => {
  const { app, su, boss, other, D1, E1, advances } = await setup();
  const d = await today(su);
  const y = (await su.query("SELECT ($1::date - 3)::text AS d", [d])).rows[0].d;
  // الأحدث أولاً في الإدخال، والأقدم تاريخاً هو 100
  must(await boss.run('advances.grant', { employee: E1, amount: 150, treasury: D1, date: d }), 200);
  must(await boss.run('advances.grant', { employee: E1, amount: 100, treasury: D1, date: y }), 200);
  assert.equal(must(await boss.run('payroll.prepare', { branch: B1, month: await month(su), lines: [{ employee: E1, base: 1000, advance_deduction: 251 }] }), 422).body.field, 'advance_deduction');
  // الخصم لا يتجاوز المستحق
  assert.equal(must(await boss.run('payroll.prepare', { branch: B1, month: await month(su), lines: [{ employee: E1, base: 100, advance_deduction: 120 }] }), 422).body.field, 'advance_deduction');
  const r = rid(await boss.run('payroll.prepare', { branch: B1, month: await month(su), lines: [{ employee: E1, base: 1000, advance_deduction: 130 }] }));
  // المحجوز في مسير غير مصروف لا يُخصم مرتين
  assert.equal(must(await boss.run('payroll.prepare', { branch: B1, month: await month(su, -1), lines: [{ employee: E1, base: 1000, advance_deduction: 121 }] }), 422).body.field, 'advance_deduction');
  must(await other.run('payroll.approve', { run: r }), 200);
  must(await other.run('payroll.pay', { run: r, treasury: D1, date: d }), 200);
  assert.deepEqual(await advances(E1), [[100, 100], [150, 30]]);
  // المتبقي 120 ⇒ مسير الشهر السابق بخصم 120 يُقبل
  must(await boss.run('payroll.prepare', { branch: B1, month: await month(su, -1), lines: [{ employee: E1, base: 1000, advance_deduction: 120 }] }), 200);
  // السلفة لموظف فقط
  const V = rid(await boss.run('parties.create', { kind: 'person', name: 'عميل', roles: ['customer'] }));
  assert.equal(must(await boss.run('advances.grant', { employee: V, amount: 10, treasury: D1, date: d }), 422).body.field, 'employee');
  await invariants(su);
  no500(app);
});

test('R5 (4) F46 للراتب: كل خزينة = سطورها، وللمسير قيدان مرتبطان به', async () => {
  const { app, su, boss, other, D1, E1 } = await setup();
  const d = await today(su);
  must(await boss.run('advances.grant', { employee: E1, amount: 50, treasury: D1, date: d }), 200);
  const E2 = rid(await boss.run('parties.create', { kind: 'person', name: 'موظف 2', roles: ['employee'] }));
  const r = rid(await boss.run('payroll.prepare', { branch: B1, month: await month(su), lines: [{ employee: E1, base: 700, advance_deduction: 50 }, { employee: E2, base: 300, allowances: 20 }] }));
  must(await other.run('payroll.approve', { run: r }), 200);
  must(await other.run('payroll.pay', { run: r, treasury: D1, date: d }), 200);
  await invariants(su);
  const src = (await su.query("SELECT e.id, e.source_type FROM app.journal_entries e WHERE e.company_id = $1 AND e.source_id = $2 ORDER BY e.id", [C1, r])).rows;
  assert.deepEqual(src.map((x) => x.source_type), ['payroll_run', 'payroll_run']);
  const x = (await su.query('SELECT accrual_entry_id, payment_entry_id FROM app.payroll_runs WHERE id = $1', [r])).rows[0];
  assert.deepEqual(src.map((e) => e.id).sort(), [x.accrual_entry_id, x.payment_entry_id].sort());
  assert.deepEqual(brief(await lines(su, x.payment_entry_id)), [['2103002', 1020], ['1101001', -970], ['1105002', -50]]);
  // 2130 صفر بعد الصرف
  assert.equal(n3((await su.query("SELECT coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND a.code = '2103002'", [C1])).rows[0].s), 0);
  no500(app);
});

test('R6 صرف مسير غير معتمد ⇒ 409؛ صرف مرتين ⇒ 409', async () => {
  const { app, su, boss, other, D1, E1 } = await setup();
  const d = await today(su);
  const r = rid(await boss.run('payroll.prepare', { branch: B1, month: await month(su), lines: [{ employee: E1, base: 400 }] }));
  must(await other.run('payroll.pay', { run: r, treasury: D1, date: d }), 409);
  assert.equal((await fails(direct(su, 'do_payroll_pay', { run: r, treasury: D1, date: d }), 'QDSTA')).detail, 'RUN_NOT_APPROVED');
  must(await other.run('payroll.approve', { run: r }), 200);
  must(await other.run('payroll.pay', { run: r, treasury: D1, date: d }), 200);
  must(await other.run('payroll.pay', { run: r, treasury: D1, date: d }), 409);
  assert.equal((await fails(direct(su, 'do_payroll_pay', { run: r, treasury: D1, date: d }), 'QDSTA')).detail, 'RUN_PAID');
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1 AND source_id = $2", [C1, r])).rows[0].n, 2);
  must(await other.run('payroll.pay', { run: v7(), treasury: D1, date: d }), 404);
  no500(app);
});

test('R7 (§3) role_overrides: دور مصروف آخر ينجح؛ دور محمي أو من نوع آخر ⇒ 422', async () => {
  const { app, su, boss, D1 } = await setup();
  const d = await today(su);
  const e = (await su.query('SELECT entry_id, role FROM app.expenses WHERE id = $1', [rid(await boss.run('expenses.create', { branch: B1, date: d, role: 'maintenance_cost', net: 25, settlement: 'cash', treasury: D1, description: 'صيانة' }))])).rows[0];
  assert.equal(e.role, 'maintenance_cost');
  const ls = await lines(su, e.entry_id);
  assert.deepEqual(brief(ls), [['5202002', 25], ['1101001', -25]]);
  // سطر القاعدة يبقى الأصلي (دور الحدث الافتراضي)
  const def = (await su.query('SELECT rule_line FROM app.journal_lines WHERE company_id = $1 AND entry_id = (SELECT entry_id FROM app.expenses WHERE id = $2) AND line_no = 1',
    [C1, rid(await boss.run('expenses.create', { branch: B1, date: d, net: 5, settlement: 'cash', treasury: D1, description: 'افتراضي' }))])).rows[0];
  assert.equal(ls[0].rule_line, def.rule_line);
  for (const role of ['treasury', 'sales_revenue', 'payroll_payable']) {
    assert.equal(must(await boss.run('expenses.create', { branch: B1, date: d, role, net: 10, settlement: 'cash', treasury: D1, description: 'ممنوع' }), 422).body.field, 'role_overrides', role);
  }
  must(await boss.run('expenses.create', { branch: B1, date: d, role: 'no_such_role', net: 10, settlement: 'cash', treasury: D1, description: 'مجهول' }), 422);
  // مباشرة: دور مسيطر (payables) يُستبدل بدور توافقي ⇒ رفض
  const V1 = rid(await boss.run('parties.create', { kind: 'organization', name: 'مورد', roles: ['supplier'] }));
  await assert.rejects(post(su, { event: 'expense', amounts: { net: 10, tax: 0, total: 10 }, attrs: { settlement: 'credit' }, sourceType: 'expense',
    context: { parties: { payables: V1 }, role_overrides: { payables: 'payroll_payable' } } }), (err) => err.code === 'QDVAL' && err.detail === 'role_overrides');
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.expenses WHERE company_id = $1 AND description IN ('ممنوع', 'مجهول')", [C1])).rows[0].n, 0);
  no500(app);
});

test('R8 المصروف: صلاحية، وتحقق المدخلات، وتعديل المعلّق فقط', async () => {
  const { app, su, boss, D1, V1 } = await setup();
  const d = await today(su);
  const base = { branch: B1, date: d, net: 10, settlement: 'cash', treasury: D1, description: 'اختبار' };
  must(await boss.run('expenses.create', { ...base, party: V1 }), 422);
  must(await boss.run('expenses.create', { ...base, settlement: 'credit', treasury: undefined }), 422);
  must(await boss.run('expenses.create', { ...base, net: 0 }), 422);
  const cashier = await person(app, 'cashier', { mfa: true });
  must(await cashier.run('expenses.create', base), 403);
  const x = rid(await boss.run('expenses.create', base));
  assert.equal((await su.query('SELECT status FROM app.expenses WHERE id = $1', [x])).rows[0].status, 'posted');
  must(await boss.run('expenses.update', { expense: x, net: 11 }), 409);
  no500(app);
});
