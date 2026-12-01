import test from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAppServer } from '../server/index.js';
import { setBaseCurrency } from '../src/core/money.js';
import { buildTrialBalance } from '../src/core/coa.js';
import { createEmptyProjectState } from '../src/core/migration.js';
import { upsertBranch, upsertWarehouse, ensureDefaultBranchAndWarehouse } from '../src/core/warehouses.js';
import {
  openPosShift,
  recordShiftCashIO,
  closePosShift,
  reopenPosShift,
  holdPosCart,
  listHeldPosCarts,
  resumePosCart,
  deleteHeldPosCart,
  posCheckout,
  posExchange,
  posReturn,
} from '../src/core/pos.js';

const STAFF_A = { userId: 'u-staff-a', name: 'كاشير أ', role: 'staff' };
const STAFF_B = { userId: 'u-staff-b', name: 'كاشير ب', role: 'staff' };
const MANAGER = { userId: 'u-manager', name: 'مدير الفرع', role: 'manager' };
const ACCOUNTANT = { userId: 'u-acc', name: 'محاسب', role: 'accountant' };

test('STEP 103 [1/4] — دورة الوردية الكاملة بدقة 0.001 د.ل (open -> cash_in/cash_out/drop -> close بفارق 0.000) + Idempotency-Key', () => {
  const state = createEmptyProjectState('متجر نقاط البيع');
  const { defaultBranch: branch, defaultWarehouse: warehouse } = ensureDefaultBranchAndWarehouse(state);

  const opened = openPosShift(state, {
    branchId: branch.id,
    warehouseId: warehouse.id,
    openingCashLYD: 150.125,
  }, STAFF_A);

  assert.equal(opened.shift.status, 'open');
  assert.equal(opened.expectedCashLYD, 150.125);

  // تغذية + سحب + توريد للخزينة مع Idempotency-Key
  const evIn = recordShiftCashIO(state, opened.shift.id, {
    eventType: 'cash_in',
    amountLYD: 50.250,
    reason: 'فكّة إضافية للدرج',
    idempotencyKey: 'cash-ev-001',
  }, STAFF_A);
  assert.equal(evIn.expectedCashLYD, 200.375);

  // منع التكرار بنفس Idempotency-Key
  assert.throws(
    () => recordShiftCashIO(state, opened.shift.id, {
      eventType: 'cash_in',
      amountLYD: 50.250,
      reason: 'محاولة مكررة',
      idempotencyKey: 'cash-ev-001',
    }, STAFF_A),
    (err) => err.code === 'DUPLICATE_IDEMPOTENCY_KEY' && err.statusCode === 409,
  );

  const evOut = recordShiftCashIO(state, opened.shift.id, {
    eventType: 'cash_out',
    amountLYD: 20.125,
    reason: 'شراء أكياس تغليف',
    idempotencyKey: 'cash-ev-002',
  }, STAFF_A);
  assert.equal(evOut.expectedCashLYD, 180.250);

  const evDrop = recordShiftCashIO(state, opened.shift.id, {
    eventType: 'drop',
    amountLYD: 80.250,
    reason: 'توريد منتصف الوردية للخزينة',
    idempotencyKey: 'cash-ev-003',
  }, STAFF_A);
  assert.equal(evDrop.expectedCashLYD, 100);

  // إغلاق الوردية بمطابقة تامة 0.000 د.ل
  const closed = closePosShift(state, opened.shift.id, {
    countedCashLYD: 100.000,
    closeNote: 'تسليم سليم',
  }, STAFF_A);

  assert.equal(closed.shift.status, 'closed');
  assert.equal(closed.expectedCashLYD, 100);
  assert.equal(closed.varianceLYD, 0);
  assert.ok(closed.shift.firstCloseSnapshot);
  assert.equal(closed.shift.firstCloseSnapshot.varianceLYD, 0);
});

test('STEP 103 [2/4] — منع فتح ورديتين لنفس المستخدم (ERR_SHIFT_ALREADY_OPEN) ورفض عدم تطابق المخزن والفرع (ERR_WAREHOUSE_BRANCH_MISMATCH)', () => {
  const state = createEmptyProjectState('متجر متعدد الفروع');
  const { defaultBranch: branch1, defaultWarehouse: wh1 } = ensureDefaultBranchAndWarehouse(state);
  const branch2 = upsertBranch(state, { code: 'BR-2', name: 'فرع بنغازي' });
  const wh2 = upsertWarehouse(state, { branchId: branch2.id, code: 'WH-2', name: 'مخزن بنغازي' });

  // رفض فتح وردية على مخزن لا يتبع الفرع
  assert.throws(
    () => openPosShift(state, { branchId: branch1.id, warehouseId: wh2.id, openingCashLYD: 50 }, STAFF_A),
    (err) => err.code === 'ERR_WAREHOUSE_BRANCH_MISMATCH' && err.statusCode === 400,
  );

  // فتح وردية أولى بنجاح
  const first = openPosShift(state, { branchId: branch1.id, warehouseId: wh1.id, openingCashLYD: 50 }, STAFF_A);
  assert.equal(first.shift.status, 'open');

  // رفض فتح وردية ثانية لنفس المستخدم في نفس الفرع
  assert.throws(
    () => openPosShift(state, { branchId: branch1.id, warehouseId: wh1.id, openingCashLYD: 10 }, STAFF_A),
    (err) => err.code === 'ERR_SHIFT_ALREADY_OPEN' && err.statusCode === 409,
  );

  // رفض المحاسب (بدون pos.shift.open)
  assert.throws(
    () => openPosShift(state, { branchId: branch2.id, warehouseId: wh2.id, openingCashLYD: 0 }, ACCOUNTANT),
    (err) => err.statusCode === 403,
  );
});

