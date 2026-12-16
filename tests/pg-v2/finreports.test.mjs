// التقارير المالية والتجميع اليومي وإقفال السنة (R5-07 §4 و§5: K4، K5، K6، K9، ونطاق الفرع، وتجميع الفرع، والمركز المالي، والخزينة).
// الشركة C1 بمالك البذرة u1 (مالك C2 أيضاً)؛ السنة المالية الجارية مفتوحة من القالب.
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, fails, ID, token } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const C2 = ID.company(2);
const B1 = ID.branch(1);
const B2 = ID.branch(1, 2);
const P = (c = C1) => `/companies/${c}`;
const rid = (r) => must(r, 200).body.result.id;
const num = (x) => Number(x ?? 0);
const r3 = (x) => Math.round(x * 1000) / 1000 || 0;
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const acc = async (su, code, c = C1) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [c, code])).rows[0]?.id;
const today = async (su) => (await su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** مولد أرقام ثابت البذرة (سنة «عشوائية» قابلة للإعادة). */
function prng(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

async function ctx(su, fn, { tok = 'u1', company = C1 } = {}) {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token(tok), company]);
    const op = v7();
    await su.query("SELECT set_config('app.op', $1, true)", [op]);
    const r = await fn(op);
    await su.query('COMMIT');
    return r;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}
const sale = (su, { date, branch = B1, revenue, discount = 0, treasury }) => ctx(su, async (op) => (await su.query(
  'SELECT app_private.ledger_post($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8::jsonb, $9::jsonb) AS id',
  [op, 'sale', 'sale', v7(), date, branch, JSON.stringify({ revenue, discount, tax: 0, total: r3(revenue - discount), cost: 0 }),
    '{"settlement":"cash"}', JSON.stringify({ treasuries: { treasury } })])).rows[0].id);

async function setup() {
  const app = await startApp();
  const su = app.su;
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [C1]);
  const boss = await person(app, 'owner', { mfa: true });
  const periods = (await su.query(`SELECT p.id, p.no, p.fiscal_year_id AS year, p.start_date::text AS s, p.end_date::text AS e FROM app.periods p
    JOIN app.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
    WHERE p.company_id = $1 AND y.start_date <= (now() AT TIME ZONE 'Africa/Tripoli')::date AND y.end_date >= (now() AT TIME ZONE 'Africa/Tripoli')::date ORDER BY p.no`, [C1])).rows;
  const a = {};
  for (const code of ['1101001', '1104001', '3101001', '3102001', '4101001', '4101003', '5202001']) a[code] = await acc(su, code);
  const safe = rid(await boss.run('treasuries.create', { kind: 'safe', name: 'خزنة التقارير', branch: B1, account: a['1101001'] }));
  const safe2 = rid(await boss.run('treasuries.create', { kind: 'safe', name: 'خزنة الفرع 2', branch: B2, account: a['1101001'] }));
  const manual = (date, amount, { branch = B1, debit = a['5202001'], credit = a['3101001'] } = {}) => ({ branch, date, reason: 'قيد تقارير',
    lines: [{ account: debit, debit: amount.toFixed(3), branch }, { account: credit, credit: amount.toFixed(3), branch }] });
  const get = async (who, path) => must(await who.get(`${P()}${path}`), 200).body.items;
  const tb = async (who, q = '') => Object.fromEntries((await get(who, `/reports/trial-balance${q}`)).map((x) => [x.code, x]));
  const worker = (sql, params) => app.worker.pool.query(sql, params);
  return { app, su, boss, periods, a, safe, safe2, manual, get, tb, worker };
}

