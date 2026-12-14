// R6-3 الجزء ب: اختبارات المتصفح لصفحات السندات والتحويلات والمصروفات والرواتب حسب النموذج المعتمد.
// شركة جديدة فارغة واحدة لكل مشروع (desktop وmobile) ينشئها «المالك» بأمر org.create_company نفسه، وتتشارك فيها
// اختبارات المشروع، فلا يتجاوز المالك حد الشركات (5: شركة العرض + شركتا الجزء أ + شركتا الجزء ب).
// كل اختبار ينشئ خزائنه وأطرافه بأسماء فريدة ويموّل الخزينة بأمر الافتتاح، فلا يعتمد على ترتيب الاختبارات.
// التحقق بالرمز: جلسة المالك تُعلَّم موثقة في القاعدة ثم تُعاد كما كانت بعد كل اختبار (كما في accounting-a).
// أرقام الحسابات من دليل v2 (0054). لم يُشغَّل في بيئة السحابة (لا متصفح فيها)؛ يُشغَّل محلياً
// بـ npx playwright test tests/e2e-v2/accounting-b.spec.mjs.
import { test, expect, open, S, dbQuery } from './fixtures.mjs';
import { ORIGIN, authFile } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
let saved = [];
test.afterEach(async () => {
  for (const x of saved) await dbQuery('UPDATE app.sessions SET mfa_at = $2, reauth_at = $3 WHERE id = $1', [x.id, x.mfa_at, x.reauth_at]);
  saved = [];
});
const headers = { origin: ORIGIN, 'x-qayd-request': '1' };

async function projectCompany(page, info) {
  const name = `محاسبة الجزء ب ${info.project.name}`;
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
  const today = (await dbQuery("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d"))[0].d;
  const cmd = async (type, payload) => {
    const x = await page.request.post(`/api/v2/companies/${companyId}/commands/${type}`, { headers, data: { operationId: newOperationId(), version: 1, payload } });
    expect(x.status(), `${type}: ${await x.text()}`).toBe(200);
    return (await x.json()).result?.id;
  };
  /** خزينة جديدة (يُنشأ حسابها تحت 1101) ممولة بأمر الافتتاح. */
  const safe = async (label, amount = 500) => {
    const id = await cmd('treasuries.create', { kind: 'safe', name: `${label} ${stamp}`, branch });
    if (amount) await cmd('opening.post', { event: 'opening_treasury', branch, date: today, amount, treasury_id: id });
    return id;
  };
  return { companyId, account, branch, today, cmd, safe };
}

const combo = (page, name) => page.getByRole('combobox', { name, exact: true });
const box = (page, name) => page.getByRole('textbox', { name, exact: true });
const count = async (sql, params) => (await dbQuery(sql, params))[0].n;

