// العملات: الأسعار والاعتماد وفرق العملة المحقق وغير المحقق والتقريب (R5-05 §6–§7: القيود الذهبية X والاختبارات F).
// العملة الأساسية LYD، وUSD بسياسة market و24 ساعة وانحراف 10%.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID, token } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const rid = (r) => must(r, 200).body.result.id;
const n3 = (x) => (x === null || x === undefined ? null : Number(x));
const SALE = (total, extra = {}) => ({ revenue: total, discount: 0, tax: 0, total, cost: 0, ...extra });

async function acc(su, code) {
  return (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [C1, code])).rows[0]?.id;
}

async function day(su, offset = 0) {
  return (await su.query('SELECT ((now() AT TIME ZONE timezone)::date + $2::int)::text AS d FROM app.companies WHERE id = $1', [C1, offset])).rows[0].d;
}

/** آخر الأمس بتوقيت الشركة ناقص ساعة (سعر نهاية يوم أمس). */
async function lateYesterday(su) {
  return (await su.query(`SELECT (((now() AT TIME ZONE timezone)::date::timestamp - interval '61 minutes') AT TIME ZONE timezone) AS t
    FROM app.companies WHERE id = $1`, [C1])).rows[0].t.toISOString();
}

async function inContext(su, sql, params) {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    const r = await su.query(sql, params);
    await su.query('COMMIT');
    return r.rows[0];
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

/** ledger_post مباشرة بسياق u1. */
async function post(su, { event = 'sale', amounts, attrs = { settlement: 'credit' }, context = {}, date, sourceType = 'sale' }) {
  const d = date ?? await day(su);
  return (await inContext(su, 'SELECT app_private.ledger_post($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8::jsonb, $9::jsonb) AS id',
    [v7(), event, sourceType, v7(), d, B1, JSON.stringify(amounts), JSON.stringify(attrs), JSON.stringify(context)])).id;
}

async function lines(su, entry) {
  return (await su.query(`SELECT a.code, l.amount, l.amount_tx, l.currency, l.rate FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = $1 AND l.entry_id = $2 ORDER BY l.line_no`, [C1, entry])).rows.map((r) => [r.code, n3(r.amount), n3(r.amount_tx), r.currency, n3(r.rate)]);
}

const entries = async (su) => (await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C1])).rows[0].n;

async function setup({ policy = true } = {}) {
  const app = await startApp();
  const su = app.su;
  const boss = await person(app, 'owner', { mfa: true });
  if (policy) must(await boss.run('fx.set_policy', { currency: 'USD', rate_type: 'market', max_deviation_pct: 10 }), 200);
  const enter = async (r, { who = boss, type = 'market', at = new Date(Date.now() - 1000).toISOString(), cur = 'USD' } = {}) =>
    rid(await who.run('fx.enter', { currency: cur, rate_type: type, rate: String(r), effective_at: at }));
  // سعر معتمد ذاتياً بسبب (الوضع الافتراضي self_approval_logged)
  const rate = async (r, opts = {}) => {
    const id = await enter(r, opts);
    must(await boss.run('fx.approve', { rate: id, decision: 'approve', reason: 'اعتماد سعر اليوم' }), 200);
    return id;
  };
  const party = async () => rid(await boss.run('parties.create', { kind: 'person', name: 'زبون دولار', roles: ['customer'] }));
  const usdSafe = async () => rid(await boss.run('treasuries.create', { kind: 'safe', name: `خزينة دولار ${Math.random().toString(36).slice(2, 6)}`, branch: B1, account: await acc(su, '1101001'), currency: 'USD' }));
  const credit = async (p, total, opts = {}) => {
    const e = await post(su, { amounts: SALE(total), context: { currency: 'USD', parties: { receivables: p } }, ...opts });
    return { entry: e, item: (await su.query("SELECT id FROM app.open_items WHERE company_id = $1 AND entry_id = $2 AND side = 'debit'", [C1, e])).rows[0].id };
  };
  const item = async (id) => (await su.query('SELECT * FROM app.open_items WHERE company_id = $1 AND id = $2', [C1, id])).rows[0];
  const pbal = async (p) => n3((await su.query(`SELECT coalesce(sum(b.balance), 0) AS s FROM app.party_balances b JOIN app.accounts a ON a.company_id = b.company_id AND a.id = b.account_id
    WHERE b.company_id = $1 AND b.party_id = $2 AND a.code = '1102001'`, [C1, p])).rows[0].s);
  const tbal = async (t) => n3((await su.query('SELECT balance FROM app.treasury_balances WHERE company_id = $1 AND treasury_id = $2', [C1, t])).rows[0]?.balance);
  return { app, su, boss, enter, rate, party, usdSafe, credit, item, pbal, tbal };
}

