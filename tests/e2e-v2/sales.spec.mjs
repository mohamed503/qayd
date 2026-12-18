// R6-6 المبيعات: اختبارات المتصفح لفواتير البيع والعملاء على الحاسوب والجوال.
// - الشاشتان تفتحان بعنوانهما وبلا انكسار أفقي.
// - مسودة مكتب (عبر API) تُفتح من الرابط: تغيير الزبون أو التاريخ يعيد طلب السعر من الخادم (ملاحظة النموذج 4)،
//   وقائمة «طباعة ▾» تُغلق بالنقر خارجها وتطبع المسودة بعلامة «مسودة» (ملاحظة النموذج 3).
// - الترحيل من الواجهة بآجل فوق حد الزبون: نافذة سبب التجاوز ثم فاتورة مرحّلة برقم من تسلسل الفرع.
// - بطاقة الزبون: مدة السداد تُحفظ من الواجهة.
import { test, expect, open, S, dbQuery, settle } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;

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

/** فرع ومخزنه وصنف بلا دفعات ولا تسلسل فيه رصيد. */
async function stockedLine() {
  const rows = await dbQuery(`SELECT bw.branch_id AS b, bw.warehouse_id AS w, v.id AS v
    FROM app.branch_warehouses bw
    JOIN app.stock_balances s ON s.company_id = bw.company_id AND s.warehouse_id = bw.warehouse_id
    JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
    JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
    JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
    WHERE bw.company_id = $1 AND s.on_hand >= 1 AND p.kind = 'goods' AND p.status = 'active' AND NOT p.track_lot AND NOT p.track_serial AND wh.status = 'active'
    ORDER BY s.on_hand DESC LIMIT 1`, [S().companyId]);
  expect(rows.length, 'صنف فيه رصيد في مخزن فرع').toBeGreaterThan(0);
  const today = (await dbQuery("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date)::text AS d"))[0].d;
  return { ...rows[0], today };
}

async function noOverflow(page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, 'انكسار أفقي').toBeLessThanOrEqual(1);
}

for (const [hash, title] of [['#/sales/invoices', 'فواتير البيع'], ['#/sales/customers', 'العملاء']]) {
  test(`SA1 ${title}: تُفتح بعنوانها وبلا انكسار أفقي`, async ({ page }) => {
    await open(page, hash);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await settle(page);
    await noOverflow(page);
  });
}

test('SA2 مسودة المكتب: إعادة التسعير بالزبون والتاريخ، وقائمة الطباعة، والترحيل بتجاوز الحد', async ({ page }, info) => {
  const { b, w, v, today } = await stockedLine();
  const name = tag(info, 'زبون مبيعات');
  const other = tag(info, 'زبون آخر');
  const cust = await cmd(page, 'parties.create', { kind: 'person', name, roles: ['customer'] });
  await cmd(page, 'parties.create', { kind: 'person', name: other, roles: ['customer'] });
  const id = await cmd(page, 'sales.save', { branch: b, warehouse: w, customer: cust, date: today, lines: [{ variant: v, qty: 1, price: 7 }] });

  await open(page, `#/sales/invoices?open=${id}`);
  await expect(page.getByRole('heading', { level: 1, name: /فاتورة بيع \(مسودة\)/ })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'السعر' })).toHaveValue('7');

  // ملاحظة النموذج 4: تغيير الزبون ثم التاريخ يطلب السعر من الخادم من جديد
  let req = page.waitForRequest((r) => r.url().includes('/sales-price?') && r.url().includes(`variant=${v}`));
  await page.getByRole('combobox', { name: 'الزبون' }).selectOption({ label: other });
  expect((await req).url()).not.toContain(`customer=${cust}`);
  req = page.waitForRequest((r) => r.url().includes('/sales-price?') && r.url().includes(`variant=${v}`));
  const yesterday = (await dbQuery("SELECT (((now() AT TIME ZONE 'Africa/Tripoli')::date) - 1)::text AS d"))[0].d;
  await page.getByLabel('التاريخ', { exact: true }).fill(yesterday);
  await page.getByLabel('التاريخ', { exact: true }).dispatchEvent('change');
  expect((await req).url()).toContain(`date=${yesterday}`);
  await page.getByRole('combobox', { name: 'الزبون' }).selectOption({ label: name });

  // ملاحظة النموذج 3: القائمة تُغلق بالنقر خارجها، والمسودة تُطبع بعلامة «مسودة»
  const menuBtn = page.getByRole('button', { name: /طباعة ▾/ });
  await menuBtn.click();
  await expect(page.getByRole('menuitem', { name: 'فاتورة A4' })).toBeVisible();
  await page.getByRole('heading', { level: 1 }).click();
  await expect(page.getByRole('menuitem', { name: 'فاتورة A4' })).toBeHidden();
  await menuBtn.click();
  await page.getByRole('menuitem', { name: 'فاتورة A4' }).click();
  await expect.poll(() => page.evaluate(() => window.qdPrinted || 0)).toBe(1);
  await expect(page.locator('.qd-pi-print')).toContainText('مسودة، ليست فاتورة نهائية');

  // الترحيل: الآجل فوق حد الزبون (صفر) يفتح نافذة سبب التجاوز
  await page.getByRole('button', { name: 'ترحيل', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'رحّل' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('heading', { name: 'تجاوز حد الائتمان' })).toBeVisible();
  await dlg.getByRole('textbox', { name: 'السبب' }).fill('زبون معروف للإدارة');
  await dlg.getByRole('button', { name: 'رحّل بتجاوز' }).click();
  await expect(page.getByText('رُحّلت الفاتورة')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: /فاتورة بيع/ })).toContainText('مرحّلة');
  const row = (await dbQuery('SELECT status, no, channel FROM app.sales_invoices WHERE company_id = $1 AND id = $2', [S().companyId, id]))[0];
  expect(row.status).toBe('posted');
  expect(row.channel).toBe('office');
  expect(Number(row.no)).toBeGreaterThan(0);
  await noOverflow(page);
});

test('SA3 بطاقة الزبون: مدة السداد تُحفظ من الواجهة', async ({ page }, info) => {
  const name = tag(info, 'زبون مدة');
  const cust = await cmd(page, 'parties.create', { kind: 'person', name, roles: ['customer'] });
  await open(page, `#/sales/customers?open=${cust}`);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByText('الافتراضية (')).toBeVisible();
  await page.getByRole('button', { name: 'مدة السداد' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('textbox', { name: 'مدة السداد بالأيام' }).fill('45');
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByText('حُفظت مدة السداد')).toBeVisible();
  await expect(page.getByText('45 يوماً')).toBeVisible();
  const r = await dbQuery("SELECT payment_terms_days FROM app.party_roles WHERE company_id = $1 AND party_id = $2 AND role = 'customer'", [S().companyId, cust]);
  expect(Number(r[0].payment_terms_days)).toBe(45);
  await noOverflow(page);
});
