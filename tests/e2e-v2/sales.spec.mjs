// R6-6 المبيعات: اختبارات المتصفح لفواتير البيع والعملاء على الحاسوب والجوال.
// - الشاشتان تفتحان بعنوانهما وبلا انكسار أفقي.
// - مسودة مكتب (عبر API) تُفتح من الرابط: تغيير الزبون أو التاريخ يعيد طلب السعر من الخادم (ملاحظة النموذج 4)،
//   وقائمة «طباعة ▾» تُغلق بالنقر خارجها وتطبع المسودة بعلامة «مسودة» (ملاحظة النموذج 3).
// - الترحيل من الواجهة بآجل فوق حد الزبون: نافذة سبب التجاوز ثم فاتورة مرحّلة برقم من تسلسل الفرع.
// - بطاقة الزبون: مدة السداد تُحفظ من الواجهة.
// - شاشة الكاشير على جهاز مسجّل بوردية مفتوحة: مسح صنف، نافذة الدفع تحفظ النص الخام (45.5 و45.500 لا 455)،
//   إتمام بيع نقدي يطبع إيصال 80mm برقم الفاتورة ويفرّغ السلة، و«فتح الدرج بلا بيع» يُسجَّل حدثاً في الوردية.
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

async function call(page, type, payload, expectedVersion) {
  const r = await page.request.post(`/api/v2/companies/${S().companyId}/commands/${type}`, {
    headers: { origin: ORIGIN, 'x-qayd-request': '1' },
    data: { operationId: newOperationId(), version: 1, payload, ...(expectedVersion ? { expectedVersion } : {}) },
  });
  expect(r.status(), `${type}: ${await r.text()}`).toBe(200);
  return r.json();
}
const cmd = async (page, type, payload) => (await call(page, type, payload)).result?.id;