test('STEP 103 [3/4] — منع إغلاق وردية الغير (ERR_FORBIDDEN_CLOSE_OTHER_SHIFT) وإعادة الفتح بسبب إلزامي دون مسح الإغلاق الأول', () => {
  const state = createEmptyProjectState('متجر الصلاحيات');
  const { defaultBranch: branch, defaultWarehouse: warehouse } = ensureDefaultBranchAndWarehouse(state);

  const { shift } = openPosShift(state, { branchId: branch.id, warehouseId: warehouse.id, openingCashLYD: 100 }, STAFF_A);

  // STAFF_B لا يستطيع إغلاق وردية STAFF_A
  assert.throws(
    () => closePosShift(state, shift.id, { countedCashLYD: 100 }, STAFF_B),
    (err) => err.code === 'ERR_FORBIDDEN_CLOSE_OTHER_SHIFT' && err.statusCode === 403,
  );

  // MANAGER (يملك pos.shift.close_any) يستطيع الإغلاق
  const closed = closePosShift(state, shift.id, { countedCashLYD: 95, closeNote: 'عجز 5 د.ل' }, MANAGER);
  assert.equal(closed.varianceLYD, -5);
  const firstCloseAt = closed.shift.firstCloseSnapshot.closedAt;

  // STAFF_A لا يستطيع إعادة الفتح
  assert.throws(
    () => reopenPosShift(state, shift.id, { reason: 'نسيت فاتورة' }, STAFF_A),
    (err) => err.statusCode === 403,
  );

  // MANAGER يُرفض بدون سبب إلزامي
  assert.throws(
    () => reopenPosShift(state, shift.id, { reason: '   ' }, MANAGER),
    (err) => err.code === 'REOPEN_REASON_REQUIRED' && err.statusCode === 400,
  );

  // إعادة فتح ناجحة مع الحفاظ الكامل على firstCloseSnapshot وسجل reopenHistory
  const reopened = reopenPosShift(state, shift.id, { reason: 'العثور على ورقة نقدية 5 د.ل تحت الدرج' }, MANAGER);
  assert.equal(reopened.shift.status, 'open');
  assert.equal(reopened.shift.firstCloseSnapshot.closedAt, firstCloseAt);
  assert.equal(reopened.shift.firstCloseSnapshot.varianceLYD, -5);
  assert.equal(reopened.shift.reopenHistory.length, 1);
  assert.equal(reopened.shift.reopenHistory[0].reason, 'العثور على ورقة نقدية 5 د.ل تحت الدرج');
});

test('STEP 103 [4/4] — السلال المعلّقة وملكية الكاشير (ERR_HELD_CART_OWNERSHIP) وصلاحية المشرف', () => {
  const state = createEmptyProjectState('متجر السلال المعلقة');
  const { defaultBranch: branch, defaultWarehouse: warehouse } = ensureDefaultBranchAndWarehouse(state);
  const { shift } = openPosShift(state, { branchId: branch.id, warehouseId: warehouse.id, openingCashLYD: 0 }, STAFF_A);

  const { heldCart } = holdPosCart(state, {
    branchId: branch.id,
    shiftId: shift.id,
    label: 'زبون يعود بعد 10 دقائق',
    cart: [{ productId: 'p1', name: 'حقيبة جلد', qty: 1, unitPrice: 120 }],
  }, STAFF_A);

  // STAFF_B لا يرى سلة STAFF_A ولا يستطيع استئنافها أو حذفها
  assert.equal(listHeldPosCarts(state, { branchId: branch.id }, STAFF_B).length, 0);
  assert.throws(
    () => resumePosCart(state, heldCart.id, STAFF_B),
    (err) => err.code === 'ERR_HELD_CART_OWNERSHIP' && err.statusCode === 403,
  );
  assert.throws(
    () => deleteHeldPosCart(state, heldCart.id, STAFF_B),
    (err) => err.code === 'ERR_HELD_CART_OWNERSHIP' && err.statusCode === 403,
  );

  // MANAGER يراها، وSTAFF_A يستطيع استئنافها
  assert.equal(listHeldPosCarts(state, { branchId: branch.id }, MANAGER).length, 1);
  const resumed = resumePosCart(state, heldCart.id, STAFF_A);
  assert.equal(resumed.heldCart.id, heldCart.id);
  assert.equal(state.posHeldCarts.length, 0);
});