/** المرجع: الحركة مباشرة من السطور. */
async function linesBy(su, { from, to, branch } = {}) {
  const r = await su.query(`SELECT a.code, sum(greatest(l.amount, 0))::numeric AS d, sum(greatest(-l.amount, 0))::numeric AS c
    FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = $1 AND l.book = 'main' AND ($2::date IS NULL OR l.entry_date >= $2) AND ($3::date IS NULL OR l.entry_date <= $3)
      AND ($4::uuid IS NULL OR l.branch_id = $4) GROUP BY a.code`, [C1, from ?? null, to ?? null, branch ?? null]);
  return Object.fromEntries(r.rows.map((x) => [x.code, { d: num(x.d), c: num(x.c) }]));
}
const sameMovement = (items, ref, label) => {
  for (const [code, v] of Object.entries(ref)) {
    assert.ok(items[code], `${label}: ${code} مفقود`);
    assert.equal(num(items[code].debit), r3(v.d), `${label}: ${code} مدين`);
    assert.equal(num(items[code].credit), r3(v.c), `${label}: ${code} دائن`);
  }
  assert.equal(Object.keys(items).length, Object.keys(ref).length, `${label}: عدد الحسابات`);
};

test('K4 (24) التجميع اليومي بعد إعادة البناء = السطور؛ قيد متأخر (تاريخ أمس بعد بناء أمس) صحيح في الميزان قبل إعادة البناء وبعدها', async () => {
  const { app, su, boss, periods, a, safe, manual, tb, worker } = await setup();
  const d = await today(su);
  const from = periods[0].s;
  const days = [-40, -20, -3, -1, 0].map((n) => addDays(d, n)).filter((x) => x >= from);
  for (const day of days) {
    must(await boss.run('journal.post', manual(day, 11)), 200);
    must(await boss.run('journal.post', manual(day, 4, { branch: B2 })), 200);
    await sale(su, { date: day, revenue: 30, discount: 1, treasury: safe });
  }
  const before = await tb(boss, `?from=${from}&to=${d}`);
  sameMovement(before, await linesBy(su, { from, to: d }), 'ذيل فقط');
  // بناء التجميع ⇒ الأيام = السطور، والميزان لا يتغير
  await worker('SELECT app.worker_ledger_daily_totals()');
  const totals = async () => Object.fromEntries((await su.query(`SELECT a.code || '|' || t.branch_id || '|' || t.day AS k, t.debit::numeric AS d, t.credit::numeric AS c
    FROM app.account_daily_totals t JOIN app.accounts a ON a.company_id = t.company_id AND a.id = t.account_id WHERE t.company_id = $1`, [C1])).rows.map((x) => [x.k, [num(x.d), num(x.c)]]));
  const fromLines = async () => Object.fromEntries((await su.query(`SELECT a.code || '|' || l.branch_id || '|' || l.entry_date AS k,
    sum(greatest(l.amount, 0))::numeric AS d, sum(greatest(-l.amount, 0))::numeric AS c
    FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND l.book = 'main'
    GROUP BY 1`, [C1])).rows.map((x) => [x.k, [num(x.d), num(x.c)]]));
  assert.deepEqual(await totals(), await fromLines());
  assert.deepEqual(await tb(boss, `?from=${from}&to=${d}`), before);
  // القيد المتأخر: معاملة مفتوحة تُدرج قيداً بتاريخ أمس، والبناء يجري قبل تثبيتها
  const yesterday = addDays(d, -1) >= from ? addDays(d, -1) : d;
  const late = await connect(app.name);
  await late.query('BEGIN');
  await late.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await late.query("SELECT app_private.ledger_manual($1, $2, $3::date, $4::jsonb, NULL, 'قيد متأخر')", [v7(), B1, yesterday,
    JSON.stringify([{ account: a['5202001'], debit: '123.000', branch: B1 }, { account: a['3101001'], credit: '123.000', branch: B1 }])]);
  must(await boss.run('journal.post', manual(d, 2, { branch: B2 })), 200); // فرع آخر: عدّاد قيود الفرع 1 محجوز للمعاملة المفتوحة
  await worker('SELECT app.worker_ledger_daily_totals()');
  await late.query('COMMIT');
  await late.end();
  const ref = await linesBy(su, { from, to: d });
  const t1 = await tb(boss, `?from=${from}&to=${d}`);
  sameMovement(t1, ref, 'بعد القيد المتأخر وقبل البناء');
  assert.equal(num(t1['5202001'].debit), r3(num(before['5202001'].debit) + 123 + 2));
  // ميزان يوم أمس وحده يرى القيد المتأخر (الذيل بالمعاملة لا بالتاريخ)
  sameMovement(await tb(boss, `?from=${yesterday}&to=${yesterday}`), await linesBy(su, { from: yesterday, to: yesterday }), 'يوم أمس');
  await worker('SELECT app.worker_ledger_daily_totals()');
  sameMovement(await tb(boss, `?from=${from}&to=${d}`), ref, 'بعد البناء التالي');
  assert.deepEqual(await totals(), await fromLines(), 'التجميع يلتقط القيد المتأخر');
  // إعادة البناء من الصفر تعطي النتيجة نفسها
  await worker('SELECT app.worker_ledger_rebuild($1)', [C1]);
  assert.deepEqual(await totals(), await fromLines());
  sameMovement(await tb(boss, `?from=${from}&to=${d}`), ref, 'بعد إعادة البناء');
  // العامل يشغّل المهمة من جدولها
  await su.query("UPDATE app.jobs SET available_at = now() - interval '1 second' WHERE kind LIKE 'ledger.%'");
  for (let i = 0; i < 12 && await app.worker.jobOnce(); i += 1); // R6-4C: 11 مهمة دورية مستحقة بإضافة fx.feed_fetch (كانت 10)
  const jobs = (await su.query("SELECT kind, status, last_code, available_at > now() AS later FROM app.jobs WHERE kind LIKE 'ledger.%' ORDER BY kind")).rows;
  assert.deepEqual(jobs.map((j) => [j.kind, j.status, j.last_code, j.later]), [['ledger.check', 'pending', null, true], ['ledger.daily_totals', 'pending', null, true], ['ledger.seal', 'pending', null, true]]);
  no500(app);
});

