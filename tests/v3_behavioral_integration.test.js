import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server/index.js';
import { SupabasePersistenceAdapter } from '../server/storage.js';

function reqJson(port, { method = 'GET', urlPath = '/', token = null, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body != null ? JSON.stringify(body) : null;
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    if (payload) {
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * خادم محاكاة HTTP لـ Supabase REST + RPC (اختبار عقد محلي — وليس اختبار سحابة Supabase حية!)
 * يختبر فعلياً القراءة من الجداول، الكتابة عبر RPC الذري، منع السجلات اليتيمة عند الحذف، وRollback عند فشل جدول.
 */
function createMockSupabaseServer() {
  const db = {
    projects: [],
    subscriptions: [],
    subscription_payments: [],
    inventory_items: [],
    products: [],
    product_recipes: [],
    orders: [],
    order_items: [],
    inventory_movements: [],
    invoices: [],
    payments: [],
    financial_ledger: [],
    marketing_campaigns: [],
    audit_logs: [],
  };
  let failNextRpc = false;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      const url = new URL(req.url, 'http://127.0.0.1');

      if (req.method === 'POST' && (url.pathname === '/rest/v1/rpc/save_tenant_phase11_12_atomic' || url.pathname === '/rest/v1/rpc/save_saas_system_state_atomic' || url.pathname === '/rest/v1/rpc/save_complete_system_state_atomic')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.method === 'POST' && url.pathname === '/rest/v1/rpc/save_tenant_snapshot_atomic') {
        if (failNextRpc) {
          failNextRpc = false;
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'simulated_table_constraint_failure_rollback' }));
        }
        const pid = body.p_project_id;
        const snap = body.p_snapshot || {};
        // محاكاة معاملة ACID: استبدال نظيف للكيانات النشطة وحذف السجلات المحذوفة (صفر سجلات يتيمة)
        db.projects = db.projects.filter((x) => x.id !== pid);
        db.projects.push({ id: pid, name: snap.storeName, slug: snap.storeSlug || pid, category: snap.selectedCategory || 'sweets', stage: snap.selectedTrack || 'start', whatsapp_phone: snap.storePhone || '', description: snap.storeDescription || '' });

        db.inventory_items = db.inventory_items.filter((x) => x.project_id !== pid);
        for (const i of snap.inventory || []) {
          db.inventory_items.push({ id: i.id, project_id: pid, name: i.name, unit: i.unit, qty: i.qty, min_qty: i.min, unit_cost_lyd: i.unitCost });
        }

        db.products = db.products.filter((x) => x.project_id !== pid);
        db.product_recipes = db.product_recipes.filter((x) => x.project_id !== pid);
        for (const p of snap.menuItems || []) {
          db.products.push({ id: p.id, project_id: pid, name: p.name, category: p.category || 'عام', description: p.desc || '', image_url: p.img || '', price_lyd: p.price, unit_cost_lyd: p.unitCost, is_active: true });
          for (const r of p.recipe || []) {
            db.product_recipes.push({ project_id: pid, product_id: p.id, inventory_item_id: r.inventoryItemId, qty_per_unit: r.qtyPerUnit, unit: r.unit || 'قطعة' });
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, project_id: pid }));
      }

      if (req.method === 'GET' && url.pathname.startsWith('/rest/v1/')) {
        const tbl = url.pathname.replace('/rest/v1/', '');
        let rows = db[tbl] || [];
        const pidParam = url.searchParams.get('project_id');
        const idParam = url.searchParams.get('id');
        if (pidParam && pidParam.startsWith('eq.')) rows = rows.filter((r) => r.project_id === pidParam.slice(3));
        if (idParam && idParam.startsWith('eq.')) rows = rows.filter((r) => r.id === idParam.slice(3));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(rows));
      }

      if (req.method === 'POST' && url.pathname.startsWith('/rest/v1/')) {
        const tbl = url.pathname.replace('/rest/v1/', '');
        const rows = Array.isArray(body) ? body : [body];
        db[tbl] = db[tbl] || [];
        for (const r of rows) {
          db[tbl] = db[tbl].filter((x) => x.id !== r.id);
          db[tbl].push(r);
        }
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(rows));
      }

      res.writeHead(404); res.end();
    });
  });

  return { server, db, triggerNextRpcFailure: () => { failNextRpc = true; } };
}

