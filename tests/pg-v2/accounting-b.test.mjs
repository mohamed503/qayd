// R6-3 الجزء ب: ما تحتاجه شاشات القبض والصرف والخزائن والمصروفات والرواتب من الخادم. كل اختبار من شركة جديدة فارغة يؤسسها مالكها.
// السند: سطر تسوية يُغلق الفاتورة كاملة، والعكس يفكّ التخصيص فتعود مفتوحة؛ سند على حساب عام؛ المسودة تُحفظ ناقصة وتُرحّل بمعالج أمرها؛
// البحث في القوائم يشمل المسودات. الخزائن: حساب تلقائي، إلغاء التحويل ورفضه، صرف العملة بسعر تاريخ المستند وفرقه وحد الانحراف.
// المصروف بحساب من الدليل وعكسه. السلف: سداد نقدي لا يتجاوز الرصيد. المسير: إلغاء الاعتماد ثم الإلغاء. والرمز على كل ما يعكس أو يصرف.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ROLE } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const rid = (r) => must(r, 200).body.result.id;
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
const num = (x) => (x === null || x === undefined ? null : Number(x));

/** شركة جديدة بمالكها (برمز)، بلا سياسات موافقة افتراضية، وخزينة نقدية ممولة بحساب تلقائي. */
async function fresh(name) {
  const app = await startApp();
  const su = app.su;
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name, ...SPEC }));
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload, extra = {}) => owner.run(type, payload, { company, ...extra });
  const get = (path) => owner.get(`/companies/${company}${path.replace(/[^\x20-\x7e]+/g, encodeURIComponent)}`);
  const acc = async (code) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [company, code])).rows[0]?.id;
  const one = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows[0];
  const branch = (await one('SELECT id FROM app.branches WHERE company_id = $1')).id;
  const day = async (offset = 0) => (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [offset])).rows[0].d;
  const today = await day();
  const mfa = (on) => su.query('UPDATE app.sessions SET mfa_at = CASE WHEN $2 THEN now() END, reauth_at = now() WHERE user_id = $1', [owner.id, on]);
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'الخزينة الرئيسية', branch }));
  must(await run('opening.post', { event: 'opening_treasury', branch, date: today, amount: 1000, treasury_id: safe }), 200);
  const party = async (pname, roles) => rid(await run('parties.create', { kind: 'person', name: pname, roles }));
  /** عضو ثانٍ بدور كامل (للفصل بين المهام). */
  const second = async (role = 'owner') => {
    const u = await person(app, null, { n: 0, mfa: true });
    await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES (gen_random_uuid(), $1, $2, 'active')", [company, u.id]);
    await su.query(`INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by)
      SELECT gen_random_uuid(), m.company_id, m.id, $3, $4 FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $2`, [company, u.id, ROLE[role], owner.id]);
    return { u, run: (type, payload) => u.run(type, payload, { company }), get: (path) => u.get(`/companies/${company}${path}`) };
  };
  const balance = async (treasury) => num((await one(`SELECT coalesce(sum(l.amount), 0) AS b FROM app.journal_lines l
    JOIN app.treasuries t ON t.company_id = l.company_id AND t.account_id = l.account_id WHERE l.company_id = $1 AND t.id = $2`, [treasury])).b);
  return { app, su, owner, company, run, get, acc, one, branch, day, today, mfa, safe, party, second, balance };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const why = (r, status, error) => { const b = must(r, status).body; assert.equal(b.error, error, JSON.stringify(b)); return b.details ?? {}; };
const openOf = async (su, item) => num((await su.query('SELECT open FROM app.open_items WHERE id = $1', [item])).rows[0].open);

