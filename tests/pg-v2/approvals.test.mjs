// محرك الموافقات (R5-06 §2 و§6: الاختبارات A1–A9). السياسات الافتراضية (Q15) تُنشأ مع القالب:
// القيد اليدوي والعكس بخطوة approvals.manage، والشطب بـwriteoff.approve. الشركة C1 بمالك البذرة u1، والاختبار يضيف مالكين.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fails, ID, token } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const P = () => `/companies/${C1}`;
const rid = (r) => must(r, 200).body.result.id;
const n3 = (x) => (x === null || x === undefined ? null : Number(x));
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const today = async (su, plus = 0) => (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [plus])).rows[0].d;
const acc = async (su, code) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [C1, code])).rows[0]?.id;
const entries = async (su) => (await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C1])).rows[0].n;
const request = async (su, id) => (await su.query('SELECT * FROM app.approval_requests WHERE company_id = $1 AND id = $2', [C1, id])).rows[0];

async function lines(su, entry) {
  return (await su.query(`SELECT a.code, l.amount, l.rule_line FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = $1 AND l.entry_id = $2 ORDER BY l.line_no`, [C1, entry])).rows.map((r) => [r.code, n3(r.amount)]);
}

/** القرار مباشرة بسياق u1 (مالك البذرة) لرؤية DETAIL الذي يخفيه HTTP؛ app.op كما يضبطه run_command. */
async function directDecide(su, req, extra = {}) {
  const op = v7();
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    await su.query("SELECT set_config('app.op', $1, true)", [op]);
    const r = await su.query('SELECT app_private.do_approvals_decide($1, $2::jsonb, NULL) AS r', [op, JSON.stringify({ request: req, decision: 'approve', ...extra })]);
    await su.query('COMMIT');
    return r.rows[0].r;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

async function setup() {
  const app = await startApp();
  const su = app.su;
  const boss = await person(app, 'owner', { mfa: true });
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');
  const manual = (amount = 10, date) => ({
    branch: B1, date, reason: 'تسوية اختبار', description: 'قيد موافقة',
    lines: [{ account: a5130, debit: amount.toFixed(3), branch: B1 }, { account: a3101, credit: amount.toFixed(3), branch: B1 }],
  });
  const post = async (who, amount = 10, date) => must(await who.run('journal.post', manual(amount, date ?? await today(su))), 200).body.result;
  const bank = async () => rid(await boss.run('treasuries.create', { kind: 'bank', name: `بنك ${Math.random().toString(36).slice(2, 7)}`, branch: B1, account: await acc(su, '1101001') }));
  return { app, su, boss, a5130, a3101, manual, post, bank };
}

test('A1 (Q15) قيد يدوي في شركة بسياستها الافتراضية ⇒ طلب بلا قيد؛ قرار المعتمد ⇒ القيد بالحمولة المحفوظة بالضبط، وكذلك العكس', async () => {
  const { app, su, boss, post } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  // السياسات الافتراضية الأربع بخطوة واحدة
  const pol = (await su.query(`SELECT p.operation, s.permission_key, s.approvers_required FROM app.approval_policies p
    JOIN app.approval_steps s ON s.company_id = p.company_id AND s.policy_id = p.id WHERE p.company_id = $1 AND p.status = 'active' ORDER BY 1`, [C1])).rows;
  assert.deepEqual(pol.map((r) => [r.operation, r.permission_key, r.approvers_required]), [
    ['journal.post', 'approvals.manage', 1], ['journal.reverse', 'approvals.manage', 1], ['periods.reopen', 'periods.reopen', 1], ['receivables.write_off', 'writeoff.approve', 1]]);
  const before = await entries(su);
  const res = await post(boss, 12.5);
  assert.equal(res.type, 'approval_request');
  assert.equal(await entries(su), before, 'لا أثر مالي قبل الموافقة');
  const r0 = await request(su, res.id);
  assert.deepEqual([r0.status, r0.operation, r0.current_step, n3(r0.amount), r0.requested_by], ['pending', 'journal.post', 1, 12.5, boss.id]);
  // «موافقاتي» تُظهره للمعتمد قابلاً للقرار
  const mine = must(await other.get(`${P()}/approvals?status=pending`), 200).body.items.find((x) => x.id === res.id);
  assert.deepEqual([mine.can_decide, mine.overdue, mine.steps], [true, false, 1]);
  // القرار ⇒ القيد بالحمولة المحفوظة
  must(await other.run('approvals.decide', { request: res.id, decision: 'approve' }), 200);
  const r1 = await request(su, res.id);
  assert.equal(r1.status, 'approved');
  assert.equal(r1.result.type, 'journal_entry');
  assert.equal(await entries(su), before + 1);
  assert.deepEqual(await lines(su, r1.result.id), [['5202001', 12.5], ['3101001', -12.5]]);
  const e = (await su.query('SELECT kind, description, reason, branch_id FROM app.journal_entries WHERE company_id = $1 AND id = $2', [C1, r1.result.id])).rows[0];
  assert.deepEqual([e.kind, e.description, e.reason, e.branch_id], ['manual', 'قيد موافقة', 'تسوية اختبار', B1]);
  // العكس: طلب ثم تنفيذ
  const rev = must(await boss.run('journal.reverse', { entry: r1.result.id, reason: 'عكس بموافقة' }), 200).body.result;
  assert.equal(rev.type, 'approval_request');
  assert.equal(await entries(su), before + 1);
  must(await other.run('approvals.decide', { request: rev.id, decision: 'approve' }), 200);
  const rr = await request(su, rev.id);
  assert.deepEqual(await lines(su, rr.result.id), [['5202001', -12.5], ['3101001', 12.5]]);
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.audit_events WHERE company_id = $1 AND entity_id = $2 AND action = 'approval_executed'", [C1, res.id])).rows[0].n, 1);
  no500(app);
});

test('A2 (19) تعديل بعد موافقة أولى ⇒ إبطال وطلب جديد من الخطوة 1؛ وتغيير المستند خارج الأمر ⇒ لا تنفيذ', async () => {
  const { app, su, boss, bank } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  const third = await person(app, 'owner', { mfa: true });
  const t = await bank();
  must(await boss.run('approvals.set_policy', { operation: 'expenses.create', steps: [{ permission: 'approvals.manage', approvers: 1 }, { permission: 'approvals.manage', approvers: 1 }] }), 200);
  const d = await today(su);
  const res = must(await boss.run('expenses.create', { branch: B1, date: d, net: 40, settlement: 'cash', treasury: t, description: 'قرطاسية' }), 200).body.result;
  assert.equal(res.type, 'approval_request');
  const r1 = await request(su, res.id);
  const exp = r1.document_id;
  assert.equal((await su.query('SELECT status FROM app.expenses WHERE id = $1', [exp])).rows[0].status, 'pending_approval');
  must(await other.run('approvals.decide', { request: res.id, decision: 'approve' }), 200);
  assert.equal((await request(su, res.id)).current_step, 2);
  // التعديل ⇒ القديم invalidated والجديد بالبصمة الجديدة من الخطوة 1
  const res2 = must(await boss.run('expenses.update', { expense: exp, net: 45 }), 200).body.result;
  assert.equal(res2.type, 'approval_request');
  const old = await request(su, res.id);
  const neu = await request(su, res2.id);
  assert.equal(old.status, 'invalidated');
  assert.deepEqual([neu.status, neu.current_step, neu.document_id, n3(neu.amount)], ['pending', 1, exp, 45]);
  assert.notEqual(neu.content_hash, old.content_hash);
  assert.equal(must(await third.run('approvals.decide', { request: res.id, decision: 'approve' }), 409).body.error, 'STATE_CONFLICT');
  // غير المنشئ لا يعدّل
  must(await other.run('expenses.update', { expense: exp, net: 46 }), 403);
  // خطوتان من جديد ⇒ الترحيل بالقيمة الجديدة
  must(await other.run('approvals.decide', { request: res2.id, decision: 'approve' }), 200);
  assert.equal((await request(su, res2.id)).status, 'pending');
  must(await third.run('approvals.decide', { request: res2.id, decision: 'approve' }), 200);
  const done = await request(su, res2.id);
  assert.equal(done.status, 'approved');
  const e = (await su.query('SELECT status, net, entry_id FROM app.expenses WHERE id = $1', [exp])).rows[0];
  assert.deepEqual([e.status, n3(e.net)], ['posted', 45]);
  assert.deepEqual(await lines(su, e.entry_id), [['5202001', 45], ['1101001', -45]]);
  must(await boss.run('expenses.update', { expense: exp, net: 50 }), 409);
  // المستند يتغير خارج الأمر بعد الطلب ⇒ البصمة لا تطابق ⇒ القرار الأخير يفشل والطلب يبقى pending
  const res3 = must(await boss.run('expenses.create', { branch: B1, date: d, net: 30, settlement: 'cash', treasury: t, description: 'ضيافة' }), 200).body.result;
  const exp3 = (await request(su, res3.id)).document_id;
  must(await other.run('approvals.decide', { request: res3.id, decision: 'approve' }), 200);
  await su.query('UPDATE app.expenses SET net = 300, total = 300 WHERE id = $1', [exp3]);
  const before = await entries(su);
  assert.equal((await fails(directDecide(su, res3.id), 'QDSTA')).detail, 'CONTENT_CHANGED');
  assert.equal((await request(su, res3.id)).status, 'pending');
  assert.equal(await entries(su), before);
  no500(app);
});

test('A3 (20) موافقتان أخيرتان متزامنتان ⇒ ترحيل واحد، والأخرى 409', async () => {
  const { app, su, boss, post } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  const third = await person(app, 'owner', { mfa: true });
  for (let i = 0; i < 3; i += 1) {
    const res = await post(boss, 7 + i);
    const before = await entries(su);
    const [x, y] = await Promise.all([
      other.run('approvals.decide', { request: res.id, decision: 'approve' }),
      third.run('approvals.decide', { request: res.id, decision: 'approve' }),
    ]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    assert.equal(await entries(su), before + 1, 'قيد واحد');
    assert.equal((await su.query("SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1 AND kind = 'manual' AND id = $2", [C1, (await request(su, res.id)).result.id])).rows[0].n, 1);
  }
  no500(app);
});

test('A4 (21، Q2) المقدم يعتمد: enforced ⇒ رفض؛ self_approval_logged بسبب ⇒ ينجح ويُسجَّل، وبلا سبب ⇒ 422', async () => {
  const { app, su, boss, post } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  await su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [C1]);
  const res = await post(boss);
  assert.equal(must(await boss.run('approvals.decide', { request: res.id, decision: 'approve', reason: 'أعتمد قيدي' }), 409).body.error, 'STATE_CONFLICT');
  // DETAIL في SQL: المقدم (u1) يعتمد طلبه
  const u1req = await (async () => {
    await su.query('BEGIN');
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    const op = v7();
    await su.query("SELECT set_config('app.op', $1, true)", [op]);
    const r = await su.query('SELECT app_private.do_journal_post($1, $2::jsonb, NULL) AS r', [op, JSON.stringify({ branch: B1, date: await today(su), reason: 'قيد u1',
      lines: [{ account: await acc(su, '5202001'), debit: '3.000', branch: B1 }, { account: await acc(su, '3101001'), credit: '3.000', branch: B1 }] })]);
    await su.query('COMMIT');
    return r.rows[0].r.id;
  })();
  assert.equal((await fails(directDecide(su, u1req, { reason: 'أعتمد قيدي' }), 'QDSTA')).detail, 'SELF_APPROVAL');
  assert.equal((await request(su, res.id)).status, 'pending');
  must(await other.run('approvals.decide', { request: res.id, decision: 'approve' }), 200);
  assert.equal((await request(su, res.id)).status, 'approved');
  // self_approval_logged
  await su.query("UPDATE app.companies SET sod_mode = 'self_approval_logged' WHERE id = $1", [C1]);
  const res2 = await post(boss);
  assert.equal(must(await boss.run('approvals.decide', { request: res2.id, decision: 'approve' }), 422).body.field, 'reason');
  assert.equal((await request(su, res2.id)).status, 'pending');
  must(await boss.run('approvals.decide', { request: res2.id, decision: 'approve', reason: 'لا معتمد غيري اليوم' }), 200);
  assert.equal((await request(su, res2.id)).status, 'approved');
  const dec = (await su.query('SELECT self_approved, reason FROM app.approval_decisions WHERE company_id = $1 AND request_id = $2', [C1, res2.id])).rows[0];
  assert.deepEqual([dec.self_approved, dec.reason], [true, 'لا معتمد غيري اليوم']);
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.audit_events WHERE company_id = $1 AND entity_id = $2 AND action = 'approval_self_approved'", [C1, res2.id])).rows[0].n, 1);
  no500(app);
});

test('A5 (R5-PLAN §7) حد بلا معتمد قادر ⇒ رفض عند الحفظ، وenforced لا يعدّ المقدم المحتمل', async () => {
  const { app, su, boss } = await setup();
  // القادرون على approvals.manage: مالك البذرة والمالك boss
  assert.equal((await su.query("SELECT app_private.capable_approvers($1, 'approvals.manage', NULL) AS n", [C1])).rows[0].n, 2);
  const set = (approvers, extra = {}) => boss.run('approvals.set_policy', { operation: 'expenses.create', steps: [{ permission: 'approvals.manage', approvers }], ...extra });
  assert.equal(must(await set(3), 409).body.error, 'STATE_CONFLICT');
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.approval_policies WHERE company_id = $1 AND operation = 'expenses.create'", [C1])).rows[0].n, 0);
  // خطوة بمعتمدَين لصلاحية لا يملكها إلا واحد: approvals.manage بنطاق B2 يملكها عضو واحد بدور مخصص؟ المالكان يملكانها في كل فرع،
  // فالحد يُفحص بالعدّ: ثلاثة مطلوبون ومالكان قادران ⇒ رفض أعلاه، واثنان ⇒ قبول
  must(await set(2), 200);
  // enforced: معتمدان مطلوبان + مقدم محتمل ⇒ ثلاثة؛ مالكان فقط ⇒ رفض، ومالك ثالث ⇒ قبول
  await su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [C1]);
  assert.equal(must(await set(2), 409).body.error, 'STATE_CONFLICT');
  await person(app, 'owner', { mfa: true });
  must(await set(2), 200);
  assert.deepEqual((await su.query("SELECT version, status FROM app.approval_policies WHERE company_id = $1 AND operation = 'expenses.create' ORDER BY version", [C1])).rows
    .map((r) => [r.version, r.status]), [[1, 'retired'], [2, 'active']]);
  // صلاحية غير موجودة أو للقراءة ⇒ 422؛ عملية خارج القائمة ⇒ 422 من المخطط
  assert.equal(must(await boss.run('approvals.set_policy', { operation: 'expenses.create', steps: [{ permission: 'reports.finance', approvers: 1 }] }), 422).body.field, 'steps');
  must(await boss.run('approvals.set_policy', { operation: 'sales.create', steps: [] }), 422);
  // السياسة لا تُعدَّل حتى بالمالك (إلا التقاعد)
  await fails(su.query("UPDATE app.approval_policies SET min_amount = 5 WHERE company_id = $1 AND operation = 'expenses.create' AND status = 'active'", [C1]), '23001');
  no500(app);
});

