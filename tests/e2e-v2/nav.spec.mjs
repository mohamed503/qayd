// R6-0 T9 (2) nav: التبويبات حسب الصلاحية لكل دور، والمسار المباشر الممنوع، و403 من الخادم نفسه.
// على الجوال: أربعة تبويبات و«المزيد» للباقي (لا تبويب يضيع).
import { test, expect, S, open, visibleTabs, reachableTabs } from './fixtures.mjs';

const ALL = ['الرئيسية', 'نقطة البيع', 'المبيعات', 'المشتريات', 'المخزون', 'المحاسبة', 'الإدارة'];

test.describe('المالك', () => {
  test.use({ role: 'owner' });
  test('N1 يصل إلى التبويبات السبعة', async ({ page }) => {
    await open(page);
    expect(await reachableTabs(page)).toEqual(ALL);
  });
  test('N1b من «المزيد» (جوال) أو الشريط الجانبي يفتح الإدارة', async ({ page }) => {
    await open(page);
    const more = visibleTabs(page).filter({ hasText: 'المزيد' });
    const mobile = (await more.count()) > 0;
    if (mobile) {
      await more.click();
      await page.locator('dialog .qd-more-list .qd-nav-item', { hasText: 'الإدارة' }).click();
    } else {
      await visibleTabs(page).filter({ hasText: 'الإدارة' }).click();
    }
    await expect(page).toHaveURL(/#\/admin\//);
    if (mobile) await expect(visibleTabs(page).filter({ hasText: 'المزيد' })).toHaveClass(/active/);
  });
});

test.describe('أقسام التبويب', () => {
  test.use({ role: 'owner' });
  test('N5 شريط الأقسام: من «الإدارة» إلى «الفروع» بالنقر، والقسم الحالي معلَّم', async ({ page }) => {
    await open(page, '#/admin/company');
    const strip = page.getByRole('navigation', { name: 'الأقسام' });
    await expect(strip.getByRole('link')).toHaveText(['الشركة', 'الفروع', 'المخازن', 'إعدادات الترقيم', 'إعدادات الفواتير', 'الصلاحيات', 'المستخدمون والأدوار', 'الأجهزة ونقاط البيع', 'الرمز السري', 'سياسات الإجراءات', 'إعدادات نقطة البيع', 'السياسات', 'المساعد', 'إعدادات المساعد', 'تجربة الطباعة']); // R6-4C: + قسمان للإدارة؛ R6-5: «الأجهزة» صارت «الأجهزة ونقاط البيع» + ثلاثة أقسام
    await expect(strip.getByRole('link', { name: 'الشركة' })).toHaveAttribute('aria-current', 'page');
    await strip.getByRole('link', { name: 'الفروع' }).click();
    await expect(page.getByRole('heading', { name: 'الفروع' })).toBeVisible();
    await expect(strip.getByRole('link', { name: 'الفروع' })).toHaveAttribute('aria-current', 'page');
  });
  test('N6 تبويب بقسم واحد لا يُظهر شريط أقسام', async ({ page }) => {
    await open(page, '#/home');
    await expect(page.getByRole('navigation', { name: 'الأقسام' })).toBeHidden();
  });
});

test.describe('الكاشير', () => {
  test.use({ role: 'cashier' });
  test('N2 لا يصل إلى المحاسبة ولا الإدارة', async ({ page }) => {
    await open(page);
    const tabs = await reachableTabs(page);
    expect(tabs).toContain('نقطة البيع');
    expect(tabs).not.toContain('المحاسبة');
    expect(tabs).not.toContain('الإدارة');
    expect(tabs).not.toContain('المشتريات');
  });
  test('N3b #/accounting/journal للكاشير ⇒ «ليست لديك صلاحية» (شرط قبول T4 حرفياً)', async ({ page }) => {
    await open(page, '#/accounting/journal');
    await expect(page.getByRole('heading', { name: 'ليست لديك صلاحية' })).toBeVisible();
  });
  test('N3 مسار مباشر لدليل الحسابات: «ليست لديك صلاحية»، والخادم نفسه يرد 403', async ({ page }) => {
    await open(page, '#/accounting/accounts');
    await expect(page.getByRole('heading', { name: 'ليست لديك صلاحية' })).toBeVisible();
    const r = await page.request.get(`/api/v2/companies/${S().companyId}/accounts`);
    expect(r.status()).toBe(403);
  });
});

test.describe('المحاسب', () => {
  test.use({ role: 'accountant' });
  test('N4 يصل إلى المحاسبة ويفتح الدليل', async ({ page }) => {
    await open(page);
    expect(await reachableTabs(page)).toContain('المحاسبة');
    await open(page, '#/accounting/accounts');
    await expect(page.getByRole('heading', { name: 'دليل الحسابات' })).toBeVisible();
    await expect(page.getByRole('treeitem').first()).toContainText('الأصول');
  });
});

test.describe('الشاشات التجميعية الأربعة', () => {
  test.use({ role: 'owner' });
  test('N7 فتح الشاشات الأربع (الشركة، المستخدمون والأدوار، السياسات، تقارير المبيعات) بلا placeholder وبلا فيضان أفقي', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const routes = [
      ['#/admin/company', 'الشركة'],
      ['#/admin/users', 'المستخدمون والأدوار'],
      ['#/admin/policies', 'السياسات'],
      ['#/sales/reports', 'تقارير المبيعات'],
    ];
    for (const [hash, title] of routes) {
      await open(page, hash);
      await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
      await expect(page.locator('main')).not.toContainText('قيد التطوير');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow on ${hash}`).toBe(false);
    }
    expect(errors).toEqual([]);
  });
});