function reqJson(port, { method = 'GET', path: reqPath = '/', token = null, body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json, text: data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('STEP 104 [1/4] — التراجع الذري الكامل All-or-Nothing عند حقن فشل دفع بعد الفاتورة (0 أثر متبقٍ) + دقة العملة الأساسية USD (خانتان)', () => {
  const state = createEmptyProjectState('متجر الذرية');
  setBaseCurrency(state, 'USD');
  const { defaultBranch: branch, defaultWarehouse: warehouse } = ensureDefaultBranchAndWarehouse(state);
  const { shift } = openPosShift(state, { branchId: branch.id, warehouseId: warehouse.id, openingCashLYD: 100.00 }, STAFF_A);

  state.products.push({
    id: 'prod-1',
    name: 'قميص قطن',
    price: 33.33,
    costPrice: 15.10,
    variants: [
      { id: 'var-m', label: 'أسود / M', sku: 'SH-M', barcode: 'SH-M-01', price: 33.33, costPrice: 15.10, qty: 5, isActive: true },
    ],
  });

  // 1. حقن فشل دفع بعد إنشاء الفاتورة -> يجب التراجع التام (0 فاتورة، 0 خصم مخزون، 0 قيد)
  assert.throws(
    () => posCheckout(state, {
      shiftId: shift.id,
      idempotencyKey: 'fail-roll-001',
      items: [{ productId: 'prod-1', variantId: 'var-m', qty: 2 }],
      payments: [{ method: 'cash', amount: 66.66 }],
    }, STAFF_A, {
      afterInvoiceBeforePayment: () => { throw new Error('SIMULATED_PAYMENT_GATEWAY_CRASH'); },
    }),
    /SIMULATED_PAYMENT_GATEWAY_CRASH/,
  );

  assert.equal(state.invoices.length, 0, '0 فاتورة يتيمة بعد التراجع');
  assert.equal(state.orders.length, 0, '0 طلبية يتيمة بعد التراجع');
  assert.equal(state.products[0].variants[0].qty, 5, '0 خصم مخزني بعد التراجع');
  assert.equal(state.journalBatches.length, 0, '0 قيد محاسبي بعد التراجع');
  assert.equal(state.posShifts[0].cashSalesLYD, 0, '0 أثر على الوردية بعد التراجع');

  // 2. تنفيذ سليم بعملة USD (خانتان عشريتان) + توازن ميزان المراجعة
  const ok = posCheckout(state, {
    shiftId: shift.id,
    idempotencyKey: 'usd-ok-001',
    items: [{ productId: 'prod-1', variantId: 'var-m', qty: 2 }],
    payments: [{ method: 'cash', amount: 66.66 }],
  }, STAFF_A);

  assert.equal(ok.invoice.total, 66.66);
  assert.equal(ok.shift.expectedCashLYD, 166.66);
  assert.equal(state.products[0].variants[0].qty, 3);
  const tb = buildTrialBalance(state);
  assert.equal(tb.differenceLYD, 0, 'توازن ميزان المراجعة 0.000 بعد بيع POS');
});

test('STEP 104 [2/4] — HTTP: دفع مختلط + بيع آجل + إعادة إرسال بـ Idempotency-Key (0 تكرار) + رموز الفاتورة + توازن COA', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step104-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'المالك', email: 'own104a@example.com', password: 'password123', projectName: 'متجر POS' },
    });
    const tok = reg.json.token;
    const tid = reg.json.user.tenantId;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    const st = await app.getOrCreateTenantState(tid, 'متجر POS', reg.json.user.id);
    st.menuItems.push({
      id: 'p-shoe',
      name: 'حذاء رياضي',
      price: 200,
      costPrice: 110,
      variants: [
        { id: 'v-42', label: 'أبيض / 42', sku: 'SH-42', barcode: 'SH-42-01', price: 200, costPrice: 110, qty: 10, isActive: true },
      ],
    });
    st.customers = st.customers || [];
    st.customers.push({ id: 'cust-1', name: 'أحمد الليبي', phone: '0911112233' });
    await app.storage.saveTenantState(tid, st);

    // فتح وردية عبر API
    const shRes = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/shifts/open',
      token: tok,
      body: { openingCashLYD: 50 },
    });
    assert.equal(shRes.status, 201);
    const shiftId = shRes.json.shift.id;

    // 1. دفع مختلط (120 نقد + 80 بطاقة مصرفية)
    const mixRes = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token: tok,
      headers: { 'Idempotency-Key': 'pos-mix-001' },
      body: {
        shiftId,
        items: [{ productId: 'p-shoe', variantId: 'v-42', qty: 1 }],
        payments: [
          { method: 'cash', amount: 120 },
          { method: 'bank_card', amount: 80 },
        ],
      },
    });
    assert.equal(mixRes.status, 200);
    assert.equal(mixRes.json.invoice.total, 200);
    assert.equal(mixRes.json.shift.cashSalesLYD, 120);
    assert.equal(mixRes.json.shift.cardSalesLYD, 80);
    assert.ok(mixRes.json.codes?.barcodeSvg?.includes('<svg'));
    assert.ok(mixRes.json.codes?.qrSvg?.includes('<svg'));

    // 2. إعادة إرسال بنفس Idempotency-Key -> 409 وصفر تكرار
    const dupRes = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token: tok,
      headers: { 'Idempotency-Key': 'pos-mix-001' },
      body: {
        shiftId,
        items: [{ productId: 'p-shoe', variantId: 'v-42', qty: 1 }],
        payments: [{ method: 'cash', amount: 200 }],
      },
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.json.code, 'DUPLICATE_IDEMPOTENCY_KEY');

    // 3. بيع آجل لعميل مسجّل (payments: [])
    const credRes = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token: tok,
      headers: { 'Idempotency-Key': 'pos-cred-001' },
      body: {
        shiftId,
        customerId: 'cust-1',
        items: [{ productId: 'p-shoe', variantId: 'v-42', qty: 1 }],
        payments: [],
      },
    });
    assert.equal(credRes.status, 200);
    assert.equal(credRes.json.invoice.remaining, 200);
    assert.equal(credRes.json.invoice.status, 'غير مدفوعة');

    const latest = await app.getOrCreateTenantState(tid, 'متجر POS', reg.json.user.id);
    assert.equal(latest.invoices.length, 2, 'فاتورتان فقط (صفر تكرار)');
    assert.equal(buildTrialBalance(latest).differenceLYD, 0, 'ميزان المراجعة متوازن 0.000');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 104 [3/4] — HTTP: سباق آخر قطعة (1×200 + 1×409) + استبدال مقاس M→L بفرق سعر', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step104-3-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'المالك', email: 'own104b@example.com', password: 'password123', projectName: 'متجر أزياء' },
    });
    const tok = reg.json.token;
    const tid = reg.json.user.tenantId;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    const st = await app.getOrCreateTenantState(tid, 'متجر أزياء', reg.json.user.id);
    st.menuItems.push({
      id: 'p-jkt',
      name: 'جاكيت شتوي',
      price: 100,
      costPrice: 60,
      variants: [
        { id: 'v-m', label: 'أسود / M', sku: 'JKT-M', barcode: 'JKT-M-1', price: 100, costPrice: 60, qty: 1, isActive: true },
        { id: 'v-l', label: 'أسود / L', sku: 'JKT-L', barcode: 'JKT-L-1', price: 125, costPrice: 70, qty: 2, isActive: true },
      ],
    });
    await app.storage.saveTenantState(tid, st);

    const shRes = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token: tok, body: { openingCashLYD: 0 } });
    const shiftId = shRes.json.shift.id;

    // 1. سباق متوازي على آخر قطعة (qty = 1) من مقاس M -> 1×200 + 1×409
    const [r1, r2] = await Promise.all([
      reqJson(port, {
        method: 'POST',
        path: '/api/pos/checkout',
        token: tok,
        headers: { 'Idempotency-Key': 'race-1' },
        body: { shiftId, items: [{ productId: 'p-jkt', variantId: 'v-m', qty: 1 }], payments: [{ method: 'cash', amount: 100 }] },
      }),
      reqJson(port, {
        method: 'POST',
        path: '/api/pos/checkout',
        token: tok,
        headers: { 'Idempotency-Key': 'race-2' },
        body: { shiftId, items: [{ productId: 'p-jkt', variantId: 'v-m', qty: 1 }], payments: [{ method: 'cash', amount: 100 }] },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], 'يجب نجاح طلب واحد فقط ورفض الآخر بـ 409');
    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 409 ? r1 : r2;
    assert.equal(loser.json.code, 'OUT_OF_STOCK_LAST_UNIT');

    // 2. استبدال مقاس M (100 د.ل) -> L (125 د.ل) بفرق سعر +25 د.ل
    const exRes = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/exchange',
      token: tok,
      headers: { 'Idempotency-Key': 'exch-m-to-l-1' },
      body: {
        shiftId,
        originalInvoiceId: winner.json.invoice.id,
        returnItem: { productId: 'p-jkt', variantId: 'v-m', qty: 1, unitPrice: 100 },
        replacementItem: { productId: 'p-jkt', variantId: 'v-l', qty: 1, unitPrice: 125 },
        paymentChannelId: 'cash',
        reason: 'تبديل مقاس إلى L',
      },
    });
    assert.equal(exRes.status, 200);
    assert.equal(exRes.json.deltaLYD, 25);
    assert.equal(exRes.json.shift.cashSalesLYD, 125);

    const latest = await app.getOrCreateTenantState(tid, 'متجر أزياء', reg.json.user.id);
    assert.equal(latest.menuItems[0].variants.find((v) => v.id === 'v-m').qty, 1, 'رجعت قطعة M للمخزون');
    assert.equal(latest.menuItems[0].variants.find((v) => v.id === 'v-l').qty, 1, 'خُصمت قطعة L من المخزون');
    assert.equal(buildTrialBalance(latest).differenceLYD, 0, 'ميزان المراجعة متوازن 0.000 بعد الاستبدال');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 104 [4/4] — HTTP RBAC: 403 لتجاوز حد الخصم pos.discount_max_pct ومنع staff من الاستبدال وعزل admin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step104-4-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'المالك', email: 'own104c@example.com', password: 'password123', projectName: 'متجر RBAC' },
    });
    const ownTok = reg.json.token;
    const tid = reg.json.user.tenantId;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    const st = await app.getOrCreateTenantState(tid, 'متجر RBAC', reg.json.user.id);
    st.menuItems.push({ id: 'p-1', name: 'عطر', price: 100, costPrice: 40, stock: 10 });
    await app.storage.saveTenantState(tid, st);

    // إضافة كاشير staff ومدير بسقف خصم 10%
    const addStaff = await reqJson(port, {
      method: 'POST',
      path: '/api/project/members',
      token: ownTok,
      body: { name: 'كاشير', email: 'staff104@example.com', password: 'password123', role: 'staff' },
    });
    assert.equal(addStaff.status, 201);
    const staffLogin = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/login',
      body: { email: 'staff104@example.com', password: 'password123' },
    });
    const staffTok = staffLogin.json.token;

    const addMgr = await reqJson(port, {
      method: 'POST',
      path: '/api/project/members',
      token: ownTok,
      body: { name: 'مدير', email: 'mgr104@example.com', password: 'password123', role: 'manager' },
    });
    assert.equal(addMgr.status, 201);
    const mgrId = addMgr.json.member?.id || addMgr.json.user?.id || addMgr.json.id;
    const setPerm = await reqJson(port, {
      method: 'PUT',
      path: `/api/members/${mgrId}/permissions`,
      token: ownTok,
      body: { permissionsJson: { 'pos.discount': true, 'pos.discount_max_pct': 10 } },
    });
    assert.equal(setPerm.status, 200);
    const mgrLogin = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/login',
      body: { email: 'mgr104@example.com', password: 'password123' },
    });
    const mgrTok = mgrLogin.json.token;

    // فتح وردية للكاشير ووردية للمدير
    const shStaff = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token: staffTok, body: { openingCashLYD: 0 } });
    assert.equal(shStaff.status, 201);
    const shMgr = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token: mgrTok, body: { openingCashLYD: 0 } });
    assert.equal(shMgr.status, 201);

    // 1. الكاشير يُرفض بـ 403 عند محاولة الخصم أو الاستبدال
    const staffDisc = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token: staffTok,
      headers: { 'Idempotency-Key': 'st-disc-1' },
      body: {
        shiftId: shStaff.json.shift.id,
        items: [{ productId: 'p-1', qty: 1 }],
        discount: { type: 'percent', value: 5, reason: 'خصم غير مصرح' },
        payments: [{ method: 'cash', amount: 95 }],
      },
    });
    assert.equal(staffDisc.status, 403);

    const staffEx = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/exchange',
      token: staffTok,
      headers: { 'Idempotency-Key': 'st-ex-1' },
      body: { shiftId: shStaff.json.shift.id, originalInvoiceId: 'x', returnItem: { productId: 'p-1', qty: 1 }, replacementItem: { productId: 'p-1', qty: 1 } },
    });
    assert.equal(staffEx.status, 403);

    // 2. المدير يُرفض بـ 403 عند تجاوز 10% (طلب 25%) وينجح بـ 200 عند 5%
    const mgrOver = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token: mgrTok,
      headers: { 'Idempotency-Key': 'mgr-over-1' },
      body: {
        shiftId: shMgr.json.shift.id,
        items: [{ productId: 'p-1', qty: 1 }],
        discount: { type: 'percent', value: 25, reason: 'تجاوز السقف' },
        payments: [{ method: 'cash', amount: 75 }],
      },
    });
    assert.equal(mgrOver.status, 403);
    assert.equal(mgrOver.json.code, 'POS_DISCOUNT_EXCEEDS_LIMIT');

    const mgrOk = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token: mgrTok,
      headers: { 'Idempotency-Key': 'mgr-ok-1' },
      body: {
        shiftId: shMgr.json.shift.id,
        items: [{ productId: 'p-1', qty: 1 }],
        discount: { type: 'percent', value: 5, reason: 'عميل دائم' },
        payments: [{ method: 'cash', amount: 95 }],
      },
    });
    assert.equal(mgrOk.status, 200);
    assert.equal(mgrOk.json.invoice.discountAmount, 5);
    assert.equal(mgrOk.json.invoice.total, 95);

    // 3. عزل platform_admin (admin) تماماً عن مسارات POS (403)
    const adminLogin = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/login',
      body: { email: 'admin@mashroui.ly', password: process.env.ADMIN_PASSWORD || 'admin123456' },
    });
    if (adminLogin.status === 200 && adminLogin.json?.token) {
      const admPos = await reqJson(port, { method: 'GET', path: '/api/pos/shifts', token: adminLogin.json.token });
      assert.equal(admPos.status, 403);
    }
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