// ثوابت الدفاتر بعملات: الخزينة بعملتها = سطورها بعملتها؛ الطرف بالأساس = سطوره = صافي أساس بنوده؛ المستهلك بعملة البند = تخصيصاته.
async function invariants(su) {
  const t = (await su.query(`SELECT b.treasury_id, b.balance::text AS b, coalesce((SELECT sum(l.amount_tx) FROM app.journal_lines l JOIN app.treasuries x ON x.company_id = l.company_id AND x.id = l.treasury_id
      WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id AND l.currency = x.currency AND l.book = 'main'), 0)::text AS l
    FROM app.treasury_balances b WHERE b.company_id = $1`, [C1])).rows.filter((r) => Number(r.b) !== Number(r.l));
  assert.deepEqual(t, [], 'رصيد الخزينة = سطورها بعملتها');
  const p = (await su.query(`SELECT b.party_id, b.balance::text AS b,
      coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = b.company_id AND l.party_id = b.party_id AND l.account_id = b.account_id AND l.book = 'main'), 0)::text AS l,
      coalesce((SELECT sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) FROM app.open_items o WHERE o.company_id = b.company_id AND o.party_id = b.party_id AND o.account_id = b.account_id), 0)::text AS o
    FROM app.party_balances b WHERE b.company_id = $1`, [C1])).rows.filter((r) => Number(r.b) !== Number(r.l) || Number(r.b) !== Number(r.o));
  assert.deepEqual(p, [], 'رصيد الطرف = سطوره = صافي أساس بنوده');
  const a = (await su.query(`SELECT o.id FROM app.open_items o WHERE o.company_id = $1 AND o.original_tx - o.open_tx <>
      coalesce((SELECT sum(x.amount_tx) FROM app.allocations x WHERE x.company_id = o.company_id AND (x.debit_item_id = o.id OR x.credit_item_id = o.id)), 0)`, [C1])).rows;
  assert.deepEqual(a, [], 'المستهلك بعملة البند = تخصيصاته');
}

test('X1–X3 + F6 بيع آجل بالدولار ثم قبضان بسعرين: فرق محقق ربحاً ثم خسارة، والبند والطرف صفر', async () => {
  const { su, boss, rate, party, usdSafe, credit, item, pbal, tbal } = await setup();
  await rate(5);
  const p = await party();
  const safe = await usdSafe();
  // X1
  const { entry, item: inv } = await credit(p, 100);
  assert.deepEqual(await lines(su, entry), [['1102001', 500, 100, 'USD', 5], ['4101001', -500, -100, 'USD', 5]]);
  const i1 = await item(inv);
  assert.deepEqual([n3(i1.original_tx), n3(i1.original), n3(i1.rate), i1.currency, i1.monetary], [100, 500, 5, 'USD', true]);
  // X2: سعر 5.2، قبض 60 وتخصيص 60
  await rate(5.2);
  const pay = rid(await boss.run('payments.receive', { party: p, branch: B1, date: await day(su), splits: [{ treasury: safe, amount: 60, channel: 'cash' }], allocations: [{ item: inv }] }));
  const e2 = (await su.query('SELECT entry_id FROM app.payment_splits WHERE payment_id = $1', [pay])).rows[0].entry_id;
  assert.deepEqual(await lines(su, e2), [['1101001', 312, 60, 'USD', 5.2], ['1102001', -312, -60, 'USD', 5.2]]);
  const al2 = (await su.query('SELECT * FROM app.allocations WHERE company_id = $1 AND debit_item_id = $2', [C1, inv])).rows[0];
  assert.deepEqual([n3(al2.amount_tx), n3(al2.fx_diff)], [60, 12]);
  assert.deepEqual(await lines(su, al2.entry_id), [['1102001', 12, 12, 'LYD', 1], ['5302003', -12, -12, 'LYD', 1]], 'ربح محقق');
  assert.deepEqual([n3((await item(inv)).open_tx), n3((await item(inv)).open)], [40, 200]);
  assert.equal(await tbal(safe), 60, 'رصيد الخزينة بالدولار');
  await invariants(su);
  // X3: سعر 4.9، قبض 40 يغلق الفاتورة
  await rate(4.9);
  must(await boss.run('payments.receive', { party: p, branch: B1, date: await day(su), splits: [{ treasury: safe, amount: 40, channel: 'cash' }], allocations: [{ item: inv }] }), 200);
  const al3 = (await su.query('SELECT * FROM app.allocations WHERE company_id = $1 AND debit_item_id = $2 ORDER BY created_at DESC, id DESC', [C1, inv])).rows[0];
  assert.equal(n3(al3.fx_diff), -4);
  assert.deepEqual(await lines(su, al3.entry_id), [['5302003', 4, 4, 'LYD', 1], ['1102001', -4, -4, 'LYD', 1]], 'خسارة محققة');
  assert.deepEqual([n3((await item(inv)).open_tx), n3((await item(inv)).open)], [0, 0], 'البند صفر');
  assert.equal(await pbal(p), 0, 'رصيد الزبون بالأساس صفر');
  assert.equal(await tbal(safe), 100);
  // F6
  await invariants(su);
  const r5190 = (await su.query("SELECT sum(l.amount) AS s FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND a.code = '5302003'", [C1])).rows[0].s;
  assert.equal(n3(r5190), -8, 'صافي فرق العملة المحقق ربح 8');
});