/** صنف جديد بباركود فريد ورصيد افتتاحي في مخزن فرع فعّال: الاختبار مكتفٍ بنفسه، لا يعتمد على أرصدة ملفات أخرى ولا ترتيبها. */
async function stockedLine(page, info, what) {
  const rows = await dbQuery(`SELECT bw.branch_id AS b, bw.warehouse_id AS w
    FROM app.branch_warehouses bw
    JOIN app.branches br ON br.company_id = bw.company_id AND br.id = bw.branch_id
    JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
    WHERE bw.company_id = $1 AND br.status = 'active' AND wh.status = 'active'
    ORDER BY br.created_at, wh.created_at LIMIT 1`, [S().companyId]);
  expect(rows.length, 'مخزن فعّال مربوط بفرع فعّال').toBeGreaterThan(0);
  const { b, w } = rows[0];
  const code = `621${String(Date.now()).slice(-10)}`;
  await cmd(page, 'catalog.create_product', { kind: 'goods', name: tag(info, what), unit: 'قطعة', price: 10, options: [], variants: [{ values: [], barcodes: [code] }] });
  const [{ v }] = await dbQuery('SELECT variant_id AS v FROM app.variant_barcodes WHERE company_id = $1 AND barcode = $2', [S().companyId, code]);
  await cmd(page, 'stock.open', { warehouse: w, lines: [{ variant: v, qty: 20, cost: 4 }] });
  const today = (await dbQuery("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date)::text AS d"))[0].d;
  return { b, w, v, code, today };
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
  const { b, w, v, today } = await stockedLine(page, info, 'صنف مسودة');
  const name = tag(info, 'زبون مبيعات');
  const other = tag(info, 'زبون آخر');
  const cust = await cmd(page, 'parties.create', { kind: 'person', name, roles: ['customer'] });
  // الزبون يُنشأ بلا سقف (NULL)، فيُضبط حده صفراً ليُختبر فعلاً مسار تجاوز الحد ونافذة السبب عند الترحيل.
  await cmd(page, 'credit.set_limit', { party: cust, limit: 0 });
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

test('SA4 الكاشير: مسح صنف ← الدفع بالنص الخام ← بيع يطبع الإيصال ويفرّغ السلة ← فتح الدرج بلا بيع', async ({ page }, info) => {
  test.setTimeout(120_000);
  const company = S().companyId;
  // صنف خاص بهذا الاختبار برصيد في مخزن الفرع، ونقطة بيع على الفرع والمخزن نفسيهما.
  const { b, w, code } = await stockedLine(page, info, 'صنف كاشير');
  const regName = tag(info, 'نقطة مبيعات');
  const reg = (await call(page, 'org.create_register', { branch: b, warehouse: w, name: regName })).result.id;
  await cmd(page, 'treasuries.create', { kind: 'drawer', name: `درج ${regName}`, branch: b, register: reg });
  await cmd(page, 'pins.set', { pin: '583920' });
  const label = tag(info, 'متصفح مبيعات');
  // تنظيف دائم كما في PF6: إغلاق وردية هذه النقطة (من الجهاز وإلا في القاعدة) ثم إلغاء الجهاز،
  // فلا تبقى لسالم وردية مفتوحة تمنع فتح غيرها (وردية واحدة لكل كاشير).
  const cleanup = async () => {
    const shifts = await dbQuery("SELECT id FROM app.pos_shifts WHERE company_id = $1 AND register_id = $2 AND status <> 'closed'", [company, reg]);
    for (const { id } of shifts) {
      const r = await page.request.post('/api/v2/pos/commands/pos.close_shift', {
        headers: { origin: ORIGIN, 'x-qayd-request': '1' }, data: { operationId: newOperationId(), version: 1, payload: { shift: id, count: 0 } },
      }).catch(() => null);
      if (!r || r.status() !== 200) {
        await dbQuery(`UPDATE app.pos_shifts SET status = 'closed', closed_count = 0, expected = 0, close_difference = 0,
          counted_by = opened_by, counted_at = now(), closed_at = now() WHERE company_id = $1 AND id = $2 AND status <> 'closed'`, [company, id]);
      }
    }
    await dbQuery("UPDATE app.devices SET status = 'revoked' WHERE company_id = $1 AND label = $2", [company, label]);
  };
  try {
    const enroll = (await call(page, 'devices.issue_code', { label })).code;
    await open(page, '#/pos');
    await page.getByLabel('رمز التسجيل').fill(enroll);
    await page.getByRole('button', { name: 'سجّل هذا المتصفح' }).click();
    await expect(page.getByText(/سُجّل الجهاز|الجهاز بانتظار الإدارة/)).toBeVisible();
    const [dev] = await dbQuery('SELECT id, version FROM app.devices WHERE company_id = $1 AND label = $2', [company, label]);
    await call(page, 'devices.approve', { device: dev.id, register: reg }, Number(dev.version));
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'افتح شاشة الكاشير' }).click()]);
    await expect(page.locator('.qp-lock')).toBeVisible();
    await page.locator('.qp-op', { hasText: 'سالم' }).click();
    for (const d of '583920') await page.locator('.qp-pad').getByRole('button', { name: d, exact: true }).click();
    await expect(page.locator('.qp-top')).toBeVisible();

    await page.locator('.qp-top').getByRole('tab', { name: 'الوردية والدرج' }).click();
    await page.getByRole('button', { name: 'افتح الوردية' }).click();
    await expect(page.locator('.qp-top').getByRole('tab', { name: 'شاشة البيع' })).toHaveAttribute('aria-selected', 'true');
    const [{ id: shift }] = await dbQuery("SELECT id FROM app.pos_shifts WHERE company_id = $1 AND register_id = $2 AND status = 'open'", [company, reg]);

    // المسح: سطر واحد بسعر الخادم.
    await page.locator('#qp-scan').fill(code);
    await page.locator('#qp-scan').press('Enter');
    if ((await page.locator('.qp-mtabs').filter({ visible: true }).count()) > 0) {
      await expect(page.locator('.qp-mtabs .cnt')).toHaveText('1');
      await page.locator('.qp-mtabs').getByRole('tab', { name: /السلة/ }).click();
    }
    await expect(page.locator('.qp-line')).toHaveCount(1);
    await expect(page.locator('.qp-tot .fp')).not.toHaveText('—');
    await expect(page.locator('.qp-pay')).toHaveAttribute('aria-disabled', 'false');

    // نافذة الدفع (زر «إتمام البيع والطباعة»، ومثله F9): لوحة الأرقام تبني النص الخام.
    await page.locator('.qp-pay').click();
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByRole('heading', { name: 'الدفع' })).toBeVisible();
    const cash = dlg.getByRole('textbox', { name: 'نقد مدفوع' });
    const pad = dlg.locator('.qp-paypad');
    for (const k of '45.5') await pad.getByRole('button', { name: k, exact: true }).click();
    await expect(cash).toHaveValue('45.5');
    for (const k of '00') await pad.getByRole('button', { name: k, exact: true }).click();
    await expect(cash).toHaveValue('45.500');
    await noOverflow(page);

    // الإتمام: فاتورة نقطة بيع مرحّلة، وإيصال 80mm يُطبع برقمها، والسلة تفرغ.
    await dlg.locator('.qp-paydone').click();
    await expect(dlg).toBeHidden();
    await expect.poll(async () => (await dbQuery("SELECT count(*)::int AS n FROM app.sales_invoices WHERE company_id = $1 AND shift_id = $2 AND status = 'posted'", [company, shift]))[0].n).toBe(1);
    // الرقم بصيغة app_private.document_number نفسها، محسوباً هنا: تلك الدالة تقرأ app.company_id() وهو غير مضبوط في اتصال dbQuery.
    const [inv] = await dbQuery(`SELECT b.doc_prefix || '-' || t.prefix || '-' || i.year::text || '-'
        || CASE WHEN i.no >= 1000000 THEN i.no::text ELSE lpad(i.no::text, 6, '0') END AS number, i.channel, i.register_id
      FROM app.sales_invoices i
      JOIN app.branches b ON b.company_id = i.company_id AND b.id = i.branch_id
      JOIN app.document_types t ON t.doc_type = 'invoice'
      WHERE i.company_id = $1 AND i.shift_id = $2 AND i.status = 'posted'`, [company, shift]);
    expect(inv.number, 'رقم الفاتورة').toBeTruthy();
    expect(inv.channel).toBe('pos');
    expect(inv.register_id).toBe(reg);
    await expect.poll(() => page.evaluate(() => window.qdPrinted || 0)).toBe(1);
    const receipt = page.locator('.qd-print-receipt');
    await expect(receipt).toContainText(inv.number);
    await expect(receipt).toContainText('الكاشير: سالم');
    await expect(page.getByText(`تمّ البيع ${inv.number}`)).toBeVisible();
    await expect(page.locator('.qp-line')).toHaveCount(0);
    await noOverflow(page);

    // فتح الدرج بلا بيع من قائمة الأدوات: سبب ثم حدث مسجَّل على الوردية.
    await page.locator('.qp-top').getByRole('button', { name: 'أدوات', exact: true }).click();
    await page.getByRole('menuitem', { name: 'فتح الدرج بلا بيع' }).click();
    const why = page.getByRole('dialog');
    await why.getByRole('textbox', { name: 'سبب فتح الدرج' }).fill('فكّة لزبون');
    await why.getByRole('button', { name: 'سجّل وافتح' }).click();
    await expect(page.getByText('سُجّل فتح الدرج')).toBeVisible();
    const ev = await dbQuery("SELECT reason FROM app.pos_events WHERE company_id = $1 AND shift_id = $2 AND kind = 'drawer_open'", [company, shift]);
    expect(ev.map((x) => x.reason)).toEqual(['فكّة لزبون']);
    await noOverflow(page);
  } finally {
    await cleanup();
  }
});