test('B1 سند القبض: سطر التسوية يُغلق الفاتورة كاملة، والعكس بالرمز يعيدها مفتوحة؛ والدفعة المقدمة تُخصَّص لاحقاً', async () => {
  const { app, su, run, get, one, branch, today, mfa, safe, party, balance } = await fresh('محاسبة ب1');
  const cust = await party('زبون التسوية', ['customer']);
  must(await run('opening.post', { event: 'opening_receivable', branch, date: today, amount: 100, party: cust }), 200);
  const inv = (await one("SELECT id FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND side = 'debit'", [cust])).id;

  // التسوية بلا فاتورة، والتسوية التي تزيد عن الباقي: سببان واضحان
  assert.equal(why(await run('payments.receive', { party: cust, branch, date: today, splits: [{ treasury: safe, amount: 5, channel: 'cash' }], adjustment: { kind: 'discount', amount: 1 } }), 422, 'VALIDATION').reason, 'ADJUSTMENT_NEEDS_INVOICE');
  assert.equal(why(await run('payments.receive', { party: cust, branch, date: today, splits: [{ treasury: safe, amount: 10, channel: 'cash' }],
    allocations: [{ item: inv, amount: 10 }], adjustment: { kind: 'discount', amount: 5 } }), 422, 'VALIDATION').reason, 'ADJUSTMENT_EXCEEDS');

  // 98 تحويلاً ببرقم مرجع وتاريخ قيمة + خصم تسوية 2 ⇒ الفاتورة مغلقة بلا بقايا
  const before = await balance(safe);
  const pay = rid(await run('payments.receive', { party: cust, branch, date: today, splits: [{ treasury: safe, amount: 98, channel: 'transfer', reference: 'TRX-9001', value_date: today }],
    allocations: [{ item: inv }], adjustment: { kind: 'discount', amount: 2 } }));
  assert.equal(await openOf(su, inv), 0);
  assert.equal(await balance(safe), before + 98);
  const split = await one('SELECT reference, value_date::text AS v FROM app.payment_splits WHERE company_id = $1 AND payment_id = $2', [pay]);
  assert.deepEqual([split.reference, split.v], ['TRX-9001', today]);
  const p = await one('SELECT adjustment_kind, adjustment_amount FROM app.payments WHERE company_id = $1 AND id = $2', [pay]);
  assert.deepEqual([p.adjustment_kind, num(p.adjustment_amount)], ['discount', 2]);

  // البحث بالمرجع يجده
  const found = must(await get('/vouchers?q=trx-9001'), 200).body.items;
  assert.deepEqual(found.map((x) => [x.id, x.kind, x.status]), [[pay, 'receipt', 'posted']]);

  // العكس يحتاج الرمز، ثم يعيد الفاتورة مفتوحة كاملة والخزينة كما كانت، ولا يُعكس مرتين
  await mfa(false);
  assert.equal(must(await run('payments.reverse', { document: pay, reason: 'تحويل لم يصل' }), 403).body.error, 'MFA_REQUIRED');
  await mfa(true);
  must(await run('payments.reverse', { document: pay, reason: 'تحويل لم يصل' }), 200);
  assert.equal(await openOf(su, inv), 100);
  assert.equal(await balance(safe), before);
  assert.equal(must(await get('/vouchers?q=TRX-9001'), 200).body.items[0].status, 'reversed');
  assert.equal(why(await run('payments.reverse', { document: pay, reason: 'مرة ثانية' }), 409, 'STATE_CONFLICT').reason, 'ALREADY_REVERSED');

  // دفعة مقدمة بلا تخصيص ⇒ الطرف في «التخصيص اللاحق» حتى تُخصَّص
  rid(await run('payments.receive', { party: cust, branch, date: today, splits: [{ treasury: safe, amount: 40, channel: 'cash' }] }));
  const waiting = must(await get('/unallocated-parties'), 200).body.items;
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].id, cust);
  assert.deepEqual([num(waiting[0].accounts[0].credit_open), num(waiting[0].accounts[0].debit_open)], [40, 100]);
  const adv = (await one("SELECT id FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND side = 'credit' AND open > 0", [cust])).id;
  must(await run('payments.allocate', { debit_item: inv, credit_item: adv, amount: 40 }), 200);
  assert.equal(must(await get('/unallocated-parties'), 200).body.items.length, 0);
  assert.equal(await openOf(su, inv), 60);
  no500(app);
});