test('[Mock Supabase Contract] القراءة من Supabase + إنشاء/تعديل/حذف بدون سجلات يتيمة + فشل جدول واحد وRollback', async () => {
  const mock = createMockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const sbPort = mock.server.address().port;

  try {
    const adapter = new SupabasePersistenceAdapter({
      url: `http://127.0.0.1:${sbPort}`,
      serviceRoleKey: 'mock-service-role-key',
    });

    // 1. حفظ مشروع بمنتج ووصفة ومخزون
    await assert.rejects(() => adapter.saveTenantState('prj_sb_001', { storeName: 'bad' }), /UUID/);
    const pid = '11111111-1111-4111-8111-111111111111';
    await adapter.saveTenantState(pid, {
      storeName: 'حلويات طرابلس',
      inventory: [{ id: '22222222-2222-4222-8222-222222222222', name: 'علبة', unit: 'علبة', qty: 10, min: 3, unitCost: 3.5 }],
      menuItems: [{ id: '33333333-3333-4333-8333-333333333333', name: 'بوكس بقلاوة', price: 65.5, unitCost: 7, recipe: [{ inventoryItemId: '22222222-2222-4222-8222-222222222222', qtyPerUnit: 2, unit: 'علبة' }] }],
    });

    // 2. قراءة البيانات مباشرة من Supabase (صفر اعتماد على القرص المحلي!)
    const loaded1 = await adapter.loadTenantState(pid);
    assert.equal(loaded1.storeName, 'حلويات طرابلس');
    assert.equal(loaded1.menuItems.length, 1);
    assert.equal(loaded1.menuItems[0].price, 65.5);
    assert.equal(loaded1.menuItems[0].recipe.length, 1);

    // 3. تعديل المنتج ثم حذفه والتأكد من عدم بقاء أي سجل يتيم في products أو product_recipes!
    await adapter.saveTenantState(pid, {
      storeName: 'حلويات طرابلس',
      inventory: [{ id: '22222222-2222-4222-8222-222222222222', name: 'علبة', unit: 'علبة', qty: 10, min: 3, unitCost: 3.5 }],
      menuItems: [], // حُذف المنتج
    });
    assert.equal(mock.db.products.length, 0, 'يجب حذف المنتج من جدول products بدون ترك سجل قديم');
    assert.equal(mock.db.product_recipes.length, 0, 'يجب حذف وصفة المنتج بدون ترك سجلات يتيمة');

    // 4. فشل جدول/معاملة: يجب أن يرمي خطأ صريحاً ولا يُرجع نجاحاً ولا يُفسد الحالة السابقة
    mock.triggerNextRpcFailure();
    await assert.rejects(
      () => adapter.saveTenantState(pid, { storeName: 'تعديل فاشل', inventory: [], menuItems: [] }),
      /Supabase RPC/
    );
    const loadedAfterFail = await adapter.loadTenantState(pid);
    assert.equal(loadedAfterFail.storeName, 'حلويات طرابلس', 'يجب أن تبقى الحالة السابقة سليمة بعد فشل المعاملة');
  } finally {
    await new Promise((r) => mock.server.close(r));
  }
});

