// تجربة ترحيل الكتالوج والمخزون والحجوزات من v1 إلى v2 على 200 مشروع وهمي (R4-07 §4: D1–D8).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { connect, database, ID, token } from './harness.mjs';
import { fakeV1Stock, STOCK_ANOMALY } from './fixtures/v1-fake.mjs';

const TRANSFER_DIR = process.env.PGV2_TRANSFER || path.resolve(import.meta.dirname, '../../database/v2/transfer');
const { planStock } = await import(pathToFileURL(path.join(TRANSFER_DIR, 'stock-plan.mjs')).href);
const { dryRunStock, reconcileStock } = await import(pathToFileURL(path.join(TRANSFER_DIR, 'stock-dry-run.mjs')).href);

const C1 = ID.company(1);
const B1 = ID.branch(1);
const W1 = ID.warehouse(1);
const A1 = ID.activity(1);

async function freshCompany(su, appClient, v1Project) {
  const ctx = { token: token('u1'), companyId: C1, branchId: B1, warehouseId: W1, activityId: A1 };
  const plan = planStock(v1Project);
  return { ctx, plan };
}

test('D1 200 مشروع: مشاريع S1 وS2 تتوقف بأسبابها المحددة، والباقي جاهز بالأعداد المطابقة تماماً', async () => {
  const projects = fakeV1Stock({ projects: 200 });
  const stoppedS1 = [];
  const stoppedS2 = [];
  const ready = [];
  for (const p of projects) {
    const plan = planStock(p);
    if (plan.status === 'stopped') {
      if (plan.reasons.some((r) => r.code === 'S1_DUPLICATE_SKU')) stoppedS1.push(p.index);
      if (plan.reasons.some((r) => r.code === 'S2_DUPLICATE_BARCODE')) stoppedS2.push(p.index);
    } else {
      ready.push(p.index);
    }
  }
  assert.deepEqual(stoppedS1, STOCK_ANOMALY.S1);
  assert.deepEqual(stoppedS2, STOCK_ANOMALY.S2);
  assert.equal(ready.length, 200 - STOCK_ANOMALY.S1.length - STOCK_ANOMALY.S2.length);
  // التحقق أن التنفيذ لا يحتوي على INSERT مباشر في الجداول (كل كتابة من app.run_command)
  const src = fs.readFileSync(path.join(TRANSFER_DIR, 'stock-dry-run.mjs'), 'utf8');
  assert.equal(/INSERT\s+INTO\s+app\./i.test(src), false, 'dryRunStock must not INSERT directly into app.*');
});

test('D2 المطابقة لمشاريع مرحَّلة: فرق صفر في الكمية والقيمة والحجوزات، وكشف التلاعب بالقيمة', async () => {
  const projects = fakeV1Stock({ projects: 200 });
  for (const idx of [0, 5, 15]) {
    const { name, su } = await database();
    const app = await connect(name, 'qayd_app');
    try {
      const { ctx, plan } = await freshCompany(su, app, projects[idx]);
      assert.equal(plan.status, 'ready');
      const { variantMap } = await dryRunStock(app, su, ctx, plan);
      const rec = await reconcileStock(su, C1, W1, plan, variantMap);
      assert.deepEqual(rec, { ok: true, diffs: [] });
      // ضابط لـ reconcileStock: لو اختلفت القيمة في القاعدة يجب أن يكشفها
      if (idx === 0) {
        const firstVid = variantMap.get(plan.opening[0].v1VariantId);
        await su.query('BEGIN');
        await su.query('SET LOCAL session_replication_role = replica');
        await su.query('UPDATE app.stock_balances SET value = value + 1 WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3', [C1, W1, firstVid]);
        await su.query('COMMIT');
        const bad = await reconcileStock(su, C1, W1, plan, variantMap);
        assert.equal(bad.ok, false);
        assert.ok(bad.diffs.some((d) => d.kind === 'value'));
      }
    } finally {
      await app.end();
    }
  }
});

test('D3 S3 وS4: تعارض الكميات والتكلفة الصفرية في التقرير، والرصيد صفر، ولا تكلفة صفر مفترضة', async () => {
  const projects = fakeV1Stock({ projects: 200 });
  // S3
  {
    const { name, su } = await database();
    const app = await connect(name, 'qayd_app');
    try {
      const p3 = projects[STOCK_ANOMALY.S3[0]];
      const { ctx, plan } = await freshCompany(su, app, p3);
      const s3Rep = plan.report.find((r) => r.code === 'S3_QTY_CONFLICT');
      assert.ok(s3Rep, 'S3 must appear in report');
      assert.deepEqual(s3Rep.quantities, { stock: 10, qty: 12, stock_qty: 8, qty_on_hand: 15, warehouse_balance: 10 });
      const { variantMap } = await dryRunStock(app, su, ctx, plan);
      const rec = await reconcileStock(su, C1, W1, plan, variantMap);
      assert.deepEqual(rec, { ok: true, diffs: [] });
      const v0 = variantMap.get(p3.product_variants[0].id);
      const b = (await su.query('SELECT on_hand::float8 AS q FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2', [W1, v0])).rows[0];
      assert.equal(b?.q ?? 0, 0);
    } finally {
      await app.end();
    }
  }
  // S4
  {
    const { name, su } = await database();
    const app = await connect(name, 'qayd_app');
    try {
      const p4 = projects[STOCK_ANOMALY.S4[0]];
      const { ctx, plan } = await freshCompany(su, app, p4);
      assert.ok(plan.report.some((r) => r.code === 'S4_COST_REQUIRED'));
      assert.equal(plan.opening.some((o) => o.v1VariantId === p4.product_variants[0].id), false);
      const { variantMap } = await dryRunStock(app, su, ctx, plan);
      assert.deepEqual(await reconcileStock(su, C1, W1, plan, variantMap), { ok: true, diffs: [] });
    } finally {
      await app.end();
    }
  }
});