// ============================================================================
// STEP 105B — Gate 11.1, Gate 11.2, 2-Level Discount, Exchange Guard & Cross-Shift Returns
// ============================================================================

test('STEP 105B [1/3] — Gate 11.1 (تجاهل unitPrice المزوّر) + Gate 11.2 (استرداد 409) + خصم السطر والفاتورة وتوازن 4120', () => {
  const state = createEmptyProjectState('متجر 105B');
  const { defaultBranch: branch, defaultWarehouse: warehouse } = ensureDefaultBranchAndWarehouse(state);
  state.menuItems.push({ id: 'p-milk', name: 'حليب 1ل', price: 10, costPrice: 6, stock: 20 });
  const owner = { userId: 'u-owner', role: 'owner', name: 'أحمد' };
  const { shift } = openPosShift(state, { branchId: branch.id, warehouseId: warehouse.id, openingCashLYD: 100 }, owner);

  const res = posCheckout(state, {
    shiftId: shift.id,
    idempotencyKey: 'idem-105b-gate',
    items: [{
      productId: 'p-milk',
      qty: 2,
      unitPrice: 1, // يجب تجاهله تماماً (Gate 11.1)
      discount: { type: 'percent', value: 10, reason: 'عرض حليب' },
    }],
    discount: { type: 'fixed', value: 1, reason: 'خصم زبون' },
    payments: [{ channelId: 'cash', amount: 17 }],
  }, owner);

  assert.equal(res.invoice.items[0].unitPrice, 10, 'Gate 11.1: يجب فرض السعر الخادمي 10 وليس 1');
  assert.equal(res.invoice.subtotal, 20);
  assert.equal(res.invoice.items[0].lineDiscountAmount, 2);
  assert.equal(res.invoice.items[0].netUnitPrice, 9);
  assert.equal(res.invoice.discountAmount, 3, 'إجمالي الخصم = 2 (سطر) + 1 (فاتورة)');
  assert.equal(res.invoice.total, 17);

  // Gate 11.2: إعادة الإرسال بنفس المفتاح تُرجع 409 مع بيانات الاسترداد الكاملة (invoice + codes)
  assert.throws(
    () => posCheckout(state, {
      shiftId: shift.id,
      idempotencyKey: 'idem-105b-gate',
      items: [{ productId: 'p-milk', qty: 2 }],
      payments: [{ channelId: 'cash', amount: 17 }],
    }, owner),
    (err) => err.code === 'DUPLICATE_IDEMPOTENCY_KEY'
      && err.statusCode === 409
      && err.details?.recoverable === true
      && err.details?.invoice?.id === res.invoice.id
      && Boolean(err.details?.codes?.barcodeSvg),
  );

  const tb = buildTrialBalance(state);
  assert.equal(tb.isBalanced, true, 'ميزان المراجعة يجب أن يبقى متوازناً 0.000');
});

