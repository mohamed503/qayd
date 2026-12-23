// R6-8B تشغيل 3PL: اختبارات المتصفح على الحاسوب والجوال.
// - إنشاء شركة 3PL من شاشة «المناديب والعربون» وظهور شارة 3PL ومخزني التخزين والفحص في التفاصيل.
// - دورة شحنة 3PL كاملة من بطاقة الطلب: «إنشاء شحنة 3PL» ← «صرف من 3PL» بالبوليصة (بلا باركود ولا كشف) ← «سُلِّم كاملاً».
// - التسليم الجزئي لـ3PL ثم استلام الراجع بالكمية إلى «فحص 3PL» ثم الفحص «سليم» وإعادته إلى «تخزين 3PL».
// - اختيار شركة 3PL في «طلب جديد» يختار مخزن التخزين لديها تلقائياً وبلا انكسار أفقي.
import { test, expect, open, S, dbQuery, settle } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;
let seq = 0;
const phone = () => `092${String((stamp + (seq += 1) * 7919) % 10000000).padStart(7, '0')}`;

async function call(page, type, payload) {
  const r = await page.request.post(`/api/v2/companies/${S().companyId}/commands/${type}`, {
    headers: { origin: ORIGIN, 'x-qayd-request': '1' },
    data: { operationId: newOperationId(), version: 1, payload },
  });
  expect(r.status(), `${type}: ${await r.text()}`).toBe(200);
  return r.json();
}
const cmd = async (page, type, payload) => {
  const j = await call(page, type, payload);
  return j.result?.id ?? j.id;
};

async function noOverflow(page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, 'انكسار أفقي').toBeLessThanOrEqual(1);
}

async function setup3pl(page, info, what) {
  const rows = await dbQuery(`SELECT bw.branch_id AS b, bw.warehouse_id AS w
    FROM app.branch_warehouses bw
    JOIN app.branches br ON br.company_id = bw.company_id AND br.id = bw.branch_id
    JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
    WHERE bw.company_id = $1 AND br.status = 'active' AND wh.status = 'active' AND wh.kind IN ('sales', 'central')
    ORDER BY br.created_at, wh.created_at LIMIT 1`, [S().companyId]);
  expect(rows.length).toBeGreaterThan(0);
  const { b, w } = rows[0];
  const courierName = tag(info, `فانكس ${what}`);
  const courier = await cmd(page, 'courier.set_profile', {
    name: courierName, phone: phone(), kind: 'company', principal: 'courier', mode: '3pl',
    fee: 20, refusal_fee: 10, liable: true, branch: b,
  });
  const [cp] = await dbQuery('SELECT storage_warehouse_id AS storage, quarantine_3pl_id AS quarantine FROM app.courier_profiles WHERE company_id = $1 AND party_id = $2', [S().companyId, courier]);
  const code = `629${String(Date.now() + (seq += 1)).slice(-10)}`;
  const prodName = tag(info, `صنف ${what}`);
  await cmd(page, 'catalog.create_product', { kind: 'goods', name: prodName, unit: 'قطعة', price: 100, options: [], variants: [{ values: [], barcodes: [code] }] });
  const [{ v }] = await dbQuery('SELECT variant_id AS v FROM app.variant_barcodes WHERE company_id = $1 AND barcode = $2', [S().companyId, code]);
  await cmd(page, 'stock.open', { warehouse: cp.storage, lines: [{ variant: v, qty: 10, cost: 50 }] });
  return { b, w, courier, courierName, storage: cp.storage, quarantine: cp.quarantine, v, prodName, code };
}

test('TPL-UI1 إنشاء شركة 3PL من شاشة المناديب وعرض مخزني التخزين والفحص في التفاصيل', async ({ page }, info) => {
  await open(page, '#/sales/couriers');
  await expect(page.getByRole('heading', { level: 1, name: 'المناديب والعربون' })).toBeVisible();
  const cName = tag(info, 'شركة توصيل شاشة');
  await (info.project.name === 'mobile' ? page.locator('.qd-coa-fab', { hasText: '+ مندوب' }) : page.locator('.qd-pi-headadd', { hasText: '+ مندوب' })).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('الاسم').fill(cName);
  await dlg.getByLabel('الهاتف').fill(phone());
  await dlg.getByRole('combobox', { name: 'النوع' }).selectOption('company');
  await dlg.getByRole('combobox', { name: 'مكان تخزين البضاعة' }).selectOption('3pl');
  await expect(dlg.getByText(/مخزناً لبضاعتك عند الشركة/)).toBeVisible();
  await dlg.getByRole('button', { name: 'احفظ' }).click();
  await expect(dlg).toBeHidden();

  const rowOrCard = info.project.name === 'mobile'
    ? page.locator('.qd-or-ccards section', { hasText: cName })
    : page.locator('.qd-or-ctable tbody tr', { hasText: cName });
  await expect(rowOrCard).toBeVisible();
  await expect(rowOrCard.getByText('تخزين لديها', { exact: true })).toBeVisible();
  await settle(page);
  await noOverflow(page);

  await rowOrCard.getByRole('button', { name: 'التفاصيل' }).click();
  const det = page.getByRole('dialog');
  await expect(det.getByRole('heading', { name: 'مخزونك لدى الشركة' })).toBeVisible();
  await expect(det.getByRole('heading', { name: 'راجع بانتظار الفحص لدى الشركة' })).toBeVisible();
  await expect(det.getByRole('button', { name: 'إرسال بضاعة للشركة' })).toBeVisible();
  await det.getByRole('button', { name: 'إغلاق' }).click();
});