test('A6 (R2-04 §9) إعادة الفحص عند التنفيذ: الفترة أُقفلت بعد الطلب ⇒ 409 PERIOD_CLOSED، والطلب pending، ولا قيد', async () => {
  const { app, su, boss, post } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  const yest = await today(su, -1);
  const res = await post(boss, 20, yest);
  must(await boss.run('periods.lock_branch', { branch: B1, through: yest }), 200);
  const before = await entries(su);
  assert.equal(must(await other.run('approvals.decide', { request: res.id, decision: 'approve' }), 409).body.error, 'STATE_CONFLICT');
  await su.query('UPDATE app.sessions SET mfa_at = now(), reauth_at = now() WHERE user_id = $1', [ID.user(1)]); // R6-3: تنفيذ journal.post يطلب الرمز، فجلسة u1 موثقة ليصل الفحص إلى الفترة
  assert.equal((await fails(directDecide(su, res.id), 'QDSTA')).detail, 'PERIOD_CLOSED');
  const r = await request(su, res.id);
  assert.deepEqual([r.status, r.executing_op], ['pending', null]);
  assert.equal(await entries(su), before);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.approval_decisions WHERE company_id = $1 AND request_id = $2', [C1, res.id])).rows[0].n, 0);
  // صلاحية المقدم تُفحص عند التنفيذ: مقدم سُحبت صلاحيته ⇒ لا تنفيذ
  const res2 = await post(boss, 5);
  await app.revoke(boss.id, 1);
  assert.equal(must(await other.run('approvals.decide', { request: res2.id, decision: 'approve' }), 403).body.error, 'FORBIDDEN');
  assert.equal((await request(su, res2.id)).status, 'pending');
  no500(app);
});