test('تجميع الفرع (طفرة 8) ونطاق الفرع (طفرة 12): ميزان فرع = سطوره؛ محاسب فرع 1 لا يرى فرع 2', async () => {
  const { app, su, boss, periods, a, safe, safe2, manual, get, tb, worker } = await setup();
  const d = await today(su);
  const from = periods[0].s;
  for (const [day, n] of [[addDays(d, -2), 1], [d, 2]].filter(([x]) => x >= from)) {
    must(await boss.run('journal.post', manual(day, 10 * n)), 200);
    must(await boss.run('journal.post', manual(day, 7 * n, { branch: B2 })), 200);
    await sale(su, { date: day, revenue: 50 * n, treasury: safe });
    await sale(su, { date: day, branch: B2, revenue: 20 * n, discount: 2, treasury: safe2 });
  }
  await worker('SELECT app.worker_ledger_daily_totals()');
  must(await boss.run('journal.post', manual(d, 3, { branch: B2 })), 200); // ذيل بعد البناء
  for (const br of [B1, B2]) sameMovement(await tb(boss, `?from=${from}&to=${d}&branch=${br}`), await linesBy(su, { from, to: d, branch: br }), `فرع ${br}`);
  const pl2 = await get(boss, `/reports/profit-loss?from=${from}&to=${d}&branch=${B2}`);
  const ref2 = await linesBy(su, { from, to: d, branch: B2 });
  assert.equal(num(pl2.find((x) => x.code === '4101001').amount), r3(ref2['4101001'].c - ref2['4101001'].d));
  // المحاسب بنطاق فرع 1
  const acc1 = await person(app, 'accountant', { scope: { branch: B1 }, mfa: true });
  sameMovement(await tb(acc1, `?from=${from}&to=${d}`), await linesBy(su, { from, to: d, branch: B1 }), 'نطاق فرع 1');
  assert.deepEqual(await get(acc1, `/reports/trial-balance?from=${from}&to=${d}&branch=${B2}`), []);
  assert.deepEqual(await get(acc1, `/reports/profit-loss?from=${from}&to=${d}&branch=${B2}`), []);
  assert.deepEqual(await get(acc1, `/reports/cash?treasury=${safe2}`), []);
  assert.ok((await get(acc1, `/reports/cash?treasury=${safe}`)).length > 0);
  // المركز المالي للشركة كلها فقط (R6-3 ج، تعديل المالك 2): مستخدم بنطاق فرع يُرفض في الخادم بسبب واضح
  const bs1 = must(await acc1.get(`${P()}/reports/balance-sheet?as_of=${d}`), 403).body;
  assert.deepEqual([bs1.error, bs1.details?.reason], ['FORBIDDEN', 'COMPANY_SCOPE_REQUIRED']);
  // الكاشير بلا reports.finance
  const cashier = await person(app, 'cashier', { mfa: true });
  must(await cashier.get(`${P()}/reports/trial-balance`), 403);
  must(await cashier.get(`${P()}/reports/balance-sheet`), 403);
  no500(app);
});