test('D4 S5: مجموع المحجوز ≤ الموجود دائماً، الزائد waitlisted بالأقدم أولاً، والهاتف المكرر زبون واحد', async () => {
  const projects = fakeV1Stock({ projects: 200 });
  const p5 = projects[STOCK_ANOMALY.S5[0]];
  const { name, su } = await database();
  const app = await connect(name, 'qayd_app');
  try {
    const { ctx, plan } = await freshCompany(su, app, p5);
    // 3 حجوزات على موجود 3: الأقدم (qty=2) held، الأوسط (qty=2) waitlisted، الأحدث (qty=1) held (يبقى 1 متاح!)
    // والهاتفان '091-111-1111' و'٠٩١ ١١١ ١١١١' يُدمجان في زبون واحد ⇒ زبونان فقط
    assert.equal(plan.customers.length, 2);
    assert.equal(plan.reservations[0].waitlist, false);
    assert.equal(plan.reservations[1].waitlist, true);
    assert.equal(plan.reservations[2].waitlist, false);
    assert.ok(plan.report.some((r) => r.code === 'S5_WAITLISTED_EXCESS'));
    const { variantMap } = await dryRunStock(app, su, ctx, plan);
    assert.deepEqual(await reconcileStock(su, C1, W1, plan, variantMap), { ok: true, diffs: [] });
    const v0 = variantMap.get(p5.product_variants[0].id);
    const bal = (await su.query('SELECT on_hand::float8 AS q, reserved::float8 AS r FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2', [W1, v0])).rows[0];
    assert.ok(bal.r <= bal.q && bal.r === 3);
  } finally {
    await app.end();
  }
});

test('D5 S6 مرة واحدة، S7 متغير واحد بنوع material، وS8 مؤجل إلى R6 في التقرير بلا أثر', async () => {
  const projects = fakeV1Stock({ projects: 200 });
  // S6
  {
    const { name, su } = await database();
    const app = await connect(name, 'qayd_app');
    try {
      const { ctx, plan } = await freshCompany(su, app, projects[STOCK_ANOMALY.S6[0]]);
      assert.equal(plan.reservations.length, 1);
      const { variantMap } = await dryRunStock(app, su, ctx, plan);
      assert.deepEqual(await reconcileStock(su, C1, W1, plan, variantMap), { ok: true, diffs: [] });
    } finally {
      await app.end();
    }
  }
  // S7
  {
    const p7 = projects[STOCK_ANOMALY.S7[0]];
    const plan7 = planStock(p7);
    const matching = plan7.catalog.filter((c) => c.v1VariantId === p7.inventory_items[0].id);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].kind, 'material');
  }
  // S8
  {
    const p8 = projects[STOCK_ANOMALY.S8[0]];
    const plan8 = planStock(p8);
    assert.ok(plan8.report.some((r) => r.code === 'S8_DEFERRED_TO_R6'));
  }
});

test('D6 إعادة التشغيل على القاعدة نفسها لا تضيف صفاً واحداً بفضل مفاتيح التكرار الحتمية', async () => {
  const projects = fakeV1Stock({ projects: 200 });
  const { name, su } = await database();
  const app = await connect(name, 'qayd_app');
  try {
    const { ctx, plan } = await freshCompany(su, app, projects[5]);
    await dryRunStock(app, su, ctx, plan);
    const snap = async () => {
      const out = {};
      for (const t of ['products', 'product_variants', 'stock_documents', 'stock_movements', 'customers', 'reservations', 'stock_claims']) {
        out[t] = (await su.query(`SELECT count(*)::int AS n FROM app.${t} WHERE company_id = $1`, [C1])).rows[0].n;
      }
      return out;
    };
    const before = await snap();
    const { variantMap } = await dryRunStock(app, su, ctx, plan);
    const after = await snap();
    assert.deepEqual(after, before);
    assert.deepEqual(await reconcileStock(su, C1, W1, plan, variantMap), { ok: true, diffs: [] });
  } finally {
    await app.end();
  }
});

test('D7 فحص الثوابت (worker_check_stock) بعد الترحيل: صفر مشكلة', async () => {
  const projects = fakeV1Stock({ projects: 200 });
  const { name, su } = await database();
  const app = await connect(name, 'qayd_app');
  const worker = await connect(name, 'qayd_worker');
  try {
    const { ctx, plan } = await freshCompany(su, app, projects[STOCK_ANOMALY.S5[0]]);
    await dryRunStock(app, su, ctx, plan);
    await worker.query('SELECT app.worker_check_stock(NULL)');
    const issues = (await su.query('SELECT count(*)::int AS n FROM app.stock_issues WHERE company_id = $1', [C1])).rows[0].n;
    assert.equal(issues, 0);
  } finally {
    await app.end();
    await worker.end();
  }
});

test('D8 حقن فشل في منتصف الشركة: التشغيل الثاني يكمل الترحيل بلا تكرار وبفرق صفر', async () => {
  const projects = fakeV1Stock({ projects: 200 });
  const { name, su } = await database();
  const app = await connect(name, 'qayd_app');
  try {
    const { ctx, plan } = await freshCompany(su, app, projects[5]);
    await assert.rejects(() => dryRunStock(app, su, ctx, plan, { failAtStep: 12 }), /INJECTED_FAILURE/);
    // التشغيل الثاني يستأنف ويكمل بلا تكرار وبفرق صفر
    const { variantMap } = await dryRunStock(app, su, ctx, plan);
    assert.deepEqual(await reconcileStock(su, C1, W1, plan, variantMap), { ok: true, diffs: [] });
  } finally {
    await app.end();
  }
});
