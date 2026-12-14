// R6-3 الجزء ج: قراءات التقارير المالية وتسوية المصرف. كل اختبار من شركة جديدة فارغة يؤسسها مالكها.
// الميزان الشجري: كل مجموعة = مجموع فروعها، والمستوى يقصّ الشجرة، ونطاق الفرع يحصر السطور. كشف الحساب: رصيد أول المدة = رصيد الميزان قبل from،
// والرصيد الجاري متصل عبر الصفحات، ومرشح مركز التكلفة يحصر الرصيد الأول أيضاً، والمعكوس معلَّم. المركز المالي: نطاق الفرع مرفوض في الخادم،
// والحساب الجديد في المستوى الرابع يأخذ مدة سلف المستوى الثاني. أعمار الذمم كما في تاريخ سابق تطابق رصيد الذمم في الدفتر.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ROLE } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const rid = (r) => must(r, 200).body.result.id;
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
const num = (x) => (x === null || x === undefined ? null : Number(x));
const r3 = (x) => Math.round(x * 1000) / 1000;

async function fresh(name) {
  const app = await startApp();
  const su = app.su;
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name, ...SPEC }));
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload, extra = {}) => owner.run(type, payload, { company, ...extra });
  const get = (path) => owner.get(`/companies/${company}${path}`);
  const acc = async (code) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [company, code])).rows[0]?.id;
  const one = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows[0];
  const branch = (await one('SELECT id FROM app.branches WHERE company_id = $1')).id;
  const day = async (offset = 0) => (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [offset])).rows[0].d;
  const today = await day();
  const mfa = (on) => su.query('UPDATE app.sessions SET mfa_at = CASE WHEN $2 THEN now() END, reauth_at = now() WHERE user_id = $1', [owner.id, on]);
  const party = async (pname, roles) => rid(await run('parties.create', { kind: 'person', name: pname, roles }));
  /** قيد يدوي: سطور مدينة بمبلغ لكل منها وسطر دائن واحد بمجموعها. */
  const journal = (date, debits, credit, extra = {}) => run('journal.post', { branch: extra.branch ?? branch, date, reason: extra.reason ?? 'قيد اختبار',
    lines: [...debits.map(([account, amount, more = {}]) => ({ account, debit: String(amount), branch: extra.branch ?? branch, ...more })),
      { account: credit, credit: String(r3(debits.reduce((s, [, a]) => s + a, 0))), branch: extra.branch ?? branch }] });
  /** عضو بدور محدد، بنطاق فرع إن أُعطي. */
  const member = async (role, scopeBranch = null) => {
    const u = await person(app, null, { n: 0, mfa: true });
    await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES (gen_random_uuid(), $1, $2, 'active')", [company, u.id]);
    await su.query(`INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, granted_by)
      SELECT gen_random_uuid(), m.company_id, m.id, $3, $4, $5 FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $2`,
    [company, u.id, ROLE[role], scopeBranch, owner.id]);
    return { u, run: (type, payload) => u.run(type, payload, { company }), get: (path) => u.get(`/companies/${company}${path}`) };
  };
  return { app, su, owner, company, run, get, acc, one, branch, day, today, mfa, party, journal, member };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const why = (r, status, error) => { const b = must(r, status).body; assert.equal(b.error, error, JSON.stringify(b)); return b.details ?? {}; };
const items = (r) => must(r, 200).body.items;

/** كل الصفحات حتى النهاية. */
async function all(get, path) {
  const out = [];
  let after = null;
  for (let i = 0; i < 20; i += 1) {
    const b = must(await get(`${path}${path.includes('?') ? '&' : '?'}${after ? `after=${after}` : ''}`), 200).body;
    out.push(...b.items);
    if (!b.next) return out;
    after = b.next;
  }
  throw new Error('صفحات بلا نهاية');
}

