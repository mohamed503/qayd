// R6-3 الجزء ج: اختبارات المتصفح لصفحتي التقارير المالية وتسوية المصرف حسب النموذج المعتمد R6-3C.
// حد الشركات للمالك 5 (العرض + الجزء أ ×2 + الجزء ب ×2)، فيعيد هذا الملف استعمال شركة الجزء ب لكل مشروع (desktop وmobile)
// وينشئها إن لم تكن (المنشئ نفسه). كل اختبار ينشئ خزائنه وحساباته بأسماء فريدة (stamp)، وتحققاته على ما أنشأه هو
// أو على ثوابت لا تتأثر بغيره (توازن الميزان، الأصول = الالتزامات + حقوق الملكية، مطابقة الأعمار للدفتر).
// التحقق بالرمز: جلسة المالك تُعلَّم موثقة في القاعدة ثم تُعاد كما كانت بعد كل اختبار (كما في accounting-b).
// window.print مستبدلة بعدّاد، فالطباعة تُفحص بالورقة التي تُبنى في الصفحة. لم يُشغَّل في بيئة السحابة (لا متصفح فيها)؛
// يُشغَّل محلياً بـ npx playwright test -c playwright.v2.config.mjs tests/e2e-v2/accounting-c.spec.mjs.
import { readFile } from 'node:fs/promises';
import { test, expect, open, S, dbQuery } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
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
  await page.addInitScript((id) => {
    localStorage.setItem('qayd.company', id);
    window.print = () => { window.qdPrinted = (window.qdPrinted || 0) + 1; };
  }, companyId);
  const account = async (code) => (await dbQuery('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [companyId, code]))[0].id;
  const branch = (await dbQuery("SELECT id FROM app.branches WHERE company_id = $1 AND name = 'طرابلس'", [companyId]))[0].id;
  const day = async (n) => (await dbQuery("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [n]))[0].d;
  const today = await day(0);
  const cmd = async (type, payload) => {
    const x = await page.request.post(`/api/v2/companies/${companyId}/commands/${type}`, { headers, data: { operationId: newOperationId(), version: 1, payload } });
    expect(x.status(), `${type}: ${await x.text()}`).toBe(200);
    return (await x.json()).result?.id;
  };
  const treasury = async (kind, label, amount, date = today) => {
    const id = await cmd('treasuries.create', { kind, name: label, branch });
    if (amount) await cmd('opening.post', { event: 'opening_treasury', branch, date, amount, treasury_id: id });
    return id;
  };
  const accountOf = async (t) => (await dbQuery('SELECT account_id FROM app.treasuries WHERE id = $1', [t]))[0].account_id;
  return { companyId, account, branch, day, today, cmd, treasury, accountOf };
}

const combo = (page, name) => page.getByRole('combobox', { name, exact: true });
const box = (page, name) => page.getByRole('textbox', { name, exact: true });
async function csvOf(page, click) {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  return readFile(await download.path(), 'utf8');
}

test('CC1 ميزان المراجعة: شارة التوازن والمستوى، وCSV بترويسة الأسطر الأربعة وBOM وتحصين الصيغ، وطباعة A4 بالعرض', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const label = `=خزنة ${stamp}`;
  await co.treasury('safe', label, 75);
  await open(page, '#/accounting/reports');
  await expect(page.getByRole('heading', { name: 'التقارير المالية' })).toBeVisible();
  for (const t of ['ميزان المراجعة', 'كشف حساب', 'قائمة الدخل', 'قائمة المركز المالي', 'أعمار الذمم', 'تسوية المصرف']) {
    await expect(page.locator('.qd-rep-card', { hasText: t }).first()).toBeVisible();
  }
  await page.locator('.qd-rep-card[data-report="tb"]').click();
  await expect(page.getByText('الميزان متوازن في الأعمدة الثلاثة')).toBeVisible();
  const row = page.locator('.qd-rep-table tbody tr', { hasText: label });
  await expect(row).toContainText('75.000');
  await combo(page, 'المستوى').selectOption('1');
  await expect(page.locator('.qd-rep-table tbody tr', { hasText: label })).toHaveCount(0);
  await expect(page.getByText('الإجمالي (مستوى 1)')).toBeVisible();
  await expect(page.getByText('الميزان متوازن في الأعمدة الثلاثة')).toBeVisible();
  await combo(page, 'المستوى').selectOption('4');

  const csv = await csvOf(page, () => page.getByRole('button', { name: 'تصدير CSV' }).click());
  expect(csv.charCodeAt(0)).toBe(0xFEFF);
  const lines = csv.slice(1).split('\r\n');
  expect(lines[1]).toBe('ميزان المراجعة');
  expect(lines[2]).toMatch(/^من \d{4}-\d{2}-\d{2} إلى \d{4}-\d{2}-\d{2}$/);
  expect(lines[3]).toBe('كل الفروع');
  expect(lines[4]).toBe('');
  expect(lines[5]).toContain('افتتاحي مدين');
  expect(csv).toContain(`'${label}`);
  expect(csv).not.toMatch(/(^|,)"?=خزنة/m);

  await page.getByRole('button', { name: 'طباعة A4' }).click();
  expect(await page.evaluate(() => window.qdPrinted)).toBe(1);
  const sheet = page.locator('.qd-print-sheet.qd-print-report');
  await expect(sheet).toHaveCount(1);
  await expect(sheet).toHaveClass(/qd-print-wide/);
  await expect(sheet).toContainText('ميزان المراجعة');
  await expect(sheet).toContainText('طُبع');
  await expect(sheet.locator('thead th')).toHaveCount(8);
});

test('CC2 كشف الحساب من الميزان: رصيد أول المدة والجاري، وشارة «معكوس»، وملاحظة مركز التكلفة، وCSV', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const label = `خزنة الكشف ${stamp}`;
  const t = await co.treasury('safe', label, 100, await co.day(-40));
  const voucher = await co.cmd('payments.account_voucher', { direction: 'receive', branch: co.branch, date: co.today, treasury: t, account: await co.account('3101001'), amount: 30, description: `قبض للكشف ${stamp}` });
  await co.cmd('payments.reverse', { document: voucher, reason: 'خطأ في الإدخال' });
  const cc = await co.cmd('cost_centers.create', { name: `مركز الكشف ${stamp}` });

  await open(page, '#/accounting/reports');
  await page.locator('.qd-rep-card[data-report="tb"]').click();
  await page.locator('.qd-rep-table tbody tr', { hasText: label }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`كشف حساب: .*${label}`) })).toBeVisible();
  const rows = page.locator('.qd-rep-table tbody tr');
  await expect(rows.first()).toContainText('رصيد أول المدة');
  await expect(rows.first()).toContainText('100.000 مدين');
  await expect(page.locator('.qd-rep-rev')).toHaveCount(2);
  await expect(page.locator('.qd-rep-total')).toContainText('100.000 مدين');
  await expect(page.locator('.qd-rep-ccnote')).toHaveCount(0);

  const csv = await csvOf(page, () => page.getByRole('button', { name: 'تصدير CSV' }).click());
  expect(csv).toContain('رصيد أول المدة');
  expect(csv).toContain('(معكوس)');

  await combo(page, 'مركز التكلفة').selectOption(cc);
  await expect(page.getByText('مع مرشح مركز التكلفة يُحسب رصيد أول المدة من سطور هذا المركز فقط')).toBeVisible();
  await expect(rows.first()).toContainText('رصيد أول المدة');
  await expect(page.getByText('لا حركة في هذه الفترة.')).toBeVisible();
});

