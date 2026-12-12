// R6-1 T7: إضافة حساب من شاشة دليل الحسابات بلا خانة رقم (حسب النموذج الموافَق عليه): الرقم يأتي من الخادم
// ويظهر في الإشعار، والشجرة تنفتح على الحساب الجديد مختاراً. وعلى الجوال تخفى التفاصيل ويظهر زر عائم.
import { test, expect, open } from './fixtures.mjs';

test.use({ role: 'owner' });

test('C1 إضافة تحت «الأصول»: الاسم مطلوب، المدة تُختار، والرقم يظهر بعد الحفظ', async ({ page }) => {
  await open(page, '#/accounting/accounts');
  await page.getByRole('treeitem').first().click();
  const detail = page.locator('.qd-coa-detail');
  await expect(detail.getByRole('heading', { name: 'الأصول' })).toBeVisible();
  await detail.getByRole('button', { name: /إضافة حساب تحت/ }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'حساب جديد' })).toBeVisible();
  await expect(dialog.getByLabel(/رقم/)).toHaveCount(0); // لا خانة رقم
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  await expect(dialog.getByText('اكتب اسم الحساب')).toBeVisible();

  const name = `أصول تجربة ${Date.now()}`;
  await dialog.getByLabel('اسم الحساب').fill(name);
  await dialog.getByText('غير متداول', { exact: true }).click();
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  await expect(dialog).toBeHidden();

  const toast = page.getByRole('status').filter({ hasText: 'أُضيف برقم' });
  await expect(toast).toBeVisible();
  const code = (await toast.textContent()).match(/\d+/)[0];
  const row = page.locator('[role="treeitem"][aria-selected="true"]');
  await expect(row).toContainText(name);
  await expect(row).toContainText(code);
  await expect(row).toBeFocused();
});

test('C2 الجوال: التفاصيل مخفية، والزر العائم يفتح النافذة من الأسفل', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await open(page, '#/accounting/accounts');
  await expect(page.locator('.qd-coa-detail')).toBeHidden();
  const fab = page.locator('.qd-coa-fab');
  await expect(fab).toBeHidden();
  await page.getByRole('treeitem').first().click();
  await expect(fab).toBeVisible();
  await fab.click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'حساب جديد' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
});

test('C3 شجرة الفئات: فئة رئيسية ثم فرعية، والأرقام بثلاثة أرقام لكل مستوى', async ({ page }) => {
  await open(page, '#/inventory/categories');
  await expect(page.getByRole('heading', { name: 'شجرة الفئات' })).toBeVisible();
  const name = `فئة تجربة ${Date.now()}`;
  await page.getByRole('button', { name: '+ فئة رئيسية' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('اسم الفئة').fill(name);
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  const toast = page.getByRole('status').filter({ hasText: 'أُضيفت برقم' });
  await expect(toast).toBeVisible();
  const code = (await toast.textContent()).match(/\d+/)[0];
  expect(code).toMatch(/^\d{3}$/);
  await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toContainText(name);

  await page.locator('.qd-coa-detail').getByRole('button', { name: /إضافة فئة فرعية تحت/ }).click();
  await dialog.getByLabel('اسم الفئة').fill(`${name} فرعية`);
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByRole('status').filter({ hasText: `أُضيفت برقم ${code}001` })).toBeVisible();
});

test('C4 إعدادات الترقيم: عرض فقط، الحسابات 1←11←1101←1101001 والفئات بثلاثة أرقام وفاتورة المبيعات ببادئة الفرع', async ({ page }) => {
  await open(page, '#/admin/numbering');
  await expect(page.getByRole('heading', { name: 'إعدادات الترقيم' })).toBeVisible();
  await expect(page.getByRole('row', { name: /الحسابات/ })).toContainText('1 ← 11 ← 1101 ← 1101001');
  await expect(page.getByRole('row', { name: /فئات الأصناف/ })).toContainText('001 ← 001001 ← 001001001');
  await expect(page.getByRole('row', { name: /فاتورة مبيعات/ })).toContainText(/-SI-\d{4}-000001/);
  await expect(page.getByRole('button', { name: /حفظ|تعديل/ })).toHaveCount(0);
});