test('BB1 سند القبض: شريط حي ودفعة مقدمة بلا رقم قبل الترحيل، ثم البحث بالطرف وعكس السند برمز وسبب', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const treasury = await co.safe('خزينة القبض', 0);
  const customer = await co.cmd('parties.create', { kind: 'person', name: `زبون السندات ${stamp}`, roles: ['customer'] });
  await open(page, '#/accounting/payments');
  await expect(page.getByRole('heading', { name: 'سندات القبض والصرف' })).toBeVisible();
  await page.getByRole('button', { name: '+ سند قبض' }).click();
  await expect(page.getByRole('textbox', { name: 'رقم السند' })).toHaveValue('يُعطى عند الترحيل');
  const post = page.getByRole('button', { name: 'ترحيل (F9)' });
  await expect(post).toBeDisabled();
  await combo(page, 'الطرف').selectOption(customer);
  await combo(page, 'خزينة الدفع 1').selectOption(treasury);
  await box(page, 'مبلغ الدفع 1').pressSequentially('40');
  await box(page, 'مرجع الدفع 1').fill(`RC-${stamp}`);
  const bar = page.locator('.qd-je-bar');
  await expect(bar).toContainText('40.000');
  await expect(bar).toContainText('جاهز للترحيل.');
  await expect(page.getByText('لا فواتير مفتوحة لهذا الطرف')).toBeVisible();
  await expect(post).toBeEnabled();
  await post.click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل', exact: true }).click();
  await expect.poll(() => count('SELECT count(*)::int AS n FROM app.payments WHERE company_id = $1 AND party_id = $2', [co.companyId, customer])).toBe(1);
  await expect(page.getByRole('heading', { name: 'سندات القبض والصرف' })).toBeVisible();

  await page.getByRole('searchbox', { name: 'بحث' }).fill(`زبون السندات ${stamp}`);
  const row = page.locator('tbody tr').filter({ hasText: `زبون السندات ${stamp}` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('مُرحَّل');
  await row.click();
  await page.getByRole('button', { name: 'عكس السند' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('textbox', { name: 'السبب' }).fill('مبلغ خاطئ');
  await dlg.getByRole('button', { name: 'عكس', exact: true }).click();
  await expect.poll(() => count(`SELECT count(*)::int AS n FROM app.payment_reversals r JOIN app.payments p ON p.company_id = r.company_id AND p.id = r.payment_id
    WHERE r.company_id = $1 AND p.party_id = $2`, [co.companyId, customer])).toBe(1);
});

test('BB2 التحويل في الطريق: الإرسال ثم الاستلام بالعدّ، وإلغاء تحويل آخر يعيد المبلغ', async ({ page, browser }, info) => {
  const co = await projectCompany(page, info);
  const from = await co.safe('خزينة مرسلة');
  const to = await co.safe('خزينة مستلمة', 0);
  await open(page, '#/accounting/transfers');
  await expect(page.getByRole('heading', { name: 'تحويل الخزائن وصرف العملة' })).toBeVisible();
  const send = async (amount, ref) => {
    await page.getByRole('button', { name: '+ تحويل بين خزينتين' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByRole('combobox', { name: 'من الخزينة', exact: true }).selectOption(from);
    await dlg.getByRole('combobox', { name: 'إلى الخزينة', exact: true }).selectOption(to);
    await dlg.getByRole('textbox', { name: 'المبلغ', exact: true }).fill(amount);
    await dlg.getByRole('textbox', { name: 'المرجع البنكي', exact: true }).fill(ref);
    await dlg.getByRole('button', { name: 'إرسال التحويل' }).click();
    await expect(dlg).toBeHidden();
  };
  const status = (ref) => dbQuery('SELECT status, reference FROM app.treasury_transfers WHERE company_id = $1 AND reference = $2', [co.companyId, ref]).then((r) => r[0]?.status);
  await send('30', `TR-A-${stamp}`);
  await expect.poll(() => status(`TR-A-${stamp}`)).toBe('sent');
  const rowA = page.locator('tbody tr').filter({ hasText: `TR-A-${stamp}` });
  await expect(rowA).toContainText('في الطريق');

  // المستلم غير المرسل: فصل المهام (treasury.transfer × treasury.count، الخطأ QDSOD) يمنع المرسل نفسه من الاستلام.
  // يُضاف المحاسب (من مستخدمي التجهيز) عضواً في شركة المشروع بدور المالك، وهو وحده يملك treasury.count،
  // كما يفعل second() في pg-v2، ثم يستلم في جلسته المحفوظة في سياق متصفح ثانٍ بمقاس المشروع نفسه.
  const ownerId = (await dbQuery('SELECT user_id FROM app.user_identities WHERE subject = $1', [S().users.owner.email]))[0].user_id;
  const keeperId = (await dbQuery('SELECT user_id FROM app.user_identities WHERE subject = $1', [S().users.accountant.email]))[0].user_id;
  await dbQuery(`INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES (gen_random_uuid(), $1, $2, 'active')
    ON CONFLICT (company_id, user_id) DO NOTHING`, [co.companyId, keeperId]);
  await dbQuery(`INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by)
    SELECT gen_random_uuid(), m.company_id, m.id, '00000000-0000-7000-9000-000000000001', $3 FROM app.company_memberships m
    WHERE m.company_id = $1 AND m.user_id = $2 AND NOT EXISTS (SELECT 1 FROM app.role_grants g WHERE g.company_id = m.company_id AND g.membership_id = m.id)`,
  [co.companyId, keeperId, ownerId]);
  const keeperSessions = await dbQuery('SELECT id, mfa_at, reauth_at FROM app.sessions WHERE revoked_at IS NULL AND NOT pending_mfa AND user_id = $1', [keeperId]);
  saved.push(...keeperSessions);
  await dbQuery('UPDATE app.sessions SET mfa_at = now(), reauth_at = now() WHERE id = ANY($1::uuid[])', [keeperSessions.map((x) => x.id)]);
  const u = info.project.use;
  const ctx2 = await browser.newContext({
    storageState: authFile('accountant', info.project.name), baseURL: ORIGIN, locale: 'ar-LY', timezoneId: 'Africa/Tripoli', serviceWorkers: 'block',
    viewport: u.viewport, userAgent: u.userAgent, deviceScaleFactor: u.deviceScaleFactor, isMobile: u.isMobile, hasTouch: u.hasTouch,
  });
  try {
    const keeper = await ctx2.newPage();
    const problems = [];
    keeper.on('pageerror', (e) => problems.push(String(e)));
    keeper.on('dialog', (d) => { problems.push(`${d.type()}: ${d.message()}`); d.dismiss().catch(() => {}); });
    await keeper.addInitScript((id) => localStorage.setItem('qayd.company', id), co.companyId);
    await open(keeper, '#/accounting/transfers');
    const keeperRowA = keeper.locator('tbody tr').filter({ hasText: `TR-A-${stamp}` });
    await keeperRowA.getByRole('button', { name: 'استلام' }).click();
    const dlg = keeper.getByRole('dialog');
    await dlg.getByRole('textbox', { name: 'المبلغ المعدود', exact: true }).fill('30');
    await dlg.getByRole('button', { name: 'استلام', exact: true }).click();
    await expect.poll(() => status(`TR-A-${stamp}`)).toBe('received');
    await expect(keeperRowA).toContainText('مُستلَم');
    expect(problems, 'أخطاء أو نوافذ في جلسة المستلم').toEqual([]);
  } finally {
    await ctx2.close();
  }
  // الصفحة على الهاش نفسه، فـ open() لا يعيد التحميل في Chromium؛ إعادة تحميل صريحة تجلب الحالة الجديدة.
  await page.reload();
  await expect(rowA).toContainText('مُستلَم');

  await send('12', `TR-B-${stamp}`);
  const rowB = page.locator('tbody tr').filter({ hasText: `TR-B-${stamp}` });
  await rowB.getByRole('button', { name: 'إلغاء' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'السبب' }).fill('خزينة خاطئة');
  await page.getByRole('dialog').getByRole('button', { name: 'إلغاء التحويل' }).click();
  await expect.poll(() => status(`TR-B-${stamp}`)).toBe('cancelled');
  await expect(rowB).toContainText('ألغاه المرسل');
});

test('BB3 مسودة المصروف بلا رقم تظهر تحت المسودات، ثم ترحيلها برقم، وعكسها برمز وسبب', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const treasury = await co.safe('خزينة المصروف');
  const rent = await co.account('5202001');
  const desc = `إيجار ${stamp}`;
  await open(page, '#/accounting/expenses');
  await page.getByRole('button', { name: '+ مصروف' }).click();
  await combo(page, 'نوع المصروف').selectOption(rent);
  await box(page, 'المبلغ').fill('75');
  await combo(page, 'الخزينة').selectOption(treasury);
  await box(page, 'البيان').fill(desc);
  await expect(page.locator('.qd-je-bar')).toContainText('75.000');
  await page.getByRole('button', { name: 'حفظ كمسودة' }).click();
  await expect.poll(() => count("SELECT count(*)::int AS n FROM app.finance_drafts WHERE company_id = $1 AND kind = 'expense' AND status = 'draft'", [co.companyId])).toBeGreaterThan(0);

  await page.getByRole('button', { name: '‹ المصروفات' }).click();
  await page.locator('.qd-inv-fchip', { hasText: 'المسودات' }).click();
  await page.getByRole('searchbox', { name: 'بحث' }).fill(desc);
  const draft = page.locator('tbody tr').filter({ hasText: desc });
  await expect(draft).toContainText('مسودة بلا رقم');
  await draft.click();
  await page.getByRole('button', { name: 'ترحيل (F9)' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل', exact: true }).click();
  await expect.poll(() => count("SELECT count(*)::int AS n FROM app.expenses WHERE company_id = $1 AND description = $2 AND status = 'posted'", [co.companyId, desc])).toBe(1);

  await page.locator('.qd-inv-fchip', { hasText: 'المرحّلة' }).click();
  await page.getByRole('searchbox', { name: 'بحث' }).fill(desc);
  const posted = page.locator('tbody tr').filter({ hasText: desc });
  await expect(posted).toContainText('مُرحَّل');
  await posted.click();
  await page.getByRole('button', { name: 'عكس المصروف' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'السبب' }).fill('مصروف مكرر');
  await page.getByRole('dialog').getByRole('button', { name: 'عكس', exact: true }).click();
  await expect.poll(() => count("SELECT count(*)::int AS n FROM app.expenses WHERE company_id = $1 AND description = $2 AND status = 'reversed'", [co.companyId, desc])).toBe(1);
});

test('BB4 مسير الرواتب: موظف جديد من الصفحة، والصافي حي، ثم إلغاء المسير بسبب', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const emp = `موظف ${stamp}`;
  await open(page, '#/accounting/payroll');
  await page.getByRole('button', { name: '+ مسير رواتب' }).click();
  await page.getByRole('button', { name: '+ موظف جديد' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'اسم الموظف' }).fill(emp);
  await page.getByRole('dialog').getByRole('button', { name: 'إضافة' }).click();
  // السطر الفارغ الأول يُحذف، ويبقى سطر الموظف الجديد
  await page.getByRole('button', { name: 'حذف السطر 1' }).click();
  await box(page, 'الأساسي 1').fill('900');
  await box(page, 'البدلات 1').fill('100');
  await box(page, 'الاستقطاعات 1').fill('50');
  await expect(page.locator('.qd-je-bar')).toContainText('950.000');
  await page.getByRole('button', { name: 'إعداد المسير' }).click();
  await expect(page.getByRole('button', { name: 'إلغاء المسير' })).toBeVisible();
  await expect.poll(() => count(`SELECT count(*)::int AS n FROM app.payroll_runs r WHERE r.company_id = $1 AND r.status = 'draft'
    AND EXISTS (SELECT 1 FROM app.payroll_lines l JOIN app.parties p ON p.company_id = l.company_id AND p.id = l.employee_id
      WHERE l.company_id = r.company_id AND l.run_id = r.id AND p.name = $2)`, [co.companyId, emp])).toBe(1);
  await page.getByRole('button', { name: 'إلغاء المسير' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'السبب' }).fill('أُعدّ بالخطأ');
  await page.getByRole('dialog').getByRole('button', { name: 'إلغاء المسير' }).click();
  await expect(page.locator('.qd-inv-wbtitle')).toContainText('ملغى');
});
