// R6-4 الجزء أ: اختبارات المتصفح لصفحتي الموردين وفواتير الشراء حسب النموذج المعتمد وملاحظات المالك (14-12-2026).
// تعمل على شركة العرض (S().companyId) بجلسة المالك، وكل ما يُنشأ يحمل اسماً فريداً بالوقت واسم المشروع (desktop وmobile).
// التحقق بالرمز: جلسة المالك تُعلَّم موثقة في القاعدة ثم تُعاد كما كانت بعد كل اختبار (كما في accounting-b وaccounting-c).
// window.print مستبدلة بعدّاد. لم يُشغَّل في بيئة السحابة (لا متصفح فيها)؛
// يُشغَّل محلياً بـ npx playwright test -c playwright.v2.config.mjs tests/e2e-v2/purchases-a.spec.mjs.
import { test, expect, open, S, dbQuery } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;
const mobile = (info) => info.project.name === 'mobile';

let saved = [];
test.beforeEach(async ({ page }) => {
  saved = await dbQuery(`SELECT id, mfa_at, reauth_at FROM app.sessions
    WHERE revoked_at IS NULL AND NOT pending_mfa AND user_id = (SELECT user_id FROM app.user_identities WHERE subject = $1)`, [S().users.owner.email]);
  await dbQuery('UPDATE app.sessions SET mfa_at = now(), reauth_at = now() WHERE id = ANY($1::uuid[])', [saved.map((x) => x.id)]);
  await page.addInitScript(() => { window.print = () => { window.qdPrinted = (window.qdPrinted || 0) + 1; }; });
});
test.afterEach(async () => {
  for (const x of saved) await dbQuery('UPDATE app.sessions SET mfa_at = $2, reauth_at = $3 WHERE id = $1', [x.id, x.mfa_at, x.reauth_at]);
  saved = [];
});

async function cmd(page, type, payload) {
  const r = await page.request.post(`/api/v2/companies/${S().companyId}/commands/${type}`, {
    headers: { origin: ORIGIN, 'x-qayd-request': '1' },
    data: { operationId: newOperationId(), version: 1, payload },
  });
  expect(r.status(), `${type}: ${await r.text()}`).toBe(200);
  return (await r.json()).result?.id;
}

const supplier = (page, name) => cmd(page, 'parties.create', { kind: 'organization', name, roles: ['supplier'] });

/** زر الإضافة: في رأس الصفحة على الحاسوب، وعائماً على الجوال. */
const addButton = (page, info, label) => (mobile(info) ? page.locator('.qd-coa-fab', { hasText: label }) : page.locator('.qd-pi-headadd', { hasText: label }));

/** فاتورة جديدة بمورد وصنف تجريبي بسعر، من الواجهة. */
async function newInvoice(page, info, { supplierName, supplierNo, item = 'صنف تجريبي 002', price = '7.5' }) {
  await open(page, '#/purchases/invoices');
  await expect(page.getByRole('heading', { name: 'فواتير الشراء' })).toBeVisible();
  await addButton(page, info, '+ فاتورة شراء').click();
  await page.getByRole('combobox', { name: 'المورد', exact: true }).selectOption({ label: supplierName });
  if (supplierNo) {
    const no = page.getByRole('textbox', { name: 'رقم فاتورة المورد', exact: true });
    await no.fill(supplierNo);
    await no.blur();
  }
  const entry = page.locator('#enName');
  await entry.fill(item);
  await expect(page.locator('.qd-inv-aci').first()).toBeVisible();
  await entry.press('Enter');
  const price$ = page.getByRole('textbox', { name: 'السعر', exact: true }).first();
  await expect(price$).toBeFocused();
  await price$.fill(price);
  await price$.press('Enter');
}

test('PA-UI1 الموردون: إضافة مورد بزر الرأس أو العائم، وملفه بمدة السداد', async ({ page }, info) => {
  const name = tag(info, 'مورد الواجهة');
  await open(page, '#/purchases/suppliers');
  await expect(page.getByRole('heading', { name: 'الموردون' })).toBeVisible();
  if (mobile(info)) await expect(page.locator('.qd-pi-headadd')).toBeHidden();
  await addButton(page, info, '+ مورد').click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('textbox', { name: 'اسم المورد', exact: true }).fill(name);
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByText('أُضيف المورد.')).toBeVisible();
  await page.getByRole('cell', { name, exact: true }).click();
  await expect(page.getByRole('dialog').getByText('الرصيد المستحق')).toBeVisible();
  await page.getByRole('dialog').getByRole('textbox', { name: 'مدة السداد بالأيام', exact: true }).fill('30');
  await page.getByRole('dialog').getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByText('حُفظ ملف المورد.')).toBeVisible();
  const row = await dbQuery(`SELECT s.payment_terms_days FROM app.supplier_profiles s JOIN app.parties p ON p.company_id = s.company_id AND p.id = s.party_id
    WHERE p.company_id = $1 AND p.name = $2`, [S().companyId, name]);
  expect(row[0].payment_terms_days).toBe(30);
});

