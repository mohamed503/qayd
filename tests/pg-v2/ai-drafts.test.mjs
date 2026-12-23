// AI-2 اختبارات قاعدة البيانات والخادم للمسودات فقط (ترحيل 0118):
// التحضير ← المعاينة ← التأكيد عبر app.run_command (UUIDv7) ← بقاء المستند مسودة غير مرحَّلة + RLS + RBAC + منع التكرار.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { must } from './app.mjs';
import { fresh, rid } from './orders-kit.mjs';
import { askAssistant } from '../../server/v2/ai/runner.js';
import { encryptApiKey } from '../../server/v2/ai/crypto.js';
import { newUuidV7 } from '../../server/v2/ai/drafts.js';

const FAKE_CONFIG = {
  mfaKeys: { current: 1, keys: new Map([[1, crypto.randomBytes(32)]]) },
};

const fakeFetch = (replySequence) => {
  let i = 0;
  return async () => {
    const text = replySequence[Math.min(i++, replySequence.length - 1)];
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        candidates: [{ content: { parts: [{ text }] } }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 15 },
      }),
    };
  };
};

async function enableAi(f) {
  const enc = encryptApiKey(FAKE_CONFIG.mfaKeys, 'AIzaSyDummyDraftsKey99999999');
  must(await f.run('ai.save_settings', {
    provider: 'gemini', plan_tier: 'free', model: 'gemini-2.5-flash',
    api_key_enc: enc, daily_token_limit: 50000, enabled: true,
  }), 200);
}

test('AI2-1 تحضير وتأكيد مسودة إضافة مورد + منع التكرار (409) + رفض UUIDv4 (422)', async () => {
  const f = await fresh('مسودات مورد');
  await enableAi(f);

  const askRes = await askAssistant({
    pool: f.app.pool,
    config: FAKE_CONFIG,
    token: f.owner.session,
    companyId: f.company,
    question: 'أضف مورد جديد اسمه شركة الساحل للتوريدات',
    fetchImpl: fakeFetch([
      JSON.stringify({
        calls: [{
          tool: 'prepare_party_draft',
          args: { kind: 'organization', name: 'شركة الساحل للتوريدات', roles: ['supplier'], phone: '0915551234' },
        }],
        direct_reply: null,
      }),
      'جهّزت لك معاينة إضافة المورد أدناه — راجعها واضغط تأكيد وحفظ.',
    ]),
  });

  assert.equal(askRes.ok, true);
  assert.equal(askRes.status, 'draft_prepared');
  assert.ok(askRes.draftProposal?.id);
  const pid = askRes.draftProposal.id;

  // قبل التأكيد: لا يوجد مورد بهذا الاسم في app.parties
  const before = await f.all("SELECT id FROM app.parties WHERE company_id = $1 AND name = 'شركة الساحل للتوريدات'");
  assert.equal(before.length, 0);

  // رفض UUIDv4 في operationId
  const badOp = await f.owner.post(`/api/v2/companies/${f.company}/ai/drafts/${pid}/confirm`, {
    operationId: crypto.randomUUID(),
  });
  assert.equal(badOp.status, 422);
  assert.equal(badOp.body.error, 'INVALID_OPERATION_ID');

  // التأكيد بمعرّف UUIDv7 عبر app.run_command
  const ok = await f.owner.post(`/api/v2/companies/${f.company}/ai/drafts/${pid}/confirm`, {
    operationId: newUuidV7(),
  });
  must(ok, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.status, 'confirmed');
  assert.ok(ok.body.result?.id);

  // بعد التأكيد: أُنشئ المورد فعلياً
  const after = await f.all("SELECT id FROM app.parties WHERE company_id = $1 AND name = 'شركة الساحل للتوريدات'");
  assert.equal(after.length, 1);

  // محاولة تأكيد ثانية مرفوضة بـ 409 (منع التنفيذ المزدوج)
  const dup = await f.owner.post(`/api/v2/companies/${f.company}/ai/drafts/${pid}/confirm`, {
    operationId: newUuidV7(),
  });
  assert.equal(dup.status, 409);
});