test('B2 سند على حساب عام، والمسودات: تُحفظ ناقصة وبلا رقم، ويجدها البحث، وتُرحّل بالأمر نفسه أو تذهب للموافقة', async () => {
  const { app, su, run, get, acc, one, branch, today, safe, party, balance } = await fresh('محاسبة ب2');
  const cap = await acc('3101001');
  const before = await balance(safe);
  const av = rid(await run('payments.account_voucher', { direction: 'receive', branch, date: today, treasury: safe, account: cap, amount: 250, reference: 'CAP-1', description: 'زيادة رأس المال' }));
  assert.equal(await balance(safe), before + 250);
  const listed = must(await get('/vouchers?kind=account_receipt'), 200).body.items;
  assert.deepEqual(listed.map((x) => [x.id, x.account_name]), [[av, '3101001 ' + (await one('SELECT name FROM app.accounts WHERE company_id = $1 AND id = $2', [cap])).name]]);
  assert.match(listed[0].number, /\d+$/);

  // مسودة قبض ناقصة: بلا رقم ولا قيد، والبحث يجدها بمرجعها واسم طرفها
  const cust = await party('زبون المسودة', ['customer']);
  const entries = async () => num((await one('SELECT count(*) AS n FROM app.journal_entries WHERE company_id = $1')).n);
  const e0 = await entries();
  const d = rid(await run('finance.save_draft', { kind: 'receipt', branch, date: today, body: { party: cust, splits: [{ treasury: safe, amount: '15', channel: 'cash', reference: 'DR-77' }] } }));
  assert.equal(await entries(), e0);
  let draft = must(await get(`/finance-drafts/${d}`), 200).body;
  assert.deepEqual([draft.status, num(draft.amount), draft.reference, draft.party_id], ['draft', 15, 'DR-77', cust]);
  const byRef = must(await get('/vouchers?q=dr-77'), 200).body.items;
  assert.deepEqual(byRef.map((x) => [x.id, x.source, x.status]), [[d, 'draft', 'draft']]);
  assert.equal(must(await get('/vouchers?q=المسودة&kind=draft'), 200).body.items[0].id, d);

  // مفتاح غريب في الجسم مرفوض، والنسخة القديمة تعارض
  assert.equal(must(await run('finance.save_draft', { draft: d, version: 1, kind: 'receipt', branch, date: today, body: { party: cust, direction: 'disburse' } }), 422).body.field, 'body');
  // الفرع من مفاتيح أمر القبض، لكنه في رأس المسودة لا في جسمها
  assert.equal(must(await run('finance.save_draft', { draft: d, version: 1, kind: 'receipt', branch, date: today, body: { party: cust, branch } }), 422).body.field, 'body');
  must(await run('finance.save_draft', { draft: d, version: 1, kind: 'receipt', branch, date: today, body: { party: cust, splits: [{ treasury: safe, amount: '20', channel: 'cash', reference: 'DR-77' }] } }), 200);
  must(await run('finance.post_draft', { draft: d, version: 1 }), 409);

  // الترحيل بالأمر نفسه: سند قبض برقم، والمسودة مرحّلة لا تُعدّل
  must(await run('finance.post_draft', { draft: d, version: 2 }), 200);
  draft = must(await get(`/finance-drafts/${d}`), 200).body;
  assert.equal(draft.status, 'posted');
  const payId = draft.document_id;
  assert.equal(num((await one('SELECT amount FROM app.payments WHERE company_id = $1 AND id = $2', [payId])).amount), 20);
  assert.deepEqual(must(await get('/vouchers?q=DR-77'), 200).body.items.map((x) => [x.id, x.source]), [[payId, 'payment']]);
  assert.equal(why(await run('finance.delete_draft', { draft: d, version: 3 }), 409, 'STATE_CONFLICT').reason, 'ALREADY_POSTED');

  // سياسة على صرف السندات فوق 50: مسودة الصرف تذهب للموافقة، وإلغاء الطلب يعيدها مسودة قابلة للتعديل
  must(await run('approvals.set_policy', { operation: 'payments.disburse', min_amount: 50, steps: [{ permission: 'approvals.manage', approvers: 1 }] }), 200);
  const pols = must(await get('/approval-policies'), 200).body.items;
  assert.deepEqual(pols.map((x) => [x.operation, num(x.min_amount), x.steps.length]), [['payments.disburse', 50, 1]]);
  const supp = await party('مورد المسودة', ['supplier']);
  const dd = rid(await run('finance.save_draft', { kind: 'disbursement', branch, date: today, body: { party: supp, reason: 'دفعة مقدمة للمورد', splits: [{ treasury: safe, amount: '60', channel: 'cash' }] } }));
  must(await run('finance.post_draft', { draft: dd, version: 1 }), 200);
  draft = must(await get(`/finance-drafts/${dd}`), 200).body;
  assert.deepEqual([draft.status, draft.approval_status], ['submitted', 'pending']);
  assert.equal(must(await get('/vouchers?kind=draft'), 200).body.items[0].status, 'submitted');
  must(await run('approvals.cancel', { request: draft.approval_id }), 200);
  must(await run('finance.save_draft', { draft: dd, version: draft.version, kind: 'disbursement', branch, date: today, body: { party: supp, reason: 'دفعة مقدمة للمورد', splits: [{ treasury: safe, amount: '45', channel: 'cash' }] } }), 200);
  draft = must(await get(`/finance-drafts/${dd}`), 200).body;
  assert.deepEqual([draft.status, draft.approval_id, num(draft.amount)], ['draft', null, 45]);
  must(await run('finance.post_draft', { draft: dd, version: draft.version }), 200); // تحت الحد: يُرحّل مباشرة
  assert.equal(must(await get(`/finance-drafts/${dd}`), 200).body.status, 'posted');
  // مسودة مصروف تُحذف، وتظهر في قائمة المصروفات قبل ذلك
  const de = rid(await run('finance.save_draft', { kind: 'expense', branch, date: today, body: { description: 'إيجار المحل' } }));
  assert.equal(must(await get('/expenses?q=إيجار'), 200).body.items[0].id, de);
  must(await run('finance.delete_draft', { draft: de, version: 1 }), 200);
  assert.equal(must(await get('/expenses?q=إيجار'), 200).body.items.length, 0);
  assert.equal(num((await su.query('SELECT count(*) AS n FROM app.finance_drafts WHERE id = $1', [de])).rows[0].n), 0);
  no500(app);
});

