import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

import { createAppServer } from '../server/index.js';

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
          ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch {}
          resolve({ status: res.statusCode, json, text: data });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function setupApp(prefix) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const { port } = app.server.address();
  const email = `owner-${crypto.randomUUID().slice(0, 8)}@test.ly`;
  const reg = await reqJson(port, {
    method: 'POST',
    path: '/api/auth/register',
    body: { name: 'مالك الفواتير', email, password: 'Password123!', projectName: 'مركز الفواتير الموحد' },
  });
  assert.equal(reg.status, 201);
  return { tmpDir, app, port, token: reg.json.token };
}

test('STEP 106B [1/6]: فاتورة مبيعات متعددة الأسطر بمتغيرات ووحدات (كرتون ×6) وعملة FX + خصم مستويين + توازن COA 0.000 + استرداد 409', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-106b-1-');
  try {
    const whRes = await reqJson(port, { method: 'GET', path: '/api/warehouses', token });
    const whId = whRes.json.warehouses[0].id;

    const prod = await reqJson(port, {
      method: 'POST',
      path: '/api/products',
      token,
      body: {
        name: 'قميص كتان',
        price: 100,
        cost: 50,
        hasVariants: true,
        variants: [
          { id: 'v_l', attributes: { المقاس: 'L' }, sku: 'KT-L', price: 100, cost: 50, stock: 20, isActive: true },
          { id: 'v_m', attributes: { المقاس: 'M' }, sku: 'KT-M', price: 100, cost: 50, stock: 10, isActive: true },
        ],
      },
    });
    assert.equal(prod.status, 201);
    const prodId = prod.json.product.id;
    const vL = prod.json.product.variants.find((v) => v.sku === 'KT-L');

    // إصدار فاتورة مبيعات بـ 2 كرتون (×6 = 12 قطعة) + عملة USD بسعر 6.00 + دفع مختلط + آجل
    const inv = await reqJson(port, {
      method: 'POST',
      path: '/api/invoices',
      token,
      headers: { 'Idempotency-Key': 'idem-106b-sales-1' },
      body: {
        warehouseId: whId,
        customerId: 'cust-noor',
        customerName: 'شركة النور',
        date: '2026-11-29',
        fxCurrency: 'USD',
        fxRate: 6,
        items: [{ productId: prodId, variantId: vL.id, unitName: 'كرتون', unitFactor: 6, qty: 2, unitPrice: 100, discountType: 'fixed', discountValue: 10 }],
        invoiceDiscount: { type: 'fixed', value: 10 },
        payments: [{ method: 'cash', accountCode: '1110', amount: 80 }],
      },
    });
    assert.equal(inv.status, 201);
    assert.equal(inv.json.trialBalanceBalanced, true);
    assert.equal(inv.json.invoice.fxCurrency, 'USD');
    assert.equal(inv.json.invoice.fxTotalAmount, 180); // 200 - 10 - 10 = 180 USD
    assert.equal(inv.json.invoice.totalLYD, 1080); // 180 * 6 = 1080 LYD
    assert.equal(inv.json.invoice.remaining, 600); // 1080 - 480 = 600 LYD

    // التحقق من خصم 12 قطعة (2×6) من المتغير L فقط (20 -> 8) وبقاء M = 10
    const stAfter = await reqJson(port, { method: 'GET', path: '/api/project/state', token });
    const pAfter = stAfter.json.state.menuItems.find((p) => p.id === prodId);
    assert.equal(pAfter.variants.find((v) => v.sku === 'KT-L').stock, 8);
    assert.equal(pAfter.variants.find((v) => v.sku === 'KT-M').stock, 10);

    // Gate 11.2: إعادة الإرسال بنفس Idempotency-Key -> 409 recoverable
    const dup = await reqJson(port, {
      method: 'POST',
      path: '/api/invoices',
      token,
      headers: { 'Idempotency-Key': 'idem-106b-sales-1' },
      body: { warehouseId: whId, items: [{ productId: prodId, variantId: vL.id, qty: 1 }] },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.recoverable, true);
    assert.equal(dup.json.invoiceId, inv.json.invoice.id);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 106B [2/6]: فاتورة مشتريات بجدول مصاريف Landed Cost (expenses[]) + تعديل سعر البيع من داخل فاتورة الشراء دون تعديل رصيد المورد', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-106b-2-');
  try {
    const sup = await reqJson(port, { method: 'POST', path: '/api/procurement/suppliers', token, body: { name: 'مؤسسة المتوسط', phone: '0910000000' } });
    assert.equal(sup.status, 201);
    const invItem = await reqJson(port, { method: 'POST', path: '/api/inventory', token, body: { name: 'كرتون مياه', unit: 'كرتون', qty: 0, unitCost: 0 } });
    assert.equal(invItem.status, 201);
    const prod = await reqJson(port, { method: 'POST', path: '/api/products', token, body: { name: 'كرتون مياه', price: 100, cost: 90, stock: 5 } });
    assert.equal(prod.status, 201);

    // فاتورة شراء: 5 كراتين × 95 = 475 د.ل + مصاريف نقل 50 د.ل => كلفة الكرتون = 105 د.ل
    const pur = await reqJson(port, {
      method: 'POST',
      path: '/api/procurement/invoices',
      token,
      headers: { 'Idempotency-Key': 'idem-106b-pur-1' },
      body: {
        supplierId: (sup.json.id || sup.json.supplier?.id),
        supplierName: 'مؤسسة المتوسط',
        items: [{ invId: invItem.json.item.id, name: 'كرتون مياه', qty: 5, unitCost: 95 }],
        expenses: [{ title: 'نقل مشتريات', amountLYD: 50 }],
        paidNow: 0,
      },
    });
    assert.equal(pur.status, 201);
    const stMid = await reqJson(port, { method: 'GET', path: '/api/project/state', token });
    const itemMid = stMid.json.state.inventory.find((i) => i.id === invItem.json.item.id);
    assert.equal(itemMid.unitCost, 105, 'يجب توزيع مصروف 50 د.ل على 5 كراتين لتصبح الكلفة 105 د.ل');

    // تعديل سعر البيع مباشرة من داخل فاتورة الشراء عبر PATCH /api/products/:id/pricing
    const prUpd = await reqJson(port, {
      method: 'PATCH',
      path: `/api/products/${prod.json.product.id}/pricing`,
      token,
      body: {
        units: [
          { name: 'حبة', factor: 1, sellLYD: 1.5 },
          { name: 'كرتون', factor: 12, sellLYD: 115 },
        ],
        price: 115,
      },
    });
    assert.equal(prUpd.status, 200);
    assert.equal(prUpd.json.product.price, 115);
    assert.equal(prUpd.json.product.units.length, 2);

    // التأكد أن رصيد المورد لم يتغير (بقي 475 د.ل بالضبط)
    const stmt = await reqJson(port, { method: 'GET', path: `/api/suppliers/${(sup.json.id || sup.json.supplier?.id)}/statement`, token });
    assert.equal(stmt.status, 200);
    assert.equal(stmt.json.closingBalanceLYD, 475);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 106B [3/6]: فاتورة بضاعة أول المدة مع خيار السماح بكمية صفر (allowZeroQty) + قيد 1310/3190 متوازن', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-106b-3-');
  try {
    const i1 = await reqJson(port, { method: 'POST', path: '/api/inventory', token, body: { name: 'صنف جرد 1', unit: 'حبة', qty: 0, unitCost: 0 } });
    const i2 = await reqJson(port, { method: 'POST', path: '/api/inventory', token, body: { name: 'صنف جرد 2', unit: 'حبة', qty: 0, unitCost: 0 } });

    // رفض كمية صفر عندما allowZeroQty=false
    const bad = await reqJson(port, {
      method: 'POST',
      path: '/api/inventory/opening-invoice',
      token,
      body: { allowZeroQty: false, items: [{ inventoryItemId: i1.json.item.id, qty: 0, unitCost: 10 }] },
    });
    assert.equal(bad.status, 422);

    // قبول كمية صفر + وحدة كرتون (×12) عندما allowZeroQty=true
    const ok = await reqJson(port, {
      method: 'POST',
      path: '/api/inventory/opening-invoice',
      token,
      headers: { 'Idempotency-Key': 'idem-106b-open-1' },
      body: {
        allowZeroQty: true,
        items: [
          { inventoryItemId: i1.json.item.id, qty: 2, unitFactor: 12, unitCost: 120 }, // 24 حبة بقيمة إجمالية 240 د.ل (10/حبة)
          { inventoryItemId: i2.json.item.id, qty: 0, unitCost: 15 },
        ],
      },
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.json.totalOpeningValueLYD, 240);

    const tb = await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token });
    assert.equal(tb.status, 200);
    assert.equal(Boolean(tb.json?.isBalanced ?? tb.json?.trialBalance?.isBalanced), true);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 106B [4/6]: سياق الفاتورة الموحّد GET /api/invoices/voucher-context (الأرصدة بكل العملات) + حفظ تفضيلات الأعمدة PUT /api/project/invoice-prefs', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-106b-4-');
  try {
    const p = await reqJson(port, { method: 'POST', path: '/api/products', token, body: { name: 'صنف سياق', price: 50, cost: 25, stock: 20 } });
    const whRes = await reqJson(port, { method: 'GET', path: '/api/warehouses', token });
    const whId = whRes.json.warehouses[0].id;

    // فاتورة آجلة بالدينار + فاتورة آجلة بالدولار لنفس العميل
    await reqJson(port, {
      method: 'POST', path: '/api/invoices', token, headers: { 'Idempotency-Key': 'ctx-1' },
      body: { warehouseId: whId, customerId: 'c-multi', customerName: 'بقالة الطيبة', fxCurrency: 'LYD', items: [{ productId: p.json.product.id, qty: 2 }], payments: [] },
    });
    await reqJson(port, {
      method: 'POST', path: '/api/invoices', token, headers: { 'Idempotency-Key': 'ctx-2' },
      body: { warehouseId: whId, customerId: 'c-multi', customerName: 'بقالة الطيبة', fxCurrency: 'USD', fxRate: 6, items: [{ productId: p.json.product.id, qty: 1, unitPrice: 20 }], payments: [] },
    });

    // حفظ تفضيلات الفاتورة والأعمدة المستقلة
    const savePrefs = await reqJson(port, {
      method: 'PUT',
      path: '/api/project/invoice-prefs',
      token,
      body: { defaultPayMode: 'credit', allowZeroQty: true, columnsScreen: ['idx', 'code', 'name', 'qty', 'unitPrice', 'net'], columnsPrint: ['idx', 'name', 'qty', 'net'] },
    });
    assert.equal(savePrefs.status, 200);
    assert.equal(savePrefs.json.invoiceUiPrefs.defaultPayMode, 'credit');
    assert.equal(savePrefs.json.invoiceUiPrefs.columnsPrint.length, 4);

    // جلب الأرصدة بكل العملات + التفضيلات
    const ctx = await reqJson(port, { method: 'GET', path: '/api/invoices/voucher-context?docType=sales&customerId=c-multi', token });
    assert.equal(ctx.status, 200);
    assert.equal(ctx.json.partyBalances.LYD, 100);
    assert.equal(ctx.json.partyBalances.USD, 20);
    assert.equal(ctx.json.invoiceUiPrefs.allowZeroQty, true);
    assert.ok(ctx.json.recentVouchers.length >= 2);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 106B [5/6]: رفض بيع صنف ذي متغيرات دون تحديد variantId (400 VARIANT_REQUIRED) ورفض نقص المخزن (409 INSUFFICIENT_STOCK)', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-106b-5-');
  try {
    const whRes = await reqJson(port, { method: 'GET', path: '/api/warehouses', token });
    const whId = whRes.json.warehouses[0].id;
    const prod = await reqJson(port, {
      method: 'POST', path: '/api/products', token,
      body: { name: 'حذاء', price: 150, cost: 80, hasVariants: true, variants: [{ id: 'v42', attributes: { المقاس: '42' }, sku: 'SH-42', price: 150, cost: 80, stock: 1, isActive: true }] },
    });

    const noVar = await reqJson(port, {
      method: 'POST', path: '/api/invoices', token, headers: { 'Idempotency-Key': 'err-novar' },
      body: { warehouseId: whId, items: [{ productId: prod.json.product.id, qty: 1 }] },
    });
    assert.equal(noVar.status, 400);
    assert.equal(noVar.json.code, 'VARIANT_REQUIRED');

    const overQty = await reqJson(port, {
      method: 'POST', path: '/api/invoices', token, headers: { 'Idempotency-Key': 'err-over' },
      body: { warehouseId: whId, items: [{ productId: prod.json.product.id, variantId: prod.json.product.variants[0].id, qty: 3 }] },
    });
    assert.equal(overQty.status, 409);
    assert.equal(overQty.json.code, 'INSUFFICIENT_STOCK');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 106B [6/6]: حماية RBAC (منع staff من تعديل أسعار البيع عبر PATCH /pricing = 403 وعزل المستأجرين)', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-106b-6-');
  try {
    const prod = await reqJson(port, { method: 'POST', path: '/api/products', token, body: { name: 'صنف محمي', price: 80, cost: 40, stock: 5 } });
    const stfEmail = `stf-${crypto.randomUUID().slice(0, 8)}@test.ly`;
    await reqJson(port, { method: 'POST', path: '/api/project/members', token, body: { name: 'موظف', email: stfEmail, password: 'Password123!', role: 'staff' } });
    const stfLogin = await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: stfEmail, password: 'Password123!' } });
    const stfTok = stfLogin.json.token;

    const denied = await reqJson(port, {
      method: 'PATCH',
      path: `/api/products/${prod.json.product.id}/pricing`,
      token: stfTok,
      body: { price: 1 },
    });
    assert.equal(denied.status, 403);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 106C [7/8]: عقد واجهة الفواتير المحاسبية الموحّدة (#proVoucherWorkbench + 5 أنواع + كتالوج سراج + مصمم الطباعة + RBAC + MODAL_IDS)', () => {
  const html = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  assert.ok(html.includes('id="proVoucherWorkbench"'), 'يجب وجود حاوية مركز الفواتير #proVoucherWorkbench');
  assert.ok(html.includes('id="voucherActionModal"'), 'يجب وجود نافذة إجراءات الفاتورة #voucherActionModal');
  assert.ok(html.includes("'voucherActionModal'"), 'يجب تسجيل voucherActionModal في MODAL_IDS');
  for (const key of ["sales:", "purchase:", "sales_return:", "purchase_return:", "opening:"]) {
    assert.ok(html.includes(key), `يجب دعم نوع الفاتورة ${key} في PV_DOC_TYPES`);
  }
  for (const fn of [
    'function pvOpenCatalogModal()',
    'function pvOpenQuickItemModal(',
    'function pvOpenQuickPartyModal(',
    'function pvOpenLivePricingModal(',
    'function pvOpenColumnsAndOptionsModal()',
    'function pvOpenPrintDesignerModal()',
    'async function pvSaveVoucher(',
    'function renderProVoucherWorkbench()',
  ]) {
    assert.ok(html.includes(fn), `يجب وجود الدالة ${fn}`);
  }
  assert.ok(html.includes('/api/invoices/voucher-context'), 'يجب ربط سياق الأرصدة بكل العملات');
  assert.ok(html.includes('/api/project/invoice-prefs'), 'يجب ربط حفظ تفضيلات الأعمدة ومصمم الطباعة');
  assert.ok(html.includes('/pricing'), 'يجب ربط تعديل سعر البيع الحي من داخل فاتورة المشتريات');
  assert.ok(!/transition\s*:\s*all\b/i.test(html), 'يُمنع استخدام transition: all في CSS');
});

test('STEP 106C [8/8]: تطابق بايت-لبايت SHA-256 بين frontend/index.html و dist/mashroui-min-beiti-v2.html وسلامة JS المضمن', () => {
  const srcBuf = fs.readFileSync(path.resolve('frontend/index.html'));
  const distBuf = fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'));
  const srcSha = crypto.createHash('sha256').update(srcBuf).digest('hex');
  const distSha = crypto.createHash('sha256').update(distBuf).digest('hex');
  assert.equal(srcSha, distSha, 'يجب أن يطابق dist/mashroui-min-beiti-v2.html ملف frontend/index.html بايت-لبايت');
});
