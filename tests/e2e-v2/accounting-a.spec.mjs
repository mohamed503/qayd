// R6-3 الجزء أ: اختبارات المتصفح لتبويب المحاسبة حسب النموذج المعتمد (القيد اليدوي، قفل الفرع، الأرصدة الافتتاحية،
// ورقة الحساب على الجوال، نافذة «+ بُعد»).
// شركة جديدة فارغة واحدة لكل مشروع (desktop وmobile) ينشئها «المالك» بأمر org.create_company نفسه، وتتشارك فيها
// اختبارات المشروع، فلا تعتمد على بيانات العرض ولا يتجاوز المالك حد الشركات (5 لكل مستخدم: شركة العرض + شركتان هنا).
// الترتيب مقصود: الافتتاح أولاً على شركة بلا قيود، وقفل الفرع آخراً لأنه يمنع الترحيل بعده.
// المؤسس يبقى بلا شركات لأن layout.spec وonboarding.spec ينتظران شاشة «أنشئ شركتك». شركات المالك الجديدة
// معرّفاتها UUIDv7 فتأتي بعد شركة العرض، فتبقى شركة العرض الأولى لباقي المواصفات.
// التحقق بالرمز: جلسة المالك تُعلَّم موثقة في القاعدة (كما في اختبارات الخادم) ثم تُعاد كما كانت بعد كل اختبار؛
// الرمز نفسه مختبر في auth.spec. أرقام الحسابات من دليل v2 (0054) الذي ينشئه org.create_company.
// لم يُشغَّل في بيئة السحابة (لا متصفح فيها)؛ يُشغَّل محلياً بـ npx playwright test tests/e2e-v2/accounting-a.spec.mjs.
import { test, expect, open, S, dbQuery } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
let saved = [];

// جلسات المالك تعود كما كانت، فلا يرث باقي المواصفات تحققاً بالرمز لم يجرِ فعلاً
test.afterEach(async () => {
  for (const x of saved) await dbQuery('UPDATE app.sessions SET mfa_at = $2, reauth_at = $3 WHERE id = $1', [x.id, x.mfa_at, x.reauth_at]);
  saved = [];
});
const headers = { origin: ORIGIN, 'x-qayd-request': '1' };

/** شركة المشروع: تُنشأ فارغة للمالك أول مرة (بلا سياسات موافقة) ثم تُستعمل في باقي اختبارات المشروع؛ تُختار في الواجهة
 *  وبجلسة موثقة بالرمز. البحث بالاسم في القاعدة لا في الذاكرة، فإعادة تشغيل العامل لا تنشئ شركة أخرى. */