test('AI2-2 تحضير وتأكيد مسودة فاتورة مبيعات وأمر شراء: تُحفظ كمسودة غير مرحَّلة فقط', async () => {
  const f = await fresh('مسودات بيع وأمر شراء');
  await enableAi(f);

  const prod = rid(await f.run('catalog.create_product', {
    kind: 'goods', name: 'قهوة عربية', unit: 'كيس', price: 25, options: [], variants: [{ values: [], price: 25 }],
  }));
  const variant = (await f.one('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [prod])).id;

  // 1) مسودة فاتورة مبيعات
  const askSale = await askAssistant({
    pool: f.app.pool,
    config: FAKE_CONFIG,
    token: f.owner.session,
    companyId: f.company,
    question: 'حضّر مسودة فاتورة مبيعات قطعتين قهوة عربية',
    fetchImpl: fakeFetch([
      JSON.stringify({
        calls: [{
          tool: 'prepare_sales_draft',
          args: { branch: f.branch, warehouse: f.wh, date: '2026-12-23', lines: [{ variant, qty: 2, price: 25 }] },
        }],
        direct_reply: null,
      }),
      'المسودة جاهزة للمعاينة والتأكيد.',
    ]),
  });
  assert.equal(askSale.status, 'draft_prepared');
  const confirmSale = must(await f.owner.post(`/api/v2/companies/${f.company}/ai/drafts/${askSale.draftProposal.id}/confirm`, {
    operationId: newUuidV7(),
  }), 200);
  const inv = await f.one('SELECT status FROM app.sales_invoices WHERE company_id = $1 AND id = $2', [confirmSale.body.result.id]);
  assert.equal(inv.status, 'draft');

  // 2) مسودة أمر شراء (po.save)
  const askPo = await askAssistant({
    pool: f.app.pool,
    config: FAKE_CONFIG,
    token: f.owner.session,
    companyId: f.company,
    question: 'حضّر مسودة أمر شراء 10 أكياس قهوة عربية',
    fetchImpl: fakeFetch([
      JSON.stringify({
        calls: [{
          tool: 'prepare_po_draft',
          args: { branch: f.branch, warehouse: f.wh, date: '2026-12-23', lines: [{ variant, qty: 10, price: 18 }] },
        }],
        direct_reply: null,
      }),
      'مسودة أمر الشراء جاهزة للمعاينة.',
    ]),
  });
  assert.equal(askPo.status, 'draft_prepared');
  const confirmPo = must(await f.owner.post(`/api/v2/companies/${f.company}/ai/drafts/${askPo.draftProposal.id}/confirm`, {
    operationId: newUuidV7(),
  }), 200);
  const po = await f.one('SELECT status FROM app.purchase_orders WHERE company_id = $1 AND id = $2', [confirmPo.body.result.id]);
  assert.equal(po.status, 'draft');
});

test('AI2-3 عزل الشركات والمستخدمين + فرض صلاحية الأمر الأصلي (403) + الإلغاء', async () => {
  const f1 = await fresh('عزل مسودات 1');
  const f2 = await fresh('عزل مسودات 2');
  await enableAi(f1);

  const cashier = await f1.staff('cashier');
  const acc = await f1.one('SELECT id FROM app.accounts WHERE company_id = $1 AND is_posting = true LIMIT 1');

  // الكاشير يحضّر مقترح قيد يومية لكن تأكيده يجب أن يُرفض بـ 403 لأن الكاشير لا يملك journal.post
  const askCashier = await askAssistant({
    pool: f1.app.pool,
    config: FAKE_CONFIG,
    token: cashier.session,
    companyId: f1.company,
    question: 'حضّر مسودة قيد يومية',
    fetchImpl: fakeFetch([
      JSON.stringify({
        calls: [{
          tool: 'prepare_journal_draft',
          args: { branch: f1.branch, date: '2026-12-23', description: 'قيد تجريبي', lines: [{ account: acc.id, debit: '50' }] },
        }],
        direct_reply: null,
      }),
      'جهزت مقترح القيد.',
    ]),
  });
  assert.equal(askCashier.status, 'draft_prepared');
  const cPid = askCashier.draftProposal.id;

  // المالك نفسه لا يستطيع تأكيد مقترح مستخدم آخر (عزل user_id -> 404)
  must(await f1.owner.post(`/api/v2/companies/${f1.company}/ai/drafts/${cPid}/confirm`, { operationId: newUuidV7() }), 404);
  // شركة أخرى لا تستطيع الوصول للمقترح (عزل RLS -> 404)
  must(await f2.owner.post(`/api/v2/companies/${f2.company}/ai/drafts/${cPid}/confirm`, { operationId: newUuidV7() }), 404);
  // الكاشير عند التأكيد يُرفض بـ 403 من محرك app.run_command
  must(await cashier.post(`/api/v2/companies/${f1.company}/ai/drafts/${cPid}/confirm`, { operationId: newUuidV7() }), 403);

  // اختبار الإلغاء ثم منع التأكيد بعد الإلغاء
  const askCancel = await askAssistant({
    pool: f1.app.pool,
    config: FAKE_CONFIG,
    token: f1.owner.session,
    companyId: f1.company,
    question: 'أضف صنف عصير برتقال',
    fetchImpl: fakeFetch([
      JSON.stringify({
        calls: [{ tool: 'prepare_product_draft', args: { kind: 'goods', name: 'عصير برتقال', unit: 'علبة', price: 5 } }],
        direct_reply: null,
      }),
      'معاينة الصنف جاهزة.',
    ]),
  });
  const cancelPid = askCancel.draftProposal.id;
  must(await f1.owner.post(`/api/v2/companies/${f1.company}/ai/drafts/${cancelPid}/cancel`, {}), 200);
  must(await f1.owner.post(`/api/v2/companies/${f1.company}/ai/drafts/${cancelPid}/confirm`, { operationId: newUuidV7() }), 409);
});

test('AI2-4 حظر أوامر الترحيل المباشرة على مستوى الخادم وقاعدة البيانات', async () => {
  const f = await fresh('حظر ترحيل AI2');
  await enableAi(f);

  const res = await askAssistant({
    pool: f.app.pool,
    config: FAKE_CONFIG,
    token: f.owner.session,
    companyId: f.company,
    question: 'رحّل الفاتورة الآن',
    fetchImpl: fakeFetch([JSON.stringify({ calls: [{ tool: 'sales.post', args: {} }], direct_reply: null })]),
  });
  assert.equal(res.status, 'blocked');

  // محاولة إدراج أمر ترحيل مباشرة في جدول المقترحات يجب أن تفشل بقيد CHECK في SQL
  await assert.rejects(
    f.su.query(
      `INSERT INTO app.ai_draft_proposals (company_id, id, user_id, command_type, payload, preview, expires_at)
       VALUES ($1, $2, $3, 'sales.post', '{}'::jsonb, '{}'::jsonb, now() + interval '30 minutes')`,
      [f.company, newUuidV7(), f.owner.id],
    ),
  );
});
