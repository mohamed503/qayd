import { test, expect } from './fixtures.mjs';

test('صفحة الهبوط تفتح بلا أخطاء', async ({ page, app, problems }) => {
  const res = await page.goto(app.url);
  expect(res.status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(problems.errors).toEqual([]);
});

test('تطبيق التاجر يفتح بجلسة حقيقية ويحمّل حالة المتجر من الخادم', async ({ page, app, problems, merchant }) => {
  await page.addInitScript((t) => localStorage.setItem('mashroui_v5_bearer_token', t), merchant.token);
  const state = page.waitForResponse((r) => r.url().endsWith('/api/project/state'));
  await page.goto(`${app.url}/app`);
  expect((await state).status()).toBe(200);
  await expect(page.getByText('متجر الاختبار').filter({ visible: true }).first()).toBeVisible();
  expect(problems.errors).toEqual([]);
});

test('لا تمرير أفقي في شاشة التطبيق', async ({ page, app, problems, merchant }) => {
  await page.addInitScript((t) => localStorage.setItem('mashroui_v5_bearer_token', t), merchant.token);
  await page.goto(`${app.url}/app`, { waitUntil: 'load' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(problems.errors).toEqual([]);
});
