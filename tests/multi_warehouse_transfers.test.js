import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createEmptyProjectState } from '../src/core/migration.js';
import {
  ensureDefaultBranchAndWarehouse,
  upsertWarehouse,
  applyWarehouseStockDelta,
  createStockTransfer,
  approveStockTransfer,
  computeBalanceSheetInventoryValuation,
} from '../src/core/warehouses.js';
import { computeFinancialSummary } from '../src/core/finance.js';
import { createAppServer } from '../server/index.js';

function reqJson(port, { method = 'GET', path: urlPath = '/', token = null, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1', port, path: urlPath, method,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('STEP 84B [1/3] — استقلال WAC لكل مخزن + تحويل 5 قطع (استلام جزئي 3 ثم 2) + صفر أثر على P&L ومطابقة 0.000 د.ل', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر متعدد المخازن');
  const { defaultWarehouse: whA } = ensureDefaultBranchAndWarehouse(state);
  const whB = upsertWarehouse(state, { code: 'WH-BEN', name: 'مخزن بنغازي' });
  const varId = '22222222-2222-4222-8222-222222222222';

  // شراء بسعرين مختلفين في مخزنين مختلفين -> استقلال تام لـ WAC
  applyWarehouseStockDelta(state, { warehouseId: whA.id, variantId: varId, qtyDelta: 10, unitCostLYD: 20 });
  applyWarehouseStockDelta(state, { warehouseId: whB.id, variantId: varId, qtyDelta: 10, unitCostLYD: 30 });

  const valBefore = computeBalanceSheetInventoryValuation(state).totalInventoryAssetValue;
  const pnlBefore = computeFinancialSummary(state).netProfit;
  assert.equal(valBefore, 500); // 10*20 + 10*30

  // تحويل 5 قطع من مخزن A (تكلفته 20) إلى مخزن B (تكلفته 30)
  const trf = createStockTransfer(state, {
    fromWarehouseId: whA.id,
    toWarehouseId: whB.id,
    items: [{ variantId: varId, qty: 5 }],
    createdBy: 'maker-user-1',
    idempotencyKey: 'trf-84b-1',
  });
  assert.equal(trf.status, 'draft');

  // استلام جزئي أول: 3 قطع من 5
  const r1 = approveStockTransfer(state, {
    transferId: trf.id,
    actorUserId: 'checker-user-2',
    receivedQuantities: { [trf.items[0].id]: 3 },
  });
  assert.equal(r1.transfer.status, 'partial');
  assert.equal(r1.fromBalance.qty, 7);
  assert.equal(r1.toBalance.qty, 13);

  // استلام جزئي ثانٍ: 2 قطعة المتبقية -> يكتمل التحويل
  const r2 = approveStockTransfer(state, {
    transferId: trf.id,
    actorUserId: 'checker-user-2',
    receivedQuantities: { [trf.items[0].id]: 2 },
  });
  assert.equal(r2.transfer.status, 'completed');
  assert.equal(r2.fromBalance.qty, 5);
  assert.equal(r2.fromBalance.avgUnitCostLYD, 20);
  assert.equal(r2.toBalance.qty, 15);
  // متوسط مخزن B الجديد = (10*30 + 5*20) / 15 = 400 / 15 = 26.6667
  assert.equal(r2.toBalance.avgUnitCostLYD, 26.6667);

  // إجمالي قيمة أصول المخزون ثابت 500.000 د.ل وصفر أثر على P&L
  const valAfter = computeBalanceSheetInventoryValuation(state).totalInventoryAssetValue;
  assert.equal(valAfter, 500);
  assert.equal(computeFinancialSummary(state).netProfit, pnlBefore);
});

test('STEP 84B [2/3] — رفض التحويل لنفس المخزن (400) ورفض Maker-Checker (403) ورفض Exclusive-Arc المزدوج (422) ومنع التكرار (409)', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر');
  const { defaultWarehouse: whA } = ensureDefaultBranchAndWarehouse(state);
  const whB = upsertWarehouse(state, { code: 'WH-2', name: 'مخزن 2' });
  const invId = '33333333-3333-4333-8333-333333333333';
  const varId = '44444444-4444-4444-8444-444444444444';

  assert.throws(
    () => applyWarehouseStockDelta(state, { warehouseId: whA.id, inventoryItemId: invId, variantId: varId, qtyDelta: 5 }),
    (e) => e.code === 'EXCLUSIVE_ARC_VIOLATION' && e.statusCode === 422
  );
  assert.throws(
    () => createStockTransfer(state, { fromWarehouseId: whA.id, toWarehouseId: whA.id, items: [{ inventoryItemId: invId, qty: 2 }] }),
    (e) => e.code === 'SAME_WAREHOUSE' && e.statusCode === 400
  );

  applyWarehouseStockDelta(state, { warehouseId: whA.id, inventoryItemId: invId, qtyDelta: 5, unitCostLYD: 10 });
  const trf = createStockTransfer(state, {
    fromWarehouseId: whA.id,
    toWarehouseId: whB.id,
    items: [{ inventoryItemId: invId, qty: 2 }],
    createdBy: 'same-user',
    idempotencyKey: 'dup-trf-1',
  });
  assert.throws(
    () => createStockTransfer(state, { fromWarehouseId: whA.id, toWarehouseId: whB.id, items: [{ inventoryItemId: invId, qty: 2 }], idempotencyKey: 'dup-trf-1' }),
    (e) => e.code === 'DUPLICATE_IDEMPOTENCY_KEY' && e.statusCode === 409
  );
  assert.throws(
    () => approveStockTransfer(state, { transferId: trf.id, actorUserId: 'same-user' }),
    (e) => e.code === 'ERR_MAKER_CHECKER_VIOLATION' && e.statusCode === 403
  );
});

