import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAppServer } from '../server/index.js';
import { EXPECTED_MIGRATIONS } from '../scripts/live-diagnostics.js';
import {
  upsertCategory,
  deleteCategory,
  listCategoriesTree,
  generateVariantCombinations,
  upsertProduct,
  adjustVariantStock,
} from '../src/core/inventory.js';
import { createEmptyProjectState, migrateAndValidateState } from '../src/core/migration.js';

function httpRequest(port, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function startTempServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-step67-'));
  const app = await createAppServer({
    dataDir,
    adminToken: 'step67-admin-secret-token',
    sessionSecret: 'step67-session-secret-key',
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  return {
    app,
    port,
    dataDir,
    close: async () => {
      await new Promise((resolve) => app.server.close(resolve));
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function registerMerchant(port, { name, email, password, projectName, storeSlug }) {
  const res = await httpRequest(port, 'POST', '/api/auth/register', {
    name,
    email,
    password,
    projectName,
    sector: 'fashion',
  });
  assert.equal(res.status, 201, `register failed: ${res.text}`);
  const token = res.json.token;
  if (storeSlug) {
    const upd = await httpRequest(port, 'PUT', '/api/project/settings', {
      storeSlug,
      storeEnabled: true,
      businessSector: 'fashion',
    }, { Authorization: `Bearer ${token}` });
    assert.equal(upd.status, 200, `settings update failed: ${upd.text}`);
  }
  return { token, tenantId: res.json.tenantId || res.json.user?.tenantId };
}

test('STEP 67 [1/6] — التصنيفات الهرمية (3 طبقات) + منع العمق > 3 ومنع الدورات وتحديث الشجرة عبر API', async () => {
  const srv = await startTempServer();
  try {
    const { token } = await registerMerchant(srv.port, {
      name: 'تاجر أزياء 1',
      email: 'cat-fashion@mashroui.ly',
      password: 'Password123!',
      projectName: 'بوتيك طرابلس',
    });
    const auth = { Authorization: `Bearer ${token}` };

    const c1 = await httpRequest(srv.port, 'POST', '/api/categories', { name: 'ملابس' }, auth);
    assert.equal(c1.status, 201);
    assert.equal(c1.json.category.depth, 1);

    const c2 = await httpRequest(srv.port, 'POST', '/api/categories', { name: 'ملابس رجالية', parentId: c1.json.category.id }, auth);
    assert.equal(c2.status, 201);
    assert.equal(c2.json.category.depth, 2);

    const c3 = await httpRequest(srv.port, 'POST', '/api/categories', { name: 'بناطيل', parentId: c2.json.category.id }, auth);
    assert.equal(c3.status, 201);
    assert.equal(c3.json.category.depth, 3);

    // Depth 4 must be rejected
    const c4 = await httpRequest(srv.port, 'POST', '/api/categories', { name: 'جينز سليم', parentId: c3.json.category.id }, auth);
    assert.equal(c4.status, 400, 'يجب رفض الطبقة الرابعة (عمق > 3)');

    // Self-parent circular reference must be rejected in core
    const localState = createEmptyProjectState({});
    const l1 = upsertCategory(localState, { name: 'أحذية' });
    assert.throws(() => upsertCategory(localState, { id: l1.id, name: 'أحذية', parentId: l1.id }));

    const listRes = await httpRequest(srv.port, 'GET', '/api/categories', null, auth);
    assert.equal(listRes.status, 200);
    const flatCats = listRes.json.flat || listRes.json.items || [];
    assert.equal(flatCats.length, 3);
    const leaf = flatCats.find((x) => x.id === c3.json.category.id);
    assert.ok(leaf && leaf.path.includes('ملابس') && leaf.path.includes('ملابس رجالية') && leaf.path.includes('بناطيل'));

    // Core tree helper & safe delete
    const l2 = upsertCategory(localState, { name: 'أحذية رياضية', parentId: l1.id });
    assert.equal(listCategoriesTree(localState).flat.length, 2);
    deleteCategory(localState, l2.id);
    assert.equal(listCategoriesTree(localState).flat.length, 1);
  } finally {
    await srv.close();
  }
});

test('STEP 67 [2/6] — توليد 6 تركيبات مع استبعاد غير المتاح + تفرد SKU/Barcode داخل المشروع وعزل المستأجرين', async () => {
  const srv = await startTempServer();
  try {
    const m1 = await registerMerchant(srv.port, {
      name: 'تاجر أول',
      email: 'fashion1@mashroui.ly',
      password: 'Password123!',
      projectName: 'أزياء 1',
    });
    const m2 = await registerMerchant(srv.port, {
      name: 'تاجر ثانٍ',
      email: 'fashion2@mashroui.ly',
      password: 'Password123!',
      projectName: 'أزياء 2',
    });
    const auth1 = { Authorization: `Bearer ${m1.token}` };
    const auth2 = { Authorization: `Bearer ${m2.token}` };

    const genRes = await httpRequest(srv.port, 'POST', '/api/products/variants/generate', {
      baseSku: 'JKT',
      basePrice: 145.5,
      baseCost: 82.25,
      attributes: [
        { name: 'اللون', values: ['أسود', 'كحلي'] },
        { name: 'المقاس', values: ['M', 'L', 'XL'] },
      ],
    }, auth1);
    assert.equal(genRes.status, 200);
    assert.equal(genRes.json.variants.length, 6, '2 ألوان × 3 مقاسات = 6 تركيبات');

    // Exclude 1 unavailable combination (keep 5) and set explicit SKUs/Barcodes/Stock
    const kept = genRes.json.variants.slice(0, 5).map((v, idx) => ({
      ...v,
      sku: `JKT-2026-${idx + 1}`,
      barcode: `62800010000${idx + 1}`,
      price: idx === 0 ? 145.5 : 155,
      cost: idx === 0 ? 82.25 : 85,
      stock: 5,
      minStock: 1,
      isActive: true,
    }));

    const p1 = await httpRequest(srv.port, 'POST', '/api/products', {
      name: 'جاكيت شتوي صوف',
      price: 145.5,
      cost: 82.25,
      attributes: [
        { name: 'اللون', values: ['أسود', 'كحلي'] },
        { name: 'المقاس', values: ['M', 'L', 'XL'] },
      ],
      variants: kept,
    }, auth1);
    assert.equal(p1.status, 201, `create product failed: ${p1.text}`);
    assert.equal(p1.json.product.variants.length, 5);

    // Duplicate SKU within SAME tenant must fail
    const dupSku = await httpRequest(srv.port, 'POST', '/api/products', {
      name: 'معطف مكرر SKU',
      price: 120,
      variants: [{ label: 'أسود / M', sku: 'JKT-2026-1', price: 120, cost: 60, stock: 2, isActive: true }],
    }, auth1);
    assert.equal(dupSku.status, 409, 'يجب رفض تكرار SKU داخل نفس المشروع (409 Conflict)');

    // Duplicate Barcode within SAME tenant must fail
    const dupBar = await httpRequest(srv.port, 'POST', '/api/products', {
      name: 'معطف مكرر باركود',
      price: 120,
      variants: [{ label: 'رمادي / S', sku: 'UNIQUE-99', barcode: '628000100001', price: 120, cost: 60, stock: 2, isActive: true }],
    }, auth1);
    assert.equal(dupBar.status, 409, 'يجب رفض تكرار الباركود داخل نفس المشروع (409 Conflict)');

    // SAME SKU & Barcode in a DIFFERENT tenant MUST succeed (strict tenant isolation)
    const otherTenantProd = await httpRequest(srv.port, 'POST', '/api/products', {
      name: 'جاكيت متجر آخر',
      price: 140,
      variants: [{ label: 'أسود / M', sku: 'JKT-2026-1', barcode: '628000100001', price: 140, cost: 70, stock: 3, isActive: true }],
    }, auth2);
    assert.equal(otherTenantProd.status, 201, 'يجب السماح بنفس SKU/Barcode في مشروع مستقل آخر');
  } finally {
    await srv.close();
  }
});

test('STEP 67 [3/6] — دورة متجر أزياء كاملة: بيع متغيرين + خصم مخزون معزول + جرد/تعديل + مرتجع وإرجاع المخزون وسجل الحركات', async () => {
  const srv = await startTempServer();
  try {
    const { token } = await registerMerchant(srv.port, {
      name: 'صاحبة بوتيك',
      email: 'lifecycle@mashroui.ly',
      password: 'Password123!',
      projectName: 'بوتيك بنغازي',
    });
    const auth = { Authorization: `Bearer ${token}` };

    const pRes = await httpRequest(srv.port, 'POST', '/api/products', {
      name: 'قميص كتان فاخر',
      price: 95.5,
      cost: 48.25,
      variants: [
        { label: 'أبيض / M', sku: 'SH-W-M', barcode: '628111001', attributes: { 'اللون': 'أبيض', 'المقاس': 'M' }, price: 95.5, cost: 48.25, stock: 10, minStock: 2, isActive: true },
        { label: 'أبيض / L', sku: 'SH-W-L', barcode: '628111002', attributes: { 'اللون': 'أبيض', 'المقاس': 'L' }, price: 100, cost: 50, stock: 6, minStock: 2, isActive: true },
        { label: 'زيتي / M', sku: 'SH-O-M', barcode: '628111003', attributes: { 'اللون': 'زيتي', 'المقاس': 'M' }, price: 105, cost: 52, stock: 4, minStock: 1, isActive: true },
      ],
    }, auth);
    assert.equal(pRes.status, 201);
    const prod = pRes.json.product;
    const [vA, vB, vC] = prod.variants;

    // Create order with 2 units of vA and 1 unit of vB
    const ordRes = await httpRequest(srv.port, 'POST', '/api/orders', {
      customer: 'سالم الفيتوري',
      phone: '0911234567',
      deliveryFee: 10,
      deposit: 50,
      lineItems: [
        { productId: prod.id, variantId: vA.id, variantSku: vA.sku, variantLabel: vA.label, variantAttributes: vA.attributes, qty: 2, unitPrice: 95.5, unitCost: 48.25 },
        { productId: prod.id, variantId: vB.id, variantSku: vB.sku, variantLabel: vB.label, variantAttributes: vB.attributes, qty: 1, unitPrice: 100, unitCost: 50 },
      ],
    }, auth);
    assert.equal(ordRes.status, 201, `order create failed: ${ordRes.text}`);
    const order = ordRes.json.order;
    assert.equal(order.lineItems[0].variantId, vA.id);
    assert.equal(order.lineItems[0].variantSku, 'SH-W-M');
    assert.equal(order.lineItems[1].variantId, vB.id);

    // Deliver order -> deduct stock ONLY from vA (10->8) and vB (6->5), vC stays 4
    const deliv = await httpRequest(srv.port, 'POST', `/api/orders/${order.id}/deliver`, {}, auth);
    assert.equal(deliv.status, 200, `deliver failed: ${deliv.text}`);

    const afterDeliv = await httpRequest(srv.port, 'GET', '/api/project/state', null, auth);
    const pAfter = afterDeliv.json.state.menuItems.find((p) => p.id === prod.id);
    assert.equal(pAfter.variants.find((v) => v.id === vA.id).stock, 8);
    assert.equal(pAfter.variants.find((v) => v.id === vB.id).stock, 5);
    assert.equal(pAfter.variants.find((v) => v.id === vC.id).stock, 4, 'المتغير غير المباع يجب ألا يتأثر');

    // Manual stock adjustment (+3 on vC -> 7)
    const adjRes = await httpRequest(srv.port, 'POST', `/api/products/${prod.id}/variants/${vC.id}/adjust-stock`, {
      newQty: 7,
      note: 'توريد جديد من المخزن',
    }, auth);
    assert.equal(adjRes.status, 200, `adjust failed: ${adjRes.text}`);
    assert.equal(adjRes.json.variant.stock, 7);

    // Return order -> restore stock on vA (8->10) and vB (5->6)
    const retRes = await httpRequest(srv.port, 'POST', `/api/orders/${order.id}/return`, {
      reason: 'تبديل مقاس',
      restock: true,
    }, auth);
    assert.equal(retRes.status, 200, `return failed: ${retRes.text}`);

    const afterRet = await httpRequest(srv.port, 'GET', '/api/project/state', null, auth);
    const pRet = afterRet.json.state.menuItems.find((p) => p.id === prod.id);
    assert.equal(pRet.variants.find((v) => v.id === vA.id).stock, 10);
    assert.equal(pRet.variants.find((v) => v.id === vB.id).stock, 6);
    assert.equal(pRet.variants.find((v) => v.id === vC.id).stock, 7);

    // Check variant movements ledger via API
    const movRes = await httpRequest(srv.port, 'GET', '/api/variants/movements', null, auth);
    assert.equal(movRes.status, 200);
    assert.ok(movRes.json.items.length >= 5, 'يجب تسجيل حركات البيع والجرد والاسترجاع في دفتر حركات المتغيرات');
  } finally {
    await srv.close();
  }
});

test('STEP 67 [4/6] — المتجر العام (/store/:slug) مع شجرة التصنيفات والمتغيرات + منع تسريب التكلفة + منع بيع النافد', async () => {
  const srv = await startTempServer();
  try {
    const { token } = await registerMerchant(srv.port, {
      name: 'متجر أحذية',
      email: 'shoes-pub@mashroui.ly',
      password: 'Password123!',
      projectName: 'أحذية سبها',
      storeSlug: 'sebha-shoes-pro',
    });
    const auth = { Authorization: `Bearer ${token}` };

    const cat = await httpRequest(srv.port, 'POST', '/api/categories', { name: 'أحذية جلدية' }, auth);
    assert.equal(cat.status, 201);

    const pRes = await httpRequest(srv.port, 'POST', '/api/products', {
      name: 'حذاء رسمي إيطالي',
      categoryId: cat.json.category.id,
      price: 210,
      cost: 115.75,
      variants: [
        { label: 'بني / 42', sku: 'SHOE-BR-42', attributes: { 'اللون': 'بني', 'المقاس': '42' }, price: 210, cost: 115.75, stock: 3, isActive: true },
        { label: 'أسود / 43', sku: 'SHOE-BK-43', attributes: { 'اللون': 'أسود', 'المقاس': '43' }, price: 220, cost: 120.5, stock: 0, isActive: true },
        { label: 'موقوف / 44', sku: 'SHOE-OFF-44', attributes: { 'اللون': 'رمادي', 'المقاس': '44' }, price: 190, cost: 90, stock: 5, isActive: false },
      ],
    }, auth);
    assert.equal(pRes.status, 201);
    const prod = pRes.json.product;
    const inStockVar = prod.variants.find((v) => v.sku === 'SHOE-BR-42');
    const outOfStockVar = prod.variants.find((v) => v.sku === 'SHOE-BK-43');

    // Public catalog payload must expose categories & active variants ONLY, and NEVER leak cost
    const pubRes = await httpRequest(srv.port, 'GET', '/api/public/store/sebha-shoes-pro');
    assert.equal(pubRes.status, 200);
    assert.ok(Array.isArray(pubRes.json.categories) && pubRes.json.categories.length === 1);
    const pubProd = pubRes.json.products.find((p) => p.id === prod.id);
    assert.ok(pubProd);
    assert.equal(pubProd.variants.length, 2, 'المتغير غير النشط يجب ألا يظهر في المتجر العام');
    assert.equal(pubRes.text.includes('115.75'), false, 'يُمنع تسريب تكلفة المتغير في المتجر العام');
    assert.equal(pubRes.text.includes('"cost"'), false, 'يُمنع ظهور حقل cost في الحمولة العامة');

    // Public order with valid in-stock variant (tampered price 1 LYD must be ignored by server)
    const ordOk = await httpRequest(srv.port, 'POST', '/api/public/store/sebha-shoes-pro/order', {
      customer: 'زبون عام',
      phone: '0925554433',
      items: [{ productId: prod.id, variantId: inStockVar.id, qty: 2, price: 1 }],
    }, { 'Idempotency-Key': 'pub-var-order-1' });
    assert.equal(ordOk.status, 201, `public order failed: ${ordOk.text}`);
    assert.equal(ordOk.json.subtotal, 420, `يجب تسعير المتغير من الخادم (2 × 210 = 420 د.ل) — got: ${ordOk.text}`);

    // Public order with out-of-stock variant must be rejected
    const ordOos = await httpRequest(srv.port, 'POST', '/api/public/store/sebha-shoes-pro/order', {
      customer: 'زبون نافد',
      phone: '0925554499',
      items: [{ productId: prod.id, variantId: outOfStockVar.id, qty: 1 }],
    }, { 'Idempotency-Key': 'pub-var-order-oos' });
    assert.equal(ordOos.status, 409, 'يجب رفض طلب متغير نفد من المخزون (stock=0)');
  } finally {
    await srv.close();
  }
});

test('STEP 67 [5/6] — التوافق العكسي للمنتجات التقليدية بدون متغيرات + ترحيل الحالة + دالة التوليد في النواة', () => {
  const st = migrateAndValidateState({
    schemaVersion: 5,
    menuItems: [{ id: 'p-legacy', name: 'بوكس بقلاوة تقليدي', price: 65.5, cost: 20 }],
  });
  assert.ok(Array.isArray(st.categories));
  assert.ok(Array.isArray(st.variantMovements));
  assert.equal(st.menuItems[0].name, 'بوكس بقلاوة تقليدي');

  const pSimple = upsertProduct(st, { name: 'منتج بسيط بدون متغيرات', price: 30, cost: 12 });
  assert.equal(pSimple.variants.length, 0);

  const combos = generateVariantCombinations([
    { name: 'اللون', values: ['أسود', 'جملي'] },
    { name: 'الحجم', values: ['صغير', 'كبير'] },
  ], { baseSku: 'BAG', basePrice: 80, baseCost: 40 });
  assert.equal(combos.length, 4);

  const pVar = upsertProduct(st, { name: 'حقيبة يد', price: 80, cost: 40, variants: combos.map((c) => ({ ...c, stock: 2 })) });
  const adj = adjustVariantStock(st, { productId: pVar.id, variantId: pVar.variants[0].id, newQty: 5, note: 'جرد افتتاحي' });
  assert.equal(adj.variant.stock, 5);
});

test('STEP 67 [6/6] — العقد البنيوي والأمني لـ Migration 016 وتسلسل EXPECTED_MIGRATIONS (001–016)', () => {
  const mig16Path = path.resolve('supabase/migrations/016_pro_variants_and_categories_engine.sql');
  assert.ok(fs.existsSync(mig16Path), 'ملف Migration 016 مفقود');
  const sql = fs.readFileSync(mig16Path, 'utf8');

  for (const required of [
    'CREATE TABLE IF NOT EXISTS public.product_categories',
    'CHECK (depth BETWEEN 1 AND 3)',
    'CREATE TABLE IF NOT EXISTS public.product_attributes',
    'CREATE TABLE IF NOT EXISTS public.product_variants',
    'CREATE TABLE IF NOT EXISTS public.variant_stock_movements',
    'ENABLE ROW LEVEL SECURITY',
    '(SELECT auth.uid())',
    'save_tenant_variants_atomic',
    'pg_advisory_xact_lock',
    'GRANT EXECUTE ON FUNCTION public.save_tenant_variants_atomic',
  ]) {
    assert.ok(sql.includes(required), `Migration 016 يفتقد بنداً إلزامياً: ${required}`);
  }

  // Verify EXPECTED_MIGRATIONS covers 001..016 contiguously
  assert.ok(EXPECTED_MIGRATIONS.length >= 16);
  for (let i = 1; i <= 16; i++) {
    const prefix = String(i).padStart(3, '0');
    assert.equal(EXPECTED_MIGRATIONS[i - 1].version, prefix, `فجوة أو خلل في تسلسل Migration ${prefix}`);
  }
});
