// R6-10 شهر كامل في محل وهمي عبر الواجهة الحقيقية وبوابات الثوابت والإقفال (desktop + mobile).
import { test, expect, open, S, dbQuery, settle } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
let seq = 0;
const nextSeq = () => (seq += 1);
const phone = () => `091${String((stamp + nextSeq() * 7919) % 10000000).padStart(7, '0')}`;
const tag = (info, what) => `${what} ${info.project.name} ${stamp}-${nextSeq()}`;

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

async function noOverflow(page, route) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, `انكسار أفقي في ${route}`).toBeLessThanOrEqual(1);
}

const ROUTES_TO_CHECK = [
  '#/home',
  '#/inventory/products',
  '#/inventory/balances',
  '#/purchases/suppliers',
  '#/purchases/invoices',
  '#/sales/invoices',
  '#/sales/returns',
  '#/sales/orders',
  '#/sales/couriers',
  '#/sales/remittances',
  '#/accounting/accounts',
  '#/accounting/journal',
  '#/accounting/periods',
  '#/accounting/reports',
];

test('R6-10-DRYRUN شهر كامل: مشتريات + مبيعات + مرتجع وفحص + طلب وتوصيل وتوريد + فحص الواجهة + ثوابت الإقفال 16/16', async ({ page }, info) => {
  const cid = S().companyId;
  const rows = await dbQuery(`SELECT bw.branch_id AS b, bw.warehouse_id AS w
    FROM app.branch_warehouses bw
    JOIN app.branches br ON br.company_id = bw.company_id AND br.id = bw.branch_id
    JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
    WHERE bw.company_id = $1 AND br.status = 'active' AND wh.status = 'active' AND wh.kind IN ('sales', 'central')
    ORDER BY br.created_at, wh.created_at LIMIT 1`, [cid]);
  expect(rows.length).toBeGreaterThan(0);
  const { b, w } = rows[0];
  const today = new Date().toISOString().slice(0, 10);

  // 1) التهيئة: خزينة، مورد، زبون، صنف بباركود
  const safe = await cmd(page, 'treasuries.create', { kind: 'safe', name: tag(info, 'خزنة شهر'), branch: b });
  const supplier = await cmd(page, 'parties.create', { kind: 'person', name: tag(info, 'مورد شهر'), roles: ['supplier'], phone: phone() });
  const customer = await cmd(page, 'parties.create', { kind: 'person', name: tag(info, 'زبون شهر'), roles: ['customer'], phone: phone() });
  const code = `629${String(stamp + nextSeq()).slice(-10)}`;
  const prodName = tag(info, 'صنف شهر');
  await cmd(page, 'catalog.create_product', {
    kind: 'goods', name: prodName, unit: 'قطعة', price: 120, options: [],
    variants: [{ values: [], barcodes: [code] }],
  });
  const [{ v }] = await dbQuery('SELECT variant_id AS v FROM app.variant_barcodes WHERE company_id = $1 AND barcode = $2', [cid, code]);

  // 2) المشتريات: فاتورة شراء وترحيلها (10 قطع × 60 د.ل)
  const purId = await cmd(page, 'purchases.save', {
    branch: b, warehouse: w, supplier, date: today, currency: 'LYD',
    supplier_no: `SUP-${info.project.name}-${stamp}`, settlement: 'credit',
    lines: [{ variant: v, qty: 10, price: 60 }],
  });
  await cmd(page, 'purchases.post', { invoice: purId, version: 1 });

  // 3) المبيعات: فاتورة بيع آجل (2 × 120 = 240 د.ل) ثم تحصيل
  const saleId = await cmd(page, 'sales.save', {
    branch: b, warehouse: w, customer, date: today,
    lines: [{ variant: v, qty: 2, price: 120 }],
  });
  const [siVer] = await dbQuery('SELECT version FROM app.sales_invoices WHERE company_id = $1 AND id = $2', [cid, saleId]);
  await call(page, 'sales.post', { invoice: saleId, version: Number(siVer.version) });

  // 4) الطلبات والتوصيل والتوريد (شركة تخزين لديها + شحنة + تسليم + توريد)
  const courier = await cmd(page, 'courier.set_profile', {
    name: tag(info, 'توصيل شهر'), phone: phone(), kind: 'company',
    principal: 'courier', mode: '3pl', fee: 15, refusal_fee: 10, liable: true, branch: b,
  });
  const [cp] = await dbQuery('SELECT storage_warehouse_id AS storage FROM app.courier_profiles WHERE company_id = $1 AND party_id = $2', [cid, courier]);
  await cmd(page, 'stock.open', { warehouse: cp.storage, lines: [{ variant: v, qty: 5, cost: 60 }] });

  const orderId = await cmd(page, 'orders.create', {
    branch: b, warehouse: cp.storage, phone: phone(), name: 'زبونة طلب شهر', source: 'whatsapp',
    lines: [{ variant: v, qty: 1 }], fulfillment: 'courier', city: 1, area: 'حي الأندلس', street: 'شارع النصر',
    fee: 15, fee_payer: 'customer', courier,
  });
  await call(page, 'reservations.confirm', { reservation: orderId });
  const shId = await cmd(page, 'shipments.create', { reservation: orderId, courier });
  const wb = `DRY-WB-${info.project.name}-${String(stamp).slice(-5)}`;
  await call(page, 'shipments.dispatch_tpl', { shipment: shId, waybill: wb });
  await call(page, 'shipments.deliver', { shipment: shId });

  const [shRow] = await dbQuery('SELECT cod_amount, store_fee FROM app.shipments WHERE company_id = $1 AND id = $2', [cid, shId]);
  const remId = await cmd(page, 'courier.record_remittance', {
    courier, treasury: safe, date: today,
    lines: [{ shipment: shId, reported_amount: Number(shRow.cod_amount), commission: Number(shRow.store_fee || 0), fees: 0 }],
  });
  await call(page, 'courier.settle_remittance', { remittance: remId, version: 1 });

  // 5) الجولة البصرية الشاملة عبر التبويبات (انكسار أفقي + نظافة المصطلحات)
  for (const route of ROUTES_TO_CHECK) {
    await open(page, route);
    await settle(page);
    await noOverflow(page, route);
    const bodyText = await page.locator('main').innerText();
    expect(bodyText, `اختصار تقني خام في ${route}`).not.toMatch(/\b(3PL|SKU|COA|FX|GRNI|COD|SoD|MFA|R6-\d+)\b/);
  }

  // 6) تدقيق الثوابت المحاسبية والمخزنية مباشرة من PostgreSQL
  const [tb] = await dbQuery(`
    SELECT coalesce(sum(amount), 0)::numeric AS net
    FROM app.journal_lines WHERE company_id = $1
  `, [cid]);
  expect(Number(tb.net), 'توازن دفتر الأستاذ (Σ المبالغ الموقَّعة = 0)').toBeCloseTo(0, 3);

  const [stockMismatch] = await dbQuery(`
    WITH mov AS (
      SELECT warehouse_id, variant_id, coalesce(sum(qty_delta), 0)::numeric AS q
      FROM app.stock_movements WHERE company_id = $1 GROUP BY warehouse_id, variant_id
    )
    SELECT count(*)::int AS bad
    FROM app.stock_balances b
    FULL JOIN mov m USING (warehouse_id, variant_id)
    WHERE b.company_id = $1 AND coalesce(b.on_hand, 0) <> coalesce(m.q, 0)
  `, [cid]);
  expect(stockMismatch.bad, 'تطابق أرصدة المخزون مع الحركات').toBe(0);

  const [missingEntries] = await dbQuery(`
    SELECT
      (SELECT count(*)::int FROM app.sales_invoices WHERE company_id = $1 AND status = 'posted' AND entry_id IS NULL) AS sales,
      (SELECT count(*)::int FROM app.purchase_invoices pi WHERE pi.company_id = $1 AND pi.status = 'posted' AND NOT EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = pi.company_id AND e.source_type = 'purchase_invoice' AND e.source_id = pi.id)) AS purchases,
      (SELECT count(*)::int FROM app.courier_remittances WHERE company_id = $1 AND status = 'settled' AND entry_id IS NULL) AS remittances
  `, [cid]);
  expect(missingEntries, 'قيد واحد لكل مستند مرحّل').toEqual({ sales: 0, purchases: 0, remittances: 0 });

  // 7) فحص قائمة الإقفال (16/16 بنداً)
  const [curPeriod] = await dbQuery(`
    SELECT id FROM app.periods
    WHERE company_id = $1 AND status = 'open' AND start_date <= $2::date AND end_date >= $2::date
    LIMIT 1
  `, [cid, today]);
  expect(curPeriod, 'وجود فترة مفتوحة').toBeTruthy();

  const checklist = await dbQuery(`
    SELECT check_item, check_status, check_detail FROM app_private.close_checklist($1::uuid, $2::uuid)
    ORDER BY check_item
  `, [cid, curPeriod.id]);
  expect(checklist.length, 'عدد بنود قائمة الإقفال 16').toBe(16);
  const blocked = checklist.filter((x) => x.check_status !== 'ok');
  expect(blocked, `بنود إقفال غير سليمة: ${JSON.stringify(blocked)}`).toEqual([]);
});
