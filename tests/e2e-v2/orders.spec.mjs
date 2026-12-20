// R6-8 الطلبات والعربون والتوصيل: اختبارات المتصفح على الحاسوب والجوال (النموذج المعتمد R6-8-orders-delivery.html).
// - «الطلبات والتوصيل» و«المناديب والعربون» تفتحان بعنوانهما وبلا انكسار أفقي.
// - طلب واتساب من الشاشة: الهاتف والاسم والصنف والمدينة، يُحفظ «بانتظار التأكيد»، ثم عربون منه يؤكده ويُطبع سنده.
// - التجهيز بالمسح: باركود مجهول يُرفض برسالته، ومسح القطعتين يكمل التجهيز.
// - كشف التسليم للمندوب يُصدر من اللوحة ويُطبع، والشحنة تخرج مع المندوب.
// - التسليم الجزئي عند الباب: قطعة من اثنتين، والباقي يرجع مع المندوب.
// - استلام الراجع بالمسح إلى الفحص، ثم الفحص «سليم» يغلق الطلب.
// - أرصدة المناديب: سطر المطابقة، وعلى الجوال بطاقة المندوب فيها «بضاعة معه» و«المطالبات».
import { test, expect, open, S, dbQuery, settle } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;
let seq = 0;
const phone = () => `091${String((stamp + (seq += 1) * 7919) % 10000000).padStart(7, '0')}`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { window.print = () => { window.qdPrinted = (window.qdPrinted || 0) + 1; }; });
});

async function call(page, type, payload, expectedVersion) {
  const r = await page.request.post(`/api/v2/companies/${S().companyId}/commands/${type}`, {
    headers: { origin: ORIGIN, 'x-qayd-request': '1' },
    data: { operationId: newOperationId(), version: 1, payload, ...(expectedVersion ? { expectedVersion } : {}) },
  });
  expect(r.status(), `${type}: ${await r.text()}`).toBe(200);
  return r.json();
}
const cmd = async (page, type, payload) => {
  const j = await call(page, type, payload);
  return j.result?.id ?? j.id;
};
const printed = (page) => page.evaluate(() => window.qdPrinted || 0);

async function noOverflow(page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, 'انكسار أفقي').toBeLessThanOrEqual(1);
}

/** صنف جديد بباركود فريد ورصيد 20 قطعة، ومندوب وخزنة في الفرع نفسه (مكتفٍ بنفسه). */
async function setup(page, info, what) {
  const rows = await dbQuery(`SELECT bw.branch_id AS b, bw.warehouse_id AS w
    FROM app.branch_warehouses bw
    JOIN app.branches br ON br.company_id = bw.company_id AND br.id = bw.branch_id
    JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
    WHERE bw.company_id = $1 AND br.status = 'active' AND wh.status = 'active' AND wh.kind IN ('sales', 'central')
    ORDER BY br.created_at, wh.created_at LIMIT 1`, [S().companyId]);
  expect(rows.length, 'مخزن بيع فعّال مربوط بفرع فعّال').toBeGreaterThan(0);
  const { b, w } = rows[0];
  const code = `628${String(Date.now()).slice(-10)}`;
  const name = tag(info, what);
  await cmd(page, 'catalog.create_product', { kind: 'goods', name, unit: 'قطعة', price: 10, options: [], variants: [{ values: [], barcodes: [code] }] });
  const [{ v }] = await dbQuery('SELECT variant_id AS v FROM app.variant_barcodes WHERE company_id = $1 AND barcode = $2', [S().companyId, code]);
  await cmd(page, 'stock.open', { warehouse: w, lines: [{ variant: v, qty: 20, cost: 4 }] });
  const courier = await cmd(page, 'courier.set_profile', { name: tag(info, `مندوب ${what}`), phone: phone(), kind: 'private', principal: 'store', mode: 'self',
    fee: 20, refusal_fee: 10, liable: true, branch: b });
  const safe = await cmd(page, 'treasuries.create', { kind: 'safe', name: tag(info, `خزنة ${what}`), branch: b });
  return { b, w, v, code, name, courier, safe };
}

/** طلب توصيل مؤكد بقطعتين، وحتى المرحلة المطلوبة: packed (مجهّز) أو out (مع المندوب). */
async function apiOrder(page, x, upTo = 'reserved') {
  const id = await cmd(page, 'orders.create', { branch: x.b, warehouse: x.w, phone: phone(), name: 'زبونة الاختبار', source: 'whatsapp', lines: [{ variant: x.v, qty: 2 }],
    fulfillment: 'courier', city: 1, area: 'حي الأندلس', street: 'شارع الجرابة', fee: 20, fee_payer: 'customer', courier: x.courier });
  await call(page, 'reservations.confirm', { reservation: id });
  if (upTo === 'reserved') return { id };
  const shipment = await cmd(page, 'shipments.create', { reservation: id, courier: x.courier });
  await call(page, 'shipments.pack', { shipment, scans: [x.code, x.code] });
  if (upTo === 'packed') return { id, shipment };
  await call(page, 'shipments.handover', { courier: x.courier, shipments: [shipment] });
  return { id, shipment };
}
const stageOf = async (id) => (await dbQuery('SELECT stage FROM app.reservations WHERE company_id = $1 AND id = $2', [S().companyId, id]))[0].stage;

