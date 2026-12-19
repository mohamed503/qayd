// R6-7 المرتجع: اختبارات المتصفح لمرتجع المكتب والكاشير والفحص والسياسة، على الحاسوب والجوال.
// - شاشتا «مرتجعات المبيعات» و«فحص المرتجعات» تفتحان بعنوانهما وبلا انكسار أفقي.
// - مرتجع المكتب من فاتورة آجلة مرحّلة (زر «مرتجع» على الفاتورة): الكمية من المتبقي، والترحيل يخفّض الآجل أولاً (R8)،
//   والمستند المرحّل يُطبع إشعاراً دائناً A4.
// - الفحص: سطر المرتجع ينتظر في «فحص المرتجعات»، وقرار «سليم» يعيده لمخزن البيع ويختفي من القائمة.
// - سياسة المرتجع: المهلة تُحفظ من النافذة، وفئة تُجعل «لا يُرجع».
// - الكاشير: بيع نقدي ثم «أدوات ← المرتجع والاستبدال» بآخر إيصال: سطر بكمية 1، والتأكيد يرد نقداً ويطبع «إيصال مرتجع».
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

/** صنف جديد بباركود فريد ورصيد افتتاحي في مخزن فرع فعّال (مكتفٍ بنفسه). */
async function stockedLine(page, info, what) {
  const rows = await dbQuery(`SELECT bw.branch_id AS b, bw.warehouse_id AS w
    FROM app.branch_warehouses bw
    JOIN app.branches br ON br.company_id = bw.company_id AND br.id = bw.branch_id
    JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
    WHERE bw.company_id = $1 AND br.status = 'active' AND wh.status = 'active' AND wh.kind <> 'quarantine'
    ORDER BY br.created_at, wh.created_at LIMIT 1`, [S().companyId]);
  expect(rows.length, 'مخزن فعّال مربوط بفرع فعّال').toBeGreaterThan(0);
  const { b, w } = rows[0];
  const code = `627${String(Date.now()).slice(-10)}`;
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

/** فاتورة مكتب آجلة مرحّلة بسطر واحد (3 قطع بسعر 10). */
async function creditInvoice(page, info, what) {
  const line = await stockedLine(page, info, what);
  const cust = await cmd(page, 'parties.create', { kind: 'person', name: tag(info, `زبون ${what}`), roles: ['customer'] });
  const id = await cmd(page, 'sales.save', { branch: line.b, warehouse: line.w, customer: cust, date: line.today, lines: [{ variant: line.v, qty: 3, price: 10 }] });
  const [{ version }] = await dbQuery('SELECT version FROM app.sales_invoices WHERE company_id = $1 AND id = $2', [S().companyId, id]);
  await call(page, 'sales.post', { invoice: id, version: Number(version) });
  return { ...line, cust, id };
}

for (const [hash, title] of [['#/sales/returns', 'مرتجعات المبيعات'], ['#/inventory/inspection', 'فحص المرتجعات']]) {
  test(`RT1 ${title}: تُفتح بعنوانها وبلا انكسار أفقي`, async ({ page }) => {
    await open(page, hash);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await settle(page);
    await noOverflow(page);
  });
}

test('RT2 مرتجع المكتب من فاتورة آجلة: الكمية من المتبقي، ويُخفَّض الآجل، ويُطبع إشعاراً دائناً، ثم يُفحص سليماً', async ({ page }, info) => {
  test.setTimeout(90_000);
  const company = S().companyId;
  const inv = await creditInvoice(page, info, 'مرتجع مكتب');
  await open(page, `#/sales/invoices?open=${inv.id}`);
  await page.getByRole('button', { name: 'مرتجع', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /مرتجع جديد من المكتب/ })).toBeVisible();
  await expect(page.getByText(/داخل المهلة/)).toBeVisible();
  const q = page.getByRole('textbox', { name: /كمية إرجاع/ });
  await q.fill('9');
  await q.press('Tab');
  await expect(q).toHaveValue('3'); // لا تتجاوز المتبقي
  await q.fill('1');
  await q.press('Tab');
  await page.getByRole('combobox', { name: 'طريقة الاسترداد' }).selectOption('store_credit');
  await noOverflow(page);
  await page.getByRole('button', { name: 'ترحيل', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'رحّل' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /مرتجع مبيعات/ })).toBeVisible();
  const [r] = await dbQuery("SELECT id, status, credit, store_credit, cash, branch_id FROM app.sales_returns WHERE company_id = $1 AND invoice_id = $2", [company, inv.id]);
  expect(r.status).toBe('posted');
  expect(Number(r.credit)).toBe(10); // R8: الآجل غير المسدد يُخفَّض أولاً
  expect(Number(r.store_credit)).toBe(0);
  expect(Number(r.cash)).toBe(0);
  expect(r.branch_id).toBe(inv.b);
  await page.getByRole('button', { name: /إشعار دائن A4/ }).click();
  await expect.poll(() => page.evaluate(() => window.qdPrinted || 0)).toBe(1);
  await expect(page.locator('.qd-print-active')).toContainText('إشعار دائن');

  // الفحص: السطر ينتظر، وقرار «سليم» يعيده لمخزن البيع
  await open(page, '#/inventory/inspection');
  const card = page.locator('.qd-sr-q', { hasText: tag(info, 'مرتجع مكتب') });
  await expect(card).toBeVisible();
  await noOverflow(page);
  await card.getByRole('button', { name: 'افحص' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('radio', { name: /سليم/ }).check();
  await dlg.getByRole('button', { name: 'سجّل القرار' }).click();
  await expect(page.getByText('سُجّل قرار الفحص')).toBeVisible();
  await expect(card).toHaveCount(0);
  const ins = await dbQuery('SELECT decision, base_qty FROM app.return_inspections WHERE company_id = $1 AND return_id = $2', [company, r.id]);
  expect(ins.map((x) => [x.decision, Number(x.base_qty)])).toEqual([['sound', 1]]);
});

test('RT3 سياسة المرتجع: المهلة تُحفظ، والفئة تُجعل «لا يُرجع»', async ({ page }, info) => {
  const company = S().companyId;
  const catName = tag(info, 'فئة لا ترجع');
  await cmd(page, 'catalog.create_category', { name: catName });
  await open(page, '#/sales/returns');
  await page.getByRole('button', { name: /سياسة المرتجع/ }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('textbox', { name: 'مهلة المرتجع بالأيام' }).fill('21');
  await dlg.getByRole('button', { name: 'احفظ المهلتين' }).click();
  await expect(page.getByText('حُفظت المهلتان')).toBeVisible();
  await dlg.getByRole('checkbox', { name: `${catName} قابلة للإرجاع` }).uncheck();
  await expect(dlg.locator('.qd-sr-cat', { hasText: catName }).getByText('لا يُرجع')).toBeVisible();
  const [p] = await dbQuery('SELECT return_days FROM app.return_policies WHERE company_id = $1', [company]);
  expect(Number(p.return_days)).toBe(21);
  const [c] = await dbQuery('SELECT returnable FROM app.categories WHERE company_id = $1 AND name = $2', [company, catName]);
  expect(c.returnable).toBe(false);
  await dlg.getByRole('textbox', { name: 'مهلة المرتجع بالأيام' }).fill('14');
  await dlg.getByRole('button', { name: 'احفظ المهلتين' }).click();
  await expect(page.getByText('حُفظت المهلتان')).toBeVisible();
});

test('RT4 الكاشير: بيع نقدي ثم مرتجع من «أدوات» بآخر إيصال يرد نقداً ويطبع إيصال المرتجع', async ({ page }, info) => {
  test.setTimeout(120_000);
  const company = S().companyId;
  const { b, w, code } = await stockedLine(page, info, 'صنف مرتجع كاشير');
  const regName = tag(info, 'نقطة مرتجع');
  const reg = (await call(page, 'org.create_register', { branch: b, warehouse: w, name: regName })).result.id;
  await cmd(page, 'treasuries.create', { kind: 'drawer', name: `درج ${regName}`, branch: b, register: reg });
  await cmd(page, 'pins.set', { pin: '583920' });
  const label = tag(info, 'متصفح مرتجع');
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

    // بيع نقدي بقطعتين
    await page.locator('#qp-scan').fill(`2*${code}`);
    await page.locator('#qp-scan').press('Enter');
    if ((await page.locator('.qp-mtabs').filter({ visible: true }).count()) > 0) await page.locator('.qp-mtabs').getByRole('tab', { name: /السلة/ }).click();
    await expect(page.locator('.qp-tot .fp')).not.toHaveText('—');
    await page.locator('.qp-pay').click();
    const pay = page.getByRole('dialog');
    await pay.getByRole('button', { name: 'المستحق' }).click();
    await pay.locator('.qp-paydone').click();
    await expect(pay).toBeHidden();
    await expect(page.getByText(/تمّ البيع/)).toBeVisible();

    // المرتجع من «أدوات» بآخر إيصال: قطعة واحدة نقداً
    await page.locator('.qp-top').getByRole('button', { name: 'أدوات', exact: true }).click();
    await page.getByRole('menuitem', { name: /المرتجع والاستبدال/ }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByRole('button', { name: /آخر إيصال/ }).click();
    await expect(dlg.getByText(/داخل المهلة/)).toBeVisible();
    await dlg.getByRole('button', { name: /^زد / }).click();
    await expect(dlg.locator('.qp-rl.on')).toHaveCount(1);
    await noOverflow(page);
    await dlg.getByRole('button', { name: 'أكّد المرتجع' }).click();
    await expect(page.getByText(/تمّ المرتجع/)).toBeVisible();
    const [ret] = await dbQuery("SELECT cash, rounding, channel, shift_id FROM app.sales_returns WHERE company_id = $1 AND shift_id = $2 AND status = 'posted'", [company, shift]);
    expect(ret.channel).toBe('pos');
    expect(Number(ret.cash) - Number(ret.rounding)).toBe(10);
    await expect(page.locator('.qd-print-receipt')).toContainText('إيصال مرتجع');
  } finally {
    await cleanup();
  }
});
