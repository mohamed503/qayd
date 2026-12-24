// AI-3 اختبارات قاعدة البيانات والخادم (ترحيل 0119):
// 1) حفظ وعزل المفتاح الاحتياطي مشفّراً وعدم إعادته للواجهة أبداً + منع غير المالك من اختبار الاحتياطي.
// 2) التحويل التلقائي (fallback) إلى المزوّد الاحتياطي عند 429 وتسجيل routed_via = 'fallback' في سجل التدقيق.
// 3) التوجيه الذكي (smart): القراءة على الأساسي، وقراءة صورة فاتورة على الاحتياطي + تسجيل input_mode = 'image'.
// 4) تحضير وتأكيد إضافة حساب فرعي جديد (accounts.create) عبر app.run_command بالترقيم الآلي.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { must } from './app.mjs';
import { fresh } from './orders-kit.mjs';
import { askAssistant } from '../../server/v2/ai/runner.js';
import { encryptApiKey } from '../../server/v2/ai/crypto.js';
import { newUuidV7 } from '../../server/v2/ai/drafts.js';

const FAKE_CONFIG = {
  mfaKeys: { current: 1, keys: new Map([[1, crypto.randomBytes(32)]]) },
};
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('AI3-1 حفظ المفتاح الاحتياطي مشفّراً وعدم إعادته للواجهة + قفل اختبار الاتصال الاحتياطي للمالك', async () => {
  const f = await fresh('توجيه احتياطي');
  const primaryEnc = encryptApiKey(FAKE_CONFIG.mfaKeys, 'AQ.PrimaryKeyDummy1234567890');
  const fallbackEnc = encryptApiKey(FAKE_CONFIG.mfaKeys, 'sk-FallbackSecret1234567890');

  must(await f.run('ai.save_settings', {
    provider: 'gemini',
    plan_tier: 'free',
    model: 'gemini-2.5-flash',
    api_key_enc: primaryEnc,
    daily_token_limit: 50000,
    enabled: true,
    routing_mode: 'fallback',
    voice_enabled: true,
    fallback_provider: 'openai',
    fallback_plan_tier: 'paid',
    fallback_model: 'gpt-4o-mini',
    fallback_api_key_enc: fallbackEnc,
  }), 200);

  const got = must(await f.owner.get(`/api/v2/companies/${f.company}/ai-settings`), 200);
  const item = got.body?.item || got.body;
  assert.equal(item.routing_mode, 'fallback');
  assert.equal(item.voice_enabled, true);
  assert.equal(item.has_key, true);
  assert.equal(item.has_fallback_key, true);
  assert.equal(item.fallback_provider, 'openai');
  assert.equal('api_key_enc' in item, false);
  assert.equal('fallback_api_key_enc' in item, false);

  // محاولة اختبار الاحتياطي ضد مزوّد مختلف دون إدخال مفتاح جديد -> KEY_TARGET_MISMATCH (422)
  const mismatch = await f.owner.post(`/api/v2/companies/${f.company}/ai/test-connection`, {
    provider: 'anthropic',
    model: 'claude-3-5-haiku-latest',
    target: 'fallback',
  });
  assert.equal(mismatch.status, 422);
  assert.equal(mismatch.body?.error, 'KEY_TARGET_MISMATCH');

  // كاشير (غير مالك) لا يستطيع اختبار الاتصال الاحتياطي -> 403
  const cashier = await f.staff('cashier');
  const denied = await cashier.post(`/api/v2/companies/${f.company}/ai/test-connection`, {
    provider: 'openai',
    model: 'gpt-4o-mini',
    target: 'fallback',
  });
  assert.equal(denied.status, 403);
});

test('AI3-2 التحويل التلقائي للاحتياطي عند 429 وتسجيل routed_via=fallback و input_mode=voice', async () => {
  const f = await fresh('تحويل تلقائي');
  const primaryEnc = encryptApiKey(FAKE_CONFIG.mfaKeys, 'AQ.PrimaryRateLimited12345678');
  const fallbackEnc = encryptApiKey(FAKE_CONFIG.mfaKeys, 'sk-FallbackWorking1234567890');

  must(await f.run('ai.save_settings', {
    provider: 'gemini',
    plan_tier: 'free',
    model: 'gemini-2.5-flash',
    api_key_enc: primaryEnc,
    daily_token_limit: 50000,
    enabled: true,
    routing_mode: 'fallback',
    voice_enabled: true,
    fallback_provider: 'openai',
    fallback_plan_tier: 'paid',
    fallback_model: 'gpt-4o-mini',
    fallback_api_key_enc: fallbackEnc,
  }), 200);

  const calledUrls = [];
  const res = await askAssistant({
    pool: f.app.pool,
    config: FAKE_CONFIG,
    token: f.owner.session,
    companyId: f.company,
    question: 'قداش بعنا اليوم في المحل؟',
    inputMode: 'voice',
    fetchImpl: async (url) => {
      calledUrls.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        return { ok: false, status: 429, text: async () => JSON.stringify({ error: 'rate limited' }) };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ calls: [], direct_reply: 'تمت الإجابة عبر الاحتياطي بنجاح.' }) } }],
          usage: { prompt_tokens: 18, completion_tokens: 12 },
        }),
      };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.metrics.routedVia, 'fallback');
  assert.equal(res.metrics.inputMode, 'voice');
  assert.equal(calledUrls.length, 2);
  assert.ok(calledUrls[0].includes('generativelanguage.googleapis.com'));
  assert.ok(calledUrls[1].includes('api.openai.com'));

  const audit = must(await f.owner.get(`/api/v2/companies/${f.company}/ai-audit-log`), 200);
  assert.equal(audit.body.items[0].routed_via, 'fallback');
  assert.equal(audit.body.items[0].input_mode, 'voice');
});