test('CR1 الميزان الشجري: المجموعة = مجموع فروعها، والمستوى يقصّ الشجرة، ونطاق الفرع يحصر السطور', async () => {
  const { app, run, get, acc, today, journal, member, branch } = await fresh('محاسبة ج1');
  const exp = await acc('5202001');
  const cap = await acc('3101001');
  must(await journal(today, [[exp, 25]], cap), 200);
  const b2 = rid(await run('org.create_branch', { name: 'مصراتة' }));
  must(await journal(today, [[exp, 3]], cap, { branch: b2 }), 200);

  const rows = items(await get(`/reports/trial-balance-tree?from=${today}&to=${today}`));
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  const top = rows.filter((r) => r.level === 1);
  assert.equal(r3(top.reduce((s, r) => s + num(r.debit), 0)), r3(top.reduce((s, r) => s + num(r.credit), 0)));
  assert.equal(num(byId[exp].debit), 28);
  for (const g of rows.filter((r) => !r.is_posting)) {
    const kids = rows.filter((r) => r.parent_id === g.id);
    assert.ok(kids.length > 0, `مجموعة بلا فروع ${g.code}`);
    for (const f of ['debit', 'credit', 'closing']) assert.equal(r3(kids.reduce((s, r) => s + num(r[f]), 0)), num(g[f]), `${g.code} ${f}`);
  }
  assert.deepEqual(rows.map((r) => r.code), [...rows.map((r) => r.code)].sort());

  // المستوى 2 فقط، والإجمالي كما هو
  const two = items(await get(`/reports/trial-balance-tree?from=${today}&to=${today}&level=2`));
  assert.ok(two.every((r) => r.level <= 2));
  assert.equal(num(two.find((r) => r.code === '5').debit), 28);
  assert.equal(must(await get('/reports/trial-balance-tree?level=0'), 422).body.field, 'level');

  // محاسب بنطاق الفرع الأول لا يرى قيد مصراتة
  const scoped = await member('accountant', branch);
  const mine = items(await scoped.get(`/reports/trial-balance-tree?from=${today}&to=${today}`));
  assert.equal(num(mine.find((r) => r.id === exp).debit), 25);
  assert.deepEqual(items(await scoped.get(`/reports/trial-balance-tree?branch=${b2}`)), []);
  no500(app);
});

test('CR2 كشف الحساب: رصيد أول المدة = الميزان قبل from، والرصيد الجاري متصل عبر الصفحات، ومركز التكلفة يحصر الرصيد الأول، والمعكوس معلَّم', async () => {
  const { app, run, get, acc, day, today, journal } = await fresh('محاسبة ج2');
  const exp = await acc('5202001');
  const cap = await acc('3101001');
  const yday = await day(-1);
  const cc = rid(await run('cost_centers.create', { name: 'المبيعات' }));
  must(await journal(yday, [[exp, 7], [exp, 2, { cost_center: cc }]], cap), 200);
  // 218 سطراً اليوم على الحساب في قيدين ⇒ أكثر من صفحة
  for (let k = 0; k < 2; k += 1) must(await journal(today, Array.from({ length: 109 }, () => [exp, 1]), cap), 200);
  const tagged = rid(await journal(today, [[exp, 5, { cost_center: cc }]], cap, { reason: 'سيُعكس' }));
  const rev = rid(await run('journal.reverse', { entry: tagged, reason: 'خطأ في المركز' }));

  // رصيد أول المدة = إقفال الميزان قبل from
  const tb = items(await get(`/reports/trial-balance-tree?to=${yday}`));
  const st = await all(get, `/reports/account-statement/${exp}?from=${today}&to=${today}`);
  assert.equal(st[0].row_kind, 'opening');
  assert.equal(num(st[0].balance), num(tb.find((r) => r.id === exp).closing));
  assert.equal(num(st[0].balance), 9);
  const lines = st.slice(1);
  assert.equal(lines.length, 220);
  assert.equal(new Set(lines.map((r) => r.id)).size, 220);
  let run2 = 9;
  for (const r of lines) {
    run2 = r3(run2 + num(r.debit) - num(r.credit));
    assert.equal(num(r.balance), run2, `انقطاع الرصيد الجاري عند ${r.number}`);
  }
  assert.equal(run2, 9 + 218);
  const tbToday = items(await get(`/reports/trial-balance-tree?to=${today}`));
  assert.equal(run2, num(tbToday.find((r) => r.id === exp).closing));

  // المعكوس وعكسه معلَّمان، والبقية لا
  assert.deepEqual(lines.filter((r) => r.reversed).map((r) => r.entry_id).sort(), [tagged, rev].sort());
  assert.equal(lines.find((r) => r.entry_id === rev).entry_kind, 'reversal');

  // مرشح مركز التكلفة: الرصيد الأول لسطور المركز فقط
  const byCc = items(await get(`/reports/account-statement/${exp}?from=${today}&to=${today}&cost_center=${cc}`));
  assert.equal(num(byCc[0].balance), 2);
  assert.deepEqual(byCc.slice(1).map((r) => [num(r.debit), num(r.credit), num(r.balance)]), [[5, 0, 7], [0, 5, 2]]);

  // كشف حساب تجميعي يشمل فروعه، والحساب غير الموجود سبب واضح
  const group = items(await get(`/reports/account-statement/${await acc('5202')}?from=${today}&to=${today}`));
  assert.equal(num(group[0].balance), 9);
  must(await get(`/reports/account-statement/${crypto.randomUUID()}`), 404);
  no500(app);
});