async function projectCompany(page, info) {
  const name = `محاسبة الجزء أ ${info.project.name}`;
  let companyId = (await dbQuery(`SELECT c.id FROM app.companies c WHERE c.name = $1
    AND c.created_by = (SELECT user_id FROM app.user_identities WHERE subject = $2)`, [name, S().users.owner.email]))[0]?.id;
  if (!companyId) {
    const r = await page.request.post('/api/v2/account/commands/org.create_company', {
      headers,
      data: { operationId: newOperationId(), version: 1, payload: {
        name, currency: 'LYD', timezone: 'Africa/Tripoli',
        activity: { name: 'عام', sector: 'general' }, branch: { name: 'طرابلس' }, warehouse: { name: 'المخزن الرئيسي' } } },
    });
    expect(r.status(), await r.text()).toBe(200);
    companyId = (await r.json()).result.id;
    await dbQuery("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1", [companyId]);
  }
  saved = await dbQuery(`SELECT id, mfa_at, reauth_at FROM app.sessions
    WHERE revoked_at IS NULL AND NOT pending_mfa AND user_id = (SELECT user_id FROM app.user_identities WHERE subject = $1)`, [S().users.owner.email]);
  await dbQuery('UPDATE app.sessions SET mfa_at = now(), reauth_at = now() WHERE id = ANY($1::uuid[])', [saved.map((x) => x.id)]);
  await page.addInitScript((id) => localStorage.setItem('qayd.company', id), companyId);
  const account = async (code) => (await dbQuery('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [companyId, code]))[0].id;
  const branch = (await dbQuery("SELECT id FROM app.branches WHERE company_id = $1 AND name = 'طرابلس'", [companyId]))[0].id;
  const cmd = async (type, payload) => {
    const x = await page.request.post(`/api/v2/companies/${companyId}/commands/${type}`, { headers, data: { operationId: newOperationId(), version: 1, payload } });
    expect(x.status(), `${type}: ${await x.text()}`).toBe(200);
    return (await x.json()).result?.id;
  };
  return { companyId, account, branch, cmd };
}

const combo = (page, name) => page.getByRole('combobox', { name, exact: true });

test('AA3 الأرصدة الافتتاحية: الإجماليات وزر الترحيل مع الكتابة، ثم الترحيل يُظهر القيود', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const treasury = await co.cmd('treasuries.create', { kind: 'safe', name: `خزينة ${stamp}`, branch: co.branch, account: await co.account('1101001') });
  await open(page, '#/accounting/opening');
  await expect(page.getByRole('heading', { name: 'الأرصدة الافتتاحية' })).toBeVisible();
  await page.getByRole('button', { name: '+ مستند افتتاح' }).click();
  await expect(combo(page, 'نوع البند 1')).toBeVisible(); // المستند الجديد يبدأ بسطر فارغ واحد
  await combo(page, 'نوع البند 1').selectOption('opening_treasury');
  await combo(page, 'صاحب البند 1').selectOption(treasury);
  const post = page.getByRole('button', { name: 'ترحيل الافتتاح (F9)' });
  await expect(post).toBeDisabled();
  await page.getByRole('textbox', { name: 'مبلغ البند 1', exact: true }).pressSequentially('250');
  await expect(page.locator('.qd-ob-bar')).toContainText('250.000');
  await expect(post).toBeEnabled();
  await post.click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل', exact: true }).click();
  await expect.poll(async () => (await dbQuery("SELECT count(*)::int AS n FROM app.opening_drafts WHERE company_id = $1 AND status = 'posted'", [co.companyId]))[0].n).toBe(1);
  await expect(page.getByText('القيود المرحَّلة')).toBeVisible();
});

test('AA1 القيد اليدوي: شريط التوازن مع الكتابة، الحساب الرقابي معطّل، الترحيل بعد التوازن، ثم العكس', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const expense = await co.account('5202001');
  const capital = await co.account('3101001');
  const cash = await co.account('1101001');
  await open(page, '#/accounting/journal');
  await expect(page.getByRole('heading', { name: 'القيود' })).toBeVisible();
  await page.getByRole('button', { name: '+ قيد يدوي' }).click();

  // الصندوق حساب رقابي: يظهر في القائمة معطّلاً، والسبب في نصه
  await expect(combo(page, 'حساب السطر 1').locator(`option[value="${cash}"]`)).toBeDisabled();
  await combo(page, 'حساب السطر 1').selectOption(expense);
  await combo(page, 'حساب السطر 2').selectOption(capital);

  const bar = page.locator('.qd-je-bar');
  const post = page.getByRole('button', { name: 'ترحيل (F9)' });
  // الكتابة وحدها (بلا مغادرة الحقل) تحدّث الشريط
  await page.getByRole('textbox', { name: 'مدين السطر 1', exact: true }).pressSequentially('100');
  await expect(bar).toContainText('100.000');
  await expect(bar).toContainText('غير متوازن');
  await expect(post).toBeDisabled();
  // المسودة غير المتوازنة تُحفظ
  await page.getByRole('button', { name: 'حفظ كمسودة' }).click();
  await expect(page.getByText('حُفظت المسودة')).toBeVisible();

  await page.getByRole('textbox', { name: 'دائن السطر 2', exact: true }).pressSequentially('100');
  await expect(bar).toHaveClass(/qd-je-balanced/);
  await expect(post).toBeDisabled(); // السبب ناقص
  await page.getByPlaceholder('لماذا هذا القيد؟ يظهر في التدقيق').pressSequentially(`زيادة رأس المال ${stamp}`);
  await expect(post).toBeEnabled();
  await post.click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل', exact: true }).click();
  await expect(page.getByText(/رُحّل القيد/)).toBeVisible();
  await expect(page.getByText('مُرحَّل. لا يُعدَّل، ويُصحَّح بقيد عكسي.')).toBeVisible();

  // العكس يطلب سبباً ويمر بالتحقق بالرمز (الجلسة موثقة)
  await page.getByRole('button', { name: 'عرض القيد' }).click();
  await page.getByRole('button', { name: 'عكس القيد' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'السبب' }).fill('قيد بالخطأ');
  await page.getByRole('dialog').getByRole('button', { name: 'عكس', exact: true }).click();
  await expect(page.getByText(/عُكس القيد/)).toBeVisible();
  const rows = await dbQuery("SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1 AND kind IN ('manual', 'reversal')", [co.companyId]);
  expect(rows[0].n).toBe(2);
});

