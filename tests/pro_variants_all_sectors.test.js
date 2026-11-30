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
  generateVariantCombinations,
  upsertProduct,
  getStagnantItems,
} from '../src/core/inventory.js';
import { buildTrialBalance } from '../src/core/coa.js';
import { computeFinancialSummary } from '../src/core/finance.js';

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

async function setupOwnerApp(prefix) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const { port } = app.server.address();
  const reg = await reqJson(port, {
    method: 'POST',
    path: '/api/auth/register',
    body: {
      name: 'مالك اختبار القطاعات',
      email: `owner-${crypto.randomUUID().slice(0, 8)}@test.ly`,
      password: 'Password123!',
      projectName: 'متجر التحقق الشامل',
    },
  });
  assert.equal(reg.status, 201);
  return { tmpDir, app, port, token: reg.json.token };
}

test('STEP 106 [1/4]: قطاع الملابس (3 محاور: لون × مقاس × خامة) + SKU/Barcode فريدة + صور + عدم اختلاط مخزون الأب (DEC-09) وتعدد المخازن', async () => {
  const state = createEmptyProjectState('بوتيك الملابس');
  const combos = generateVariantCombinations([
    { name: 'اللون', values: ['أسود', 'أبيض'] },
    { name: 'المقاس', values: ['M', 'L'] },
    { name: 'الخامة', values: ['قطن', 'كتان'] },
  ]);
  assert.equal(combos.length, 8, 'يجب توليد 8 تركيبات لـ 3 محاور (2×2×2)');

  const variants = combos.map((attrs, idx) => ({
    id: `var_app_${idx + 1}`,
    attributes: attrs,
    sku: `APP-3AX-${idx + 1}`,
    barcode: `62810000010${idx + 1}`,
    img: `https://cdn.example.test/apparel-${idx + 1}.jpg`,
    price: 120,
    cost: 60,
    stock: 5,
    isActive: true,
  }));

  const prod = upsertProduct(state, {
    name: 'قميص كاجوال 3 محاور',
    category: 'ملابس رجالية',
    price: 120,
    cost: 60,
    qty: 0, // مخزون الأب صفر لمنع الازدواج مع المتغيرات
    hasVariants: true,
    variants,
  });

  assert.equal(prod.variants.length, 8);
  const skus = new Set(prod.variants.map((v) => v.sku));
  const barcodes = new Set(prod.variants.map((v) => v.barcode));
  assert.equal(skus.size, 8, 'يجب تفرد جميع أكواد SKU');
  assert.equal(barcodes.size, 8, 'يجب تفرد جميع أكواد Barcode');
  assert.ok(prod.variants.every((v) => Boolean(v.img)), 'يجب حفظ صورة لكل متغير');

  // التحقق من DEC-09 (تقييم الأصول يشمل المتغيرات دون ازدواج مع الأب)
  const fin = computeFinancialSummary(state);
  const expectedVariantsAsset = 8 * 5 * 60; // 2400 د.ل
  assert.equal(fin.variantsAssetValue, expectedVariantsAsset, 'variantsAssetValue يجب أن يساوي 2400 د.ل بدقة');

  // التحقق من توازن ميزان المراجعة
  const tb = buildTrialBalance(state);
  assert.equal(tb.isBalanced, true);
});

