// R6-0 T9 (5) security: CSP يمنع سكربتاً مضمّناً، واسم صنف هو حمولة XSS يظهر نصاً لا عنصراً
// (والتجهيز المشترك يُفشل الاختبار لو ظهرت نافذة alert).
import { test, expect, S, open } from './fixtures.mjs';

test.use({ role: 'owner' });

test.describe('CSP', () => {
  test.use({ cspAllowed: true });
  test('S1 CSP: سكربت مضمّن يُحقن في الصفحة لا ينفَّذ ويُبلَّغ عنه', async ({ page }) => {
    await open(page);
    const result = await page.evaluate(() => new Promise((resolve) => {
      document.addEventListener('securitypolicyviolation', (e) => resolve({ ran: Boolean(window.__inlineRan), directive: e.effectiveDirective }), { once: true });
      const s = document.createElement('script');
      s.textContent = 'window.__inlineRan = true;';
      document.body.append(s);
    }));
    expect(result).toEqual({ ran: false, directive: 'script-src-elem' });
  });
});

test('S2 اسم صنف = حمولة XSS يظهر نصاً حرفياً ولا يصنع عنصراً', async ({ page }) => {
  await open(page, '#/inventory/products');
  // الصنف من آخر الأصناف: البحث بالاسم يصفّي الصفوف المحمّلة فقط (لا بحث نصي في الخادم بعد)، فتُحمَّل الصفحة الثانية أولاً.
  await page.getByRole('button', { name: 'تحميل المزيد' }).click();
  await expect.poll(() => page.locator('tbody tr').count()).toBeGreaterThan(100);
  await expect(page.getByRole('button', { name: /تحميل المزيد|جارٍ التحميل/ })).toHaveCount(0);
  await page.getByPlaceholder('ابحث بالاسم أو امسح الباركود...').fill('onerror');
  const row = page.locator('tbody tr:visible', { hasText: S().xssName });
  await expect(row).toHaveCount(1);
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
});
