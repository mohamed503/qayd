// تنفيذ ومطابقة ترحيل الكتالوج والمخزون والحجوزات عبر app.run_command حصراً وبمفاتيح تكرار حتمية (R4-07).
import crypto from 'node:crypto';

/** UUIDv7 حتمي لخطوة ترحيل محددة (إعادة التشغيل تعيد النتيجة نفسها بلا تكرار). */
export function detOpId(projectId, stepKey, epochMs = Math.floor(Date.now() / 3600000) * 3600000) {
  const h = crypto.createHash('sha256').update(`r47-op:${projectId}:${stepKey}`).digest();
  const b = Buffer.alloc(16);
  b.writeUIntBE(epochMs, 0, 6);
  h.copy(b, 6, 0, 10);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = b.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

async function runCmd(client, { token, companyId }, type, payload, opId, expectedVersion = null) {
  const sql = 'SELECT * FROM app.run_command($1, $2, $3, $4, 1, $5, $6, NULL, NULL)';
  const { rows } = await client.query(sql, [token, companyId, opId, type, JSON.stringify(payload), expectedVersion]);
  return rows[0];
}

/**
 * ينفّذ خطة planStock عبر app.run_command فقط (لا إدراج مباشر).
 * يقبل failAtStep اختيارياً لاختبار حقن الأعطال واستئناف الترحيل (D8).
 */
export async function dryRunStock(appClient, suClient, ctx, plan, { failAtStep = null } = {}) {
  if (plan.status !== 'ready') throw new Error(`Plan not ready: ${plan.status}`);
  let step = 0;
  const tick = (label) => {
    step += 1;
    if (failAtStep !== null && step === failAtStep) throw new Error(`INJECTED_FAILURE:${label}`);
  };

  const variantMap = new Map(); // v1VariantId -> v2 variant uuid

  // 1) إنشاء المنتجات والمتغيرات عبر catalog.create_product
  for (const item of plan.catalog) {
    tick(`product:${item.v1VariantId}`);
    const op = detOpId(plan.projectId, `prod:${item.v1VariantId}`);
    const res = await runCmd(appClient, ctx, 'catalog.create_product', {
      kind: item.kind,
      name: item.name,
      unit: item.unit,
      activity: ctx.activityId,
      price: item.price,
      options: [],
      variants: [{
        values: [],
        ...(item.sku ? { sku: item.sku } : {}),
        ...(item.label ? { label: item.label } : {}),
        price: item.price,
        ...(item.barcodes.length ? { barcodes: item.barcodes } : {}),
      }],
    }, op);
    const prodId = res.result.id;
    const vid = (await suClient.query('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [ctx.companyId, prodId])).rows[0].id;
    variantMap.set(item.v1VariantId, vid);
  }

  // 2) الرصيد الافتتاحي عبر stock.open (بمستند واحد للكميات المتفق عليها فقط)
  if (plan.opening.length > 0) {
    tick('stock.open');
    const op = detOpId(plan.projectId, 'stock_open');
    await runCmd(appClient, ctx, 'stock.open', {
      warehouse: ctx.warehouseId,
      lines: plan.opening.map((o) => ({ variant: variantMap.get(o.v1VariantId), qty: o.qty, cost: o.cost })),
      reason: 'ترحيل رصيد افتتاحي من v1',
    }, op);
  }

  // 3) إنشاء الزبائن وتوثيقهم عبر customers.create + customers.update (هاتف مكرر = زبون واحد)
  const customerMap = new Map(); // normalized phone -> v2 customer uuid
  for (const cu of plan.customers) {
    tick(`customer:${cu.phone}`);
    const opCreate = detOpId(plan.projectId, `cust:${cu.phone}`);
    const rCreate = await runCmd(appClient, ctx, 'customers.create', {
      name: cu.name,
      phone: cu.phone,
      branch: ctx.branchId,
    }, opCreate);
    const cid = rCreate.result.id;
    const opVerify = detOpId(plan.projectId, `cust_verify:${cu.phone}`);
    await runCmd(appClient, ctx, 'customers.update', {
      customer: cid,
      name: cu.name,
      phone: cu.phone,
      verified: true,
    }, opVerify, 1);
    customerMap.set(cu.phone, cid);
  }

  // 4) إنشاء الحجوزات عبر reservations.reserve (بالأقدم أولاً؛ والزائد بـ waitlist=true)
  for (const r of plan.reservations) {
    tick(`reservation:${r.v1Id}`);
    const op = detOpId(plan.projectId, `res:${r.v1Id}`);
    await runCmd(appClient, ctx, 'reservations.reserve', {
      branch: ctx.branchId,
      warehouse: ctx.warehouseId,
      customer: customerMap.get(r.phone),
      source: 'other',
      lines: [{ variant: variantMap.get(r.v1VariantId), qty: r.qty }],
      waitlist: r.waitlist,
    }, op);
  }

  return { variantMap, customerMap };
}

/** مطابقة ما كُتب في القاعدة مقابل الخطة: الكمية والقيمة والحجوزات والمنتظر. فرق صفر = ok:true. */
export async function reconcileStock(suClient, companyId, warehouseId, plan, variantMap) {
  const diffs = [];

  // 1) مطابقة الرصيد (كمية وقيمة) لكل متغير في الخطة
  const balRows = (await suClient.query(
    'SELECT variant_id, on_hand::float8 AS q, value::float8 AS v, reserved::float8 AS r FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2',
    [companyId, warehouseId])).rows;
  const balById = new Map(balRows.map((x) => [x.variant_id, x]));

  const expOpen = new Map(plan.opening.map((o) => [variantMap.get(o.v1VariantId), o]));
  for (const [vid, o] of expOpen) {
    const b = balById.get(vid) ?? { q: 0, v: 0, r: 0 };
    if (Math.abs(b.q - o.qty) > 1e-6) diffs.push({ kind: 'qty', variant: vid, expected: o.qty, actual: b.q });
    if (Math.abs(b.v - o.value) > 1e-3) diffs.push({ kind: 'value', variant: vid, expected: o.value, actual: b.v });
  }
  // التأكد أن أصناف S3/S4 التي ليست في opening رصيدها صفر فعلاً
  for (const item of plan.catalog) {
    const vid = variantMap.get(item.v1VariantId);
    if (!expOpen.has(vid)) {
      const b = balById.get(vid);
      if (b && (b.q !== 0 || b.v !== 0)) diffs.push({ kind: 'unexpected_balance', variant: vid, actual: b });
    }
  }

  // 2) مطابقة عدد الحجوزات وحالتها (held مقابل waitlisted) وعدد الزبائن
  const cuCnt = (await suClient.query('SELECT count(*)::int AS n FROM app.customers WHERE company_id = $1', [companyId])).rows[0].n;
  if (cuCnt !== plan.customers.length) diffs.push({ kind: 'customers', expected: plan.customers.length, actual: cuCnt });

  const resRows = (await suClient.query('SELECT hold_status, count(*)::int AS n FROM app.reservations WHERE company_id = $1 GROUP BY 1', [companyId])).rows;
  const bySt = Object.fromEntries(resRows.map((x) => [x.hold_status, x.n]));
  const expHeld = plan.reservations.filter((r) => !r.waitlist).length;
  const expWait = plan.reservations.filter((r) => r.waitlist).length;
  if ((bySt.held ?? 0) !== expHeld) diffs.push({ kind: 'held_count', expected: expHeld, actual: bySt.held ?? 0 });
  if ((bySt.waitlisted ?? 0) !== expWait) diffs.push({ kind: 'waitlisted_count', expected: expWait, actual: bySt.waitlisted ?? 0 });

  return { ok: diffs.length === 0, diffs };
}
