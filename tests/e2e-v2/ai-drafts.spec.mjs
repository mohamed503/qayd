// AI-2: اختبار بطاقة معاينة المسودة وتأكيدها وإلغائها على الحاسوب والجوال
// - صفر تجاوز أفقي
// - صفر اختصارات تقنية خام أو رموز مراحل
// - عمل زرّي «تأكيد وحفظ كمسودة» و«إلغاء» دون أي ترحيل تلقائي
import { test, expect, open, settle } from './fixtures.mjs';

test.use({ role: 'owner' });

const BAD_WORDS = /\b(3PL|SKU|COA|FX|GRNI|COD|SoD|MFA|API|LLM|RAG|RBAC|RLS|AI-\d+|R6-\d+)\b/;

test('AI-2-E2E بطاقة معاينة المسودة وتأكيدها وإلغائها بعرض نظيف', async ({ page }) => {
  await open(page, '#/admin/ai');
  await settle(page);

  // محاكاة استجابة الخادم لتحضير مسودة أمر شراء ثم تأكيدها وإلغاء مسودة ثانية
  let callCount = 0;
  await page.route('**/api/v2/companies/*/ai/ask', async (route) => {
    callCount += 1;
    const isFirst = callCount === 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        status: 'draft_prepared',
        answer: isFirst
          ? 'جهّزت لك مسودة أمر الشراء أدناه — راجعها واضغط تأكيد وحفظ.'
          : 'جهّزت لك معاينة إضافة المورد أدناه.',
        draftProposal: {
          id: isFirst ? '01950000-0000-7000-8000-000000000101' : '01950000-0000-7000-8000-000000000102',
          commandType: isFirst ? 'po.save' : 'parties.create',
          status: 'pending',
          preview: isFirst
            ? {
              title: 'معاينة مسودة أمر شراء',
              notice: 'سيُحفظ هذا الطلب كمسودة أمر شراء غير معتمدة لتراجعه وتعتمدْه من شاشة أوامر الشراء.',
              targetHash: '#/purchases/orders',
              targetLabel: 'فتح أوامر الشراء',
              fields: [
                { label: 'الفرع', value: 'الرئيسي' },
                { label: 'التاريخ', value: '2026-12-23' },
                { label: 'عدد السطور', value: '1' },
              ],
              lines: [{ item: 'قهوة عربية', qty: '10', price: '18' }],
            }
            : {
              title: 'معاينة إضافة جهة جديدة',
              notice: 'ستُضاف هذه الجهة بعد تأكيدك دون أي حركة مالية أو مخزنية.',
              targetHash: '#/parties',
              targetLabel: 'فتح الجهات',
              fields: [
                { label: 'الاسم', value: 'شركة الساحل للتوريدات' },
                { label: 'التصنيف', value: 'مورد' },
              ],
              lines: [],
            },
        },
      }),
    });
  });

  await page.route('**/api/v2/companies/*/ai/drafts/*/confirm', async (route) => {
    const reqBody = route.request().postDataJSON();
    expect(reqBody?.operationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        status: 'confirmed',
        message: 'تم الحفظ بنجاح كمسودة غير مرحَّلة. يمكنك مراجعتها من شاشتها.',
      }),
    });
  });

  await page.route('**/api/v2/companies/*/ai/drafts/*/cancel', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        status: 'cancelled',
        message: 'تم إلغاء المقترح ولم يُحفظ شيء.',
      }),
    });
  });

  // 1) طلب مسودة أمر شراء وتأكيدها
  const input = page.locator('input.qd-input');
  await input.fill('حضّر مسودة أمر شراء 10 أكياس قهوة');
  await page.getByRole('button', { name: 'إرسال' }).click();
  await expect(page.getByText('معاينة مسودة أمر شراء')).toBeVisible();

  // فحص عدم التجاوز الأفقي وخلو الشاشة من الاختصارات الخام أثناء عرض البطاقة
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
  const text = await page.evaluate(() => document.body.innerText || '');
  expect(BAD_WORDS.test(text), `اختصار تقني غير مسموح: ${text.match(BAD_WORDS)?.[0]}`).toBe(false);

  await page.getByRole('button', { name: 'تأكيد وحفظ كمسودة' }).first().click();
  await expect(page.getByText(/تم الحفظ بنجاح كمسودة غير مرحَّلة/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'فتح أوامر الشراء' })).toBeVisible();

  // 2) طلب مسودة إضافة مورد وإلغاؤها
  await input.fill('أضف مورد شركة الساحل');
  await page.getByRole('button', { name: 'إرسال' }).click();
  await expect(page.getByText('معاينة إضافة جهة جديدة')).toBeVisible();
  await page.getByRole('button', { name: 'إلغاء' }).last().click();
  await expect(page.getByText('تم إلغاء المقترح ولم يُحفظ شيء.')).toBeVisible();
});