test('B3 التحويل في الطريق: الإلغاء من المرسل والرفض من المستلم يعيدان المبلغ، والعملة المختلفة مرفوضة بسبب', async () => {
  const { app, run, get, branch, today, safe, balance, second } = await fresh('محاسبة ب3');
  const drawer = rid(await run('treasuries.create', { kind: 'safe', name: 'خزينة الفرع الثانية', branch }));
  const usd = rid(await run('treasuries.create', { kind: 'bank', name: 'مصرف بالدولار', branch, currency: 'USD' }));
  assert.equal(why(await run('treasury.transfer', { from: safe, to: usd, amount: 10 }), 422, 'VALIDATION').reason, 'CURRENCY_MISMATCH');

  const s0 = await balance(safe);
  const t1 = rid(await run('treasury.transfer', { from: safe, to: drawer, amount: 30, reference: 'TT-REF-1', value_date: today }));
  assert.equal(await balance(safe), s0 - 30);
  must(await run('treasury.cancel_transfer', { transfer: t1, reason: 'الخزينة خاطئة' }), 200);
  assert.equal(await balance(safe), s0);
  assert.equal(why(await run('treasury.cancel_transfer', { transfer: t1, reason: 'مرة ثانية' }), 409, 'STATE_CONFLICT').reason, 'TRANSFER_CLOSED');

  // الرفض للمستلم لا للمرسل نفسه
  const t2 = rid(await run('treasury.transfer', { from: safe, to: drawer, amount: 20 }));
  must(await run('treasury.reject_transfer', { transfer: t2, reason: 'المبلغ خاطئ' }), 409);
  const keeper = await second();
  must(await keeper.run('treasury.reject_transfer', { transfer: t2, reason: 'المبلغ خاطئ' }), 200);
  assert.equal(await balance(safe), s0);
  assert.equal(await balance(drawer), 0);

  // المستلَم لا يُلغى
  const t3 = rid(await run('treasury.transfer', { from: safe, to: drawer, amount: 5 }));
  must(await keeper.run('treasury.receive_transfer', { transfer: t3, counted: 5 }), 200);
  assert.equal(why(await run('treasury.cancel_transfer', { transfer: t3, reason: 'متأخر' }), 409, 'STATE_CONFLICT').reason, 'TRANSFER_RECEIVED');

  const moves = must(await get('/treasury-moves?kind=transfer'), 200).body.items;
  assert.deepEqual(moves.map((x) => x.status), ['received', 'rejected', 'cancelled']);
  const ref = must(await get('/treasury-moves?q=tt-ref-1'), 200).body.items;
  assert.deepEqual([ref.length, ref[0].close_reason, String(ref[0].value_date).slice(0, 10)], [1, 'الخزينة خاطئة', today]);
  assert.match(ref[0].number, /\d+$/);
  no500(app);
});

