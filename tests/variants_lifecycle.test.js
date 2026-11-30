import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

import { createAppServer } from '../server/index.js';
import { createEmptyProjectState } from '../src/core/migration.js';
import {
  computeVariantReservations,
  reserveVariantStock,
  releaseVariantReservation,
  setVariantStatus,
  getItemMovementCard,
  getStagnantItems,
} from '../src/core/inventory.js';

function reqJson(port, { method = 'GET', path: reqPath = '/', token = null, body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch { json = { raw }; }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('STEP 97A [1/3] — معادلة totalOnHand === sellableOnHand + inactiveOnHand + دورة الحجز الـ 6 ومنع تعطيل متغير برصيد/حجز (409)', () => {
  const state = createEmptyProjectState();
  state.menuItems.push({
    id: 'prod-coat',
    name: 'معطف شتوي',
    category: 'ملابس',
    price: 220,
    unitCost: 120,
    variants: [
      { id: 'v-m-blk', label: 'M / أسود', sku: 'COAT-M-BLK', barcode: '629500001', stock: 3, cost: 120, price: 220, isActive: true },
      { id: 'v-xl-old', label: 'XL / بني (موسم سابق)', sku: 'COAT-XL-BRN', barcode: '629500002', stock: 2, cost: 110, price: 200, isActive: false },
    ],
  });

  // 1) تحقق صارم من المعادلة: totalOnHand === sellableOnHand + inactiveOnHand
  const s0 = computeVariantReservations(state, { productId: 'prod-coat' });
  assert.equal(s0.sellableOnHand, 3);
  assert.equal(s0.inactiveOnHand, 2);
  assert.equal(s0.totalOnHand, 5);
  assert.equal(s0.totalOnHand, s0.sellableOnHand + s0.inactiveOnHand);

  // 2) حجز قطعتين + منع مفتاح التكرار (409 DUPLICATE_RESERVATION_KEY) + منع تجاوز القطعة الأخيرة (409 OUT_OF_STOCK_LAST_UNIT)
  const r1 = reserveVariantStock(state, { variantId: 'v-m-blk', qty: 2, orderId: 'ord-1', idempotencyKey: 'res-k1' });
  assert.equal(r1.reservation.status, 'active');
  assert.equal(r1.summary.variantBreakdown[0].availableToSell, 1);

  assert.throws(
    () => reserveVariantStock(state, { variantId: 'v-m-blk', qty: 1, orderId: 'ord-1', idempotencyKey: 'res-k1' }),
    (err) => err.code === 'DUPLICATE_RESERVATION_KEY' && err.statusCode === 409
  );
  assert.throws(
    () => reserveVariantStock(state, { variantId: 'v-m-blk', qty: 2, orderId: 'ord-2', idempotencyKey: 'res-k2' }),
    (err) => err.code === 'OUT_OF_STOCK_LAST_UNIT' && err.statusCode === 409
  );

  // 3) منع تعطيل متغير لديه حجز نشط أو رصيد فعلي (409 VARIANT_HAS_ACTIVE_STOCK)
  assert.throws(
    () => setVariantStatus(state, { variantId: 'v-m-blk', isActive: false }),
    (err) => err.code === 'VARIANT_HAS_ACTIVE_STOCK' && err.statusCode === 409
  );

  // 4) تحرير الحجز (إلغاء) وعدم تكرار التحرير
  const rel1 = releaseVariantReservation(state, { reservationId: r1.reservation.id, consume: false });
  assert.equal(rel1.skipped, false);
  assert.equal(rel1.reservation.status, 'released');
  assert.equal(rel1.summary.variantBreakdown[0].availableToSell, 3);
  const relAgain = releaseVariantReservation(state, { reservationId: r1.reservation.id, consume: false });
  assert.equal(relAgain.skipped, true);

  // 5) حجز كامل الرصيد (3) واستهلاكه بالتسليم -> يصبح الرصيد 0 ويسمح حينها بالتعطيل ثم إعادة التفعيل
  const rFull = reserveVariantStock(state, { variantId: 'v-m-blk', qty: 3, orderId: 'ord-3', idempotencyKey: 'res-k3' });
  const cons = releaseVariantReservation(state, { reservationId: rFull.reservation.id, consume: true, idempotencyKey: 'cons-k3' });
  assert.equal(cons.reservation.status, 'consumed');
  assert.equal(cons.summary.variantBreakdown[0].qtyOnHand, 0);

  const deact = setVariantStatus(state, { variantId: 'v-m-blk', isActive: false });
  assert.equal(deact.variant.isActive, false);
  const react = setVariantStatus(state, { variantId: 'v-m-blk', isActive: true });
  assert.equal(react.variant.isActive, true);
  assert.equal(react.stockSummary.totalOnHand, react.stockSummary.sellableOnHand + react.stockSummary.inactiveOnHand);
});

test('STEP 97A [2/3] — كشف المقاسات اليتيمة والأصناف الراكدة (getStagnantItems) وبطاقة المتغير/الصنف (getItemMovementCard)', () => {
  const state = createEmptyProjectState();
  state.inventory.push({ id: 'inv-zip', name: 'سحاب معدني', sku: 'ZIP-01', unit: 'قطعة', qty: 40, unitCost: 2, min: 5 });
  state.menuItems.push({
    id: 'prod-shoe',
    name: 'حذاء رياضي',
    category: 'أحذية',
    price: 180,
    unitCost: 95,
    variants: [
      { id: 'sh-40', label: 'مقاس 40', sku: 'SH-40', stock: 0, cost: 95, price: 180, isActive: true },
      { id: 'sh-41', label: 'مقاس 41', sku: 'SH-41', stock: 0, cost: 95, price: 180, isActive: true },
      { id: 'sh-42', label: 'مقاس 42', sku: 'SH-42', stock: 0, cost: 95, price: 180, isActive: true },
      { id: 'sh-45', label: 'مقاس 45', sku: 'SH-45', stock: 1, cost: 95, price: 180, isActive: true },
    ],
  });

  const health = getStagnantItems(state, { stagnantDays: 30, orphanThresholdQty: 2 });
  assert.equal(health.orphanProductCount, 1);
  assert.equal(health.orphanSizeProducts[0].productId, 'prod-shoe');
  assert.equal(health.orphanSizeProducts[0].remainingOrphanVariants[0].variantId, 'sh-45');
  assert.equal(health.stagnantItems.length, 1);
  assert.equal(health.stagnantVariants.length, 1);
  assert.equal(health.frozenCapitalLYD, 175); // 40*2 + 1*95 = 175
  assert.equal(health.totalOnHand, health.sellableOnHand + health.inactiveOnHand);

  const varCard = getItemMovementCard(state, { variantId: 'sh-45' });
  assert.equal(varCard.entityType, 'variant');
  assert.equal(varCard.stock.qtyOnHand, 1);
  assert.equal(varCard.stock.assetValueLYD, 95);

  const invCard = getItemMovementCard(state, { inventoryItemId: 'inv-zip' });
  assert.equal(invCard.entityType, 'inventory_item');
  assert.equal(invCard.stock.qtyOnHand, 40);
  assert.equal(invCard.stock.assetValueLYD, 80);
});

test('STEP 97A [3/3] — HTTP API للمتغيرات والراكد والبطاقة + التزامن المتوازي لآخر قطعة (201/409) + حماية RBAC (admin=403)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step97a-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'المالك', email: 'own97a@example.com', password: 'password123', projectName: 'بوتيك أزياء' },
    });
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    // admin معزول تماماً (403)
    await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'إدارة', email: 'adm97a@example.com', password: 'password123', projectName: 'منصة' } });
    const admUser = Array.from(app.auth.users.values()).find((u) => u.email === 'adm97a@example.com');
    admUser.role = 'admin';
    const admTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'adm97a@example.com', password: 'password123' } })).json.token;
    assert.equal((await reqJson(port, { method: 'GET', path: '/api/variants/health', token: admTok })).status, 403);
    assert.equal((await reqJson(port, { method: 'POST', path: '/api/variants/reserve', token: admTok, body: { variantId: 'x', qty: 1 } })).status, 403);

    // إنشاء منتج بمتغيرين (أحدهما بقطعة أخيرة واحدة لاختبار سباق التزامن)
    const prodRes = await reqJson(port, {
      method: 'POST',
      path: '/api/products',
      token: ownerTok,
      body: {
        name: 'حقيبة جلدية',
        price: 150,
        unitCost: 70,
        variants: [
          { id: 'bag-blk', label: 'أسود', sku: 'BAG-BLK', barcode: '62970001', stock: 1, cost: 70, price: 150, isActive: true },
          { id: 'bag-tan', label: 'جملي', sku: 'BAG-TAN', barcode: '62970002', stock: 0, cost: 70, price: 150, isActive: true },
        ],
      },
    });
    assert.equal(prodRes.status, 201);
    const varId = prodRes.json.product.variants[0].id;
    const varZeroId = prodRes.json.product.variants[1].id;

    // سباق تزامن متوازٍ على آخر قطعة: طلب واحد ينجح (201) والآخر يُرفض بـ 409 OUT_OF_STOCK_LAST_UNIT
    const [res1, res2] = await Promise.all([
      reqJson(port, { method: 'POST', path: '/api/variants/reserve', token: ownerTok, body: { variantId: varId, qty: 1, idempotencyKey: 'race-1' } }),
      reqJson(port, { method: 'POST', path: '/api/variants/reserve', token: ownerTok, body: { variantId: varId, qty: 1, idempotencyKey: 'race-2' } }),
    ]);
    const codes = [res1.status, res2.status].sort((a, b) => a - b);
    assert.deepEqual(codes, [201, 409]);

    // منع تعطيل متغير برصيد/حجز (409 VARIANT_HAS_ACTIVE_STOCK) مقابل قبول تعطيل متغير برصيد 0
    const badDeact = await reqJson(port, { method: 'PATCH', path: `/api/variants/${varId}/status`, token: ownerTok, body: { isActive: false } });
    assert.equal(badDeact.status, 409);
    assert.equal(badDeact.json.code, 'VARIANT_HAS_ACTIVE_STOCK');

    const okDeact = await reqJson(port, { method: 'PATCH', path: `/api/variants/${varZeroId}/status`, token: ownerTok, body: { isActive: false } });
    assert.equal(okDeact.status, 200);
    assert.equal(okDeact.json.variant.isActive, false);

    // فحص GET /api/variants/health و GET /api/inventory/stagnant و GET /api/inventory/card
    const healthRes = await reqJson(port, { method: 'GET', path: '/api/variants/health', token: ownerTok });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.json.orphanProductCount, 1);
    assert.equal(healthRes.json.totalOnHand, healthRes.json.sellableOnHand + healthRes.json.inactiveOnHand);

    const cardRes = await reqJson(port, { method: 'GET', path: `/api/inventory/card?variantId=${encodeURIComponent(varId)}`, token: ownerTok });
    assert.equal(cardRes.status, 200);
    assert.equal(cardRes.json.stock.qtyOnHand, 1);
    assert.equal(cardRes.json.stock.qtyReserved, 1);
    assert.equal(cardRes.json.stock.availableToSell, 0);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 97B [UI 1/2] — واجهة بطاقة المتغير ومصفوفة المقاسات والراكد وحركات المتغيرات (#variantLifecycleModal) وتطابق dist بايت-لبايت', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend/index.html'), 'utf8');
  const dist = fs.readFileSync(path.resolve(process.cwd(), 'dist/mashroui-min-beiti-v2.html'), 'utf8');
  const h1 = crypto.createHash('sha256').update(html).digest('hex');
  const h2 = crypto.createHash('sha256').update(dist).digest('hex');
  assert.equal(h1, h2, 'يجب تطابق frontend/index.html مع dist/mashroui-min-beiti-v2.html بايت-لبايت');

  for (const token of [
    'id="btnOpenVariantsHub"',
    'id="variantLifecycleModal"',
    'id="vhSizeMatrixGrid"',
    'id="vhCardDetailsBox"',
    'id="vhHealthKpiBar"',
    'id="vhOrphanList"',
    'id="vhStagnantList"',
    'id="vhMovementsTableBody"',
    '/api/inventory/card',
    '/api/variants/health',
    '/api/variants/movements',
    'openDraftPurchaseForLabel',
    'المتاح للبيع (الرصيد − المحجوز)',
  ]) {
    assert.ok(html.includes(token), `يجب وجود العنصر ${token} في واجهة المرحلة 97B`);
  }
});

test('STEP 97B [UI 2/2] — ضوابط أمان الواجهة: صلاحيات inventory.view / inventory.adjust + منع الحجز/التبديل المزدوج + تسجيل في MODAL_IDS', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend/index.html'), 'utf8');
  assert.ok(html.includes('function canViewInventory()'), 'وجود canViewInventory()');
  assert.ok(html.includes('function canAdjustInventory()'), 'وجود canAdjustInventory()');
  assert.ok(html.includes("'variantLifecycleModal'"), 'تسجيل variantLifecycleModal في MODAL_IDS');
  assert.ok(html.includes('vhState.pendingAction'), 'حماية منع النقر/الإرسال المزدوج من الواجهة');
});