test('X4–X5 + F7 إعادة التقييم: بند نقدي يُقيَّم ويُعكس غداً، والدفعة المقدمة لا تُقيَّم، والخزينة تُقيَّم، والتكرار والفترة المقفلة 409', async () => {
  const { su, boss, rate, party, usdSafe, credit, tbal } = await setup();
  await rate(5);
  await rate(5.3, { at: await lateYesterday(su) }); // سعر نهاية الأمس؛ والحالي يبقى 5.0 لأنه أحدث فعالية
  const yesterday = await day(su, -1);
  const p = await party();
  await credit(p, 100, { date: yesterday });
  // X5: دفعة مقدمة 50 دولار بلا تخصيص إلى خزينة دولار
  const p2 = await party();
  const safe = await usdSafe();
  must(await boss.run('payments.receive', { party: p2, branch: B1, date: yesterday, splits: [{ treasury: safe, amount: 50, channel: 'cash' }] }), 200);
  assert.equal((await su.query("SELECT monetary FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND source_type = 'payment'", [C1, p2])).rows[0].monetary, false);

  const rv = rid(await boss.run('fx.revalue', { as_of: yesterday }));
  const got = (await su.query(`SELECT e.entry_date::text AS d, e.reverses_id IS NOT NULL AS rev, l.party_id, l.treasury_id, a.code, l.amount
    FROM app.journal_entries e JOIN app.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE e.company_id = $1 AND e.source_type = 'fx_revaluation' AND e.source_id = $2 ORDER BY e.entry_date, e.no, l.line_no`, [C1, rv])).rows
    .map((r) => [r.d === yesterday ? 'asof' : 'next', r.rev, r.party_id === p ? 'p' : r.party_id === p2 ? 'p2' : r.treasury_id === safe ? 'safe' : null, r.code, n3(r.amount)]);
  // X4: الزبون 500 ⇒ 530؛ X5: الخزينة 250 ⇒ 265؛ ولا قيد للدفعة المقدمة (p2)
  const asof = got.filter((g) => g[0] === 'asof');
  assert.deepEqual(asof.map((g) => g.slice(1)).sort(), [
    [false, 'p', '1102001', 30], [false, null, '5302004', -30], [false, 'safe', '1101001', 15], [false, null, '5302004', -15],
  ].sort());
  const next = got.filter((g) => g[0] === 'next');
  assert.equal(next.length, 4);
  assert.ok(next.every((g) => g[1]), 'العكس بتاريخ اليوم التالي');
  assert.ok(!got.some((g) => g[2] === 'p2'), 'الدفعة المقدمة غير نقدية');
  const s5191 = (await su.query("SELECT sum(l.amount) AS s FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND a.code = '5302004'", [C1])).rows[0].s;
  assert.equal(n3(s5191), 0, 'مجموع أثر 5191 صفر');
  assert.equal(await tbal(safe), 50, 'رصيد الخزينة بالدولار لا يتغير');
  await invariants(su);
  // F7: التكرار
  await assert.rejects(inContext(su, 'SELECT app_private.do_fx_revalue($1, $2::jsonb, NULL) AS r', [v7(), JSON.stringify({ as_of: yesterday })]), (e) => e.detail === 'ALREADY_REVALUED');
  must(await boss.run('fx.revalue', { as_of: yesterday }), 409);
  // F7: فترة مقفلة (لتاريخ قبل الأمس والبند باقٍ مفتوحاً)
  const before = await day(su, -2);
  await credit(p, 10, { date: before });
  const per = (await su.query('SELECT id FROM app.periods WHERE company_id = $1 AND $2::date BETWEEN start_date AND end_date', [C1, before])).rows[0].id;
  await su.query("UPDATE app.periods SET status = 'closed' WHERE company_id = $1 AND id = $2", [C1, per]);
  const n = await entries(su);
  must(await boss.run('fx.revalue', { as_of: before }), 409);
  assert.equal(await entries(su), n);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.fx_revaluations WHERE company_id = $1 AND as_of = $2', [C1, before])).rows[0].n, 0);
});