test('STEP 105B [2/3] — تحقق الاستبدال (Section 8) + المرتجع الجزئي بسعر السطر الصافي ومنع تجاوز الكمية', () => {
  const state = createEmptyProjectState('متجر المرتجعات');
  const { defaultBranch: branch, defaultWarehouse: warehouse } = ensureDefaultBranchAndWarehouse(state);
  state.menuItems.push(
    { id: 'p-a', name: 'قميص', price: 100, costPrice: 50, stock: 10 },
    { id: 'p-b', name: 'حذاء', price: 120, costPrice: 60, stock: 10 },
  );
  const owner = { userId: 'u-owner', role: 'owner', name: 'أحمد' };
  const { shift } = openPosShift(state, { branchId: branch.id, warehouseId: warehouse.id, openingCashLYD: 200 }, owner);

  const sale = posCheckout(state, {
    shiftId: shift.id,
    idempotencyKey: 'idem-105b-ret-sale',
    items: [{ productId: 'p-a', qty: 2, discount: { type: 'fixed', value: 20, reason: 'خصم' } }],
    payments: [{ channelId: 'cash', amount: 180 }],
  }, owner);

  // رفض استبدال صنف غير موجود في الفاتورة (400)
  assert.throws(
    () => posExchange(state, {
      shiftId: shift.id,
      originalInvoiceId: sale.invoice.id,
      idempotencyKey: 'idem-105b-ex-bad-item',
      returnItem: { productId: 'p-b', qty: 1 },
      replacementItem: { productId: 'p-a', qty: 1 },
    }, owner),
    (err) => err.code === 'RETURN_ITEM_NOT_IN_INVOICE' && err.statusCode === 400,
  );

  // رفض استبدال كمية أكبر من المباعة (422)
  assert.throws(
    () => posExchange(state, {
      shiftId: shift.id,
      originalInvoiceId: sale.invoice.id,
      idempotencyKey: 'idem-105b-ex-over-qty',
      returnItem: { productId: 'p-a', qty: 3 },
      replacementItem: { productId: 'p-b', qty: 1 },
    }, owner),
    (err) => err.code === 'RETURN_QTY_EXCEEDS_SOLD' && err.statusCode === 422,
  );

  // مرتجع جزئي لقطعة واحدة -> يُرد السعر الصافي 90 وليس 100
  const ret = posReturn(state, {
    shiftId: shift.id,
    invoiceNo: sale.invoice.invoiceNo,
    idempotencyKey: 'idem-105b-ret-1',
    items: [{ productId: 'p-a', qty: 1 }],
    refundMethod: 'cash',
    reason: 'عدم رغبة الزبون',
  }, owner);

  assert.equal(ret.posReturn.refundTotal, 90, 'يجب رد صافي سعر السطر (90) وليس السعر قبل الخصم (100)');
  assert.equal(state.menuItems.find((p) => p.id === 'p-a').stock, 9);

  // رفض إرجاع 2 قطعة بعد إرجاع 1 سابقاً (المتبقي 1 فقط)
  assert.throws(
    () => posReturn(state, {
      shiftId: shift.id,
      originalInvoiceId: sale.invoice.id,
      idempotencyKey: 'idem-105b-ret-over',
      items: [{ productId: 'p-a', qty: 2 }],
      refundMethod: 'cash',
    }, owner),
    (err) => err.code === 'RETURN_QTY_EXCEEDS_SOLD' && err.statusCode === 422,
  );

  const tb = buildTrialBalance(state);
  assert.equal(tb.isBalanced, true, 'ميزان المراجعة يجب أن يبقى متوازناً بعد المرتجع');
});

