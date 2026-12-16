// R6-2 الجزء أ: تبويب المخزون حسب النموذج المعتمد R6-2A-inventory.html.
// صنف بوحدة أكبر يأخذ باركوداً داخلياً؛ فاتورة أول المدة تُحفظ مسودة بلا رقم ثم تُرحَّل برقم؛ والرصيد والحركة يظهران.
// لم يُشغَّل في بيئة السحابة (لا متصفح فيها)؛ يُشغَّل محلياً بـ npx playwright test tests/e2e-v2/inventory.spec.mjs.
import { test, expect, open } from './fixtures.mjs';

test.use({ role: 'owner' });

const name = `شاحن اختبار ${Date.now()}`;

test('I1 صنف جديد بكرتونة: رقم وباركود داخلي يبدأ بـ 200 لكل وحدة', async ({ page }) => {
  await open(page, '#/inventory/products');
  await page.getByRole('button', { name: '+ صنف جديد' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('اسم الصنف *').fill(name);
  await dialog.getByLabel('سعر البيع').fill('5');
  await dialog.getByRole('button', { name: /وحدة أكبر/ }).click();
  await dialog.getByLabel('اسم الوحدة').fill('كرتونة');
  await dialog.getByLabel('فيها من الوحدة الأساسية').fill('12');
  await dialog.getByRole('button', { name: 'حفظ الصنف' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await page.getByRole('tab', { name: 'الوحدات والتعبئة' }).click(); // R6-4 الكتالوج: الوحدات في تبويبها من بطاقة الصنف
  const units = page.locator('section', { has: page.getByRole('heading', { name: 'الوحدات والباركود' }) });
  await expect(units.locator('tbody tr')).toHaveCount(2);
  await expect(units.locator('tbody tr').nth(1)).toContainText('كرتونة');
  await expect(units.getByText(/^200\d{10}$/)).toHaveCount(2);
  await expect(units.getByText('داخلي')).toHaveCount(2);
});

test('I2 الأصناف: البحث في الخادم بالاسم وتصفية التتبع', async ({ page }) => {
  await open(page, '#/inventory/products');
  await page.getByPlaceholder('ابحث بالاسم أو امسح الباركود...').fill(name);
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: 'سيريال' }).click();
  await expect(page.locator('tbody tr', { hasText: name })).toHaveCount(0);
});

test('I3 فاتورة أول المدة: مسودة بلا رقم، ثم ترحيل برقم، ثم الرصيد والحركة', async ({ page }) => {
  await open(page, '#/inventory/opening');
  await page.getByRole('button', { name: '+ فاتورة أول المدة' }).click();
  await expect(page.getByLabel('رقم الفاتورة')).toHaveValue('يُعطى عند الترحيل');
  await page.getByLabel('إضافة صنف').fill(name);
  await page.getByRole('option', { name: new RegExp(name) }).click();
  await page.getByLabel('الوحدة', { exact: true }).selectOption({ label: 'كرتونة' });
  await page.getByLabel('الكمية').fill('2');
  await page.getByLabel('الكمية').press('Tab');
  await page.getByLabel('تكلفة الوحدة').fill('36');
  await page.getByLabel('تكلفة الوحدة').press('Tab');
  await expect(page.getByText('كل البنود مكتملة وجاهزة للترحيل.')).toBeVisible();
  await page.getByRole('button', { name: 'حفظ كمسودة' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'حُفظت المسودة' })).toBeVisible();

  await page.getByRole('button', { name: '‹ فواتير أول المدة' }).click();
  await page.getByRole('button', { name: 'المسودات' }).click();
  const draft = page.locator('tbody tr', { hasText: 'مسودة بلا رقم' }).first();
  await expect(draft).toContainText('72.000');
  await draft.click();

  // الفاتورة تُجلب ثم يُرسم زرها؛ F9 قبل ذلك تضيع (R6-2B: كشفه التشغيل المحلي)
  await expect(page.getByRole('button', { name: 'ترحيل (F9)' })).toBeEnabled();
  await page.keyboard.press('F9');
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل' }).click();
  await expect(page.getByText('مُرحَّلة. لا تُعدَّل')).toBeVisible();
  await expect(page.getByLabel('رقم الفاتورة')).toHaveValue(/-ST-\d{4}-\d{6}$/);
  await page.getByRole('tab', { name: 'القيد المرفق' }).click();
  await expect(page.getByText('هذا القيد رُحّل مع الفاتورة.')).toBeVisible();

  await open(page, '#/inventory/balances');
  await page.getByPlaceholder('ابحث عن صنف بالاسم أو الرقم...').fill(name);
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('24');

  await page.locator('tbody tr', { hasText: name }).click();
  await expect(page.getByRole('heading', { name: 'حركة الأصناف' })).toBeVisible();
  await expect(page.locator('tbody tr').first()).toContainText('+24');
});

test('I4 الأرصدة والحركات قسمان مستقلان في الشريط', async ({ page }) => {
  await open(page, '#/inventory/products');
  await expect(page.getByRole('link', { name: 'الأرصدة' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'حركة الأصناف' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'بضاعة أول المدة' })).toBeVisible();
});