test('X6 التقريب: فرق 0.001 على دور rounding بعكس الفرق، وفرق 0.002 فوق سقف 0.001 ⇒ 422 ثم يُقبل بسقف 0.010', async () => {
  const { su, boss, rate, party } = await setup();
  await rate('3.3333333333');
  const p = await party();
  // 0.1 إيراد + 0.1 ضريبة = 0.2: 0.667 مدين مقابل 0.333 + 0.333 دائن ⇒ فرق 0.001
  const e = await post(su, { amounts: SALE(0.2, { revenue: 0.1, tax: 0.1 }), context: { currency: 'USD', parties: { receivables: p } } });
  assert.deepEqual((await lines(su, e)).map((l) => [l[0], l[1]]), [['1102001', 0.667], ['4101001', -0.333], ['2103001', -0.333], ['5302002', -0.001]]);
  assert.deepEqual((await lines(su, e))[3].slice(2), [-0.001, 'LYD', 1]);
  // فرق 0.002 حقيقي: أربعة أسطر للبيع لا تتجاوز 0.0015 (كل سطر خطؤه في [−0.0005، 0.0005))، فقاعدة شركة تضيف للمجموعة 2 نسخة مرنة
  // من أسطر البيع الأربعة فيتضاعف الفرق. (فحص بالحساب: لا مبالغ لبيع بأربعة أسطر تعطي 0.002.)
  const d1 = await day(su, 1);
  const base = [
    { line: 1, group: 1, side: 'debit', amount: 'total', role: 'treasury' }, { line: 2, group: 1, side: 'credit', amount: 'revenue', role: 'sales_revenue' },
    { line: 3, group: 1, side: 'debit', amount: 'discount', role: 'sales_discount' }, { line: 4, group: 1, side: 'credit', amount: 'tax', role: 'tax_payable' },
    { line: 5, group: 2, side: 'debit', amount: 'total', role: 'receivables' }, { line: 6, group: 2, side: 'credit', amount: 'revenue', role: 'sales_revenue' },
    { line: 7, group: 2, side: 'debit', amount: 'discount', role: 'sales_discount' }, { line: 8, group: 2, side: 'credit', amount: 'tax', role: 'tax_payable' },
    { line: 9, group: 3, side: 'debit', amount: 'cost', role: 'cogs' }, { line: 10, group: 3, side: 'credit', amount: 'cost', role: 'inventory' },
    { line: 11, group: 2, side: 'debit', amount: 'total', role: 'cogs' }, { line: 12, group: 2, side: 'credit', amount: 'revenue', role: 'sales_revenue' },
    { line: 13, group: 2, side: 'debit', amount: 'discount', role: 'sales_discount' }, { line: 14, group: 2, side: 'credit', amount: 'tax', role: 'tax_payable' },
  ];
  const conds = [{ group: 1, attribute: 'settlement', operator: 'eq', values: ['cash'] }, { group: 2, attribute: 'settlement', operator: 'eq', values: ['credit'] }];
  const rs = rid(await boss.run('rules.draft', { event: 'sale', valid_from: d1, lines: base, conditions: conds }));
  must(await boss.run('rules.validate', { rule_set: rs }), 200);
  must(await boss.run('rules.activate', { rule_set: rs, reason: 'اختبار التقريب' }), 200);
  await su.query('UPDATE app.accounting_profiles SET rounding_cap = 0.001 WHERE company_id = $1', [C1]);
  const n = await entries(su);
  await assert.rejects(post(su, { amounts: SALE(0.2, { revenue: 0.1, tax: 0.1 }), context: { currency: 'USD', parties: { receivables: p } }, date: d1 }),
    (err) => err.code === 'QDVAL' && err.detail === 'amounts');
  assert.equal(await entries(su), n);
  await su.query('UPDATE app.accounting_profiles SET rounding_cap = 0.010 WHERE company_id = $1', [C1]);
  const e2 = await post(su, { amounts: SALE(0.2, { revenue: 0.1, tax: 0.1 }), context: { currency: 'USD', parties: { receivables: p } }, date: d1 });
  const l2 = await lines(su, e2);
  assert.deepEqual(l2.at(-1).slice(0, 2), ['5302002', -0.002]);
  assert.equal(l2.reduce((s, l) => s + Math.round(l[1] * 1000), 0), 0, 'القيد متوازن بالأساس');
});

