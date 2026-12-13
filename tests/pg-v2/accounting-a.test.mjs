// R6-3 الجزء أ: ما تحتاجه شاشات القيد اليدوي والافتتاح والفترات من الخادم. كل اختبار من شركة جديدة فارغة يؤسسها مالكها.
// القيد: مسودة غير متوازنة تُحفظ بلا رقم، والترحيل يرفضها بسبب واضح، ثم تأخذ الرقم التالي بلا فجوة؛ وأسباب رفض السطور برقم السطر
// كما في المحرك 0041 (وحساب الأرصدة الافتتاحية مقبول)؛ والرمز على الترحيل والعكس وإقفال السنة. الفترات: أسباب الإقفال الثلاثة.
// الافتتاح: سطر خاطئ لا يرحّل شيئاً ويُرجع رقمه، وتاريخ في سنة ماضية يفتح السنوات حتى الجارية.
import assert from 'node:assert/strict';
import test from 'node:test';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const rid = (r) => must(r, 200).body.result.id;
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };

/** شركة جديدة بمالكها (برمز)، بلا سياسات موافقة على القيد، ومعها أدوات القراءة والحسابات بالرمز. */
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
  const today = (await su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const mfa = (on) => su.query('UPDATE app.sessions SET mfa_at = CASE WHEN $2 THEN now() END, reauth_at = now() WHERE user_id = $1', [owner.id, on]);
  const lines = (debit, credit, amount = '10.000', extra = {}) => [{ account: debit, debit: amount, branch, ...extra }, { account: credit, credit: amount, branch }];
  return { app, su, owner, company, run, get, acc, one, branch, today, mfa, lines };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const why = (r, status, error) => { const b = must(r, status).body; assert.equal(b.error, error, JSON.stringify(b)); return b.details ?? {}; };
const seq = (number) => Number(String(number).match(/(\d+)$/)[1]);

test('A1 مسودة القيد: غير المتوازنة تُحفظ بلا رقم، والترحيل يرفضها بسبب، ثم الرقم التالي بلا فجوة؛ والعكس لا يُعكس', async () => {
  const { app, run, get, acc, branch, today, lines } = await fresh('محاسبة أ1');
  const exp = await acc('5202001');
  const cap = await acc('3101001');

  // غير متوازنة: تُحفظ مسودةً بلا رقم ولا قيد
  const d = rid(await run('journal.save_draft', { branch, date: today, reason: 'تسوية اختبار',
    lines: [{ account: exp, debit: '10.000' }, { account: cap, credit: '7.000' }] }));
  let draft = must(await get(`/journal-drafts/${d}`), 200).body;
  assert.equal(draft.status, 'draft');
  assert.equal(draft.number, null);
  assert.equal(draft.entry_id, null);
  const listed = must(await get('/journal-drafts?status=draft'), 200).body.items.find((x) => x.id === d);
  assert.equal(Number(listed.debit), 10);
  assert.equal(Number(listed.credit), 7);

  // الترحيل يرفض بسبب واضح لا «بيانات غير صحيحة» عامة
  assert.equal(why(await run('journal.post_draft', { draft: d, version: 1 }), 422, 'VALIDATION').reason, 'UNBALANCED');
  assert.equal(must(await get(`/journal-drafts/${d}`), 200).body.status, 'draft');

  // قيد مرحّل قبلها ثم المسودة متوازنة: رقمها التالي مباشرة (الرفض لم يستهلك رقماً)
  const first = rid(await run('journal.post', { branch, date: today, reason: 'قيد أول', lines: lines(exp, cap) }));
  must(await run('journal.save_draft', { draft: d, version: 1, branch, date: today, reason: 'تسوية اختبار', lines: lines(exp, cap, '7.000') }), 200);
  const posted = must(await run('journal.post_draft', { draft: d, version: 2 }), 200).body.result;
  draft = must(await get(`/journal-drafts/${d}`), 200).body;
  assert.equal(draft.status, 'posted');
  assert.equal(posted.id, d); // النتيجة هي المسودة، وقيدها في entry_id
  assert.ok(draft.entry_id);
  const book = must(await get('/journal-book?kind=manual'), 200).body.items;
  const n1 = book.find((x) => x.id === first).number;
  assert.equal(seq(draft.number), seq(n1) + 1);
  assert.equal(book.find((x) => x.id === draft.entry_id).number, draft.number);
  // المرحّلة لا تُحفظ ولا تُحذف ولا تُرحّل ثانية
  assert.equal(why(await run('journal.post_draft', { draft: d, version: 3 }), 409, 'STATE_CONFLICT').reason, 'ALREADY_POSTED');
  must(await run('journal.delete_draft', { draft: d, version: 3 }), 409);

  // العكس: الدفتر يعرض «عُكس بـ» ورقم العكس، والعكس لا يُعكس
  const rev = rid(await run('journal.reverse', { entry: first, reason: 'عكس الاختبار' }));
  const book2 = must(await get('/journal-book'), 200).body.items;
  assert.equal(book2.find((x) => x.id === first).reversed_by, rev);
  assert.equal(book2.find((x) => x.id === rev).reverses_id, first);
  assert.equal(book2.find((x) => x.id === rev).kind, 'reversal');
  assert.equal(must(await get('/journal-book?kind=reversed'), 200).body.items.map((x) => x.id).includes(first), true);
  assert.equal(why(await run('journal.reverse', { entry: rev, reason: 'عكس العكس' }), 409, 'STATE_CONFLICT').reason, 'REVERSAL_OF_REVERSAL');
  assert.equal(why(await run('journal.reverse', { entry: first, reason: 'مرة ثانية' }), 409, 'STATE_CONFLICT').reason, 'ALREADY_REVERSED');

  // مسودة تُحذف ثم لا تُقرأ
  const gone = rid(await run('journal.save_draft', { branch, date: today, lines: [] }));
  must(await run('journal.delete_draft', { draft: gone, version: 1 }), 200);
  must(await get(`/journal-drafts/${gone}`), 404);
  no500(app);
});

test('A2 قاعدة السماح بالحساب كالمحرك 0041 برقم السطر، والأرصدة الافتتاحية مقبولة، والبعد الإلزامي بمفتاح مولّد', async () => {
  const { app, run, get, acc, one, branch, today, lines } = await fresh('محاسبة أ2');
  const exp = await acc('5202001');
  const cap = await acc('3101001');
  const post = (ls) => run('journal.post', { branch, date: today, reason: 'فحص الحسابات', lines: ls });

  // تجميعي في السطر 2
  assert.deepEqual(why(await post(lines(exp, await acc('1101'))), 422, 'VALIDATION'), { reason: 'GROUP_ACCOUNT', line: 2 });
  // حساب رقابي (خزائن/ذمم/مخزون) في السطر 1
  const control = (await one('SELECT id FROM app.accounts WHERE company_id = $1 AND control_kind IS NOT NULL AND is_posting ORDER BY code LIMIT 1')).id;
  assert.deepEqual(why(await post(lines(control, cap)), 422, 'VALIDATION'), { reason: 'CONTROL_ACCOUNT', line: 1 });
  // موقوف
  const parent = (await one("SELECT parent_id FROM app.accounts WHERE company_id = $1 AND code = '5202001'")).parent_id;
  const idle = rid(await run('accounts.create', { name: 'مصروف موقوف', parent, posting: true }));
  must(await run('accounts.set_status', { account: idle, status: 'inactive', reason: 'لا يُستعمل' }, { expected: 1 }), 200);
  assert.deepEqual(why(await post(lines(exp, idle)), 422, 'VALIDATION'), { reason: 'ACCOUNT_INACTIVE', line: 2 });
  // حساب غير موجود
  assert.deepEqual(why(await post(lines(exp, '01900000-0000-7000-8000-000000000001')), 422, 'VALIDATION'), { reason: 'ACCOUNT_MISSING', line: 2 });
  // حساب الأرصدة الافتتاحية يُصفّى بقيد يدوي (كما في 0041)
  const oe = (await one("SELECT account_id FROM app.account_determination WHERE company_id = $1 AND role = 'opening_equity' ORDER BY valid_from DESC LIMIT 1")).account_id;
  must(await post(lines(oe, cap)), 200);

  // «+ بُعد» بلا مفتاح: الخادم يولّده
  const dim = must(await run('dimensions.define', { name: 'المشروع' }), 200).body.result.id;
  const key = (await one('SELECT key FROM app.dimension_definitions WHERE company_id = $1 AND id = $2', [dim])).key;
  assert.equal(key, 'dim_1');
  must(await run('dimensions.define', { name: 'القسم' }), 200);
  assert.equal((await one("SELECT count(*)::int AS n FROM app.dimension_definitions WHERE company_id = $1 AND key = 'dim_2'")).n, 1);
  must(await run('accounts.require_dimension', { account: exp, dimension: key }), 200);
  const rules = must(await get('/dimension-rules'), 200).body.items;
  assert.deepEqual(rules.find((r) => r.id === exp).dimensions.map((x) => x.key), ['dim_1']);
  assert.deepEqual(why(await post(lines(cap, exp)), 422, 'VALIDATION'), { reason: 'DIMENSION_REQUIRED', line: 2 });
  no500(app);
});

test('A3 الرمز على ترحيل القيد وعكسه وترحيل المسودة وإقفال السنة', async () => {
  const { app, run, acc, one, branch, today, mfa, lines } = await fresh('محاسبة أ3');
  const exp = await acc('5202001');
  const cap = await acc('3101001');
  const entry = rid(await run('journal.post', { branch, date: today, reason: 'قبل نزع الرمز', lines: lines(exp, cap) }));
  const d = rid(await run('journal.save_draft', { branch, date: today, reason: 'مسودة', lines: lines(exp, cap) }));
  const year = (await one('SELECT id FROM app.fiscal_years WHERE company_id = $1 ORDER BY start_date DESC LIMIT 1')).id;
  await mfa(false);
  for (const [type, p] of [['journal.post', { branch, date: today, reason: 'بلا رمز', lines: lines(exp, cap) }], ['journal.reverse', { entry, reason: 'بلا رمز' }],
    ['journal.post_draft', { draft: d, version: 1 }], ['periods.close_year', { year }]]) {
    assert.equal(must(await run(type, p), 403).body.error, 'MFA_REQUIRED', type);
  }
  // الحفظ مسودةً لا يطلب الرمز
  must(await run('journal.save_draft', { draft: d, version: 1, branch, date: today, reason: 'مسودة', lines: lines(exp, cap) }), 200);
  await mfa(true);
  must(await run('journal.post_draft', { draft: d, version: 2 }), 200);
  no500(app);
});

test('A4 أسباب التاريخ: إقفال مبدئي يمنع الأحداث لا اليدوي، والمقفلة، وقفل الفرع، وبلا فترة', async () => {
  const { app, company, run, get, acc, branch, today, lines } = await fresh('محاسبة أ4');
  const exp = await acc('5202001');
  const cap = await acc('3101001');
  const periods = (await app.su.query(`SELECT p.id, p.start_date::text AS s, p.end_date::text AS e FROM app.periods p WHERE p.company_id = $1 AND p.start_date <= $2::date
    ORDER BY p.start_date`, [company, today])).rows;
  assert.ok(periods.length >= 3, 'الاختبار يحتاج فترتين قبل الجارية');
  const [p1, p2] = periods;
  const post = (date) => run('journal.post', { branch, date, reason: 'فحص التاريخ', lines: lines(exp, cap) });
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'خزنة الافتتاح', branch, account: await acc('1101001') }));
  const opening = (date) => run('opening.post', { event: 'opening_treasury', branch, date, amount: 5, treasury_id: safe });

  must(await run('periods.soft_close', { period: p1.id }), 200);
  must(await post(p1.s), 200); // اليدوي مسموح في الإقفال المبدئي
  assert.equal(why(await opening(p1.s), 409, 'STATE_CONFLICT').reason, 'SOFT_CLOSED');
  must(await run('periods.close', { period: p1.id }), 200);
  assert.equal(why(await post(p1.s), 409, 'STATE_CONFLICT').reason, 'PERIOD_CLOSED');

  must(await run('periods.lock_branch', { branch, through: p2.e }), 200);
  assert.equal(why(await post(p2.s), 409, 'STATE_CONFLICT').reason, 'BRANCH_LOCKED');
  const locks = must(await get('/branch-locks'), 200).body.items;
  assert.deepEqual(locks.map((l) => [l.branch_id, String(new Date(l.locked_through).toISOString()).slice(0, 10)]), [[branch, p2.e]]);

  const far = `${Number(today.slice(0, 4)) + 3}-06-01`;
  assert.equal(why(await post(far), 409, 'STATE_CONFLICT').reason, 'NO_PERIOD');
  no500(app);
});