test('STEP 84B [3/3] — HTTP API للفروع والمخازن والتحويلات + حماية RBAC (403 لـ staff عند الاعتماد ولغير المالك عند إنشاء فرع)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step84b-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'own84b@example.com', password: 'password123', projectName: 'سلسلة متاجر' } });
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'مدير', email: 'mgr84b@example.com', password: 'password123', role: 'manager' } });
    await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'موظف', email: 'stf84b@example.com', password: 'password123', role: 'staff' } });
    const mgrTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'mgr84b@example.com', password: 'password123' } })).json.token;
    const stfTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'stf84b@example.com', password: 'password123' } })).json.token;

    // 1. إنشاء فرع ومخزن ثانٍ محصور بالمالك (branches.manage)
    assert.equal((await reqJson(port, { method: 'POST', path: '/api/branches', token: mgrTok, body: { code: 'MIS', name: 'فرع مصراتة' } })).status, 403);
    const br2 = await reqJson(port, { method: 'POST', path: '/api/branches', token: ownerTok, body: { code: 'MIS', name: 'فرع مصراتة' } });
    assert.equal(br2.status, 201);

    const whList0 = await reqJson(port, { method: 'GET', path: '/api/warehouses', token: ownerTok });
    const whMainId = whList0.json.warehouses[0].id;
    const wh2 = await reqJson(port, { method: 'POST', path: '/api/warehouses', token: ownerTok, body: { branchId: br2.json.branch.id, code: 'WH-MIS', name: 'مخزن مصراتة' } });
    assert.equal(wh2.status, 201);
    const wh2Id = wh2.json.warehouse.id;

    // 2. شحن رصيد للمخزن الرئيسي عبر الحالة ثم إنشاء تحويل من المدير واعتماده من المالك (Maker-Checker)
    const itemId = '55555555-5555-4555-8555-555555555555';
    const st = await app.getOrCreateTenantState(reg.json.user.tenantId, 'سلسلة متاجر', reg.json.user.id);
    applyWarehouseStockDelta(st, { warehouseId: whMainId, inventoryItemId: itemId, qtyDelta: 10, unitCostLYD: 25 });

    const trfRes = await reqJson(port, {
      method: 'POST', path: '/api/transfers', token: mgrTok,
      body: { fromWarehouseId: whMainId, toWarehouseId: wh2Id, items: [{ inventoryItemId: itemId, qty: 4 }], note: 'تغذية فرع مصراتة' },
    });
    assert.equal(trfRes.status, 201);
    const trfId = trfRes.json.transfer.id;

    // staff يُرفض عند الاعتماد بـ 403، والمدير (المنشئ) يُرفض بـ 403 Maker-Checker، والمالك يعتمد بـ 200
    assert.equal((await reqJson(port, { method: 'POST', path: `/api/transfers/${trfId}/approve`, token: stfTok, body: {} })).status, 403);
    assert.equal((await reqJson(port, { method: 'POST', path: `/api/transfers/${trfId}/approve`, token: mgrTok, body: {} })).status, 403);
    const appRes = await reqJson(port, { method: 'POST', path: `/api/transfers/${trfId}/approve`, token: ownerTok, body: {} });
    assert.equal(appRes.status, 200);
    assert.equal(appRes.json.transfer.status, 'completed');
    assert.equal(appRes.json.fromBalance.qty, 6);
    assert.equal(appRes.json.toBalance.qty, 4);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 84C [UI] — مبدّل الفرع/المخزن ونافذة التحويلات (#warehouseTransferModal) وتطابق النسخة المستقلة بايت-لبايت', async () => {
  const crypto = await import('node:crypto');
  const frontBuf = fs.readFileSync(path.join(process.cwd(), 'frontend', 'index.html'));
  const distBuf = fs.readFileSync(path.join(process.cwd(), 'dist', 'mashroui-min-beiti-v2.html'));
  const html = frontBuf.toString('utf8');

  for (const token of [
    'id="branchWarehouseSwitcher"',
    'id="activeBranchSelect"',
    'id="activeWarehouseSelect"',
    'id="warehouseTransferModal"',
    'id="trfFromWh"',
    'id="trfToWh"',
    '/api/branches',
    '/api/warehouses',
    '/api/transfers',
    '/approve',
  ]) {
    assert.ok(html.includes(token), `يجب وجود ${token} في الواجهة`);
  }
  const shaFront = crypto.createHash('sha256').update(frontBuf).digest('hex');
  const shaDist = crypto.createHash('sha256').update(distBuf).digest('hex');
  assert.equal(shaFront, shaDist, 'يجب تطابق النسخة المستقلة بايت-لبايت مع frontend/index.html');
});