test('A7 (R2-04 §9) تغيير السياسة بعد الطلب لا يغيّر خطواته', async () => {
  const { app, su, boss, post } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  const third = await person(app, 'owner', { mfa: true });
  const res = await post(boss, 9);
  // السياسة الجديدة تطلب معتمدَين في الخطوة الأولى؛ الطلب القديم بخطوته المحفوظة (معتمد واحد) ⇒ قرار واحد ينفّذه
  must(await boss.run('approvals.set_policy', { operation: 'journal.post', steps: [{ permission: 'approvals.manage', approvers: 2 }] }), 200);
  must(await other.run('approvals.decide', { request: res.id, decision: 'approve' }), 200);
  assert.equal((await request(su, res.id)).status, 'approved');
  must(await boss.run('approvals.set_policy', { operation: 'journal.post', steps: [{ permission: 'approvals.manage', approvers: 1 }, { permission: 'approvals.manage', approvers: 1 }] }), 200);
  // الطلب الجديد بالسياسة الجديدة: خطوتان، ومعتمد الخطوة الأولى لا يقرر الثانية
  const res2 = await post(boss, 9);
  const mine = must(await other.get(`${P()}/approvals?status=pending`), 200).body.items.find((x) => x.id === res2.id);
  assert.equal(mine.steps, 2);
  must(await other.run('approvals.decide', { request: res2.id, decision: 'approve' }), 200);
  assert.equal((await request(su, res2.id)).current_step, 2);
  must(await other.run('approvals.decide', { request: res2.id, decision: 'approve' }), 409);
  must(await third.run('approvals.decide', { request: res2.id, decision: 'approve' }), 200);
  assert.equal((await request(su, res2.id)).status, 'approved');
  no500(app);
});