test('CC3 قائمة الدخل بالمقارنة وتواريخها، والمركز المالي متوازن، وأعمار الذمم تطابق الدفتر، وCSV لكل منها', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const t = await co.treasury('safe', `خزنة الدخل ${stamp}`, 100);
  await co.cmd('payments.account_voucher', { direction: 'disburse', branch: co.branch, date: co.today, treasury: t, account: await co.account('5202001'), amount: 12, description: `مصروف للتقرير ${stamp}` });

  await open(page, '#/accounting/reports');
  await page.locator('.qd-rep-card[data-report="pl"]').click();
  await expect(page.locator('tr.qd-rep-calc', { hasText: 'صافي الربح' })).toBeVisible();
  await combo(page, 'المقارنة').selectOption('prev');
  await expect(page.locator('.qd-rep-table thead th')).toHaveCount(5);
  await expect(page.locator('.qd-rep-table thead th').nth(3)).toHaveText(/^\d{4}-\d{2}-\d{2} ← \d{4}-\d{2}-\d{2}$/);
  await expect(page.locator('.qd-rep-meta')).toContainText('المقارنة: من');
  const pl = await csvOf(page, () => page.getByRole('button', { name: 'تصدير CSV' }).click());
  expect(pl.slice(1).split('\r\n')[1]).toBe('قائمة الدخل');
  expect(pl).toContain('صافي الربح');

  await page.getByRole('button', { name: '‹ التقارير المالية' }).click();
  await page.locator('.qd-rep-card[data-report="bs"]').click();
  await expect(page.getByText('الأصول = الالتزامات + حقوق الملكية')).toBeVisible();
  await expect(page.locator('tr.qd-rep-bs-term', { hasText: 'الأصول متداولة' })).toBeVisible();
  await combo(page, 'المقارنة').selectOption('prevy');
  await expect(page.locator('.qd-rep-table thead th')).toHaveCount(3);
  const bs = await csvOf(page, () => page.getByRole('button', { name: 'تصدير CSV' }).click());
  expect(bs).toContain('مجموع الأصول');

  await page.getByRole('button', { name: '‹ التقارير المالية' }).click();
  await page.locator('.qd-rep-card[data-report="ag"]').click();
  await expect(page.getByText(/يطابق رصيد حسابات الذمم المدينة في الدفتر/)).toBeVisible();
  await page.getByRole('button', { name: 'الذمم الدائنة (الموردون)' }).click();
  await expect(page.getByText(/يطابق رصيد حسابات الذمم الدائنة في الدفتر/)).toBeVisible();
  const ag = await csvOf(page, () => page.getByRole('button', { name: 'تصدير CSV' }).click());
  expect(ag).toContain('غير مستحق');
  await page.getByRole('button', { name: 'طباعة A4' }).click();
  await expect(page.locator('.qd-print-sheet.qd-print-report')).toContainText('أعمار الذمم الدائنة');
});

