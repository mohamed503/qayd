// AI-1: فحص شاشتَي «المساعد» و«إعدادات المساعد» على الحاسوب والجوال
// - صفر تجاوز أفقي
// - صفر اختصارات تقنية خام أو رموز دفعات
// - حفظ إعدادات شركة عبر الواجهة وعدم إرجاع المفتاح أبداً
import { test, expect, open, S, settle } from './fixtures.mjs';

test.use({ role: 'owner' });

const BAD_WORDS = /\b(3PL|SKU|COA|FX|GRNI|COD|SoD|MFA|API|LLM|RAG|RBAC|RLS|AI-\d+)\b/;

async function checkScreen(page, route) {
  await open(page, route);
  await settle(page);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, `تجاوز أفقي في ${route}`).toBeLessThanOrEqual(1);
  const text = await page.evaluate(() => document.body.innerText || '');
  expect(BAD_WORDS.test(text), `اختصار تقني غير مسموح في ${route}: ${text.match(BAD_WORDS)?.[0]}`).toBe(false);
}

test('AI-1-E2E شاشة المساعد وإعدادات المساعد: عرض نظيف وحفظ مفتاح مشفّر لا يُعاد', async ({ page }) => {
  await checkScreen(page, '#/admin/ai');
  await expect(page.getByRole('heading', { name: 'المساعد' })).toBeVisible();

  await checkScreen(page, '#/admin/ai-settings');
  await expect(page.getByRole('heading', { name: 'إعدادات المساعد' })).toBeVisible();

  // حفظ مفتاح وهمي للتأكد من تشفيره وعدم عودته
  const dummyKey = 'AIzaSyPlaywrightTestDummyKey99999';
  await page.locator('input[type="password"]').first().fill(dummyKey);
  await page.getByLabel('تفعيل المساعد لهذه الشركة').check();
  await page.getByRole('button', { name: 'حفظ الإعدادات' }).click();
  await expect(page.getByText('تم حفظ إعدادات المساعد بنجاح ✓')).toBeVisible();

  // بعد إعادة فتح الشاشة لا يظهر المفتاح في الصفحة أبداً
  await open(page, '#/admin/ai-settings');
  await settle(page);
  const bodyAfter = await page.evaluate(() => document.body.innerText || '');
  expect(bodyAfter.includes(dummyKey)).toBe(false);
  expect(await page.locator('input[type="password"]').first().inputValue()).toBe('');
  await expect(page.getByText('الحالة: مربوط ومشفّر ✓')).toBeVisible();

  // التحقق من حالة المساعد في شاشة المحادثة
  await open(page, '#/admin/ai');
  await settle(page);
  await expect(page.getByText(/متصل عبر جيميناي/)).toBeVisible();
});