test('A5 مسودة الافتتاح: سطر خاطئ لا يرحّل شيئاً ويُرجع رقمه، وبلا سعر للعملة سبب واضح، وتاريخ سنة ماضية يفتح السنوات حتى الجارية', async () => {
  const { app, company, run, get, acc, one, branch, today } = await fresh('محاسبة أ5');
  const cashAcc = await acc('1101001');
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'الخزنة', branch, account: cashAcc }));
  const usd = rid(await run('treasuries.create', { kind: 'safe', name: 'خزنة الدولار', branch, account: cashAcc, currency: 'USD' }));
  const y = Number(today.slice(0, 4));
  const date = `${y - 1}-12-31`;
  const years = async () => (await app.su.query('SELECT start_date::text AS s FROM app.fiscal_years WHERE company_id = $1 ORDER BY start_date', [company])).rows.map((r) => r.s);
  const entries = async () => (await one('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1')).n;
  const before = { years: await years(), entries: await entries() };
  assert.deepEqual(before.years, [`${y}-01-01`]);

  // السطر 2 بلا خزينة: لا شيء يُرحّل ولا سنة تُفتح، والخطأ برقم السطر
  const d = rid(await run('opening.save_draft', { branch, date, note: 'افتتاح', lines: [
    { event: 'opening_treasury', amount: 100, treasury_id: safe }, { event: 'opening_treasury', amount: 50 }] }));
  let draft = must(await get(`/opening-drafts/${d}`), 200).body;
  assert.equal(draft.status, 'draft');
  const listed = must(await get('/opening-drafts'), 200).body.items.find((x) => x.id === d);
  assert.equal(Number(listed.debit), 150);
  const bad = must(await run('opening.post_draft', { draft: d, version: 1 }), 422).body;
  assert.equal(bad.details?.line, 2, JSON.stringify(bad));
  assert.deepEqual({ years: await years(), entries: await entries() }, before);

  // دولار بلا سعر: سبب واضح برقم السطر، ولا أثر
  must(await run('opening.save_draft', { draft: d, version: 1, branch, date, lines: [
    { event: 'opening_treasury', amount: 100, treasury_id: safe }, { event: 'opening_treasury', amount: 50, treasury_id: usd, currency: 'USD' }] }), 200);
  const fx = why(await run('opening.post_draft', { draft: d, version: 2 }), 409, 'STATE_CONFLICT');
  assert.ok(['FX_RATE_MISSING', 'FX_POLICY_MISSING', 'FX_RATE_STALE'].includes(fx.reason), JSON.stringify(fx));
  assert.equal(fx.line, 2);
  assert.deepEqual({ years: await years(), entries: await entries() }, before);

  // سليمة: قيد لكل سطر، والسنة الماضية مفتوحة قبل الجارية
  must(await run('opening.save_draft', { draft: d, version: 2, branch, date, lines: [
    { event: 'opening_treasury', amount: 100, treasury_id: safe }, { event: 'opening_treasury', amount: 50, treasury_id: safe }] }), 200);
  must(await run('opening.post_draft', { draft: d, version: 3 }), 200);
  draft = must(await get(`/opening-drafts/${d}`), 200).body;
  assert.equal(draft.status, 'posted');
  assert.equal(draft.entries.length, 2);
  assert.deepEqual(draft.entries.map((e) => Number(e.amount)), [100, 50]);
  assert.deepEqual(await years(), [`${y - 1}-01-01`, `${y}-01-01`]);
  assert.equal(await entries(), before.entries + 2);
  must(await run('opening.delete_draft', { draft: d, version: 4 }), 409);
  // الملف المحاسبي: العملة الأساسية للواجهة (إجماليات الافتتاح تستثني الأجنبي)
  const prof = must(await get('/accounting-profile'), 200).body;
  assert.equal(prof.base_currency, 'LYD');
  assert.equal(prof.fiscal_start_month, 1);
  no500(app);
});