test('CR3 المركز المالي: نطاق الفرع مرفوض في الخادم، والحساب الجديد في المستوى الرابع يأخذ مدة سلف المستوى الثاني', async () => {
  const { app, su, run, get, acc, today, journal, member, branch } = await fresh('محاسبة ج3');
  const group = rid(await run('accounts.create', { name: 'مشروعات تحت التنفيذ', parent: await acc('12'), posting: false }));
  const leaf = rid(await run('accounts.create', { name: 'مبنى المستودع', parent: group, posting: true }));
  const terms = (await su.query('SELECT id, term FROM app.accounts WHERE id = ANY ($1)', [[group, leaf]])).rows;
  assert.deepEqual(terms.map((r) => r.term), ['non_current', 'non_current']);
  must(await journal(today, [[leaf, 40]], await acc('3101001')), 200);

  const bs = items(await get(`/reports/balance-sheet?as_of=${today}`));
  const row = bs.find((r) => r.id === leaf);
  assert.deepEqual([row.section, row.term, num(row.balance), row.level2_code], ['asset', 'non_current', 40, '12']);
  const assets = bs.filter((r) => r.section === 'asset').reduce((s, r) => s + num(r.balance), 0);
  const other = bs.filter((r) => r.section !== 'asset').reduce((s, r) => s + num(r.balance), 0);
  assert.equal(r3(assets), r3(other));

  const scoped = await member('accountant', branch);
  assert.equal(why(await scoped.get(`/reports/balance-sheet?as_of=${today}`), 403, 'FORBIDDEN').reason, 'COMPANY_SCOPE_REQUIRED');
  const whole = await member('accountant');
  assert.equal(items(await whole.get(`/reports/balance-sheet?as_of=${today}`)).length, bs.length);
  no500(app);
});

test('CR4 أعمار الذمم كما في تاريخ سابق: غير المستحق منفصل، والتخصيص اللاحق لا يُحسب، والمجموع = رصيد الذمم في الدفتر', async () => {
  const { app, run, get, branch, day, today, party } = await fresh('محاسبة ج4');
  const cust = await party('زبون الأعمار', ['customer']);
  const vend = await party('مورد الأعمار', ['supplier']);
  const [d40, d35, d10, d5, d3, d2, p10] = await Promise.all([-40, -35, -10, -5, -3, -2, 10].map((x) => day(x)));
  must(await run('opening.post', { event: 'opening_receivable', branch, date: d40, amount: 100, party: cust, due_date: d35 }), 200);
  must(await run('opening.post', { event: 'opening_receivable', branch, date: d5, amount: 50, party: cust, due_date: p10 }), 200);
  must(await run('opening.post', { event: 'opening_payable', branch, date: d10, amount: 80, party: vend }), 200);
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'الخزينة', branch }));
  must(await run('opening.post', { event: 'opening_treasury', branch, date: d40, amount: 500, treasury_id: safe }), 200);
  const inv = (await app.su.query("SELECT id FROM app.open_items WHERE party_id = $1 AND side = 'debit' ORDER BY original DESC LIMIT 1", [cust])).rows[0].id;
  must(await run('payments.receive', { party: cust, branch, date: d2, splits: [{ treasury: safe, amount: 30, channel: 'cash' }], allocations: [{ item: inv, amount: 30 }] }), 200);

  const aging = async (kind, asOf) => items(await get(`/reports/aging?kind=${kind}&as_of=${asOf}`));
  const pick = (rows, id) => { const r = rows.find((x) => x.id === id); return r && [num(r.not_due), num(r.d1_30), num(r.d31_60), num(r.d61_90), num(r.d90_plus), num(r.total)]; };

  let rows = await aging('receivable', today);
  assert.deepEqual(pick(rows, cust), [50, 0, 70, 0, 0, 120]);
  assert.equal(num(rows[0].ledger), 120);
  rows = await aging('receivable', d3);
  assert.deepEqual(pick(rows, cust), [50, 0, 100, 0, 0, 150]);
  assert.equal(num(rows[0].ledger), 150);
  rows = await aging('receivable', d10);
  assert.deepEqual(pick(rows, cust), [0, 100, 0, 0, 0, 100]);
  assert.equal(num(rows[0].ledger), 100);
  rows = await aging('payable', today);
  assert.deepEqual(pick(rows, vend), [0, 80, 0, 0, 0, 80]);
  assert.equal(num(rows[0].ledger), 80);
  assert.deepEqual(await aging('payable', await day(-11)), []);
  assert.equal(must(await get('/reports/aging?kind=other'), 422).body.field, 'kind');
  // يوم الاستحقاق نفسه ليس متأخراً: العمر صفر ⇒ «غير مستحق»، لا شريحة 1-30
  assert.deepEqual(pick(await aging('receivable', d35), cust), [100, 0, 0, 0, 0, 100]);
  assert.deepEqual(pick(await aging('payable', d10), vend), [80, 0, 0, 0, 0, 80]);
  no500(app);
});

