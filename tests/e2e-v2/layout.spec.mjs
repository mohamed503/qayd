// R6-0 T9 (6) layout: لقطات المراجعة إلى SUPERVISION/screens/R6-0 (desktop-*.png وmobile-*.png) بكثافة 2.
// اللقطة تُؤخذ بعد استقرار الحركة؛ والاختبار يتحقق أن لا شيء يخرج أفقياً عن عرض الشاشة.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, open, settle } from './fixtures.mjs';
import { SCREENS_DIR } from './paths.mjs';

test.use({ deviceScaleFactor: 2 });

async function shot(page, testInfo, name) {
  await settle(page);
  await page.waitForTimeout(400);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${name}: عرض زائد أفقياً`).toBeLessThanOrEqual(1);
  fs.mkdirSync(SCREENS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS_DIR, `${testInfo.project.name}-${name}.png`) });
}

test('L1 شاشة الدخول', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible();
  await shot(page, testInfo, '01-login');
});

test.describe('مستخدم بلا شركة', () => {
  test.use({ role: 'founder' });
  test('L2 أنشئ شركتك', async ({ page }, testInfo) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'أنشئ شركتك' })).toBeVisible();
    await shot(page, testInfo, '02-onboarding');
  });
});

const OWNER_PAGES = [
  ['03-home', '#/home', 'أهلاً سالم'],
  ['04-pos-placeholder', '#/pos', null],
  ['05-sales-placeholder', '#/sales/invoices', null],
  ['06-purchases-placeholder', '#/purchases/orders', null], // R6-4A: الموردون صارت صفحة؛ الصفحة المؤجلة الآن أوامر الشراء
  ['07-products', '#/inventory/products', 'الأصناف'],
  ['08-warehouses', '#/inventory/warehouses', 'المخازن'],
  ['09-accounts', '#/accounting/accounts', 'دليل الحسابات'],
  ['10-branches', '#/admin/branches', 'الفروع'],
  ['11-print-test', '#/admin/print-test', null],
  ['12-account', '#/account', null],
];

test.describe('المالك', () => {
  test.use({ role: 'owner' });
  for (const [name, hash, heading] of OWNER_PAGES) {
    test(`L ${name}`, async ({ page }, testInfo) => {
      await open(page, hash);
      if (heading) await expect(page.getByRole('heading', { name: heading })).toBeVisible();
      if (name === '07-products') await expect(page.locator('tbody tr')).toHaveCount(100);
      await shot(page, testInfo, name);
    });
  }
  test('L 13-dark', async ({ page }, testInfo) => {
    await page.addInitScript(() => localStorage.setItem('qayd.theme', 'dark'));
    await open(page, '#/accounting/accounts');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.getByRole('treeitem').first()).toBeVisible();
    await shot(page, testInfo, '13-dark-accounts');
  });
});

test.describe('الكاشير', () => {
  test.use({ role: 'cashier' });
  test('L 14-cashier', async ({ page }, testInfo) => {
    await open(page);
    await shot(page, testInfo, '14-cashier-home');
    await open(page, '#/accounting/accounts');
    await expect(page.getByRole('heading', { name: 'ليست لديك صلاحية' })).toBeVisible();
    await shot(page, testInfo, '15-cashier-forbidden');
  });
});