test('PA-UI2 فاتورة شراء: إدخال سريع، حفظ Ctrl+S، ترحيل Ctrl+Enter، رقم وقيد وطباعة', async ({ page }, info) => {
  const sName = tag(info, 'مورد الترحيل');
  await supplier(page, sName);
  await newInvoice(page, info, { supplierName: sName, supplierNo: `INV-${stamp}-${info.project.name}` });
  // ملخص المورد تحت حقله
  await expect(page.locator('.qd-pi-sum')).toContainText('الرصيد المستحق');
  // الإجمالي: 1 × 7.5
  await expect(page.locator('.qd-pi-tbar')).toContainText('7.5');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('حُفظت المسودة.')).toBeVisible();
  await page.keyboard.press('Control+Enter');
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('heading', { name: 'ترحيل فاتورة الشراء' })).toBeVisible();
  await dlg.getByRole('button', { name: 'ترحيل' }).click();
  await expect(page.getByText('رُحّلت الفاتورة.')).toBeVisible();
  await expect(page.locator('.qd-pi-ttl')).toContainText('مُرحَّلة');
  await expect(page.locator('.qd-pi-ttl .qd-code')).toBeVisible();
  // الأزرار الذكية بعدّاد: على الجوال داخل «المزيد»
  if (mobile(info)) {
    await expect(page.locator('.qd-pi-kbd').first()).toBeHidden();
    await page.locator('.qd-pi-more').getByRole('button', { name: 'المزيد ▾' }).click();
    await page.locator('.qd-pi-more').getByRole('menuitem', { name: /^القيد \(/ }).click();
  } else {
    await page.locator('.qd-pi-tools').getByRole('button', { name: /^القيد \(/ }).click();
  }
  await expect(page.getByRole('heading', { name: /^القيود \(/ })).toBeVisible();
  // الطباعة: إذن استلام بدون أسعار
  const menuRoot = mobile(info) ? page.locator('.qd-pi-more') : page.locator('.qd-pi-sec .qd-pi-menuwrap');
  await menuRoot.getByRole('button').first().click();
  await menuRoot.getByRole('menuitem', { name: /إذن استلام بدون أسعار/ }).click();
  await expect.poll(() => page.evaluate(() => window.qdPrinted || 0)).toBeGreaterThan(0);
  const inv = await dbQuery(`SELECT i.status, i.no FROM app.purchase_invoices i JOIN app.parties p ON p.company_id = i.company_id AND p.id = i.supplier_id
    WHERE i.company_id = $1 AND p.name = $2`, [S().companyId, sName]);
  expect(inv).toHaveLength(1);
  expect(inv[0].status).toBe('posted');
  expect(inv[0].no).not.toBeNull();
});

test('PA-UI3 رقم فاتورة المورد المكرر يُنبَّه ويمنع الترحيل، و⚙ يضيف عمود البونص للمستخدم', async ({ page }, info) => {
  const sName = tag(info, 'مورد التكرار');
  const no = `DUP-${stamp}-${info.project.name}`;
  const sid = await supplier(page, sName);
  // فاتورة مُرحَّلة سابقة برقم المورد نفسه، عبر API
  const branch = (await dbQuery("SELECT id FROM app.branches WHERE company_id = $1 AND name = 'طرابلس'", [S().companyId]))[0].id;
  const wh = (await dbQuery("SELECT id FROM app.warehouses WHERE company_id = $1 AND name = 'المخزن الرئيسي'", [S().companyId]))[0].id;
  const variant = (await dbQuery(`SELECT v.id FROM app.product_variants v JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
    WHERE p.company_id = $1 AND p.name = 'صنف تجريبي 003'`, [S().companyId]))[0].id;
  const date = (await dbQuery("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d"))[0].d;
  const id = await cmd(page, 'purchases.save', { branch, warehouse: wh, supplier: sid, date, currency: 'LYD', supplier_no: no, settlement: 'credit', lines: [{ variant, qty: 1, price: 3 }] });
  await cmd(page, 'purchases.post', { invoice: id, version: 1 });

  await newInvoice(page, info, { supplierName: sName, supplierNo: no.toLowerCase() });
  await expect(page.locator('.qd-pi-dup')).toContainText('مكرر');
  await expect(page.locator('[data-post]')).toBeDisabled();

  // ⚙: عمود البونص يُضاف ويُحفظ لهذا المستخدم
  await page.getByRole('button', { name: 'تخصيص الأعمدة' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('checkbox', { name: 'البونص (مجاني)' }).check();
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByText('حُفظت الأعمدة.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'البونص', exact: true }).first()).toBeVisible();
  const prefs = await dbQuery(`SELECT p.prefs FROM app.user_ui_prefs p WHERE p.company_id = $1 AND p.screen = 'purchases.lines'
    AND p.user_id = (SELECT user_id FROM app.user_identities WHERE subject = $2)`, [S().companyId, S().users.owner.email]);
  expect(prefs[0].prefs.columns).toContain('bonus');
  // زر المنتقي المفلتر بجانب حقل الإدخال
  await expect(page.locator('.qd-pi-ipk')).toBeVisible();
});