for (const [hash, title] of [['#/sales/orders', 'الطلبات والتوصيل'], ['#/sales/couriers', 'المناديب والعربون']]) {
  test(`OR1 ${title}: تُفتح بعنوانها وبلا انكسار أفقي`, async ({ page }) => {
    await open(page, hash);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await settle(page);
    await noOverflow(page);
  });
}

test('OR2 طلب واتساب من الشاشة ثم عربون منه يؤكده ويُطبع سنده', async ({ page }, info) => {
  const x = await setup(page, info, 'طلب الشاشة');
  const ph = phone();
  await open(page, '#/sales/orders');
  await (info.project.name === 'mobile' ? page.locator('.qd-coa-fab', { hasText: '+ طلب' }) : page.locator('.qd-pi-headadd', { hasText: '+ طلب جديد' })).click();
  const dlg = page.getByRole('dialog');
  const br = dlg.getByRole('combobox', { name: 'الفرع', exact: true });
  if (await br.count()) await br.selectOption(x.b);
  const wh = dlg.getByRole('combobox', { name: 'المخزن', exact: true });
  if (await wh.count()) await wh.selectOption(x.w);
  await dlg.getByLabel('هاتف الزبون').fill(ph);
  await dlg.getByLabel('اسم الزبون').fill(tag(info, 'زبونة'));
  await dlg.getByRole('combobox', { name: 'المصدر' }).selectOption('whatsapp');
  await dlg.getByRole('button', { name: /أضف أصنافاً/ }).click();
  const pick = page.getByRole('dialog').last();
  await pick.getByLabel('بحث').fill(x.name);
  await expect(pick.locator('.qd-pick-row')).toHaveCount(1);
  await pick.getByLabel(`اختيار ${x.name}`).check();
  await pick.getByRole('button', { name: 'إدراج المختار' }).click();
  await expect(dlg.locator('.qd-or-nlines').getByText(x.name, { exact: true })).toBeVisible();
  await dlg.getByRole('combobox', { name: 'المدينة' }).selectOption({ index: 1 });
  await dlg.getByLabel('المنطقة').fill('حي الأندلس');
  await dlg.getByRole('combobox', { name: 'المندوب' }).selectOption(x.courier);
  await dlg.getByRole('button', { name: 'احفظ بانتظار التأكيد' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^طلب / })).toBeVisible();
  await expect(page.getByText('بانتظار التأكيد').first()).toBeVisible();
  const [o] = await dbQuery(`SELECT r.id, r.source, r.stage FROM app.reservations r JOIN app.customers c ON c.company_id = r.company_id AND c.party_id = r.customer_id
    WHERE r.company_id = $1 AND c.phone = $2`, [S().companyId, `+218${ph.slice(1)}`]);
  expect(o).toMatchObject({ source: 'whatsapp', stage: 'pending' });

  const before = await printed(page);
  await page.getByRole('button', { name: 'اقبض عربوناً' }).click();
  const dd = page.getByRole('dialog');
  await dd.getByLabel('مبلغ العربون').fill('15');
  await dd.getByRole('combobox', { name: 'الخزينة' }).selectOption(x.safe);
  await dd.getByRole('button', { name: 'اقبض واطبع السند' }).click();
  await expect(page.getByText('15.000 د.ل').first()).toBeVisible();
  expect(await printed(page)).toBeGreaterThan(before);
  const [r] = await dbQuery('SELECT stage, deposit_balance FROM app.reservations WHERE company_id = $1 AND id = $2', [S().companyId, o.id]);
  expect(r.stage).toBe('reserved');
  expect(Number(r.deposit_balance)).toBe(15);
  await noOverflow(page);
});

test('OR3 التجهيز بالمسح: المجهول يُرفض، ومسح القطعتين يكمل التجهيز', async ({ page }, info) => {
  const x = await setup(page, info, 'تجهيز');
  const { id } = await apiOrder(page, x);
  await open(page, `#/sales/orders?open=${id}`);
  await page.getByRole('button', { name: 'إلى التجهيز' }).click();
  const scan = page.getByLabel('مسح للتجهيز');
  await expect(scan).toBeVisible();
  await scan.fill('0000000000000');
  await scan.press('Enter');
  await expect(page.getByText('لا صنف ولا رقم تسلسلي بهذا الباركود.')).toBeVisible();
  await scan.fill(x.code);
  await scan.press('Enter');
  await expect(page.getByText('1/2')).toBeVisible();
  await page.getByLabel('مسح للتجهيز').fill(x.code);
  await page.getByLabel('مسح للتجهيز').press('Enter');
  await expect(page.getByText('اكتمل التجهيز: الشحنة جاهزة لكشف التسليم.')).toBeVisible();
  const [s] = await dbQuery('SELECT status FROM app.shipments WHERE company_id = $1 AND reservation_id = $2', [S().companyId, id]);
  expect(s.status).toBe('packed');
  await noOverflow(page);
});