test('AI3-3 قراءة صورة فاتورة مع التوجيه الذكي (محلي نصي -> احتياطي سحابي) وتحضير مسودة مورد للمعاينة', async () => {
  const f = await fresh('صور فواتير');
  const fallbackEnc = encryptApiKey(FAKE_CONFIG.mfaKeys, 'AQ.VisionFallbackKey12345678');

  must(await f.run('ai.save_settings', {
    provider: 'openai_compat',
    plan_tier: 'free',
    model: 'llama-3.3-70b-versatile',
    base_url: 'http://127.0.0.1:11434/v1',
    daily_token_limit: 50000,
    enabled: true,
    routing_mode: 'smart',
    voice_enabled: true,
    fallback_provider: 'gemini',
    fallback_plan_tier: 'free',
    fallback_model: 'gemini-2.5-flash',
    fallback_api_key_enc: fallbackEnc,
  }), 200);

  let sawInlineImage = false;
  let step = 0;
  const res = await askAssistant({
    pool: f.app.pool,
    config: FAKE_CONFIG,
    token: f.owner.session,
    companyId: f.company,
    question: 'اقرأ بطاقة المورد من الصورة وحضّر مسودة إضافته',
    inputMode: 'image',
    image: { mimeType: 'image/png', data: TINY_PNG_B64 },
    fetchImpl: async (url, init) => {
      assert.ok(url.includes('generativelanguage.googleapis.com'), 'Image must route to vision-capable fallback');
      const body = JSON.parse(init.body);
      if (step === 0) {
        assert.equal(body.contents[0].parts[1].inlineData.mimeType, 'image/png');
        sawInlineImage = true;
      }
      step++;
      const text = step === 1
        ? JSON.stringify({
          calls: [{
            tool: 'prepare_party_draft',
            args: { kind: 'organization', name: 'شركة تاجوراء للتجارة', roles: ['supplier'] },
          }],
          direct_reply: null,
        })
        : 'قرأت الصورة وجهّزت لك معاينة إضافة المورد أدناه لتؤكد حفظه.';
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          candidates: [{ content: { parts: [{ text }] } }],
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 20 },
        }),
      };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(sawInlineImage, true);
  assert.equal(res.status, 'draft_prepared');
  assert.equal(res.metrics.routedVia, 'fallback');
  assert.equal(res.metrics.inputMode, 'image');
  assert.equal(res.draftProposal.commandType, 'parties.create');
});

