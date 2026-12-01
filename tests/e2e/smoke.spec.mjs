import { test, expect, openApp } from './fixtures.mjs';

test('صفحة الهبوط تفتح بلا أخطاء', async ({ page, app, problems }) => {
  const res = await page.goto(app.url);
  expect(res.status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(problems.errors).toEqual([]);
});

test('تطبيق التاجر يُقلع ويحمّل متجره من الخادم', async ({ page, app, problems, merchant }) => {
  await openApp(page, app, merchant);
  await expect(page.locator('#viewCommand')).toBeVisible();
  await page.waitForTimeout(2500); // المهام المؤجلة (1.6–1.8 ثانية) يجب ألا ترمي أخطاء
  expect(problems.errors).toEqual([]);
});

test('لا تمرير أفقي في شاشة التطبيق', async ({ page, app, problems, merchant }) => {
  await openApp(page, app, merchant);
  await expect(page.locator('#viewCommand')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(problems.errors).toEqual([]);
});