test('F2 سعر غائب/معلق/مرفوض/قديم ⇒ 409 بلا قيد، والسعر من نوع السياسة وحده', async () => {
  const { app, su, boss, enter, rate, party } = await setup();
  const p = await party();
  const tryPost = () => post(su, { amounts: SALE(10), context: { currency: 'USD', parties: { receivables: p } } });
  const n = await entries(su);
  await assert.rejects(tryPost(), (e) => e.detail === 'FX_RATE_MISSING');
  const pending = await enter(5);
  await assert.rejects(tryPost(), (e) => e.detail === 'FX_RATE_MISSING', 'المعلق لا يُستعمل');
  must(await boss.run('fx.approve', { rate: pending, decision: 'reject', reason: 'سعر خاطئ' }), 200);
  await assert.rejects(tryPost(), (e) => e.detail === 'FX_RATE_MISSING', 'المرفوض لا يُستعمل');
  must(await boss.run('fx.approve', { rate: pending, decision: 'approve', reason: 'بعد الرفض' }), 409);
  // قديم: عمر السياسة ساعة، والسعر قبل ساعتين
  must(await boss.run('fx.set_policy', { currency: 'USD', rate_type: 'market', max_age_hours: 1, max_deviation_pct: 10 }), 200);
  await rate(5, { at: new Date(Date.now() - 2 * 3600e3).toISOString() });
  await assert.rejects(tryPost(), (e) => e.detail === 'FX_RATE_STALE');
  assert.equal(await entries(su), n, 'لا قيد');
  // نوع السياسة: official أحدث بـ9 لا يُستعمل لسياسة market
  must(await boss.run('fx.set_policy', { currency: 'USD', rate_type: 'market', max_age_hours: 24, max_deviation_pct: 10 }), 200);
  await rate(5);
  await rate(9, { type: 'official' });
  const e = await tryPost();
  assert.equal((await lines(su, e))[0][4], 5);
  // عبر HTTP: إدخال بلا رقم صالح ⇒ 422؛ ومستقبل بعيد ⇒ 422
  assert.equal(must(await boss.run('fx.enter', { currency: 'USD', rate_type: 'market', rate: '0', effective_at: new Date().toISOString() }), 422).body.field, 'rate');
  must(await boss.run('fx.enter', { currency: 'USD', rate_type: 'market', rate: '5', effective_at: new Date(Date.now() + 48 * 3600e3).toISOString() }), 422);
  const list = must(await boss.get(`/companies/${C1}/fx-rates?status=rejected`), 200).body.items;
  assert.deepEqual(list.map((x) => x.id), [pending]);
  void app;
});