test('AI3-4 تحضير وتأكيد مسودة إضافة حساب فرعي جديد (accounts.create) بالترقيم الآلي', async () => {
  const f = await fresh('حساب فرعي');
  const enc = encryptApiKey(FAKE_CONFIG.mfaKeys, 'AQ.SubAccountKey123456789012');
  must(await f.run('ai.save_settings', {
    provider: 'gemini',
    plan_tier: 'free',
    model: 'gemini-2.5-flash',
    api_key_enc: enc,
    daily_token_limit: 50000,
    enabled: true,
  }), 200);

  // جلب حساب أب رئيسي (غير تفصيلي) عبر SQL المحمي في أدوات الاختبار
  const parents = await f.all('SELECT id, name FROM app.accounts WHERE company_id = $1 AND is_posting = false AND parent_id IS NOT NULL ORDER BY code LIMIT 1');
  assert.equal(parents.length, 1, 'Expected a parent non-posting account in chart');
  const parent = parents[0];

  let step = 0;
  const askRes = await askAssistant({
    pool: f.app.pool,
    config: FAKE_CONFIG,
    token: f.owner.session,
    companyId: f.company,
    question: 'ضيفلي حساب فرعي جديد اسمه مصروف إعلانات فيسبوك تحت هذا الحساب الأب',
    fetchImpl: async () => {
      step++;
      const text = step === 1
        ? JSON.stringify({
          calls: [{
            tool: 'prepare_account_draft',
            args: {
              name: 'مصروف إعلانات فيسبوك',
              parent: parent.id,
              posting: true,
              _labels: { parent: parent.name },
            },
          }],
          direct_reply: null,
        })
        : 'جهّزت لك معاينة إضافة الحساب الفرعي أدناه لتراجعها وتؤكدها.';
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          candidates: [{ content: { parts: [{ text }] } }],
          usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 15 },
        }),
      };
    },
  });

  assert.equal(askRes.ok, true);
  assert.equal(askRes.status, 'draft_prepared');
  assert.equal(askRes.draftProposal.commandType, 'accounts.create');
  assert.equal(askRes.draftProposal.preview.title, 'معاينة إضافة حساب فرعي جديد');

  // التأكيد عبر نقطة confirm بمعرّف UUIDv7
  const confirm = await f.owner.post(`/api/v2/companies/${f.company}/ai/drafts/${askRes.draftProposal.id}/confirm`, {
    operationId: newUuidV7(),
  });
  must(confirm, 200);
  assert.equal(confirm.body.ok, true);
  assert.equal(confirm.body.status, 'confirmed');
  const newAccId = confirm.body.result?.id;
  assert.ok(newAccId);

  // التحقق من إنشاء الحساب بالترقيم الآلي تحت الحساب الأب نفسه
  const created = await f.all('SELECT name, parent_id, is_posting, code FROM app.accounts WHERE company_id = $1 AND id = $2', [newAccId]);
  assert.equal(created.length, 1);
  assert.equal(created[0].name, 'مصروف إعلانات فيسبوك');
  assert.equal(created[0].parent_id, parent.id);
  assert.equal(created[0].is_posting, true);
  assert.ok(created[0].code && created[0].code.length >= 2);
});

test('AI3-5 رفض الصور المزيفة والمرفقات المشوّهة على مسار /ai/ask برمز HTTP 422', async () => {
  const f = await fresh('رفض الصور المزيفة');

  // 1) صورة مزيفة (بصمة ثنائية غير صالحة لـ PNG) حتى بدون تفعيل مزوّد -> 422 + تسجيل تدقيق
  const fakePng = await f.owner.post(`/api/v2/companies/${f.company}/ai/ask`, {
    question: 'اقرأ هذه الفاتورة',
    input_mode: 'image',
    image: { mimeType: 'image/png', data: Buffer.from('NOT_A_REAL_PNG_FILE').toString('base64') },
  });
  assert.equal(fakePng.status, 422);
  assert.equal(fakePng.body?.ok, false);
  assert.equal(fakePng.body?.status, 'blocked');
  assert.equal(fakePng.body?.error, 'AI_IMAGE_INVALID');
  assert.ok(fakePng.body?.message && fakePng.body?.answer);
  assert.equal('httpStatus' in (fakePng.body || {}), false);

  // 2) صيغة MIME غير مدعومة (image/gif) -> 422
  const badMime = await f.owner.post(`/api/v2/companies/${f.company}/ai/ask`, {
    question: 'اقرأ الصورة',
    input_mode: 'image',
    image: { mimeType: 'image/gif', data: Buffer.from('GIF89a').toString('base64') },
  });
  assert.equal(badMime.status, 422);
  assert.equal(badMime.body?.error, 'AI_IMAGE_MIME_UNSUPPORTED');

  // 3) حقل image بمفتاح خاطئ (dataBase64 بدل data) -> 422 لا 200
  const missingData = await f.owner.post(`/api/v2/companies/${f.company}/ai/ask`, {
    question: 'اقرأ الصورة',
    input_mode: 'image',
    image: { mimeType: 'image/png', dataBase64: TINY_PNG_B64 },
  });
  assert.equal(missingData.status, 422);
  assert.equal(missingData.body?.error, 'AI_IMAGE_INVALID');

  // 4) حقل image بنوع غير كائن (نص أو مصفوفة) -> 422 VALIDATION
  const badShapeStr = await f.owner.post(`/api/v2/companies/${f.company}/ai/ask`, {
    question: 'اقرأ الصورة',
    input_mode: 'image',
    image: 'not-an-object',
  });
  assert.equal(badShapeStr.status, 422);
  assert.equal(badShapeStr.body?.field, 'image');

  const badShapeArr = await f.owner.post(`/api/v2/companies/${f.company}/ai/ask`, {
    question: 'اقرأ الصورة',
    input_mode: 'image',
    image: ['a'],
  });
  assert.equal(badShapeArr.status, 422);
  assert.equal(badShapeArr.body?.field, 'image');

  // التحقق من تسجيل محاولات الرفض في سجل تدقيق المساعد
  const audit = must(await f.owner.get(`/api/v2/companies/${f.company}/ai-audit-log`), 200);
  const codes = (audit.body?.items || []).map((r) => r.error_code);
  assert.ok(codes.includes('AI_IMAGE_INVALID'));
  assert.ok(codes.includes('AI_IMAGE_MIME_UNSUPPORTED'));
});