/** خزينة مصرفية بحركات: افتتاح قبل بداية التسوية، ثم قبض وصرف بالتحويل. */
async function bankSetup(name) {
  const f = await fresh(name);
  const { run, branch, day, party } = f;
  const d = {};
  for (const k of [-30, -25, -20, -19, -15, -14, -10, -7, -5, -4, -3, -2, -1, 0]) d[k] = await day(k);
  const bank = rid(await run('treasuries.create', { kind: 'bank', name: 'مصرف الجمهورية', branch }));
  must(await run('opening.post', { event: 'opening_treasury', branch, date: d[-30], amount: 1000, treasury_id: bank }), 200);
  const cust = await party('زبون المصرف', ['customer']);
  const vend = await party('مورد المصرف', ['supplier']);
  const recv = (date, amount) => run('payments.receive', { party: cust, branch, date, splits: [{ treasury: bank, amount, channel: 'transfer' }] });
  const pay = (date, amount) => run('payments.disburse', { party: vend, branch, date, splits: [{ treasury: bank, amount, channel: 'transfer' }], reason: 'سداد مورد' });
  const rec = (id) => f.get(`/bank-reconciliations/${id}`).then((r) => must(r, 200).body);
  const cmd = async (type, id, payload = {}) => { const v = (await rec(id)).version; return run(type, { reconciliation: id, version: v, ...payload }); };
  return { ...f, d, bank, cust, vend, recv, pay, rec, cmd };
}