test('K5 ميزان صفر وإقفال سنة: بعد سنة عشوائية الميزان مجموعه 0؛ close_year يصفّر الإيراد والمصروف (ومنها حساب إيراد مدين)، والأرباح المحتجزة = صافي الربح بالضبط', async () => {
  const { app, su, boss, periods, a, safe, safe2, manual, get, tb, worker } = await setup();
  const d = await today(su);
  const rnd = prng(20261209);
  const year = periods[0].year;
  const yStart = periods[0].s;
  const yEnd = periods[11].e;
  for (const p of periods) {
    const last = p.e < d ? p.e : d;
    if (p.s > d) break;
    for (let k = 0; k < 3; k += 1) {
      const day = addDays(p.s, Math.floor(rnd() * (1 + (Date.parse(last) - Date.parse(p.s)) / 86400000)));
      const revenue = r3(10 + rnd() * 500);
      await sale(su, { date: day, revenue, discount: r3(revenue * rnd() * 0.2), treasury: k % 2 ? safe2 : safe, branch: k % 2 ? B2 : B1 });
      must(await boss.run('journal.post', manual(day, r3(1 + rnd() * 200), { branch: k % 2 ? B2 : B1 })), 200);
    }
    if (p.no % 4 === 0) await worker('SELECT app.worker_ledger_daily_totals()');
  }
  // خصم كبير وحده ⇒ حساب الإيراد 4103 برصيد مدين
  const yearTb = async (q = '') => tb(boss, `?from=${yStart}&to=${yEnd}${q}`);
  const t0 = await yearTb();
  const sum = (o, k) => r3(Object.values(o).reduce((s, x) => s + num(x[k]), 0));
  assert.equal(sum(t0, 'debit'), sum(t0, 'credit'), 'مجموع المدين = مجموع الدائن');
  assert.equal(sum(t0, 'closing'), 0, 'ميزان المراجعة مجموعه 0');
  assert.ok(num(t0['4101003'].closing) > 0, 'خصم المبيعات حساب إيراد برصيد مدين');
  const types = Object.fromEntries((await su.query('SELECT code, type FROM app.accounts WHERE company_id = $1', [C1])).rows.map((x) => [x.code, x.type]));
  const net = (t) => r3(-Object.entries(t).filter(([c]) => ['income', 'expense'].includes(types[c])).reduce((s, [, x]) => s + num(x.closing), 0));
  const profit = net(t0);
  const profitB2 = net(await yearTb(`&branch=${B2}`));
  // الأرباح والخسائر = الصافي نفسه (الأوراق فقط)
  const pl = await get(boss, `/reports/profit-loss?from=${yStart}&to=${yEnd}`);
  assert.equal(r3(pl.filter((x) => x.is_posting).reduce((s, x) => s + (x.type === 'income' ? 1 : -1) * num(x.amount), 0)), profit);
  // الأب يجمع أبناءه
  for (const node of pl.filter((x) => !x.is_posting)) {
    assert.equal(num(node.amount), r3(pl.filter((x) => x.parent_id === node.id).reduce((s, x) => s + num(x.amount), 0)), node.code);
  }
  // المركز المالي قبل الإقفال: أصول = التزامات + حقوق ملكية + ربح
  const bsIdentity = (bs) => {
    const by = (s) => r3(bs.filter((x) => x.section === s).reduce((t, x) => t + num(x.balance), 0));
    assert.equal(by('asset'), r3(by('liability') + by('equity') + by('profit')));
    return by;
  };
  assert.equal(bsIdentity(await get(boss, `/reports/balance-sheet?as_of=${yEnd}`))('profit'), profit);
  // السنة غير جاهزة قبل إقفال 1..11 والإقفال الناعم لـ12
  must(await boss.run('periods.close_year', { year }), 409);
  for (const p of periods.slice(0, 11)) must(await boss.run('periods.close', { period: p.id }), 200);
  must(await boss.run('periods.close_year', { year }), 409);
  must(await boss.run('periods.soft_close', { period: periods[11].id }), 200);
  const re0 = num(t0['3102001']?.closing);
  must(await boss.run('periods.close_year', { year }), 200);
  // كل الفترات والسنة مقفلة، وقيد إقفال واحد بنوع closing
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.periods WHERE fiscal_year_id = $1 AND status = 'closed'", [year])).rows[0].n, 12);
  assert.equal((await su.query('SELECT status FROM app.fiscal_years WHERE id = $1', [year])).rows[0].status, 'closed');
  const ce = (await su.query("SELECT id, entry_date::text AS d, source_type, source_id FROM app.journal_entries WHERE company_id = $1 AND kind = 'closing'", [C1])).rows;
  assert.equal(ce.length, 1);
  assert.deepEqual([ce[0].d, ce[0].source_type, ce[0].source_id], [yEnd, 'fiscal_year', year]);
  const t1 = await yearTb();
  for (const [code, x] of Object.entries(t1)) if (['income', 'expense'].includes(types[code])) assert.equal(num(x.closing), 0, `${code} صفر بعد الإقفال`);
  assert.equal(num(t1['4101003'].closing), 0, 'حساب الإيراد المدين صُفّر');
  assert.equal(r3(-(num(t1['3102001'].closing) - re0)), profit, 'الأرباح المحتجزة = صافي الربح بالضبط');
  assert.equal(sum(t1, 'closing'), 0);
  // لكل فرع: الأرباح المحتجزة في الفرع = ربحه
  const tB2 = await yearTb(`&branch=${B2}`);
  assert.equal(r3(-num(tB2['3102001'].closing)), profitB2);
  for (const [code, x] of Object.entries(tB2)) if (['income', 'expense'].includes(types[code])) assert.equal(num(x.closing), 0, `فرع 2: ${code}`);
  // المركز المالي بعد الإقفال: لا قسم ربح، والمعادلة قائمة؛ وقراءة اللقطات (الفترات المقفلة) = السطور
  const by = bsIdentity(await get(boss, `/reports/balance-sheet?as_of=${yEnd}`));
  assert.equal(by('profit'), 0);
  sameMovement(t1, await linesBy(su, { from: yStart, to: yEnd }), 'ميزان السنة من اللقطات');
  // الإقفال مرة ثانية ⇒ 409، والقيد في السنة المقفلة ⇒ 409
  assert.equal(must(await boss.run('periods.close_year', { year }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('journal.post', manual(d, 1)), 409);
  // ليس للقيد اليدوي أن يتنكر بنوع closing
  await fails(su.query("UPDATE app.journal_entries SET kind = 'closing' WHERE company_id = $1 AND kind = 'manual'", [C1]), '23001');
  no500(app);
});

test('K6 (23) عزل دفترَي شركتين: تقارير الأولى لا تحوي سطراً من الثانية، ولا تجميعها اليومي ولا لقطاتها', async () => {
  const { app, su, boss, periods, a, manual, get, tb, worker } = await setup();
  const d = await today(su);
  const from = periods[0].s;
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [C2]);
  const boss2 = await person(app, 'owner', { n: 2, mfa: true });
  const c2a = await acc(su, '5202001', C2);
  const c2b = await acc(su, '3101001', C2);
  const c2safe = rid(await boss2.run('treasuries.create', { kind: 'safe', name: 'خزنة C2', branch: ID.branch(2), account: await acc(su, '1101001', C2) }, { company: C2 }));
  must(await boss.run('journal.post', manual(d, 5)), 200);
  must(await boss2.run('journal.post', { branch: ID.branch(2), date: d, reason: 'قيد الشركة الثانية', lines: [{ account: c2a, debit: '777.000', branch: ID.branch(2) }, { account: c2b, credit: '777.000', branch: ID.branch(2) }] }, { company: C2 }), 200);
  await worker('SELECT app.worker_ledger_daily_totals()');
  must(await boss2.run('journal.post', { branch: ID.branch(2), date: d, reason: 'ذيل الشركة الثانية', lines: [{ account: c2a, debit: '1.000', branch: ID.branch(2) }, { account: c2b, credit: '1.000', branch: ID.branch(2) }] }, { company: C2 }), 200);
  const ids1 = new Set((await su.query('SELECT id FROM app.accounts WHERE company_id = $1', [C1])).rows.map((x) => x.id));
  for (const path of [`/reports/trial-balance?from=${from}&to=${d}`, `/reports/profit-loss?from=${from}&to=${d}`, `/reports/balance-sheet?as_of=${d}`]) {
    const items = await get(boss, path);
    assert.ok(items.length > 0, path);
    assert.ok(items.every((x) => ids1.has(x.id)), `${path}: حساب من شركة أخرى`);
  }
  const t1 = await tb(boss, `?from=${from}&to=${d}`);
  assert.equal(num(t1['5202001'].debit), 5);
  const t2 = Object.fromEntries((must(await boss2.get(`${P(C2)}/reports/trial-balance?from=${from}&to=${d}`), 200).body.items).map((x) => [x.code, x]));
  assert.equal(num(t2['5202001'].debit), 778);
  // خزينة الثانية من سياق الأولى ⇒ لا شيء؛ والمعامل الغريب ⇒ لا شيء
  assert.deepEqual(await get(boss, `/reports/cash?treasury=${c2safe}`), []);
  must(await boss.get(`${P(C2)}/reports/trial-balance`), 403);
  // RLS على الجداول الجديدة: qayd_app بسياق C1 لا يرى صفوف C2 مباشرة ولا يملك القراءة أصلاً
  const appc = await connect(app.name, 'qayd_app');
  await fails(appc.query('SELECT 1 FROM app.account_daily_totals LIMIT 1'), '42501');
  await appc.end();
  // ممنوع العبور عبر الدالة: رقم حساب C2 مؤشراً لصفحة C1 ⇒ لا شيء
  assert.deepEqual(await get(boss, `/reports/trial-balance?after=${c2a}`), []);
  no500(app);
});

test('المركز المالي (DEC-08): عهدة المندوب الموقّعة أصل إن كانت مدينة والتزام إن كانت دائنة', async () => {
  const { app, su, boss, a, manual, get } = await setup();
  const d = await today(su);
  const insert = (n, amount) => su.query(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq, reason)
    SELECT '${C1}', md5('bs${n}')::uuid, 'main', 'manual', '${B1}', extract(year FROM '${d}'::date)::int, 900000 + ${n}, '${d}',
      (SELECT id FROM app.periods WHERE company_id = '${C1}' AND start_date <= '${d}' AND end_date >= '${d}'), '${ID.user(1)}', md5('bsop${n}')::uuid, 1, 'عهدة اختبار';
    INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id)
    VALUES ('${C1}', md5('bs${n}')::uuid, 1, 'main', '${d}', '${a['1104001']}', ${amount}, 'LYD', ${amount}, 1, '${B1}'),
           ('${C1}', md5('bs${n}')::uuid, 2, 'main', '${d}', '${a['3101001']}', ${-amount}, 'LYD', ${-amount}, 1, '${B1}');
    COMMIT;`);
  await insert(1, 40);
  const row = async () => (await get(boss, `/reports/balance-sheet?as_of=${d}`)).find((x) => x.code === '1104001');
  assert.deepEqual([(await row()).section, num((await row()).balance)], ['asset', 40]);
  await insert(2, -100);
  assert.deepEqual([(await row()).section, num((await row()).balance)], ['liability', 60]);
  // حساب أصل غير موقّع برصيد دائن يبقى أصلاً سالباً (لا يُقلب)
  must(await boss.run('journal.post', manual(d, 9, { debit: a['3101001'], credit: a['5202001'] })), 200);
  const e = (await get(boss, `/reports/balance-sheet?as_of=${d}`)).find((x) => x.code === '5202001');
  assert.equal(e.section, 'profit');
  assert.equal(num(e.balance), 9);
  no500(app);
});

test('تقرير الخزينة: حركة الخزينة ورصيدها الأول والآخر = رصيدها المتزامن، والصفحات بمؤشر', async () => {
  const { app, su, boss, periods, safe, get } = await setup();
  const d = await today(su);
  const from = periods[0].s;
  const early = addDays(d, -5) >= from ? addDays(d, -5) : d;
  await sale(su, { date: early, revenue: 100, treasury: safe });
  for (let i = 0; i < 105; i += 1) await sale(su, { date: d, revenue: 1 + i, treasury: safe });
  const bal = num((await su.query('SELECT balance FROM app.treasury_balances WHERE treasury_id = $1', [safe])).rows[0].balance);
  const page1 = must(await boss.get(`${P()}/reports/cash?treasury=${safe}`), 200).body;
  assert.equal(page1.items.length, 100);
  assert.ok(page1.next);
  const page2 = must(await boss.get(`${P()}/reports/cash?treasury=${safe}&after=${page1.next}`), 200).body;
  assert.equal(page2.items.length, 6);
  const all = [...page1.items, ...page2.items];
  assert.equal(new Set(all.map((x) => x.id)).size, 106);
  assert.equal(r3(all.reduce((s, x) => s + num(x.amount), 0)), bal);
  assert.equal(num(all[0].closing), bal);
  assert.equal(num(all[0].opening), 0);
  const window = await get(boss, `/reports/cash?treasury=${safe}&from=${addDays(early, 1)}&to=${d}`);
  if (early < d) assert.equal(num(window[0].opening), 100);
  must(await boss.get(`${P()}/reports/cash?treasury=not-a-uuid`), 422);
  no500(app);
});

test('K9 (29) EXPLAIN لكل شاشة بحجم L: فهارس لا مسح كامل لسطور القيود', { timeout: 600000 }, async () => {
  const { su, periods, a, safe, worker } = await setup();
  const d = await today(su);
  const yr = Number(d.slice(0, 4));
  const per = (await su.query('SELECT id FROM app.periods WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date', [C1, d])).rows[0].id;
  // 100,000 قيد × 5 سطور (حجم L كما في perf-ledger) ثم التجميع اليومي
  await su.query(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id,
      operation_id, entry_seq, event_key, source_type, source_id, rule_source, template_key, template_version)
    SELECT '${C1}', md5('k9' || i)::uuid, 'main', 'event', '${B1}', ${yr}, 500000 + i, ('${yr}-01-01'::date + (i % 330)), '${per}', '${ID.user(1)}',
      md5('k9op' || i)::uuid, 1, 'sale', 'sale', md5('k9s' || i)::uuid, 'template', 'general', 1
    FROM generate_series(1, 100000) i;
    INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id, treasury_id, rule_set_version, rule_line)
    SELECT '${C1}', md5('k9' || i)::uuid, v.ln, 'main', ('${yr}-01-01'::date + (i % 330)), v.acc::uuid, v.amt, 'LYD', v.amt, 1, '${B1}',
      CASE v.ln WHEN 1 THEN '${safe}'::uuid END, 1, v.ln
    FROM generate_series(1, 100000) i CROSS JOIN (VALUES (1, '${a['1101001']}', 95.000), (2, '${a['4101001']}', -100.000), (3, '${a['4101003']}', 5.000),
      (4, '${a['5202001']}', 60.000), (5, '${a['3101001']}', -60.000)) AS v(ln, acc, amt);
    COMMIT;`);
  await worker('SELECT app.worker_ledger_daily_totals()');
  await su.query('VACUUM ANALYZE app.journal_entries, app.journal_lines, app.account_daily_totals, app.period_balances, app.ledger_watermarks, app.periods, app.accounts, app.approval_requests, app.close_checks');
  // الخطط الحقيقية داخل الدوال (auto_explain بالعبارات المتداخلة)
  const plans = [];
  const onNotice = (m) => { if (/Query Text|Plan/.test(m.message)) plans.push(m.message); };
  su.on('notice', onNotice);
  const screens = {
    'trial-balance (month)': ['SELECT * FROM app.report_trial_balance($1, $2, NULL, NULL)', [periods.find((p) => p.s <= d && p.e >= d).s, d]],
    'trial-balance (year)': ['SELECT * FROM app.report_trial_balance($1, $2, NULL, NULL)', [periods[0].s, d]],
    'profit-loss': ['SELECT * FROM app.report_profit_loss($1, $2, NULL, NULL)', [periods[0].s, d]],
    'balance-sheet': ['SELECT * FROM app.report_balance_sheet($1, NULL)', [d]],
    cash: ['SELECT * FROM app.report_treasury($1, NULL, NULL, NULL)', [safe]],
    'approvals/mine': ['SELECT * FROM app.list_my_approvals(NULL)', []],
    checklist: ['SELECT * FROM app.read_close_checklist($1, NULL)', [per]],
  };
  const report = {};
  await su.query("LOAD 'auto_explain'");
  for (const [name, [sql, params]] of Object.entries(screens)) {
    plans.length = 0;
    await ctx(su, async () => {
      await su.query("SET LOCAL auto_explain.log_min_duration = 0; SET LOCAL auto_explain.log_nested_statements = on; SET LOCAL auto_explain.log_analyze = on; SET LOCAL auto_explain.log_timing = off; SET LOCAL client_min_messages = log");
      const t = process.hrtime.bigint();
      await su.query(sql, params);
      report[name] = { ms: Number(process.hrtime.bigint() - t) / 1e6 };
    });
    // كتل الخطط المتعلقة بالشاشة (لا خطط السياق والصلاحية)
    const text = plans.filter((x) => /journal_|account_daily_totals|period_balances|approval_requests|close_checks/.test(x)).join('\n');
    report[name].plan = text;
    for (const t of ['journal_lines', 'journal_entries']) {
      const bad = plans.find((x) => x.includes(`Seq Scan on ${t}`));
      assert.ok(!bad, `${name}: مسح كامل لـ${t}\n${bad}`);
    }
  }
  su.off('notice', onNotice);
  for (const [name, r] of Object.entries(report)) console.log(`K9 ${name} ${r.ms.toFixed(1)}ms\n${r.plan.split('\n').filter((l) => /Scan|Join|Loop|Aggregate|Sort|Limit|Function/.test(l)).slice(0, 40).join('\n')}`);
});