test('STEP 105B [3/3] — HTTP: فواتير الوردية + سياسة المرتجع عبر وردية مغلقة (403 لـ staff و 200 لـ owner دون تعديل الوردية المغلقة)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-105b-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { email: 'pos105b@test.ly', password: 'Password123!', name: 'مالك 105B', projectName: 'سوبرماركت 105B' },
    });
    assert.equal(reg.status, 201);
    const ownerToken = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    // إضافة موظف staff
    const staffReg = await reqJson(port, {
      method: 'POST',
      path: '/api/project/members',
      token: ownerToken,
      body: { name: 'كاشير 105B', email: 'staff105b@test.ly', password: 'Password123!', role: 'staff' },
    });
    assert.equal(staffReg.status, 201);
    const staffLogin = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/login',
      body: { email: 'staff105b@test.ly', password: 'Password123!' },
    });
    const staffToken = staffLogin.json.token;

    // إنشاء منتج
    const tid = reg.json.user.tenantId;
    const st = await app.getOrCreateTenantState(tid, 'سوبرماركت 105B', reg.json.user.id);
    st.menuItems.push({ id: 'p-oil', name: 'زيت زيتون', price: 50, costPrice: 30, stock: 10 });
    await app.storage.saveTenantState(tid, st);
    const prodId = 'p-oil';

    // فتح وردية #1 والبيع ثم إغلاقها
    const s1 = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token: ownerToken, body: { openingCashLYD: 100 } });
    assert.equal(s1.status, 201);
    const shift1Id = s1.json.shift.id;

    const sale1 = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token: ownerToken,
      headers: { 'Idempotency-Key': 'idem-105b-s1-sale' },
      body: { shiftId: shift1Id, items: [{ productId: prodId, qty: 1 }], payments: [{ channelId: 'cash', amount: 50 }] },
    });
    assert.equal(sale1.status, 200);
    const invNo = sale1.json.invoice.invoiceNo;

    // GET /api/pos/shifts/:id/invoices
    const invList = await reqJson(port, { method: 'GET', path: `/api/pos/shifts/${shift1Id}/invoices`, token: ownerToken });
    assert.equal(invList.status, 200);
    assert.equal(invList.json.invoices.length, 1);

    // إغلاق الوردية #1
    const close1 = await reqJson(port, { method: 'POST', path: `/api/pos/shifts/${shift1Id}/close`, token: ownerToken, body: { countedCashLYD: 150 } });
    assert.equal(close1.status, 200);

    // فتح وردية #2 بواسطة الموظف staff
    const s2Staff = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token: staffToken, body: { openingCashLYD: 200 } });
    assert.equal(s2Staff.status, 201);

    // محاولة الموظف إرجاع فاتورة الوردية المغلقة #1 -> 403 CROSS_SHIFT_RETURN_FORBIDDEN
    const staffRet = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/return',
      token: staffToken,
      headers: { 'Idempotency-Key': 'idem-105b-staff-ret' },
      body: { shiftId: s2Staff.json.shift.id, invoiceNo: invNo, items: [{ productId: prodId, qty: 1 }], refundMethod: 'cash' },
    });
    assert.equal(staffRet.status, 403);
    assert.equal(staffRet.json.code, 'CROSS_SHIFT_RETURN_FORBIDDEN');

    // المالك يفتح وردية #3 وينفذ الإرجاع بنجاح دون تعديل الوردية #1 المغلقة
    const s3Owner = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token: ownerToken, body: { openingCashLYD: 200 } });
    assert.equal(s3Owner.status, 201);
    const ownerRet = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/return',
      token: ownerToken,
      headers: { 'Idempotency-Key': 'idem-105b-owner-ret' },
      body: { shiftId: s3Owner.json.shift.id, invoiceNo: invNo, items: [{ productId: prodId, qty: 1 }], refundMethod: 'cash', reason: 'مرتجع يوم تالٍ' },
    });
    assert.equal(ownerRet.status, 200);
    assert.equal(ownerRet.json.posReturn.isCrossShiftClosed, true);
    assert.equal(ownerRet.json.shift.cashRefundsLYD, 50);
    assert.equal(ownerRet.json.shift.expectedCashLYD, 150, 'الخصم من درج الوردية الحالية فقط (200 - 50)');

    // التحقق من عدم تغيّر الوردية المغلقة #1
    const shiftsAfter = await reqJson(port, { method: 'GET', path: '/api/pos/shifts', token: ownerToken });
    const s1After = shiftsAfter.json.shifts.find((s) => s.id === shift1Id);
    assert.equal(s1After.cashRefundsLYD, 0, 'الوردية المغلقة يجب أن تبقى غير معدّلة تماماً');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('STEP 105C [1/2]: واجهة نقطة البيع POS V12 مدمجة في frontend/index.html مع جميع العناصر الإلزامية وتسجيل MODAL_IDS', () => {
  const htmlPath = path.resolve(process.cwd(), 'frontend', 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  // التحقق من وجود زر التبويب والقسم الرئيسي ونافذة العمليات
  assert.ok(html.includes('data-tab="pos"'), 'يجب وجود زر تبويب نقطة البيع في الشريط الجانبي والهاتف');
  assert.ok(html.includes('id="viewPos"'), 'يجب وجود قسم #viewPos');
  assert.ok(html.includes('id="posActionModal"'), 'يجب وجود نافذة #posActionModal');
  assert.ok(html.includes("'posActionModal'"), 'يجب تسجيل posActionModal في MODAL_IDS');

  // التحقق من العناصر الأساسية لتصميم V12 RTL
  const requiredIds = [
    'posShiftStatusBtn',
    'posWarehouseSelect',
    'posWeightToggleBtn',
    'posScanInput',
    'posQuickGroupsBar',
    'posCategoriesBar',
    'posProductsGrid',
    'posCustomerSelect',
    'posCartList',
    'posInvoiceDiscountBtn',
    'posGrandTotalVal',
    'posAddPaymentLegBtn',
    'posSplitPresetsBtn',
    'posPaymentLegsList',
    'posCheckoutBtn',
    'posBtnPriceCheck',
    'posBtnCalc',
    'posBtnHold',
    'posBtnReturn',
    'posBtnZReport',
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `عنصر POS مفقود في frontend/index.html: #${id}`);
  }

  // التحقق من ربط دوال الدفع المتتالي والميزان واسترداد 409
  assert.ok(html.includes('posCascadePaymentLegs'), 'يجب وجود منطق توزيع المتبقي التلقائي على وسائل الدفع');
  assert.ok(html.includes('posParseScaleBarcode'), 'يجب وجود محلل باركود الميزان EAN-13');
  assert.ok(html.includes('err.status === 409 && err.data && err.data.recoverable'), 'يجب دعم استرداد فاتورة 409 DUPLICATE_IDEMPOTENCY_KEY (Gate 11.2)');
  assert.ok(!html.includes('transition: all'), 'ممنوع استخدام transition: all في CSS');
});