test('F3 عملة بلا سياسة ⇒ 409، والعملة الأساسية لا سياسة ولا سعر لها ⇒ 422', async () => {
  const { su, boss, party } = await setup();
  const p = await party();
  await assert.rejects(post(su, { amounts: SALE(10), context: { currency: 'EUR', parties: { receivables: p } } }), (e) => e.detail === 'FX_POLICY_MISSING');
  must(await boss.run('fx.enter', { currency: 'EUR', rate_type: 'market', rate: '6', effective_at: new Date().toISOString() }), 409);
  assert.equal(must(await boss.run('fx.enter', { currency: 'LYD', rate_type: 'market', rate: '1', effective_at: new Date().toISOString() }), 422).body.field, 'currency');
  assert.equal(must(await boss.run('fx.set_policy', { currency: 'LYD', rate_type: 'market', max_deviation_pct: 5 }), 422).body.field, 'currency');
  must(await boss.run('fx.set_policy', { currency: 'EUR', rate_type: 'market', max_deviation_pct: 0.01 }), 422);
});

test('F4 فصل المهام: enforced يمنع المدخل، والذاتي بسبب يُسجل، والانحراف 15% يحتاج معتمداً ثالثاً', async () => {
  const { app, su, boss, enter, party } = await setup();
  const p = await party();
  // self_approval_logged: بلا سبب ⇒ رفض؛ بسبب ⇒ ينجح ويُسجَّل
  const r0 = await enter(5);
  must(await boss.run('fx.approve', { rate: r0, decision: 'approve' }), 409);
  must(await boss.run('fx.approve', { rate: r0, decision: 'approve', reason: 'لا أحد غيري' }), 200);
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.audit_events WHERE company_id = $1 AND entity_id = $2 AND action = 'fx_rate_self_approved'", [C1, r0])).rows[0].n, 1);
  // enforced
  await su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [C1]);
  const other = await person(app, 'owner', { mfa: true });
  const third = await person(app, 'owner', { mfa: true });
  const r1 = await enter(5.1);
  must(await boss.run('fx.approve', { rate: r1, decision: 'approve', reason: 'ذاتي ممنوع' }), 409);
  must(await other.run('fx.approve', { rate: r1, decision: 'approve' }), 200);
  // انحراف 15% عن 5.1 ⇒ اعتماد ثانٍ من ثالث
  const r2 = await enter(5.865);
  assert.equal((await su.query('SELECT second_required FROM app.fx_rates WHERE id = $1', [r2])).rows[0].second_required, true);
  must(await other.run('fx.approve', { rate: r2, decision: 'approve' }), 200);
  assert.equal((await su.query('SELECT status FROM app.fx_rates WHERE id = $1', [r2])).rows[0].status, 'pending', 'ينتظر الثاني');
  const e = await post(su, { amounts: SALE(10), context: { currency: 'USD', parties: { receivables: p } } });
  assert.equal((await lines(su, e))[0][4], 5.1, 'المعلق لا يُستعمل');
  must(await other.run('fx.approve', { rate: r2, decision: 'approve' }), 409);
  must(await boss.run('fx.approve', { rate: r2, decision: 'approve', reason: 'المدخل' }), 409);
  must(await third.run('fx.approve', { rate: r2, decision: 'approve' }), 200);
  assert.equal((await su.query('SELECT status FROM app.fx_rates WHERE id = $1', [r2])).rows[0].status, 'approved');
  const e2 = await post(su, { amounts: SALE(10), context: { currency: 'USD', parties: { receivables: p } } });
  assert.equal((await lines(su, e2))[0][4], 5.865);
});

test('F5 السعر لا يُعدَّل ولا يُحذف حتى بالمالك', async () => {
  const { su, rate } = await setup();
  const id = await rate(5);
  await assert.rejects(su.query('UPDATE app.fx_rates SET rate = 6 WHERE id = $1', [id]));
  await assert.rejects(su.query("UPDATE app.fx_rates SET effective_at = now() - interval '1 day' WHERE id = $1", [id]));
  await assert.rejects(su.query('DELETE FROM app.fx_rates WHERE id = $1', [id]));
});

