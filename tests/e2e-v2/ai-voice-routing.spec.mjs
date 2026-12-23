// AI-3: اختبار الإدخال الصوتي وإرفاق صورة الفاتورة وإعدادات التوجيه والمزوّد الاحتياطي على الحاسوب والجوال
// - صفر تجاوز أفقي
// - صفر اختصارات تقنية خام أو رموز مراحل
import { test, expect, open, settle } from './fixtures.mjs';

test.use({ role: 'owner' });

const BAD_WORDS = /\b(3PL|SKU|COA|FX|GRNI|COD|SoD|MFA|API|LLM|RAG|RBAC|RLS|AI-\d+|R6-\d+)\b/;
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('AI-3-E2E أزرار الصوت وصورة الفاتورة + إعدادات التوجيه الاحتياطي بعرض نظيف', async ({ page }) => {
  await open(page, '#/admin/ai');
  await settle(page);

  // التأكد من وجود زر التسجيل الصوتي وزر إرفاق صورة فاتورة
  const voiceBtn = page.locator('.qd-ai-voice-btn');
  const attachBtn = page.locator('.qd-ai-attach-btn');
  await expect(voiceBtn).toBeVisible();
  await expect(attachBtn).toBeVisible();

  // إرفاق صورة فاتورة والتحقق من ظهور شريط المعاينة قبل الإرسال
  await page.locator('input[type="file"]').setInputFiles({
    name: 'invoice-sample.png',
    mimeType: 'image/png',
    buffer: TINY_PNG,
  });
  await expect(page.locator('.qd-ai-image-pill')).toContainText('invoice-sample.png');

  // محاكاة استجابة قراءة الصورة مع بطاقة معاينة مسودة
  let sentBody = null;
  await page.route('**/api/v2/companies/*/ai/ask', async (route) => {
    sentBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        status: 'draft_prepared',
        answer: 'قرأت صورة الفاتورة وجهّزت لك المسودة أدناه للمراجعة.',
        metrics: { guardrailMs: 1, toolMs: 5, llmMs: 12, tokensIn: 30, tokensOut: 15, inputMode: 'image', routedVia: 'fallback' },
        draftProposal: {
          id: '01950000-0000-7000-8000-000000000301',
          commandType: 'accounts.create',
          status: 'pending',
          preview: {
            title: 'معاينة إضافة حساب فرعي جديد',
            notice: 'سيُضاف الحساب الفرعي تحت الحساب الأب المحدد بالترقيم الآلي للنظام بعد تأكيدك.',
            targetHash: '#/accounting/accounts',
            targetLabel: 'فتح دليل الحسابات',
            fields: [
              { label: 'اسم الحساب الجديد', value: 'مصروف إعلانات فيسبوك' },
              { label: 'الحساب الأب', value: 'المصاريف التشغيلية' },
            ],
            lines: [],
          },
        },
      }),
    });
  });

  await page.locator('button[type="submit"]').click();
  await expect(page.locator('.qd-ai-draft-card')).toContainText('معاينة إضافة حساب فرعي جديد');
  await expect(page.locator('.qd-ai-messages')).toContainText('عبر المزوّد الاحتياطي');
  expect(sentBody?.input_mode).toBe('image');
  expect(sentBody?.image?.mimeType).toBe('image/png');

  // فحص شاشة المساعد من حيث عدم وجود اختصارات خام أو تجاوز أفقي
  const askBody = await page.locator('body').innerText();
  expect(BAD_WORDS.test(askBody), `Forbidden acronym on ai page: ${askBody.match(BAD_WORDS)?.[0]}`).toBe(false);
  const askOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(askOverflow).toBeLessThanOrEqual(2);

  // الانتقال لشاشة إعدادات المساعد والتحقق من ظهور خيار التوجيه ولوحة المزوّد الاحتياطي
  await open(page, '#/admin/ai-settings');
  await settle(page);

  const routingSelect = page.getByLabel('طريقة توجيه الطلبات');
  await routingSelect.selectOption('smart');
  await expect(page.locator('.qd-ai-fallback-panel')).toBeVisible();
  await expect(page.locator('.qd-ai-fallback-panel')).toContainText('إعدادات المزوّد الاحتياطي');

  const settingsBody = await page.locator('body').innerText();
  expect(BAD_WORDS.test(settingsBody), `Forbidden acronym on ai-settings: ${settingsBody.match(BAD_WORDS)?.[0]}`).toBe(false);
  const settingsOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(settingsOverflow).toBeLessThanOrEqual(2);
});
