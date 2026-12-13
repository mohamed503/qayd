// R6-0 T9 (4) reads: شاشات القراءة الحقيقية للمالك — الفروع، المخازن، الأصناف (صفحات + باركود + اسم)، شجرة الحسابات.
import { test, expect, S, open } from './fixtures.mjs';

test.use({ role: 'owner' });

test('R1 الفروع: الفرع الافتراضي من البذور', async ({ page }) => {
  await open(page, '#/admin/branches');
  await expect(page.getByRole('heading', { name: 'الفروع' })).toBeVisible();
  // R6-1 T7: الصفحة صارت قائمة فروع وتفاصيل (لا جدول)، والفرع الافتراضي مختار عند الفتح.
  const row = page.locator('[role="option"]', { hasText: 'طرابلس' });
  await expect(row).toContainText('الافتراضي');
  await expect(page.locator('.qd-br-detail')).toContainText('الفرع الافتراضي للشركة');
});

test('R2 المخازن: النوع والفرع بالعربي', async ({ page }) => {
  await open(page, '#/inventory/warehouses');
  // R6-1: رمز المخزن صار رقماً تلقائياً (أول مخزن في الشركة 001) بدل MAIN.
  const row = page.locator('tbody tr').filter({ has: page.getByRole('cell', { name: '001', exact: true }) });
  await expect(row).toContainText('رئيسي');
  await expect(row).toContainText('طرابلس');
});

test('R3 الأصناف: 100 ثم «تحميل المزيد» ⇒ الباقي، وبحث بالباركود والاسم', async ({ page }) => {
  await open(page, '#/inventory/products');
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(100);
  await page.getByRole('button', { name: 'تحميل المزيد' }).click();
  // العدد لا يُثبَّت: اختبارات أخرى (inventory I1) تضيف أصنافاً إلى قاعدة البذور المشتركة.
  await expect(page.getByRole('button', { name: 'تحميل المزيد' })).toHaveCount(0);
  expect(await rows.count()).toBeGreaterThan(100);
  // آخر صف ظاهر فعلاً بعد الحركة (لا يبقى مخفياً)
  await expect(rows.last()).toBeVisible();
  await page.waitForFunction(() => {
    const r = [...document.querySelectorAll('tbody tr')].pop();
    return r && getComputedStyle(r).opacity === '1';
  }, null, { timeout: 3000 });

  const search = page.getByPlaceholder('ابحث بالاسم أو امسح الباركود...');
  await search.fill(S().barcode);
  // صف واحد بالضبط: الجدول الكامل (أوله 001 أيضاً) يختفي بعد مهلة البحث، فلا يمرّ الفحص قبل أن يعمل البحث
  // (وُجد بالطفرة M9). والباركود لا يطابق أي اسم، فالنتيجة من الخادم وحده.
  await expect(page.locator('tbody tr:visible')).toHaveCount(1);
  await expect(page.locator('tbody tr:visible')).toContainText('صنف تجريبي 001');
  await search.fill('تجريبي 12');
  await expect(page.locator('tbody tr:visible')).toHaveCount(10);
});

test('R4 دليل الحسابات: شجرة بلوحة المفاتيح (في RTL: ← يفتح، → يغلق)', async ({ page }) => {
  await open(page, '#/accounting/accounts');
  const first = page.getByRole('treeitem').first();
  await expect(first).toContainText('الأصول');
  await first.focus();
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('treeitem').first()).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowDown');
  const focused = page.locator('[role="treeitem"]:focus');
  await expect(focused).not.toContainText('الأصول ·');
  await page.keyboard.press('ArrowRight'); // يصعد للأب
  await expect(page.locator('[role="treeitem"]:focus')).toContainText('الأصول');
  await page.keyboard.press('ArrowRight'); // يغلقه
  await expect(page.getByRole('treeitem').first()).toHaveAttribute('aria-expanded', 'false');
});
