// R6-1 T7: إضافة حساب من شاشة دليل الحسابات بلا خانة رقم (حسب النموذج الموافَق عليه): الرقم يأتي من الخادم
// ويظهر في الإشعار، والشجرة تنفتح على الحساب الجديد مختاراً. وعلى الجوال تخفى التفاصيل ويظهر زر عائم.
import { test, expect, open } from './fixtures.mjs';

test.use({ role: 'owner' });

// على الجوال تخفى لوحة التفاصيل، والنقر على الحساب يفتح ورقة من الأسفل فيها زر الإضافة (R6-3، C2)؛ وعلى سطح المكتب من زر اللوحة.
const isMobile = () => test.info().project.name === 'mobile';

test('C1 إضافة تحت «الأصول»: الاسم مطلوب، المدة تُختار، والرقم يظهر بعد الحفظ', async ({ page }) => {
  await open(page, '#/accounting/accounts');
  await page.getByRole('treeitem').first().click();
  if (isMobile()) {
    await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toContainText('الأصول');
    await page.locator('.qd-coa-sheet').getByRole('button', { name: /إضافة حساب تحت/ }).click(); // R6-3: الزر في الورقة بدل الزر العائم
  } else {
    const detail = page.locator('.qd-coa-detail');
    await expect(detail.getByRole('heading', { name: 'الأصول' })).toBeVisible();
    await detail.getByRole('button', { name: /إضافة حساب تحت/ }).click();
  }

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

// R6-3: كان الزر العائم يفتح النافذة؛ صارت التفاصيل وزر الإضافة في ورقة من الأسفل، والزر العائم لا يظهر على الجوال.
test('C2 الجوال: التفاصيل مخفية، والنقر على الحساب يفتح ورقة من الأسفل فيها زر الإضافة', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await open(page, '#/accounting/accounts');
  await expect(page.locator('.qd-coa-detail')).toBeHidden();
  const fab = page.locator('.qd-coa-fab');
  await expect(fab).toBeHidden();
  await page.getByRole('treeitem').first().click();
  const sheet = page.locator('dialog .qd-coa-sheet');
  await expect(sheet).toBeVisible();
  await expect(fab).toBeHidden();
  await sheet.getByRole('button', { name: /إضافة حساب تحت/ }).click();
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

  if (isMobile()) await page.locator('.qd-coa-fab').click();
  else await page.locator('.qd-coa-detail').getByRole('button', { name: /إضافة فئة فرعية تحت/ }).click();
  await dialog.getByLabel('اسم الفئة').fill(`${name} فرعية`);
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByRole('status').filter({ hasText: `أُضيفت برقم ${code}001` })).toBeVisible();
});

test('C4 إعدادات الترقيم: عرض فقط، مثال الحسابات 1101002 والفئات بثلاثة أرقام وفاتورة المبيعات ببادئة الفرع', async ({ page }) => {
  await open(page, '#/admin/numbering');
  await expect(page.getByRole('heading', { name: 'إعدادات الترقيم' })).toBeVisible();
  await expect(page.getByRole('row', { name: /الحسابات/ })).toContainText('1101002');
  await expect(page.getByRole('row', { name: /فئات الأصناف/ })).toContainText('001001002');
  await expect(page.getByRole('row', { name: /فاتورة مبيعات/ })).toContainText(/-SI-\d{4}-000001/);
  await expect(page.getByRole('button', { name: /حفظ|تعديل/ })).toHaveCount(0);
});

test('C5 الفروع: فرع جديد ثم مخزن بيع ثم نقطة بيع منه، والأرقام تظهر بعد الحفظ', async ({ page }) => {
  await open(page, '#/admin/branches');
  await expect(page.getByRole('heading', { name: 'الفروع', exact: true })).toBeVisible();
  const name = `فرع تجربة ${Date.now()}`;
  await page.getByRole('button', { name: '+ فرع' }).first().click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('اسم الفرع').fill(name);
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByRole('status').filter({ hasText: /أُضيف الفرع برقم \d{2}/ })).toBeVisible();
  const detail = page.locator('.qd-br-detail');
  await expect(detail).toContainText(name);
  await expect(detail.getByRole('button', { name: '+ نقطة بيع' })).toBeDisabled();

  await detail.getByRole('button', { name: '+ مخزن' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('اسم المخزن').fill('محل التجربة');
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByRole('status').filter({ hasText: /أُضيف المخزن برقم \d{3}/ })).toBeVisible();

  await detail.getByRole('button', { name: '+ نقطة بيع' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('اسم نقطة البيع').fill('كاشير التجربة');
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByRole('status').filter({ hasText: /أُضيفت نقطة البيع برقم \d{3}/ })).toBeVisible();
  await expect(detail).toContainText('من محل التجربة');
});