test('AA4 الجوال: تفاصيل الحساب في ورقة من الأسفل؛ و«+ بُعد» يطلب الاسم فقط', async ({ page }, info) => {
  await projectCompany(page, info);
  await open(page, '#/accounting/accounts');
  await expect(page.getByRole('heading', { name: 'دليل الحسابات' })).toBeVisible();
  if (info.project.name === 'mobile') {
    // داخل شجرة الدليل: شريط أقسام المحاسبة صار فيه رابط «المصروفات» (الجزء ب)
    await page.getByRole('treeitem', { name: /المصروفات/ }).first().click();
    await expect(page.locator('dialog .qd-coa-sheet')).toBeVisible();
    await expect(page.locator('dialog .qd-coa-sheet')).toContainText('الحساب المختار');
    await page.locator('dialog').getByRole('button', { name: 'إغلاق' }).click();
    await expect(page.locator('dialog')).toHaveCount(0);
  }

  await open(page, '#/accounting/centers');
  await expect(page.getByRole('heading', { name: 'مراكز التكلفة والأبعاد' })).toBeVisible();
  await page.getByRole('button', { name: '+ بُعد' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('textbox')).toHaveCount(1); // لا حقل لمفتاح إنجليزي
  const save = dlg.getByRole('button', { name: 'حفظ' });
  await expect(save).toBeDisabled();
  await dlg.getByRole('textbox', { name: 'اسم البُعد' }).pressSequentially(`المشروع ${stamp}`);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('عُرّف البُعد.', { exact: false })).toBeVisible();
  await expect(page.getByText(/^dim_\d+$/).first()).toBeVisible();
});

test('AA2 قفل الفرع من صفحة الفترات، ثم الترحيل بتاريخ مقفل يُرفض بسبب واضح', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const expense = await co.account('5202001');
  const capital = await co.account('3101001');
  await open(page, '#/accounting/periods');
  await expect(page.getByRole('heading', { name: 'الفترات والإقفال' })).toBeVisible();
  await page.getByRole('button', { name: '+ قفل فرع' }).click();
  await combo(page, 'الفرع').selectOption(co.branch);
  await page.getByRole('dialog').getByRole('button', { name: 'قفل', exact: true }).click();
  await expect(page.getByText('قُفل الفرع.')).toBeVisible();

  await open(page, '#/accounting/journal');
  await page.getByRole('button', { name: '+ قيد يدوي' }).click();
  await combo(page, 'حساب السطر 1').selectOption(expense);
  await combo(page, 'حساب السطر 2').selectOption(capital);
  await page.getByRole('textbox', { name: 'مدين السطر 1', exact: true }).fill('5');
  await page.getByRole('textbox', { name: 'دائن السطر 2', exact: true }).fill('5');
  await page.getByPlaceholder('لماذا هذا القيد؟ يظهر في التدقيق').fill('تجربة القفل');
  await page.getByRole('button', { name: 'ترحيل (F9)' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل', exact: true }).click();
  await expect(page.getByText('الفرع مقفل حتى هذا التاريخ، فلا ترحيل بتاريخ قبله.')).toBeVisible();
  await expect(page.getByText('بيانات غير صحيحة')).toHaveCount(0);
});