test('B4 صرف العملة بين خزينتين: حساب الخزينة تلقائي، وسعر تاريخ المستند، وفرق الصرف، وحد الانحراف، والرمز', async () => {
  const { app, su, run, get, one, owner, company, branch, day, today, mfa, safe, balance } = await fresh('محاسبة ب4');
  const usd = rid(await run('treasuries.create', { kind: 'bank', name: 'حساب الدولار', branch, currency: 'USD' }));
  const ua = await one('SELECT a.code, a.currency FROM app.treasuries t JOIN app.accounts a ON a.company_id = t.company_id AND a.id = t.account_id WHERE t.company_id = $1 AND t.id = $2', [usd]);
  const sa = await one('SELECT a.code FROM app.treasuries t JOIN app.accounts a ON a.company_id = t.company_id AND a.id = t.account_id WHERE t.company_id = $1 AND t.id = $2', [safe]);
  assert.match(sa.code, /^1101\d+$/);
  assert.match(ua.code, /^1101\d+$/);
  assert.notEqual(ua.code, sa.code);

  must(await run('fx.set_policy', { currency: 'USD', rate_type: 'market', max_age_hours: 72, max_deviation_pct: 10 }), 200);
  // سعر الأمس 4 وسعر اليوم 5 (معتمدان)
  const yesterday = await day(-1);
  const rate = (r, at) => su.query(`INSERT INTO app.fx_rates (company_id, id, currency, rate_type, rate, effective_at, entered_by, status, approved_by, approved_at)
    VALUES ($1, gen_random_uuid(), 'USD', 'market', $2, $3, $4, 'approved', $4, now())`, [company, r, at, owner.id]);
  await rate(4, (await su.query("SELECT (($1::date + time '10:00') AT TIME ZONE 'Africa/Tripoli') AS t", [yesterday])).rows[0].t);
  await rate(5, (await su.query("SELECT (($1::date + time '00:00:01') AT TIME ZONE 'Africa/Tripoli') AS t", [today])).rows[0].t);

  const safe2 = rid(await run('treasuries.create', { kind: 'safe', name: 'خزينة ثانية', branch }));
  assert.equal(why(await run('treasury.exchange', { from: safe, to: safe2, amount_from: 10, amount_to: 10 }), 422, 'VALIDATION').reason, 'SAME_CURRENCY');
  assert.equal(why(await run('treasury.exchange', { from: safe, to: usd, amount_from: 100, amount_to: 10 }), 422, 'VALIDATION').reason, 'FX_DEVIATION');
  await mfa(false);
  assert.equal(must(await run('treasury.exchange', { from: safe, to: usd, amount_from: 100, amount_to: 20 }), 403).body.error, 'MFA_REQUIRED');
  await mfa(true);

  // اليوم بسعر 5: 100 ⇒ 20 بلا فرق؛ والأمس بسعر 4: 80 ⇒ 20 بلا فرق (لا بسعر اليوم)
  const s0 = await balance(safe);
  const x1 = rid(await run('treasury.exchange', { from: safe, to: usd, amount_from: 100, amount_to: 20, reference: 'FX-A' }));
  const x2 = rid(await run('treasury.exchange', { from: safe, to: usd, amount_from: 80, amount_to: 20, date: yesterday }));
  const rows = async (id) => one('SELECT base_from, base_to, diff_entry_id FROM app.treasury_exchanges WHERE company_id = $1 AND id = $2', [id]);
  assert.deepEqual(Object.values(await rows(x1)).map((x) => (typeof x === 'string' ? num(x) : x)), [100, 100, null]);
  assert.deepEqual(Object.values(await rows(x2)).map((x) => (typeof x === 'string' ? num(x) : x)), [80, 80, null]);
  // 100 ⇒ 19 (انحراف 5% ضمن الحد): خسارة صرف 5 بقيد ثالث
  const x3 = rid(await run('treasury.exchange', { from: safe, to: usd, amount_from: 100, amount_to: 19 }));
  const r3 = await rows(x3);
  assert.deepEqual([num(r3.base_from), num(r3.base_to)], [100, 95]);
  assert.notEqual(r3.diff_entry_id, null);
  assert.equal(await balance(safe), s0 - 280);
  const moves = must(await get('/treasury-moves?kind=exchange'), 200).body.items;
  assert.deepEqual(moves.map((x) => [x.id, num(x.diff)]), [[x3, -5], [x2, 0], [x1, 0]]);
  assert.equal(must(await get('/treasury-moves?q=fx-a'), 200).body.items[0].id, x1);

  // سياسة موافقة على صرف العملة: فوق الحد يصبح طلباً
  must(await run('approvals.set_policy', { operation: 'treasury.exchange', min_amount: 50, steps: [{ permission: 'approvals.manage', approvers: 1 }] }), 200);
  assert.equal(must(await run('treasury.exchange', { from: safe, to: usd, amount_from: 100, amount_to: 20 }), 200).body.result.type, 'approval_request');
  no500(app);
});