test('CB1 تسوية المصرف: استيراد بلا تكرار، ومطابقة تلقائية ويدوية، والإنهاء بالرمز حين الفرق صفر، والمعلّق ينتقل للكشف التالي', async () => {
  const { app, run, get, d, bank, recv, pay, rec, cmd, mfa, branch } = await bankSetup('محاسبة ج-مصرف');
  const r200 = rid(await recv(d[-20], 200));
  rid(await pay(d[-15], 150));
  rid(await pay(d[-10], 12.5)); // عمولة سُجّلت بعد وصول الكشف
  rid(await pay(d[-7], 40)); // صك لم يُصرف بعد
  rid(await recv(d[-2], 300)); // إيداع بعد نهاية الكشف الأول

  // الخزينة غير المصرفية مرفوضة بسبب واضح
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'خزينة نقدية', branch }));
  assert.equal(why(await run('bank.start', { treasury: safe, statement_from: d[-25], statement_to: d[-5] }), 422, 'VALIDATION').reason, 'BANK_NOT_BANK');

  const r1 = rid(await run('bank.start', { treasury: bank, statement_from: d[-25], statement_to: d[-5], opening_balance: 1000, closing_balance: 1037.5 }));
  assert.equal(why(await run('bank.start', { treasury: bank, statement_from: d[-4], statement_to: d[0] }), 409, 'STATE_CONFLICT').reason, 'BANK_DRAFT_EXISTS');
  const lines = [
    { date: d[-19], description: 'حوالة واردة', reference: 'TRX1', amount: 200 },
    { date: d[-14], description: 'حوالة صادرة', amount: -150 },
    { date: d[-10], description: 'عمولة مصرفية', amount: -12.5 },
  ];
  must(await cmd('bank.add_lines', r1, { source: 'import', lines }), 200);
  assert.deepEqual([(await rec(r1)).statement_lines.length, (await rec(r1)).statement_lines.filter((x) => x.possible_duplicate).length], [3, 0]);
  // إعادة الاستيراد: ذو المرجع يُتجاهل، والمتطابقان بلا مرجع يُدرجان «محتمل مكرر» خارج الحساب
  must(await cmd('bank.add_lines', r1, { source: 'import', lines }), 200);
  assert.deepEqual([(await rec(r1)).statement_lines.length, (await rec(r1)).statement_lines.filter((x) => x.possible_duplicate).length], [5, 2]); // أُضيف 2 وتُجوهل 1
  let r = await rec(r1);
  assert.equal(num(r.statement_total), 37.5);
  assert.equal(r.statement_lines.filter((x) => x.possible_duplicate && !x.included).length, 2);
  const dupe = r.statement_lines.find((x) => x.possible_duplicate);
  must(await cmd('bank.set_line', r1, { line: dupe.id, included: true }), 200);
  assert.equal(num((await rec(r1)).statement_total), -112.5);
  must(await cmd('bank.set_line', r1, { line: dupe.id, included: false }), 200);
  for (const x of (await rec(r1)).statement_lines.filter((y) => y.possible_duplicate)) must(await cmd('bank.delete_line', r1, { line: x.id }), 200);

  // حركات الدفتر: من بداية التسوية حتى نهاية الكشف فقط (لا الافتتاح قبلها، ولا إيداع ما بعد النهاية)
  r = await rec(r1);
  assert.deepEqual(r.book_lines.map((x) => num(x.amount)), [200, -150, -12.5, -40]);
  assert.equal(num(r.opening_book), 1000);

  // التلقائية: المبلغ نفسه وفرق ≤ 3 أيام ومرشح وحيد
  must(await cmd('bank.auto_match', r1), 200);
  assert.equal((await rec(r1)).statement_lines.filter((x) => x.match).length, 3);
  r = await rec(r1);
  assert.deepEqual([num(r.book_balance), num(r.outstanding_payments), num(r.adjusted_bank), num(r.diff), r.unrecorded_count], [997.5, -40, 997.5, 0, 0]);

  // الإنهاء بالرمز
  await mfa(false);
  assert.equal(must(await cmd('bank.finish', r1), 403).body.error, 'MFA_REQUIRED');
  await mfa(true);
  must(await cmd('bank.finish', r1), 200);
  assert.equal((await rec(r1)).status, 'finished');
  assert.equal(why(await cmd('bank.auto_match', r1), 409, 'STATE_CONFLICT').reason, 'BANK_FINISHED');

  // القيد المطابَق في تسوية منتهية لا يُعكس
  assert.equal(why(await run('payments.reverse', { document: r200, reason: 'خطأ' }), 409, 'STATE_CONFLICT').reason, 'BANK_RECONCILED');

  // الكشف الثاني: الرصيد الافتتاحي من الختام، والصك المعلّق ينتقل، ولا تداخل في التواريخ
  assert.equal(why(await run('bank.start', { treasury: bank, statement_from: d[-5], statement_to: d[0] }), 422, 'VALIDATION').reason, 'BANK_OVERLAP');
  const r2 = rid(await run('bank.start', { treasury: bank, statement_from: d[-4], statement_to: d[0], opening_balance: 5, closing_balance: 1297.5 }));
  r = await rec(r2);
  assert.equal(num(r.opening_balance), 1037.5);
  assert.equal(r.opening_editable, false);
  assert.equal(why(await cmd('bank.update', r2, { opening_balance: 9 }), 422, 'VALIDATION').reason, 'BANK_OPENING_LOCKED');
  assert.deepEqual(r.book_lines.map((x) => num(x.amount)), [-40, 300]);
  must(await cmd('bank.add_lines', r2, { source: 'manual', lines: [{ date: d[-3], description: 'صرف الصك', amount: -40 }, { date: d[-1], description: 'إيداع', amount: 300 }] }), 200);
  const before2 = (await rec(r2)).statement_lines.filter((x) => x.match).length;
  must(await cmd('bank.auto_match', r2), 200);
  assert.equal((await rec(r2)).statement_lines.filter((x) => x.match).length - before2, 1); // الصك فرقه 4 أيام
  r = await rec(r2);
  assert.equal(why(await cmd('bank.finish', r2), 409, 'STATE_CONFLICT').reason, 'BANK_UNMATCHED_LINES');
  const sLine = r.statement_lines.find((x) => !x.match);
  const bLine = r.book_lines.find((x) => !x.match);
  // مجموع غير متساوٍ مرفوض، ثم المطابقة اليدوية
  const other = r.statement_lines.find((x) => x.match);
  must(await cmd('bank.unmatch', r2, { match: other.match }), 200);
  assert.equal(why(await cmd('bank.match', r2, { statement_lines: [sLine.id, other.id], book_lines: [bLine.id] }), 422, 'VALIDATION').reason, 'BANK_MATCH_SUM');
  must(await cmd('bank.match', r2, { statement_lines: [sLine.id, other.id], book_lines: r.book_lines.map((x) => x.id) }), 200);
  r = await rec(r2);
  assert.deepEqual([num(r.diff), r.unrecorded_count, num(r.statement_gap)], [0, 0, 0]);
  must(await cmd('bank.finish', r2), 200);

  // إعادة الفتح: الأخيرة فقط، بالرمز وسبب
  assert.equal(why(await cmd('bank.reopen', r1, { reason: 'مراجعة' }), 409, 'STATE_CONFLICT').reason, 'BANK_NOT_LATEST');
  must(await cmd('bank.reopen', r2, { reason: 'مراجعة الصك' }), 200);
  assert.equal((await rec(r2)).status, 'draft');
  assert.equal(why(await cmd('bank.delete', r2), 409, 'STATE_CONFLICT').reason, 'BANK_WAS_FINISHED');

  const list = items(await get(`/bank-reconciliations?treasury=${bank}`));
  assert.deepEqual(list.map((x) => [x.id, x.status]), [[r2, 'draft'], [r1, 'finished']]);
  no500(app);
});