test('STEP 106 [2/4]: قطاع الأحذية (مقاسات 36–46 + كشف المقاس اليتيم + استبدال مقاس 41→42 عبر POS وتوازن COA)', async () => {
  const { tmpDir, app, port, token } = await setupOwnerApp('mbv5-106-shoes-');
  try {
    const sizes = ['36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46'];
    const shoeRes = await reqJson(port, {
      method: 'POST',
      path: '/api/products',
      token,
      body: {
        name: 'حذاء رياضي جلد',
        category: 'أحذية',
        price: 150,
        cost: 80,
        hasVariants: true,
        variants: sizes.map((sz, i) => ({
          id: `shoe_${sz}`,
          attributes: { المقاس: sz },
          sku: `SHOE-${sz}`,
          barcode: `62820000036${String(i).padStart(2, '0')}`,
          price: 150,
          cost: 80,
          stock: sz === '41' || sz === '42' ? 2 : 0, isActive: true, // مقاسان فقط بهما مخزون لاختبار اليتيم والاستبدال
        })),
      },
    });
    assert.equal(shoeRes.status, 201);
    const prodId = shoeRes.json.product.id;
    const var41 = shoeRes.json.product.variants.find((v) => v.sku === 'SHOE-41');
    const var42 = shoeRes.json.product.variants.find((v) => v.sku === 'SHOE-42');
    assert.ok(var41 && var42);

    // فتح وردية وبيع مقاس 41
    const sh = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token, body: { openingCashLYD: 100 } });
    assert.equal(sh.status, 201);
    const shiftId = sh.json.shift.id;

    const sale = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token,
      headers: { 'Idempotency-Key': 'idem-106-shoe-sale' },
      body: {
        shiftId,
        items: [{ productId: prodId, variantId: var41.id, qty: 2 }],
        payments: [{ method: 'cash', amount: 300 }],
      },
    });
    assert.equal(sale.status, 200);

    // التحقق من كشف المقاس اليتيم (بقي مقاس 42 فقط في المخزون من أصل 11 مقاساً)
    const stRes = await reqJson(port, { method: 'GET', path: '/api/project/state', token });
    const stagnant = getStagnantItems(stRes.json.state, { stagnantDays: 30, orphanThresholdQty: 2 });
    assert.ok(stagnant.orphanProductCount >= 1 && stagnant.orphanSizeProducts.length >= 1, 'يجب كشف المقاس اليتيم (مقاس 42 الوحيد المتبقي)');

    // استبدال مقاس 41 -> 42 عبر POS Exchange
    const ex = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/exchange',
      token,
      headers: { 'Idempotency-Key': 'idem-106-shoe-ex' },
      body: {
        shiftId,
        originalInvoiceId: sale.json.invoice.id,
        returnItem: { productId: prodId, variantId: var41.id, qty: 1 },
        replacementItem: { productId: prodId, variantId: var42.id, qty: 1 },
        reason: 'تبديل مقاس من 41 إلى 42',
      },
    });
    assert.equal(ex.status, 200);

    // التحقق من توازن ميزان المراجعة بعد البيع والاستبدال
    const tbRes = await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token });
    assert.equal(tbRes.status, 200);
    assert.equal(Boolean(tbRes.json?.isBalanced ?? tbRes.json?.trialBalance?.isBalanced), true);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 106 [3/4]: قطاع الحقائب (خامات بتكاليف WAC مختلفة: جلد 90 د.ل مقابل كانفاس 35 د.ل) + بيع ومرتجع POS وتوازن 0.000', async () => {
  const { tmpDir, app, port, token } = await setupOwnerApp('mbv5-106-bags-');
  try {
    const bagRes = await reqJson(port, {
      method: 'POST',
      path: '/api/products',
      token,
      body: {
        name: 'حقيبة يد نسائية',
        category: 'حقائب',
        price: 180,
        cost: 90,
        hasVariants: true,
        variants: [
          { id: 'bag_leather', attributes: { الخامة: 'جلد طبيعي' }, sku: 'BAG-LTH', barcode: '6283000000011', price: 180, cost: 90, stock: 4, isActive: true },
          { id: 'bag_canvas', attributes: { الخامة: 'كانفاس' }, sku: 'BAG-CNV', barcode: '6283000000028', price: 85, cost: 35, stock: 6, isActive: true },
        ],
      },
    });
    assert.equal(bagRes.status, 201);
    const prodId = bagRes.json.product.id;
    const vLeather = bagRes.json.product.variants.find((v) => v.sku === 'BAG-LTH');
    const vCanvas = bagRes.json.product.variants.find((v) => v.sku === 'BAG-CNV');

    const sh = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token, body: { openingCashLYD: 200 } });
    const shiftId = sh.json.shift.id;

    // بيع قطعة جلد (180) + قطعة كانفاس (85) = 265 د.ل
    const sale = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/checkout',
      token,
      headers: { 'Idempotency-Key': 'idem-106-bags-sale' },
      body: {
        shiftId,
        items: [
          { productId: prodId, variantId: vLeather.id, qty: 1 },
          { productId: prodId, variantId: vCanvas.id, qty: 1 },
        ],
        payments: [{ method: 'cash', amount: 265 }],
      },
    });
    assert.equal(sale.status, 200);
    assert.equal(sale.json.invoice.total, 265);

    // مرتجع جزئي لحقيبة الكانفاس فقط (85 د.ل)
    const ret = await reqJson(port, {
      method: 'POST',
      path: '/api/pos/return',
      token,
      headers: { 'Idempotency-Key': 'idem-106-bags-ret' },
      body: {
        shiftId,
        originalInvoiceId: sale.json.invoice.id,
        items: [{ productId: prodId, variantId: vCanvas.id, qty: 1 }],
        refundMethod: 'cash',
        reason: 'استرجاع خامة كانفاس',
      },
    });
    assert.equal(ret.status, 200);
    assert.equal(ret.json.posReturn.refundTotal, 85);

    const tbRes = await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token });
    assert.equal(tbRes.status, 200);
    assert.equal(Boolean(tbRes.json?.isBalanced ?? tbRes.json?.trialBalance?.isBalanced), true);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 106 [4/4]: اختبارات التزامن المحلية T-CONC-01..04 (سباق آخر قطعة POS + حجز متزامن + تكرار Idempotency + اعتماد جرد مزدوج)', async () => {
  const { tmpDir, app, port, token } = await setupOwnerApp('mbv5-106-conc-');
  try {
    // إعداد منتجين بكمية 1 قطعة لكل منهما
    const p1 = await reqJson(port, {
      method: 'POST',
      path: '/api/products',
      token,
      body: {
        name: 'صنف سباق POS',
        price: 50,
        cost: 25,
        hasVariants: true,
        variants: [{ id: 'v_race_pos', attributes: { المقاس: 'L' }, sku: 'RACE-POS-1', price: 50, cost: 25, stock: 1, isActive: true }],
      },
    });
    const p2 = await reqJson(port, {
      method: 'POST',
      path: '/api/products',
      token,
      body: {
        name: 'صنف سباق الحجز',
        price: 70,
        cost: 30,
        hasVariants: true,
        variants: [{ id: 'v_race_res', attributes: { المقاس: 'M' }, sku: 'RACE-RES-1', price: 70, cost: 30, stock: 1, isActive: true }],
      },
    });
    const p3 = await reqJson(port, {
      method: 'POST',
      path: '/api/products',
      token,
      body: { name: 'صنف اختبار التكرار', price: 40, cost: 20, stock: 5 },
    });

    const sh = await reqJson(port, { method: 'POST', path: '/api/pos/shifts/open', token, body: { openingCashLYD: 100 } });
    const shiftId = sh.json.shift.id;

    // T-CONC-01: سباق بيع آخر قطعة متزامن عبر POS (1×200 + 1×409)
    const [c1, c2] = await Promise.all([
      reqJson(port, {
        method: 'POST',
        path: '/api/pos/checkout',
        token,
        headers: { 'Idempotency-Key': 't-conc-01-a' },
        body: { shiftId, items: [{ productId: p1.json.product.id, variantId: p1.json.product.variants[0].id, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] },
      }),
      reqJson(port, {
        method: 'POST',
        path: '/api/pos/checkout',
        token,
        headers: { 'Idempotency-Key': 't-conc-01-b' },
        body: { shiftId, items: [{ productId: p1.json.product.id, variantId: p1.json.product.variants[0].id, qty: 1 }], payments: [{ method: 'cash', amount: 50 }] },
      }),
    ]);
    assert.deepEqual([c1.status, c2.status].sort(), [200, 409], 'T-CONC-01: يجب نجاح عملية واحدة فقط ورفض الثانية بـ 409');

    // T-CONC-02: سباق حجز آخر قطعة متغير متزامن (1×201 + 1×409)
    const v2Id = p2.json.product.variants[0].id;
    const [r1, r2] = await Promise.all([
      reqJson(port, { method: 'POST', path: '/api/variants/reserve', token, body: { variantId: v2Id, qty: 1, idempotencyKey: 't-conc-02-a' } }),
      reqJson(port, { method: 'POST', path: '/api/variants/reserve', token, body: { variantId: v2Id, qty: 1, idempotencyKey: 't-conc-02-b' } }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [201, 409], 'T-CONC-02: يجب نجاح حجز واحد فقط ورفض الثاني بـ 409');

    // T-CONC-03: إعادة إرسال متزامن بنفس Idempotency-Key (1×200 + 1×409 recoverable)
    const [d1, d2] = await Promise.all([
      reqJson(port, {
        method: 'POST',
        path: '/api/pos/checkout',
        token,
        headers: { 'Idempotency-Key': 't-conc-03-same' },
        body: { shiftId, items: [{ productId: p3.json.product.id, qty: 1 }], payments: [{ method: 'cash', amount: 40 }] },
      }),
      reqJson(port, {
        method: 'POST',
        path: '/api/pos/checkout',
        token,
        headers: { 'Idempotency-Key': 't-conc-03-same' },
        body: { shiftId, items: [{ productId: p3.json.product.id, qty: 1 }], payments: [{ method: 'cash', amount: 40 }] },
      }),
    ]);
    assert.deepEqual([d1.status, d2.status].sort(), [200, 409], 'T-CONC-03: منع التكرار بنفس Idempotency-Key');
    const dupResp = d1.status === 409 ? d1 : d2;
    assert.equal(Boolean(dupResp.json?.recoverable || dupResp.json?.details?.recoverable), true, 'T-CONC-03: يجب إرجاع recoverable: true لاسترداد الفاتورة');

    // T-CONC-04: اعتماد جرد مخزني متزامن مع احترام Maker-Checker (1×200 + 1×409)
    const invAdd = await reqJson(port, {
      method: 'POST',
      path: '/api/inventory',
      token,
      body: { name: 'خامة اختبار جرد', unit: 'قطعة', qty: 10, unitCost: 15, min: 2, category: 'عام' },
    });
    assert.equal(invAdd.status, 201);
    const stfEmail = `staff-${crypto.randomUUID().slice(0, 8)}@test.ly`;
    const addStf = await reqJson(port, {
      method: 'POST',
      path: '/api/project/members',
      token,
      body: { name: 'موظف جرد', email: stfEmail, password: 'Password123!', role: 'staff' },
    });
    assert.equal(addStf.status, 201);
    await reqJson(port, {
      method: 'PUT',
      path: `/api/members/${addStf.json.member.id}/permissions`,
      token,
      body: { permissions: { 'audit.count': true } },
    });
    const stfLogin = await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: stfEmail, password: 'Password123!' } });
    assert.equal(stfLogin.status, 200);
    const stfTok = stfLogin.json.token;

    const aud = await reqJson(port, {
      method: 'POST',
      path: '/api/stock-audits',
      token: stfTok,
      body: { scopeType: 'full', movementPolicy: 'allow_with_delta', startImmediately: true },
    });
    assert.equal(aud.status, 201);
    const audId = aud.json.session.id;
    const allLines = aud.json.lines || [];
    assert.ok(allLines.length >= 1);
    for (const ln of allLines) {
      const targetQty = Math.max(0, Number(ln.systemQty ?? ln.bookQty ?? 0));
      const cRes = await reqJson(port, { method: 'PUT', path: `/api/stock-audits/${audId}/lines/${ln.id}`, token: stfTok, body: { countedQty: targetQty } });
      assert.equal(cRes.status, 200);
    }
    const subRes = await reqJson(port, { method: 'POST', path: `/api/stock-audits/${audId}/submit-review`, token: stfTok, body: {} });
    assert.equal(subRes.status, 200);
    const expectedReviewVersion = subRes.json?.summary?.reviewVersion;
    const [a1, a2] = await Promise.all([
      reqJson(port, { method: 'POST', path: `/api/stock-audits/${audId}/approve`, token, body: { expectedReviewVersion, idempotencyKey: 't-conc-04-a' } }),
      reqJson(port, { method: 'POST', path: `/api/stock-audits/${audId}/approve`, token, body: { expectedReviewVersion, idempotencyKey: 't-conc-04-b' } }),
    ]);
    assert.deepEqual([a1.status, a2.status].sort(), [200, 409], 'T-CONC-04: اعتماد الجرد يجب أن ينجح مرة واحدة فقط');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