test('A8 لا اعتماد تلقائي: طلب انتهت مهلته يبقى pending ويظهر في «موافقاتي» متأخراً', async () => {
  const { app, su, boss, post } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  const before = await entries(su);
  const res = await post(boss, 4);
  await su.query('BEGIN');
  await su.query('SET LOCAL session_replication_role = replica');
  await su.query("UPDATE app.approval_requests SET deadline = now() - interval '1 hour' WHERE id = $1", [res.id]);
  await su.query('COMMIT');
  const item = must(await other.get(`${P()}/approvals?status=pending`), 200).body.items.find((x) => x.id === res.id);
  assert.deepEqual([item.status, item.overdue, item.can_decide], ['pending', true, true]);
  assert.equal((await request(su, res.id)).status, 'pending');
  assert.equal(await entries(su), before);
  // المتأخر يُعتمد يدوياً كأي طلب
  must(await other.run('approvals.decide', { request: res.id, decision: 'approve' }), 200);
  assert.equal(await entries(su), before + 1);
  // مسار القراءة لمن لا يملك الصلاحيات ⇒ 403، وحالة مجهولة ⇒ قائمة فارغة
  const cashier = await person(app, 'cashier', { mfa: true });
  must(await cashier.get(`${P()}/approvals`), 403);
  assert.deepEqual(must(await other.get(`${P()}/approvals?status=x`), 200).body.items, []);
  no500(app);
});

