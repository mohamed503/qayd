import { test, expect, openApp } from './fixtures.mjs';

const openOverlays = () => [...document.querySelectorAll('[role=dialog], .fixed.inset-0')]
  .filter((e) => { const r = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && r.width > 0 && r.height > 0; })
  .map((e) => e.id || e.className.slice(0, 40));

test('الصنف hidden يُخفي فعلاً كل عنصر يحمله وحده', async ({ page, app, problems, merchant }) => {
  await openApp(page, app, merchant);
  await page.waitForTimeout(1200);
  const bad = await page.evaluate(() => [...document.querySelectorAll('.hidden')]
    .filter((e) => !/(?:^|\s)(?:sm|md|lg):(?:flex|block|grid|inline)/.test(e.className) && getComputedStyle(e).display !== 'none')
    .map((e) => e.id || e.className.slice(0, 60)));
  expect(bad).toEqual([]);
  expect(problems.errors).toEqual([]);
});

test('لا تغطي التطبيق نافذة لم يطلبها المستخدم (عدا معالج الإعداد لحساب جديد)', async ({ page, app, problems, merchant }) => {
  await openApp(page, app, merchant);
  await page.waitForTimeout(1200);
  const open = (await page.evaluate(openOverlays)).filter((id) => id !== 'onboardingWizardModal');
  expect(open).toEqual([]);
  expect(problems.errors).toEqual([]);
});

test('الأزرار قابلة للنقر فعلاً: التنقل بنقرة مستخدم حقيقية', async ({ page, app, problems, merchant }) => {
  await openApp(page, app, merchant);
  await page.waitForTimeout(1200);
  const wiz = page.locator('#onboardingWizardModal');
  if (await wiz.isVisible()) await wiz.getByRole('button', { name: 'إغلاق' }).click();
  await expect(wiz).toBeHidden();
  const nav = page.locator('[data-tab="pos"]').filter({ visible: true }).first();
  await nav.click(); // نقرة حقيقية: تفشل إن غطّاه عنصر آخر
  await expect(page.locator('#viewPos')).toBeVisible();
  expect(problems.errors).toEqual([]);
});