test('OR4 كشف التسليم من اللوحة يُطبع والشحنة تخرج مع المندوب', async ({ page }, info) => {
  const x = await setup(page, info, 'كشف');
  const { id, shipment } = await apiOrder(page, x, 'packed');
  await open(page, '#/sales/orders?stage=packing');
  await page.getByRole('button', { name: /كشف تسليم للمندوب/ }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('combobox', { name: 'المندوب' }).selectOption(x.courier);
  await expect(dlg.getByLabel(/^ضمّ /)).toHaveCount(1);
  const before = await printed(page);
  await dlg.getByRole('button', { name: 'أصدر الكشف وسلّم' }).click();
  await expect(page.getByText('صدر كشف التسليم وخرجت الشحنات مع المندوب')).toBeVisible();
  await expect.poll(() => printed(page)).toBeGreaterThan(before);
  const [s] = await dbQuery('SELECT status, manifest_id FROM app.shipments WHERE company_id = $1 AND id = $2', [S().companyId, shipment]);
  expect(s.status).toBe('out');
  expect(s.manifest_id).toBeTruthy();
  expect(await stageOf(id)).toBe('out');
});

test('OR5 تسليم جزئي عند الباب: قطعة من اثنتين، والباقي يرجع مع المندوب', async ({ page }, info) => {
  const x = await setup(page, info, 'جزئي');
  const { id, shipment } = await apiOrder(page, x, 'out');
  await open(page, `#/sales/orders?open=${id}`);
  await page.getByRole('button', { name: 'تسليم جزئي عند الباب' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('button', { name: `زد ${x.name}` }).click();
  await dlg.getByRole('button', { name: 'اعتمد التسليم الجزئي' }).click();
  await expect(page.getByText(/سُجّل التسليم وصدرت الفاتورة/)).toBeVisible();
  const [l] = await dbQuery('SELECT delivered, packed FROM app.shipment_lines WHERE company_id = $1 AND shipment_id = $2', [S().companyId, shipment]);
  expect(Number(l.delivered)).toBe(1);
  expect(await stageOf(id)).toBe('returning');
  await noOverflow(page);
});

test('OR6 استلام الراجع بالمسح إلى الفحص، ثم الفحص «سليم» يغلق الطلب', async ({ page }, info) => {
  const x = await setup(page, info, 'راجع');
  const { id, shipment } = await apiOrder(page, x, 'out');
  await call(page, 'shipments.deliver', { shipment, lines: [{ line: 1, qty: 1 }] });
  await open(page, `#/sales/orders?open=${id}`);
  await page.getByRole('button', { name: /استلم الراجع إلى الفحص/ }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('مسح الراجع').fill(x.code);
  await dlg.getByLabel('مسح الراجع').press('Enter');
  await expect(dlg.getByText('ممسوح: 1')).toBeVisible();
  await dlg.getByRole('button', { name: 'استلم إلى الفحص' }).click();
  await expect(page.getByText(/استُلم الراجع إلى مخزن الفحص/)).toBeVisible();
  await page.getByRole('button', { name: /^افحص / }).click();
  const di = page.getByRole('dialog');
  await expect(di.getByRole('radio', { name: /سليم/ })).toBeChecked();
  await di.getByRole('button', { name: 'سجّل القرار' }).click();
  await expect(page.getByText('سُجّل قرار الفحص')).toBeVisible();
  expect(await stageOf(id)).toBe('closed');
});

test('OR7 أرصدة المناديب: سطر المطابقة، وبطاقة المندوب على الجوال فيها «بضاعة معه» و«المطالبات»', async ({ page }, info) => {
  const x = await setup(page, info, 'أرصدة');
  const { shipment } = await apiOrder(page, x, 'out');
  await call(page, 'shipments.deliver', { shipment });
  await open(page, '#/sales/couriers');
  await expect(page.getByRole('heading', { level: 1, name: 'المناديب والعربون' })).toBeVisible();
  await expect(page.getByText('مطابق ✓')).toBeVisible();
  const cname = tag(info, 'مندوب أرصدة');
  if (info.project.name === 'mobile') {
    const card = page.locator('.qd-or-ccards').getByRole('region', { name: cname });
    await expect(card).toBeVisible();
    await expect(card.getByText('بضاعة معه')).toBeVisible();
    await expect(card.getByText('المطالبات')).toBeVisible();
    await expect(page.locator('.qd-or-ctable')).toBeHidden();
  } else {
    const row = page.locator('.qd-or-ctable tr', { hasText: cname });
    await expect(row).toBeVisible();
    await expect(row.getByText('40.000')).toBeVisible(); // التحصيل: قطعتان × 10 + رسم 20 على الزبون، والمحل أصيل
  }
  await settle(page);
  await noOverflow(page);
});