test('STEP 105C [2/2]: مطابقة بناء dist/mashroui-min-beiti-v2.html واحتواؤه على #viewPos و #posActionModal', () => {
  const distPath = path.resolve(process.cwd(), 'dist', 'mashroui-min-beiti-v2.html');
  assert.ok(fs.existsSync(distPath), 'يجب وجود ملف dist/mashroui-min-beiti-v2.html');
  const distHtml = fs.readFileSync(distPath, 'utf8');
  assert.ok(distHtml.includes('id="viewPos"'), 'يجب أن يحتوي dist على #viewPos');
  assert.ok(distHtml.includes('id="posActionModal"'), 'يجب أن يحتوي dist على #posActionModal');
  assert.ok(distHtml.includes('posCascadePaymentLegs'), 'يجب أن يحتوي dist على منطق الدفع المختلط');
});


test('STEP 105D [1/2]: توسيع نوافذ POS المتقدمة (عدّاد الفئات والإغلاق الأعمى + جدول المرتجع المرحلي + محرر المجموعات المحمي + Web Serial USB)', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend', 'index.html'), 'utf8');

  // 1. عدّاد الفئات النقدية للدينار الليبي + الإغلاق الأعمى
  assert.ok(html.includes('POS_LYD_DENOMS'), 'يجب تعريف فئات الدينار الليبي لعدّاد تقرير Z');
  assert.ok(html.includes('posDenomCounterGrid'), 'يجب وجود شبكة عدّاد الفئات النقدية');
  assert.ok(html.includes('posToggleBlindCloseBtn'), 'يجب وجود مفتاح الإغلاق الأعمى Blind Close');

  // 2. جدول المرتجع المرحلي المربوط بمسار فواتير الوردية
  assert.ok(html.includes('/invoices') && html.includes('data-pick-ret-inv'), 'يجب جلب فواتير الوردية واختيار الفاتورة للمرتجع');
  assert.ok(html.includes('data-ret-inc') && html.includes('data-ret-dec'), 'يجب وجود أسهم تحديد كمية المرتجع لكل سطر');

  // 3. محرر المجموعات السريعة متعدد الاختيار + الأقسام المحمية
  assert.ok(html.includes('posGrpProdChecklist') && html.includes('data-grp-chk'), 'يجب وجود محرر متعدد الاختيار لأصناف المجموعة السريعة');
  assert.ok(html.includes('posTabProtectedCats') && html.includes('posProtectedCatsList'), 'يجب وجود تبويب إدارة الأقسام المحمية');

  // 4. ربط الميزان عبر Web Serial USB
  assert.ok(html.includes('posConnectUsbScale') && html.includes('posParseUsbWeightFrame'), 'يجب وجود دوال ربط وقراءة ميزان Web Serial USB');
  assert.ok(html.includes('posUsbConnectToggleBtn') && html.includes('posWeightReadUsbBtn'), 'يجب وجود أزرار ربط وقراءة ميزان USB في النوافذ');
  assert.ok(!html.includes('transition: all'), 'ممنوع استخدام transition: all في CSS');
});