test('CB2 تسوية المصرف: المطابَق في مسودة يمنع العكس حتى يُفك، والفرق غير الصفري يمنع الإنهاء، والخزينة بعملة أجنبية مرفوضة، ومن لا يملك التسوية لا يراها', async () => {
  const { app, run, d, bank, recv, rec, cmd, member, branch, mfa } = await bankSetup('محاسبة ج-مصرف2');
  const p = rid(await recv(d[-3], 70));
  const r1 = rid(await run('bank.start', { treasury: bank, statement_from: d[-5], statement_to: d[0], opening_balance: 1000, closing_balance: 1070 }));
  must(await cmd('bank.add_lines', r1, { lines: [{ date: d[-2], amount: 70, reference: 'R-70' }] }), 200);
  must(await cmd('bank.auto_match', r1), 200);
  assert.equal(why(await run('payments.reverse', { document: p, reason: 'خطأ' }), 409, 'STATE_CONFLICT').reason, 'BANK_MATCHED');
  const m = (await rec(r1)).statement_lines[0].match;
  must(await cmd('bank.unmatch', r1, { match: m }), 200);
  must(await run('payments.reverse', { document: p, reason: 'خطأ' }), 200);
  must(await cmd('bank.delete', r1), 200);

  // كل السطور مطابقة ومجموع الكشف سليم، لكن رصيد أول الكشف (900) لا يساوي الدفتر قبله (1000) ⇒ الفرق يمنع الإنهاء
  const r3 = rid(await run('bank.start', { treasury: bank, statement_from: d[-5], statement_to: d[0], opening_balance: 900, closing_balance: 900 }));
  const x3 = await rec(r3);
  assert.deepEqual([Math.abs(num(x3.diff)), x3.unrecorded_count, num(x3.statement_gap)], [100, 0, 0]);
  await mfa(true);
  assert.equal(why(await cmd('bank.finish', r3), 409, 'STATE_CONFLICT').reason, 'BANK_DIFF');
  must(await cmd('bank.delete', r3), 200);

  const usd = await run('treasuries.create', { kind: 'bank', name: 'حساب بالدولار', branch, currency: 'USD' });
  if (usd.status === 200) {
    assert.equal(why(await run('bank.start', { treasury: usd.body.result.id, statement_from: d[-5], statement_to: d[0] }), 422, 'VALIDATION').reason, 'BANK_FOREIGN_CURRENCY');
  }
  const cashier = await member('cashier');
  must(await cashier.get('/bank-reconciliations'), 403);
  assert.equal(must(await cashier.run('bank.start', { treasury: bank, statement_from: d[-5], statement_to: d[0] }), 403).body.error, 'FORBIDDEN');
  no500(app);
});