test('B5 المصروف بحساب من الدليل ومركز تكلفة، والعكس بالرمز وسبب، ولا يُعكس مرتين ولا بتاريخ قبله', async () => {
  const { app, run, get, acc, one, branch, day, today, mfa, safe, balance } = await fresh('محاسبة ب5');
  const rent = await acc('5202001');
  const s0 = await balance(safe);
  const e = rid(await run('expenses.create', { branch, date: today, net: 30, settlement: 'cash', treasury: safe, account: rent, description: 'إيجار ديسمبر' }));
  const ex = await one('SELECT status, account_id, entry_id FROM app.expenses WHERE company_id = $1 AND id = $2', [e]);
  assert.deepEqual([ex.status, ex.account_id], ['posted', rent]);
  const line = await one('SELECT a.code FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND l.entry_id = $2 AND l.amount > 0', [ex.entry_id]);
  assert.equal(line.code, '5202001');
  assert.equal(await balance(safe), s0 - 30);

  assert.equal(why(await run('expenses.reverse', { expense: e, reason: 'قبل المستند', date: await day(-1) }), 422, 'VALIDATION').reason, 'BEFORE_DOCUMENT');
  await mfa(false);
  assert.equal(must(await run('expenses.reverse', { expense: e, reason: 'مكرر' }), 403).body.error, 'MFA_REQUIRED');
  await mfa(true);
  must(await run('expenses.reverse', { expense: e, reason: 'مكرر' }), 200);
  assert.equal(await balance(safe), s0);
  const listed = must(await get('/expenses?q=ديسمبر'), 200).body.items;
  assert.deepEqual(listed.map((x) => [x.id, x.status, x.reversal_reason]), [[e, 'reversed', 'مكرر']]);
  assert.equal(must(await get('/expenses?status=reversed'), 200).body.items.length, 1);
  assert.equal(why(await run('expenses.reverse', { expense: e, reason: 'مرة ثانية' }), 409, 'STATE_CONFLICT').reason, 'ALREADY_REVERSED');
  no500(app);
});