test('TPL-UI2 دورة شحنة 3PL من بطاقة الطلب: إنشاء شحنة 3PL ← صرف من 3PL بالبوليصة ← تسليم كامل', async ({ page }, info) => {
  const x = await setup3pl(page, info, 'دورة كاملة');
  const orderId = await cmd(page, 'orders.create', {
    branch: x.b, warehouse: x.storage, phone: phone(), name: 'زبون توصيل', source: 'whatsapp',
    lines: [{ variant: x.v, qty: 1 }], fulfillment: 'courier', city: 1, area: 'حي الأندلس', street: 'شارع النصر',
    fee: 20, fee_payer: 'customer', courier: x.courier,
  });
  await call(page, 'reservations.confirm', { reservation: orderId });

  await open(page, `#/sales/orders?open=${orderId}`);
  await expect(page.getByRole('button', { name: 'تجهيز لدى الشركة' })).toBeVisible();
  await page.getByRole('button', { name: 'تجهيز لدى الشركة' }).click();

  await expect(page.getByRole('heading', { name: /إخراج الشحنة من عند الشركة/ })).toBeVisible();
  await expect(page.locator('.qd-or-scan')).toHaveCount(0);
  const wb = `VNX-${info.project.name}-${String(stamp).slice(-5)}`;
  await page.getByLabel('رقم البوليصة').fill(wb);
  await page.getByRole('button', { name: 'تأكيد خروج الشحنة' }).click();

  await expect(page.getByText(wb)).toBeVisible();
  await expect(page.getByRole('button', { name: 'سُلِّم كاملاً' })).toBeVisible();
  await settle(page);
  await noOverflow(page);

  await page.getByRole('button', { name: 'سُلِّم كاملاً' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'اعتمد التسليم' }).click();
  await expect(page.getByText('الطلب مغلق.')).toBeVisible();
});

test('TPL-UI3 تسليم جزئي 3PL واستلام الراجع بالكمية إلى فحص 3PL ثم فحصه سليم يعيده لتخزين 3PL', async ({ page }, info) => {
  const x = await setup3pl(page, info, 'راجع جزئي');
  const orderId = await cmd(page, 'orders.create', {
    branch: x.b, warehouse: x.storage, phone: phone(), name: 'زبون راجع توصيل', source: 'whatsapp',
    lines: [{ variant: x.v, qty: 2 }], fulfillment: 'courier', city: 1, area: 'بن عاشور', street: 'الشارع الرئيسي',
    fee: 20, fee_payer: 'customer', courier: x.courier,
  });
  await call(page, 'reservations.confirm', { reservation: orderId });
  const shId = await cmd(page, 'shipments.create', { reservation: orderId, courier: x.courier });
  await call(page, 'shipments.dispatch_tpl', { shipment: shId, waybill: `WB-P-${String(stamp).slice(-5)}` });

  await open(page, `#/sales/orders?open=${orderId}`);
  await page.getByRole('button', { name: 'تسليم جزئي عند الباب' }).click();
  const dd = page.getByRole('dialog');
  await dd.getByRole('button', { name: `زد ${x.prodName}` }).click();
  await dd.getByRole('button', { name: 'اعتمد التسليم الجزئي' }).click();
  await expect(dd).toBeHidden();

  await page.getByRole('button', { name: /استلم الراجع إلى الفحص/ }).click();
  const rd = page.getByRole('dialog');
  await expect(rd.getByRole('heading', { name: /استلام راجع لدى الشركة/ })).toBeVisible();
  await rd.getByRole('button', { name: 'تأكيد استلام الراجع للفحص' }).click();
  await expect(rd).toBeHidden();

  const [qBal] = await dbQuery('SELECT on_hand FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3', [S().companyId, x.quarantine, x.v]);
  expect(Number(qBal.on_hand)).toBe(1);

  await page.getByRole('button', { name: new RegExp(`افحص ${x.prodName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).click();
  const idlg = page.getByRole('dialog');
  await idlg.getByRole('button', { name: 'سجّل القرار' }).click();
  await expect(idlg).toBeHidden();
  await expect(page.getByText('الطلب مغلق.')).toBeVisible();

  const [sBal] = await dbQuery('SELECT on_hand FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3', [S().companyId, x.storage, x.v]);
  expect(Number(sBal.on_hand)).toBe(9);
});

test('TPL-UI4 طلب جديد يختار مخزن تخزين 3PL تلقائياً عند اختيار شركة 3PL', async ({ page }, info) => {
  const x = await setup3pl(page, info, 'طلب تلقائي');
  await open(page, '#/sales/orders');
  await (info.project.name === 'mobile' ? page.locator('.qd-coa-fab', { hasText: '+ طلب' }) : page.locator('.qd-pi-headadd', { hasText: '+ طلب جديد' })).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('combobox', { name: 'المندوب' }).selectOption(x.courier);
  await expect(dlg.getByText(/بضاعة هذه الشركة مخزّنة عندها/)).toBeVisible();
  const wh = dlg.getByRole('combobox', { name: 'المخزن', exact: true });
  await expect(wh).toHaveValue(x.storage);
  await dlg.getByRole('button', { name: 'إلغاء' }).click();
  await settle(page);
  await noOverflow(page);
});