test('STEP 105D [2/2]: تطابق dist/mashroui-min-beiti-v2.html مع جميع ميزات STEP 105D', () => {
  const distHtml = fs.readFileSync(path.resolve(process.cwd(), 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
  assert.ok(distHtml.includes('POS_LYD_DENOMS'), 'يجب احتواء dist على عدّاد الفئات النقدية');
  assert.ok(distHtml.includes('posConnectUsbScale'), 'يجب احتواء dist على ربط الميزان USB');
  assert.ok(distHtml.includes('posGrpProdChecklist'), 'يجب احتواء dist على محرر المجموعات السريعة');
  assert.ok(distHtml.includes('data-pick-ret-inv'), 'يجب احتواء dist على جدول المرتجع المرحلي');
});

test('F29: بيع منتج ذي متغيرات بلا متغير يُرفض كلياً بلا أثر، وإرجاع فاتورة قديمة بلا متغير يبقى ممكناً', () => {
  const state = createEmptyProjectState({ projectName: 'متجر' });
  state.menuItems = [{ id: 'p-var', name: 'حذاء', price: 100, costPrice: 60, isActive: true, variants: [{ id: 'v-1', label: '40', price: 100, stock: 5, isActive: true }] }];
  const { shift } = openPosShift(state, { openingCashLYD: 0 }, { userId: 'u1', role: 'owner' });
  const before = JSON.stringify(state);
  const sell = (items, key) => posCheckout(state, { shiftId: shift.id, items, payments: [{ method: 'cash', amount: 100 }], idempotencyKey: key }, { userId: 'u1', role: 'owner' });
  assert.throws(() => sell([{ productId: 'p-var', qty: 1 }], 'k-1'), (e) => e.code === 'VARIANT_REQUIRED' && e.statusCode === 400);
  assert.equal(JSON.stringify(state), before);
  const ok = sell([{ productId: 'p-var', variantId: 'v-1', qty: 1 }], 'k-2');
  assert.deepEqual(ok.stockAfter, [{ productId: 'p-var', variantId: 'v-1', onHand: 4 }]);
  const legacy = ok.invoice;
  legacy.items[0].variantId = null;
  const ret = posReturn(state, { originalInvoiceId: legacy.id, shiftId: shift.id, items: [{ productId: 'p-var', qty: 1 }], refundMethod: 'cash', idempotencyKey: 'k-3' }, { userId: 'u1', role: 'owner' });
  assert.ok(ret.posReturn);
});