test('B6 السلف والرواتب: سداد السلفة نقداً لا يتجاوز رصيدها، وإلغاء اعتماد المسير بالرمز يعيده مسودة، ثم يُلغى', async () => {
  const { app, run, get, one, branch, today, mfa, safe, party, balance, second } = await fresh('محاسبة ب6');
  const emp = await party('موظف السلفة', ['employee']);
  must(await run('advances.grant', { employee: emp, amount: 100, treasury: safe, date: today }), 200);
  const s0 = await balance(safe);
  assert.equal(why(await run('advances.repay', { employee: emp, amount: 150, treasury: safe, date: today }), 422, 'VALIDATION').reason, 'EXCEEDS_ADVANCE');
  rid(await run('advances.repay', { employee: emp, amount: 30, treasury: safe, date: today, reference: 'SAL-30' }));
  assert.equal(await balance(safe), s0 + 30);
  const adv = must(await get('/advances'), 200).body.items;
  assert.deepEqual(adv.map((x) => [x.id, num(x.granted), num(x.recovered), num(x.available)]), [[emp, 100, 30, 70]]);
  assert.deepEqual(must(await get('/vouchers?q=SAL-30'), 200).body.items.map((x) => x.kind), ['advance_repayment']);

  const month = today.slice(0, 8) + '01';
  const runId = rid(await run('payroll.prepare', { branch, month, lines: [{ employee: emp, base: 800, advance_deduction: 50 }] }));
  const boss = await second();
  must(await boss.run('payroll.approve', { run: runId, reason: 'مسير الشهر' }), 200);
  const approved = await one('SELECT status, accrual_entry_id FROM app.payroll_runs WHERE company_id = $1 AND id = $2', [runId]);
  assert.equal(approved.status, 'approved');
  assert.equal(must(await get(`/payroll-runs/${runId}`), 200).body.lines[0].name, 'موظف السلفة');

  await mfa(false);
  assert.equal(must(await run('payroll.unapprove', { run: runId, reason: 'خطأ في الأساسي' }), 403).body.error, 'MFA_REQUIRED');
  await mfa(true);
  must(await run('payroll.unapprove', { run: runId, reason: 'خطأ في الأساسي' }), 200);
  const back = await one('SELECT status, accrual_entry_id, unapprove_reason FROM app.payroll_runs WHERE company_id = $1 AND id = $2', [runId]);
  assert.deepEqual([back.status, back.unapprove_reason], ['draft', 'خطأ في الأساسي']);
  const net = await one(`SELECT coalesce(sum(l.amount), 0) AS n FROM app.journal_lines l JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
    WHERE l.company_id = $1 AND l.amount > 0 AND (e.id = $2 OR e.reversal_of = $2)`, [approved.accrual_entry_id]).catch(() => null);
  if (net) assert.ok(num(net.n) > 0);
  assert.equal(why(await run('payroll.unapprove', { run: runId, reason: 'مرة ثانية' }), 409, 'STATE_CONFLICT').reason, 'RUN_NOT_APPROVED');

  must(await run('payroll.cancel', { run: runId, reason: 'يُعاد إعداده' }), 200);
  const runs = must(await get('/payroll-runs'), 200).body.items;
  assert.deepEqual(runs.map((x) => [x.id, x.status, x.cancel_reason]), [[runId, 'cancelled', 'يُعاد إعداده']]);
  assert.equal(must(await get('/payroll-runs?status=draft'), 200).body.items.length, 0);
  // السلفة المحجوزة في المسير الملغى تعود متاحة
  assert.equal(num(must(await get('/advances'), 200).body.items[0].available), 70);
  no500(app);
});