test('CC4 تسوية المصرف: استيراد CSV ومطابقة تلقائية، وسطر عمولة يصير مسودة مصروف، ثم مطابقة يدوية وإنهاء برمز', async ({ page }, info) => {
  const co = await projectCompany(page, info);
  const label = `مصرف التسوية ${stamp}`;
  const [d10, d5, d3, d1] = [await co.day(-10), await co.day(-5), await co.day(-3), await co.day(-1)];
  const bank = await co.treasury('bank', label, 1000, d10);
  await co.cmd('payments.account_voucher', { direction: 'receive', branch: co.branch, date: d3, treasury: bank, account: await co.account('3101001'),
    amount: 200, channel: 'transfer', reference: `REF-${stamp}`, description: 'حوالة واردة' });

  await open(page, '#/accounting/bank');
  await expect(page.getByRole('heading', { name: 'تسوية المصرف' })).toBeVisible();
  await page.getByRole('button', { name: '+ تسوية جديدة' }).click();
  const go = page.getByRole('button', { name: 'بدء التسوية' });
  await combo(page, 'الحساب المصرفي').selectOption(bank);
  await page.getByLabel('بداية الكشف', { exact: true }).fill(d5);
  await page.getByLabel('نهاية الكشف', { exact: true }).fill(co.today);
  await box(page, 'رصيد أول الكشف').fill('1000');
  await box(page, 'رصيد آخر الكشف').pressSequentially('1195');
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page.getByRole('heading', { name: new RegExp(label) })).toBeVisible();

  const csv = `التاريخ,البيان,المرجع,المبلغ\r\n${d3},حوالة واردة,REF-${stamp},200\r\n${d1},عمولة شهرية,,-5\r\n`;
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'استيراد CSV' }).click()]);
  await chooser.setFiles({ name: 'kashf.csv', mimeType: 'text/csv', buffer: Buffer.from(`﻿${csv}`, 'utf8') });
  await expect(page.getByText('2 سطراً صالحاً')).toBeVisible();
  await page.getByRole('button', { name: 'استيراد', exact: true }).click();
  await expect(page.getByText('استُورد 2 سطراً')).toBeVisible();

  await page.getByRole('button', { name: 'مطابقة تلقائية' }).click();
  await expect(page.getByText('طوبق 1 سطراً تلقائياً.')).toBeVisible();
  const fee = page.locator('tr[data-line]', { hasText: 'عمولة شهرية' });
  await expect(page.locator('.qd-bank-summary')).toContainText('سطور كشف غير مسجلة (1)');
  // الفرق صفر هنا لكن سطر العمولة غير مطابَق، فالإنهاء معطل برسالة سببه
  await expect(page.locator('.qd-bank-diff')).toContainText('الفرق صفر، لكن في الكشف 1 سطراً غير مطابَق');
  await expect(page.getByRole('button', { name: 'إنهاء التسوية' })).toBeDisabled();

  // سطر العمولة يصير مسودة مصروف مملوءة من الكشف
  await fee.getByRole('button', { name: 'تسجيل في الدفتر' }).click();
  await expect(combo(page, 'النوع')).toHaveValue('expense');
  await combo(page, 'الحساب المقابل').selectOption(await co.account('5202001'));
  await page.getByRole('button', { name: 'إنشاء المسودة' }).click();
  await expect(page.getByRole('heading', { name: 'حُفظت المسودة' })).toBeVisible();
  await page.getByRole('button', { name: 'البقاء هنا' }).click();
  const draft = await dbQuery("SELECT kind, body FROM app.finance_drafts WHERE company_id = $1 AND body ->> 'treasury' = $2", [co.companyId, bank]);
  expect(draft.map((x) => [x.kind, Number(x.body.net), x.body.settlement])).toEqual([['expense', 5, 'cash']]);

  // الترحيل من صفحة المصروفات طريقه المعتاد (مغطى في الجزء ب)؛ هنا يُرحَّل بالأمر ثم يُطابَق يدوياً
  await co.cmd('expenses.create', { branch: co.branch, date: d1, net: 5, settlement: 'cash', treasury: bank, account: await co.account('5202001'), description: 'عمولة شهرية' });
  await page.reload();
  await page.locator('.qd-bank-acc', { hasText: label }).getByRole('button').first().click();
  await fee.getByRole('checkbox', { name: 'تحديد للمطابقة' }).check();
  if (info.project.name === 'mobile') await page.getByRole('button', { name: 'الدفتر', exact: true }).click();
  await page.locator('tr[data-book]', { hasText: '(5.000)' }).getByRole('checkbox', { name: 'تحديد للمطابقة' }).check();
  await page.getByRole('button', { name: 'مطابقة المحدد' }).click();
  await expect(page.getByText('طوبقت السطور.')).toBeVisible();
  await expect(page.getByText('الفرق صفر، يمكن إنهاء التسوية')).toBeVisible();
  await page.getByRole('button', { name: 'إنهاء التسوية' }).click();
  await expect(page.getByText('أُنهيت التسوية.')).toBeVisible();
  await expect(page.locator('.qd-inv-head .qd-chip')).toHaveText('منتهية');
  await expect(page.getByRole('button', { name: 'إعادة فتح' })).toBeVisible();
});