test('A9 الرفض يغلق الطلب، والقرار على مغلق ⇒ 409، والإلغاء للمقدم وحده', async () => {
  const { app, su, boss, post } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  const before = await entries(su);
  const res = await post(boss, 6);
  must(await other.run('approvals.decide', { request: res.id, decision: 'reject', reason: 'بلا مستند' }), 200);
  assert.equal((await request(su, res.id)).status, 'rejected');
  assert.equal(must(await other.run('approvals.decide', { request: res.id, decision: 'approve' }), 409).body.error, 'STATE_CONFLICT');
  assert.equal((await fails(directDecide(su, res.id), 'QDSTA')).detail, 'REQUEST_CLOSED');
  must(await boss.run('approvals.cancel', { request: res.id }), 409);
  // الإلغاء: غير المقدم لا يرى الطلب ⇒ 404؛ المقدم يلغي؛ ثم القرار ⇒ 409
  const res2 = await post(boss, 6);
  must(await other.run('approvals.cancel', { request: res2.id }), 404);
  must(await boss.run('approvals.cancel', { request: res2.id }), 200);
  assert.equal((await request(su, res2.id)).status, 'cancelled');
  must(await other.run('approvals.decide', { request: res2.id, decision: 'approve' }), 409);
  assert.equal(await entries(su), before);
  // صلاحية الخطوة لازمة للقرار: المحاسب بلا approvals.manage ⇒ 403
  const accountant = await person(app, 'accountant', { mfa: true });
  const res3 = await post(boss, 6);
  must(await accountant.run('approvals.decide', { request: res3.id, decision: 'approve' }), 403);
  // ضبط app.approval_request من خارج القرار لا يتخطى البوابة
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  const op = v7();
  await su.query("SELECT set_config('app.op', $1, true), set_config('app.approval_request', $2, true)", [op, res3.id]);
  const r3 = await request(su, res3.id);
  const err = await fails(su.query('SELECT app_private.do_journal_post($1, $2::jsonb, NULL)', [op, JSON.stringify(r3.payload)]), 'QDSTA');
  await su.query('ROLLBACK');
  assert.equal(err.detail, 'APPROVAL_MISMATCH');
  assert.equal(await entries(su), before);
  no500(app);
});