test('[Behavioral E2E] تعدد الجلسات (جهازين)، تعديل وحذف المنتج، CRM، الأكاديمية، النسخ الاحتياطي، وإعادة المحاولة بدون تكرار', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mashroui_v3_e2e_'));
  let app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  let port = app.server.address().port;

  try {
    // 1. تسجيل حساب من جهاز 1
    const dev1 = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'آية', email: 'aya@ly.test', password: 'StrongPassword!3', projectName: 'ركن آية' },
    });
    assert.equal(dev1.status, 201);
    const tokenDev1 = dev1.json.token;

    // 2. تسجيل دخول من جهاز 2 (جلسة ثانية مستقلة لنفس الحساب)
    const dev2 = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/login',
      body: { email: 'aya@ly.test', password: 'StrongPassword!3' },
    });
    assert.equal(dev2.status, 200);
    const tokenDev2 = dev2.json.token;
    assert.notEqual(tokenDev1, tokenDev2);

    // 3. تحديثان متزامنان من الجلستين (جهاز 1 يضيف منتجاً، جهاز 2 يضيف مصروفاً وملاحظة CRM وإعدادات الأكاديمية)
    const [rProd, rExp, rNote, rSettings] = await Promise.all([
      reqJson(port, { method: 'POST', urlPath: '/api/products', token: tokenDev1, body: { name: 'كيك فستق', price: 45.25 } }),
      reqJson(port, { method: 'POST', urlPath: '/api/finance/expenses', token: tokenDev2, body: { title: 'تغليف فاخر', amount: 18.75, category: 'تغليف' } }),
      reqJson(port, { method: 'PUT', urlPath: `/api/customers/${encodeURIComponent('n:أم سارة')}/notes`, token: tokenDev2, body: { note: 'تحب الحلويات بدون مكسرات' } }),
      reqJson(port, { method: 'PUT', urlPath: '/api/project/settings', token: tokenDev2, body: { doctorCase: 'cancel', completedLevelTasks: { l1_1: true }, academy: { open: null, answers: { persona: { who: 'أمهات طرابلس' } } } } }),
    ]);
    assert.equal(rProd.status, 201);
    assert.equal(rExp.status, 201);
    assert.equal(rNote.status, 200);
    assert.equal(rSettings.status, 200);

    const prodId = rProd.json.product.id;

    // 4. تعديل المنتج ثم التحقق، ثم اختبار إعادة المحاولة بـ Idempotency-Key على فاتورة مباشرة دون تكرار
    const updProd = await reqJson(port, { method: 'PUT', urlPath: `/api/products/${prodId}`, token: tokenDev1, body: { name: 'كيك فستق محدث', price: 48.5 } });
    assert.equal(updProd.status, 200);
    assert.equal(updProd.json.product.price, 48.5);

    const idemInv = 'inv-retry-key-001';
    await reqJson(port, { method: 'POST', urlPath: '/api/orders', token: tokenDev1, headers: { 'Idempotency-Key': idemInv }, body: { customer: 'أم سارة', items: 'كيك فستق محدث', total: 48.5 } });
    await reqJson(port, { method: 'POST', urlPath: '/api/orders', token: tokenDev1, headers: { 'Idempotency-Key': idemInv }, body: { customer: 'أم سارة', items: 'كيك فستق محدث', total: 48.5 } });
    const ordCount = await reqJson(port, { urlPath: '/api/orders', token: tokenDev2 });
    assert.equal(ordCount.json.pagination.total, 1, 'إعادة المحاولة بـ Idempotency-Key يجب ألا تكرر الطلبية');

    // 5. تسجيل الخروج من جهاز 1
    await reqJson(port, { method: 'POST', urlPath: '/api/auth/logout', token: tokenDev1 });
    assert.equal((await reqJson(port, { urlPath: '/api/project/state', token: tokenDev1 })).status, 401);

    // 6. إيقاف الخادم وإعادة تشغيله، ثم التحقق من جهاز 2 (أو تسجيل دخول جديد) أن كل التحديثات من الجلستين موجودة!
    await new Promise((r) => app.server.close(r));
    app = createAppServer({ dataDir: tmpDir });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    port = app.server.address().port;

    const stateCheck = await reqJson(port, { urlPath: '/api/project/state', token: tokenDev2 });
    assert.equal(stateCheck.status, 200);
    assert.equal(stateCheck.json.state.menuItems[0].name, 'كيك فستق محدث');
    assert.equal(stateCheck.json.state.menuItems[0].price, 48.5);
    assert.equal(stateCheck.json.state.expenses[0].amount, 18.75);
    assert.equal(stateCheck.json.state.crm.notes['n:أم سارة'].note, 'تحب الحلويات بدون مكسرات');
    assert.equal(stateCheck.json.state.completedLevelTasks.l1_1, true);
    assert.equal(stateCheck.json.state.academy.answers.persona.who, 'أمهات طرابلس');

    // 7. حذف المنتج والتأكد أنه حُذف فعلاً بعد إعادة الجلب
    const delProd = await reqJson(port, { method: 'DELETE', urlPath: `/api/products/${prodId}`, token: tokenDev2 });
    assert.equal(delProd.status, 200);
    assert.equal(delProd.json.deleted, true);
    const prodsAfterDel = await reqJson(port, { urlPath: '/api/products', token: tokenDev2 });
    assert.equal(prodsAfterDel.json.pagination.total, 0);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