test('A6 إلغاء البُعد الإلزامي: بسبب وتدقيق، ثم يُقبل القيد بلا البُعد؛ والإلغاء الثاني سبب واضح؛ والقاعدة لا تُحذف إلا بالأمر', async () => {
  const { app, su, company, run, get, acc, one, branch, today, lines } = await fresh('محاسبة أ6');
  const exp = await acc('5202001');
  const cap = await acc('3101001');
  const post = (ls) => run('journal.post', { branch, date: today, reason: 'فحص البعد', lines: ls });
  must(await run('dimensions.define', { name: 'المشروع' }), 200);
  must(await run('dimensions.define', { name: 'القسم' }), 200);
  must(await run('accounts.require_dimension', { account: exp, dimension: 'dim_1' }), 200);
  must(await run('accounts.require_dimension', { account: exp, dimension: 'dim_2' }), 200);
  assert.deepEqual(why(await post(lines(cap, exp)), 422, 'VALIDATION'), { reason: 'DIMENSION_REQUIRED', line: 2 });

  // السبب مطلوب
  assert.equal(must(await run('accounts.release_dimension', { account: exp, dimension: 'dim_1' }), 422).body.field, 'reason');
  // القاعدة لا تُحذف ولا تُعدَّل خارج الأمر
  await assert.rejects(su.query('DELETE FROM app.account_dimension_rules WHERE company_id = $1', [company]), /never deleted/);
  await assert.rejects(su.query('UPDATE app.account_dimension_rules SET created_at = now() WHERE account_id = $1', [exp]), /never deleted/);

  must(await run('accounts.release_dimension', { account: exp, dimension: 'dim_1', reason: 'أُضيف بالخطأ' }), 200);
  const ev = await one("SELECT entity_type, entity_id, reason FROM app.audit_events WHERE company_id = $1 AND action = 'account_dimension_released' ORDER BY id LIMIT 1");
  assert.deepEqual(ev, { entity_type: 'account', entity_id: exp, reason: 'أُضيف بالخطأ' });
  // يُلغى البُعد المذكور وحده
  assert.deepEqual(must(await get('/dimension-rules'), 200).body.items.find((r) => r.id === exp).dimensions.map((x) => x.key), ['dim_2']);
  assert.deepEqual(why(await post(lines(cap, exp)), 422, 'VALIDATION'), { reason: 'DIMENSION_REQUIRED', line: 2 });
  must(await run('accounts.release_dimension', { account: exp, dimension: 'dim_2', reason: 'أُضيف بالخطأ أيضاً' }), 200);
  assert.equal(must(await get('/dimension-rules'), 200).body.items.find((r) => r.id === exp), undefined);
  must(await post(lines(cap, exp)), 200);

  // إلغاء ما ليس إلزامياً: سبب واضح لا 404
  assert.deepEqual(why(await run('accounts.release_dimension', { account: exp, dimension: 'dim_1', reason: 'مرة ثانية' }), 422, 'VALIDATION'), { reason: 'DIMENSION_NOT_REQUIRED' });
  // إعادة الإلزام بالأمر القديم نفسه
  must(await run('accounts.require_dimension', { account: exp, dimension: 'dim_1' }), 200);
  assert.deepEqual(why(await post(lines(cap, exp)), 422, 'VALIDATION'), { reason: 'DIMENSION_REQUIRED', line: 2 });
  no500(app);
});
