// R6-0 T9 (1) auth: دخول وخروج، كلمة خاطئة، MFA برمز TOTP حقيقي، وتأكيد بريد من رابط حقيقي.
import { test, expect, S } from './fixtures.mjs';
import { freshTotp } from './totp.mjs';

async function signIn(page, email, password) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible();
  await page.getByLabel('البريد الإلكتروني').fill(email);
  await page.getByLabel('كلمة المرور').fill(password);
  await page.getByRole('button', { name: 'دخول' }).click();
}

test('A1 المالك يدخل بكلمة المرور ثم يخرج فتعود شاشة الدخول', async ({ page }) => {
  const { email, password } = S().users.owner;
  await signIn(page, email, password);
  await expect(page.getByRole('heading', { name: 'أهلاً سالم' })).toBeVisible();
  await page.evaluate(() => { location.hash = '#/admin/branches'; });
  await expect(page.getByRole('heading', { name: 'الفروع' })).toBeVisible();
  await page.getByRole('button', { name: 'تسجيل الخروج' }).click();
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible();
  // الخروج لا يترك صفحة المستخدم السابق في العنوان، فلا يبدأ من يدخل بعده بـ«ليست لديك صلاحية» (وُجد في جولة T10)
  expect(new URL(page.url()).hash).toBe('');
  // الجلسة انتهت فعلاً في الخادم، لا في الشاشة فقط
  expect((await page.request.get('/api/v2/auth/me')).status()).toBe(401);
});

test('A2 كلمة مرور خاطئة: رسالة خطأ ولا دخول', async ({ page }) => {
  await signIn(page, S().users.owner.email, 'كلمة خاطئة تماما 999');
  await expect(page.getByRole('alert')).not.toBeEmpty();
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible();
  expect((await page.request.get('/api/v2/auth/me')).status()).toBe(401);
});

test('A3 حساب بـMFA: كلمة المرور ثم رمز من تطبيق المصادقة', async ({ page, project }) => {
  await signIn(page, project.mfa.email, project.mfa.password);
  await expect(page.getByRole('heading', { name: 'رمز التحقق' })).toBeVisible();
  const { code } = await freshTotp(project.mfa.secret, project.mfa.usedStep);
  await page.getByLabel('رمز التحقق').fill(code);
  await page.getByRole('button', { name: 'تأكيد' }).click();
  // مستخدم بلا شركة: يدخل إلى «أنشئ شركتك»
  await expect(page.getByRole('heading', { name: 'أنشئ شركتك' })).toBeVisible();
});

test('A4 رابط تأكيد البريد: إكمال الحساب يدخل مباشرة، والرابط يُمسح من شريط العنوان', async ({ page, project }) => {
  await page.goto(`/verify#${project.verify.token}`);
  await expect(page.getByRole('heading', { name: 'إكمال إنشاء الحساب' })).toBeVisible();
  expect(page.url()).not.toContain(project.verify.token);
  await page.getByLabel('الاسم الكامل').fill('زائر جديد');
  await page.getByLabel('كلمة المرور').fill('جبل أخضر بعيد هادئ 5');
  await page.getByRole('button', { name: 'إنشاء الحساب' }).click();
  await expect(page.getByRole('heading', { name: 'أنشئ شركتك' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
});
