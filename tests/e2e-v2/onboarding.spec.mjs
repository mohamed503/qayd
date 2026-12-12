// R6-0 T9 (3) onboarding: مستخدم بلا شركة ينشئ شركته. الرد يضيع بعد أن نفّذه الخادم ⇒ «نتيجة غير معروفة»
// ⇒ «تحقّق» يعيد نفس operationId ⇒ شركة واحدة فقط في القاعدة نفسها (لا عبر API).
import { test, expect, dbQuery } from './fixtures.mjs';

test.use({ role: 'founder' });

test('O1 إنشاء الشركة مع ضياع الرد ثم «تحقّق»: شركة واحدة فقط', async ({ page }, testInfo) => {
  const name = `بقالة الأمل ${testInfo.project.name}`;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'أنشئ شركتك' })).toBeVisible();

  // خطأ حقل أولاً: اسم فارغ يُرفض من الخادم ويظهر تحت حقله
  await page.getByRole('button', { name: 'إنشاء الشركة' }).click();
  await expect(page.locator('label', { hasText: 'اسم الشركة أو المحل' }).getByRole('alert')).toBeVisible();

  await page.getByLabel('اسم الشركة أو المحل').fill(name);
  let sentIds = [];
  await page.route('**/api/v2/account/commands/org.create_company', async (route) => {
    sentIds.push(route.request().postDataJSON().operationId);
    await route.fetch(); // الخادم ينفّذ فعلاً
    await route.abort('failed'); // لكن الرد لا يصل للمتصفح
  });
  await page.getByRole('button', { name: 'إنشاء الشركة' }).click();
  await expect(page.getByText('نتيجة العملية غير معروفة')).toBeVisible();
  await expect(page.getByRole('button', { name: 'إنشاء الشركة' })).toBeDisabled();
  await page.unroute('**/api/v2/account/commands/org.create_company');

  page.on('request', (r) => { if (r.url().endsWith('/org.create_company')) sentIds.push(r.postDataJSON().operationId); });
  await page.getByRole('button', { name: 'تحقّق' }).click();
  await expect(page.locator('nav[aria-label="التبويبات"]:visible')).toBeVisible();
  await expect(page.locator('select.qd-company-select:visible, .qd-company-select')).toContainText(name);

  expect(sentIds.length).toBe(2);
  expect(sentIds[1]).toBe(sentIds[0]);
  const rows = await dbQuery('SELECT count(*)::int AS n FROM app.companies WHERE name = $1', [name]);
  expect(rows[0].n).toBe(1);
});