test('F8 خزينة الدولار لا تقبل قيداً بالدينار، وخزينة الدينار لا تقبل الدولار، والحساب بعملة يقبل عملته', async () => {
  const { su, boss, rate, usdSafe } = await setup();
  await rate(5);
  const usd = await usdSafe();
  const lyd = rid(await boss.run('treasuries.create', { kind: 'safe', name: 'خزينة دينار', branch: B1, account: await acc(su, '1101001') }));
  const cash = (t, currency) => post(su, { amounts: SALE(10), attrs: { settlement: 'cash' }, context: { ...(currency ? { currency } : {}), treasuries: { treasury: t } } });
  await assert.rejects(cash(usd), (e) => e.code === 'QDVAL' && e.detail === 'currency');
  await assert.rejects(cash(lyd, 'USD'), (e) => e.code === 'QDVAL' && e.detail === 'currency');
  const ok = await cash(usd, 'USD');
  assert.deepEqual((await lines(su, ok))[0], ['1101001', 50, 10, 'USD', 5]);
  // حساب بعملة USD: خزينة دينار عليه ⇒ 422، وقيد بالدينار عليه ⇒ 422
  const parent = (await su.query("SELECT parent_id FROM app.accounts WHERE company_id = $1 AND code = '1101002'", [C1])).rows[0].parent_id;
  const a1109 = rid(await boss.run('accounts.create', { code: '1109', name: 'بنك بالدولار', type: 'asset', parent, posting: true, control: 'treasury', currency: 'USD' }));
  assert.equal(must(await boss.run('treasuries.create', { kind: 'bank', name: 'بنك دينار', branch: B1, account: a1109 }), 422).body.field, 'currency');
  const bank = rid(await boss.run('treasuries.create', { kind: 'safe', name: 'بنك دولار', branch: B1, account: a1109, currency: 'USD' }));
  await assert.rejects(post(su, { amounts: SALE(10), attrs: { settlement: 'cash' }, context: { treasuries: { treasury: bank } } }), (e) => e.detail === 'currency');
  // التحقق في ledger_post مستقل عن قادح الخزينة: الحساب بعملة يرفض سطراً بعملة أخرى ولو بسياق خزينة صحيح
  await su.query('ALTER TABLE app.treasuries DISABLE TRIGGER USER');
  await su.query("UPDATE app.treasuries SET currency = 'LYD' WHERE id = $1", [bank]);
  await su.query('ALTER TABLE app.treasuries ENABLE TRIGGER USER');
  await assert.rejects(post(su, { amounts: SALE(10), attrs: { settlement: 'cash' }, context: { treasuries: { treasury: bank } } }), (e) => e.detail === 'currency');
  assert.equal((await su.query('SELECT balance FROM app.treasury_balances WHERE treasury_id = $1', [usd])).rows[0].balance, '10.000');
  await invariants(su);
});

test('X3b إغلاق البند ينقل باقي أساسه: بقايا التقريب (2.001 مقابل 1.000 + 1.000) تصير فرق عملة لا رصيداً عالقاً', async () => {
  const { su, boss, rate, party, usdSafe, credit, item, pbal } = await setup();
  await rate('1.0004');
  const p = await party();
  const safe = await usdSafe();
  const { item: inv } = await credit(p, 2);
  assert.equal(n3((await item(inv)).original), 2.001);
  must(await boss.run('payments.receive', { party: p, branch: B1, date: await day(su), splits: [{ treasury: safe, amount: 1, channel: 'cash' }], allocations: [{ item: inv }] }), 200);
  assert.deepEqual([n3((await item(inv)).open_tx), n3((await item(inv)).open)], [1, 1.001]);
  must(await boss.run('payments.receive', { party: p, branch: B1, date: await day(su), splits: [{ treasury: safe, amount: 1, channel: 'cash' }], allocations: [{ item: inv }] }), 200);
  const als = (await su.query('SELECT fx_diff, entry_id FROM app.allocations WHERE company_id = $1 AND debit_item_id = $2 ORDER BY created_at, id', [C1, inv])).rows;
  assert.deepEqual(als.map((a) => n3(a.fx_diff)), [0, -0.001]);
  assert.equal(als[0].entry_id, null, 'بلا فرق ⇒ بلا قيد');
  assert.deepEqual(await lines(su, als[1].entry_id), [['5302003', 0.001, 0.001, 'LYD', 1], ['1102001', -0.001, -0.001, 'LYD', 1]]);
  assert.deepEqual([n3((await item(inv)).open_tx), n3((await item(inv)).open)], [0, 0]);
  assert.equal(await pbal(p), 0);
  await invariants(su);
});
