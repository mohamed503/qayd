// اختبارات انحدار الترحيل 0124:
// فحص قفل الفترة والفرع قبل إنشاء طلب اعتماد (approval_request) في journal.post و journal.reverse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ID } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const today = async (su, plus = 0) => (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [plus])).rows[0].d;
const accId = async (su, code) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [C1, code])).rows[0].id;

test('0124-P2 قفل الفرع يرفض journal.post و journal.reverse فوراً بـ 409 قبل إنشاء approval_request', async () => {
  const app = await startApp();
  const su = app.su;
  const boss = await person(app, 'owner', { mfa: true });
  const other = await person(app, 'owner', { mfa: true });
  const a5202 = await accId(su, '5202001');
  const a3101 = await accId(su, '3101001');

  const yest = await today(su, -1);
  const nowDay = await today(su, 0);

  // 1) ترحيل قيد يدوي مفتوح عبر مسار الاعتماد الافتراضي لاستخدامه في اختبار العكس
  const req1 = must(await boss.run('journal.post', {
    branch: B1,
    date: nowDay,
    description: 'قيد للاختبار',
    reason: 'تهيئة اختبار 0124',
    lines: [
      { account: a5202, debit: '10.000', branch: B1 },
      { account: a3101, credit: '10.000', branch: B1 },
    ],
  }), 200).body.result;
  assert.equal(req1.type, 'approval_request');
  must(await other.run('approvals.decide', { request: req1.id, decision: 'approve' }), 200);
  const entryId = (await su.query("SELECT result ->> 'id' AS id FROM app.approval_requests WHERE company_id = $1 AND id = $2", [C1, req1.id])).rows[0].id;
  assert.ok(entryId);

  // 2) قفل الفرع حتى تاريخ الأمس
  must(await boss.run('periods.lock_branch', { branch: B1, through: yest }), 200);

  // 3) محاولة journal.post بتاريخ مقفل -> 409 STATE_CONFLICT ولا يُنشأ أي approval_request
  const blockedPost = must(await boss.run('journal.post', {
    branch: B1,
    date: yest,
    description: 'محاولة في تاريخ مقفل',
    reason: 'اختبار قفل الفرع قبل الاعتماد',
    lines: [
      { account: a5202, debit: '25.000', branch: B1 },
      { account: a3101, credit: '25.000', branch: B1 },
    ],
  }), 409);
  assert.equal(blockedPost.body.error, 'STATE_CONFLICT');

  // 4) محاولة journal.reverse بتاريخ مقفل -> 409 STATE_CONFLICT ولا يُنشأ أي approval_request
  const blockedRev = must(await boss.run('journal.reverse', {
    entry: entryId,
    date: yest,
    reason: 'اختبار عكس في تاريخ مقفل قبل الاعتماد',
  }), 409);
  assert.equal(blockedRev.body.error, 'STATE_CONFLICT');

  const pendingAfterBlocked = (await su.query(
    "SELECT count(*)::int AS n FROM app.approval_requests WHERE company_id = $1 AND status = 'pending'",
    [C1],
  )).rows[0].n;
  assert.equal(pendingAfterBlocked, 0, 'لا يجب إنشاء أي طلب اعتماد لتاريخ مقفل');

  // 5) محاولة journal.post بتاريخ مفتوح (اليوم) -> تنجح وتنشئ approval_request طبيعياً
  const allowedPost = must(await boss.run('journal.post', {
    branch: B1,
    date: nowDay,
    description: 'قيد في تاريخ مفتوح',
    reason: 'اختبار مسار الاعتماد السليم',
    lines: [
      { account: a5202, debit: '15.000', branch: B1 },
      { account: a3101, credit: '15.000', branch: B1 },
    ],
  }), 200).body.result;
  assert.equal(allowedPost.type, 'approval_request');

  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});
