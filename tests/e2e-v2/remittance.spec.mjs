// R6-9 التوريد والتسوية وكشف حساب المندوب: اختبارات المتصفح على الحاسوب والجوال.
import { test, expect, open, S, dbQuery, settle } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;
let seq = 0;
const phone = () => `091${String((stamp + (seq += 1) * 7919) % 10000000).padStart(7, '0')}`;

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

async function setupDeliveredShipment(page, info, what) {
  const rows = await dbQuery(`SELECT bw.branch_id AS b, bw.warehouse_id AS w
    FROM app.branch_warehouses bw
    JOIN app.branches br ON br.company_id = bw.company_id AND br.id = bw.branch_id
    JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
    WHERE bw.company_id = $1 AND br.status = 'active' AND wh.status = 'active' AND wh.kind IN ('sales', 'central')
    ORDER BY br.created_at, wh.created_at LIMIT 1`, [S().companyId]);
  expect(rows.length).toBeGreaterThan(0);
  const { b, w } = rows[0];
  const safe = await cmd(page, 'treasuries.create', { kind: 'safe', name: tag(info, `خزنة ${what}`), branch: b });
  const courierName = tag(info, `توصيل ${what}`);
  const courier = await cmd(page, 'courier.set_profile', {
    name: courierName, phone: phone(), kind: 'company', principal: 'courier', mode: '3pl',
    fee: 15, refusal_fee: 10, liable: true, branch: b,
  });
  const [cp] = await dbQuery('SELECT storage_warehouse_id AS storage FROM app.courier_profiles WHERE company_id = $1 AND party_id = $2', [S().companyId, courier]);
  const code = `628${String(Date.now() + (seq += 1)).slice(-10)}`;
  const prodName = tag(info, `صنف ${what}`);
  await cmd(page, 'catalog.create_product', { kind: 'goods', name: prodName, unit: 'قطعة', price: 100, options: [], variants: [{ values: [], barcodes: [code] }] });
  const [{ v }] = await dbQuery('SELECT variant_id AS v FROM app.variant_barcodes WHERE company_id = $1 AND barcode = $2', [S().companyId, code]);
  await cmd(page, 'stock.open', { warehouse: cp.storage, lines: [{ variant: v, qty: 5, cost: 50 }] });

  const orderId = await cmd(page, 'orders.create', {
    branch: b, warehouse: cp.storage, phone: phone(), name: 'زبون توريد', source: 'whatsapp',
    lines: [{ variant: v, qty: 1 }], fulfillment: 'courier', city: 1, area: 'حي الأندلس', street: 'شارع النصر',
    fee: 15, fee_payer: 'customer', courier,
  });
  await call(page, 'reservations.confirm', { reservation: orderId });
  const shId = await cmd(page, 'shipments.create', { reservation: orderId, courier });
  const wb = `RM-WB-${info.project.name}-${String(stamp + (seq += 1)).slice(-5)}`;
  await call(page, 'shipments.dispatch_tpl', { shipment: shId, waybill: wb });
  await call(page, 'shipments.deliver', { shipment: shId });
  return { b, w, courier, courierName, shId, wb };
}

test('REM-UI1 شاشة التوريد والتسوية: العنوان والتبويبات الأربعة وخلوها من الاختصارات التقنية والانكسار الأفقي', async ({ page }) => {
  await open(page, '#/sales/remittances');
  await expect(page.getByRole('heading', { level: 1, name: 'التوريد والتسوية' })).toBeVisible();
  for (const label of ['كشوف التوريد', 'الاستثناءات', 'كشف الحساب الكامل', 'سجل أحداث التوصيل']) {
    await expect(page.getByRole('tab', { name: label })).toBeVisible();
  }
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/\b(3PL|SKU|COA|FX|GRNI|COD|SoD|MFA|R6-\d+)\b/);
  await settle(page);
  await noOverflow(page);
});

test('REM-UI2 إنشاء كشف توريد واعتماده الفوري لشحنة مسلَّمة وتحديث الحالة إلى معتمد', async ({ page }, info) => {
  const x = await setupDeliveredShipment(page, info, 'توريد');
  await open(page, '#/sales/remittances');
  await page.getByRole('button', { name: '+ كشف توريد جديد' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('heading', { name: 'كشف توريد جديد' })).toBeVisible();
  await dlg.getByLabel('شركة التوصيل / المندوب').selectOption(x.courier);
  await expect(dlg.getByText(x.wb)).toBeVisible();
  await dlg.getByRole('button', { name: 'حفظ واعتماد فوري' }).click();
  await expect(dlg).toBeHidden();

  const row = page.locator('.qd-table tbody tr', { hasText: x.courierName });
  await expect(row).toBeVisible();
  await expect(row.getByText('مرحّل')).toBeVisible();
  await settle(page);
  await noOverflow(page);
});

test('REM-UI3 فتح كشف الحساب الكامل من شاشة المناديب والتحقق من مطابقة حساب العهدة', async ({ page }, info) => {
  const x = await setupDeliveredShipment(page, info, 'كشف');
  await open(page, `#/sales/remittances?tab=statement&courier=${x.courier}`);
  await expect(page.getByRole('heading', { level: 1, name: 'التوريد والتسوية' })).toBeVisible();
  await expect(page.getByText('المسلَّم للزبائن')).toBeVisible();
  await expect(page.getByText('مطابقة حساب العهدة')).toBeVisible();
  await expect(page.getByText('مطابق ✓')).toBeVisible();
  await settle(page);
  await noOverflow(page);
});

test('REM-UI4 تسجيل حدث توصيل من الواجهة وظهوره في تبويب سجل أحداث التوصيل', async ({ page }, info) => {
  const x = await setupDeliveredShipment(page, info, 'حدث');
  await open(page, '#/sales/remittances?tab=events');
  await page.getByRole('button', { name: '+ تسجيل حدث توصيل' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('heading', { name: 'تسجيل حدث توصيل' })).toBeVisible();
  const evId = `EV-${info.project.name}-${String(stamp).slice(-5)}`;
  await dlg.getByLabel('شركة التوصيل / المندوب').selectOption(x.courier);
  await dlg.getByLabel('معرّف الحدث الفريد').fill(evId);
  await dlg.getByLabel('رقم الشحنة أو البوليصة').fill(x.wb);
  await dlg.getByRole('button', { name: 'تسجيل' }).click();
  await expect(dlg).toBeHidden();

  await expect(page.locator('.qd-table tbody tr', { hasText: evId })).toBeVisible();
  await settle(page);
  await noOverflow(page);
});
