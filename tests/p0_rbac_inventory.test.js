import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAppServer } from '../server/index.js';

function httpRequest(port, { method = 'GET', path: urlPath = '/', token = null, body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json, text: data });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('STEP 80A [1/4] — إغلاق تعديل الكمية الصامت عبر PATCH /api/inventory/:id وإلزام الحركات الموثّقة عبر /adjust و /dispose', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step80a-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'سارة المالكة', email: 'owner80a@example.com', password: 'password123', projectName: 'متجر الأناقة' },
    });
    assert.equal(reg.status, 201);
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) {
      sub.plan = 'full';
      sub.status = 'active';
      sub.limits = { ...(sub.limits || {}), maxStaff: 10, maxUsers: 11 };
    }

    const addItem = await httpRequest(port, {
      method: 'POST',
      path: '/api/inventory',
      token: ownerTok,
      body: { name: 'قماش حرير', unit: 'متر', qty: 20, min: 5, unitCost: 15 },
    });
    assert.equal(addItem.status, 201);
    const itemId = addItem.json.item.id;

    // 1. PATCH بالكمية أو delta يُرفض بـ 400 DIRECT_QTY_MUTATION_FORBIDDEN
    const badQtyPatch = await httpRequest(port, {
      method: 'PATCH',
      path: `/api/inventory/${itemId}`,
      token: ownerTok,
      body: { qty: 999 },
    });
    assert.equal(badQtyPatch.status, 400);
    assert.equal(badQtyPatch.json.code, 'DIRECT_QTY_MUTATION_FORBIDDEN');

    const badDeltaPatch = await httpRequest(port, {
      method: 'PATCH',
      path: `/api/inventory/${itemId}`,
      token: ownerTok,
      body: { delta: 50 },
    });
    assert.equal(badDeltaPatch.status, 400);
    assert.equal(badDeltaPatch.json.code, 'DIRECT_QTY_MUTATION_FORBIDDEN');

    // 2. PATCH للبيانات الوصفية فقط ينجح بـ 200 ولا يغير الكمية
    const descPatch = await httpRequest(port, {
      method: 'PATCH',
      path: `/api/inventory/${itemId}`,
      token: ownerTok,
      body: { name: 'قماش حرير فاخر', unitCost: 18 },
    });
    assert.equal(descPatch.status, 200);
    assert.equal(descPatch.json.item.name, 'قماش حرير فاخر');
    assert.equal(descPatch.json.item.qty, 20);

    // 3. POST /api/inventory/:id/adjust يسجّل حركة مخزنية ويدعم Idempotency (409 عند التكرار) و422 عند الرصيد السالب
    const adj1 = await httpRequest(port, {
      method: 'POST',
      path: `/api/inventory/${itemId}/adjust`,
      token: ownerTok,
      body: { qtyDelta: 5, reason: 'تسوية استلام', idempotencyKey: 'adj-key-1' },
    });
    assert.equal(adj1.status, 201);
    assert.equal(adj1.json.item.qty, 25);
    assert.equal(adj1.json.movement.type, 'adjustment');
    assert.equal(adj1.json.movement.qtyDelta, 5);

    const adjDup = await httpRequest(port, {
      method: 'POST',
      path: `/api/inventory/${itemId}/adjust`,
      token: ownerTok,
      body: { qtyDelta: 5, reason: 'تكرار', idempotencyKey: 'adj-key-1' },
    });
    assert.equal(adjDup.status, 409);
    assert.equal(adjDup.json.code, 'DUPLICATE_IDEMPOTENCY_KEY');

    const adjNeg = await httpRequest(port, {
      method: 'POST',
      path: `/api/inventory/${itemId}/adjust`,
      token: ownerTok,
      body: { qtyDelta: -100, reason: 'تجاوز الرصيد' },
    });
    assert.equal(adjNeg.status, 422);
    assert.equal(adjNeg.json.code, 'NEGATIVE_STOCK');

    // 4. POST /api/inventory/:id/dispose يسجّل حركة dispose_out ويخصم الرصيد
    const disp1 = await httpRequest(port, {
      method: 'POST',
      path: `/api/inventory/${itemId}/dispose`,
      token: ownerTok,
      body: { qty: 3, reason: 'تلف رطوبة', idempotencyKey: 'disp-key-1' },
    });
    assert.equal(disp1.status, 201);
    assert.equal(disp1.json.item.qty, 22);
    assert.equal(disp1.json.movement.type, 'dispose_out');
    assert.equal(disp1.json.movement.qtyDelta, -3);

    const dispDup = await httpRequest(port, {
      method: 'POST',
      path: `/api/inventory/${itemId}/dispose`,
      token: ownerTok,
      body: { qty: 3, reason: 'تكرار', idempotencyKey: 'disp-key-1' },
    });
    assert.equal(dispDup.status, 409);
    assert.equal(dispDup.json.code, 'DUPLICATE_IDEMPOTENCY_KEY');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 80A [2/4] — فرض RBAC على مسارات المخزون والجرد والفريق للأدوار (staff / manager / admin) وتحديث الصلاحيات عبر PUT /api/members/:id/permissions', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step80a-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    // 1. تسجيل المالك وإنشاء صنف مخزون
    const reg = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'خالد المالك', email: 'owner80a2@example.com', password: 'password123', projectName: 'بوتيك طرابلس' },
    });
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) {
      sub.plan = 'full';
      sub.status = 'active';
    }

    const addItem = await httpRequest(port, {
      method: 'POST',
      path: '/api/inventory',
      token: ownerTok,
      body: { name: 'حقيبة جلد', unit: 'قطعة', qty: 10, min: 2, unitCost: 80 },
    });
    const itemId = addItem.json.item.id;

    // 2. إنشاء موظف staff ومدير manager
    const addStaff = await httpRequest(port, {
      method: 'POST',
      path: '/api/project/members',
      token: ownerTok,
      body: { name: 'موظف كاشير', email: 'staff80a@example.com', password: 'password123', role: 'staff' },
    });
    assert.equal(addStaff.status, 201);
    const staffId = addStaff.json.member.id;

    const addManager = await httpRequest(port, {
      method: 'POST',
      path: '/api/project/members',
      token: ownerTok,
      body: { name: 'مدير تشغيل', email: 'mgr80a@example.com', password: 'password123', role: 'manager' },
    });
    assert.equal(addManager.status, 201);

    const staffLogin = await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'staff80a@example.com', password: 'password123' } });
    const staffTok = staffLogin.json.token;

    const mgrLogin = await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'mgr80a@example.com', password: 'password123' } });
    const mgrTok = mgrLogin.json.token;

    // 3. staff يقرأ المخزون (200) ويُرفض في الشراء/التعديل/الجرد/الإتلاف/الهدر/إدارة الفريق (403)
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/inventory', token: staffTok })).status, 200);
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/inventory/movements', token: staffTok })).status, 200);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/inventory/purchases', token: staffTok, body: { inventoryItemId: itemId, qty: 2, unitCost: 80 } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'PATCH', path: `/api/inventory/${itemId}`, token: staffTok, body: { name: 'محاولة' } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/inventory/audit', token: staffTok, body: { inventoryItemId: itemId, countedQty: 8 } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/inventory/waste', token: staffTok, body: { inventoryItemId: itemId, qty: 1 } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: `/api/inventory/${itemId}/dispose`, token: staffTok, body: { qty: 1 } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'PUT', path: `/api/members/${staffId}/permissions`, token: staffTok, body: { permissionsJson: { 'inventory.receive': true } } })).status, 403);

    // 4. manager ينجح في الاستلام والتسوية والعدّ (201/200) ويُرفض في الإتلاف والهدر (Owner-Only) وإدارة الصلاحيات (403)
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/inventory/purchases', token: mgrTok, body: { inventoryItemId: itemId, qty: 5, unitCost: 80 } })).status, 201);
    assert.equal((await httpRequest(port, { method: 'POST', path: `/api/inventory/${itemId}/adjust`, token: mgrTok, body: { qtyDelta: 1, reason: 'تسوية مدير' } })).status, 201);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/inventory/audit', token: mgrTok, body: { inventoryItemId: itemId, countedQty: 15 } })).status, 200);
    assert.equal((await httpRequest(port, { method: 'POST', path: `/api/inventory/${itemId}/dispose`, token: mgrTok, body: { qty: 1 } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/inventory/waste', token: mgrTok, body: { inventoryItemId: itemId, qty: 1 } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'PUT', path: `/api/members/${staffId}/permissions`, token: mgrTok, body: { permissionsJson: { 'inventory.receive': true } } })).status, 403);

    // 5. المالك يمنح staff صلاحية inventory.receive عبر PUT /api/members/:id/permissions -> ينجح staff في الاستلام فوراً (201)
    const grantRes = await httpRequest(port, {
      method: 'PUT',
      path: `/api/members/${staffId}/permissions`,
      token: ownerTok,
      body: { permissionsJson: { 'inventory.receive': true } },
    });
    assert.equal(grantRes.status, 200);
    assert.equal(grantRes.json.ok, true);
    assert.equal(grantRes.json.permissionsJson['inventory.receive'], true);

    const staffPurchaseAfterGrant = await httpRequest(port, {
      method: 'POST',
      path: '/api/inventory/purchases',
      token: staffTok,
      body: { inventoryItemId: itemId, qty: 2, unitCost: 80 },
    });
    assert.equal(staffPurchaseAfterGrant.status, 201);

    // 6. محاولة منح صلاحية Owner-Only (rbac.manage) تُرفض بـ 400
    const badGrant = await httpRequest(port, {
      method: 'PUT',
      path: `/api/members/${staffId}/permissions`,
      token: ownerTok,
      body: { permissionsJson: { 'rbac.manage': true } },
    });
    assert.equal(badGrant.status, 400);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 80A [3/4] — عزل platform_admin (admin) تماماً عن مسارات المخزون والفريق (403 ERR_PLATFORM_ADMIN_TENANT_DENIED)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step80a-3-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'admin80a@example.com', password: 'password123', name: 'مدير المنصة' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const adminLogin = await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'admin80a@example.com', password: 'password123' } });
    const adminTok = adminLogin.json.token;

    for (const [method, urlPath, body] of [
      ['GET', '/api/inventory', null],
      ['POST', '/api/inventory', { name: 'اختراق' }],
      ['GET', '/api/inventory/movements', null],
      ['GET', '/api/project/members', null],
      ['POST', '/api/inventory/waste', { inventoryItemId: 'x', qty: 1 }],
    ]) {
      const r = await httpRequest(port, { method, path: urlPath, token: adminTok, body });
      assert.equal(r.status, 403, `admin must get 403 on ${method} ${urlPath}`);
      assert.equal(r.json.code, 'ERR_PLATFORM_ADMIN_TENANT_DENIED');
    }
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 80A [4/4] — استبدال generateId بـ generateUUID في الجرد والهدر داخل src/core/inventory.js', async () => {
  const { performStockAudit, recordActualWaste } = await import('../src/core/inventory.js');
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const state = {
    inventory: [{ id: '11111111-1111-4111-8111-111111111111', name: 'سكر', unit: 'كغ', qty: 10, min: 2, unitCost: 4 }],
    inventoryMovements: [],
  };
  const aud = performStockAudit(state, '11111111-1111-4111-8111-111111111111', 8, 'جرد');
  assert.match(aud.movement.referenceId, uuidRe, 'referenceId في الجرد يجب أن يكون UUID قياسياً');
  const wst = recordActualWaste(state, { inventoryItemId: '11111111-1111-4111-8111-111111111111', qty: 2, reason: 'تلف' });
  assert.match(wst.movement.referenceId, uuidRe, 'referenceId في الهدر يجب أن يكون UUID قياسياً');
});

test('STEP 82 [UI] — لوحة الصلاحيات الـ 43 (#teamPermissionsModal) وإزالة أزرار +/- الصامتة وتطابق النسخة المستقلة بايت-لبايت', async () => {
  const crypto = await import('node:crypto');
  const { CANONICAL_PERMISSIONS } = await import('../src/core/rbac.js');
  const frontPath = path.join(process.cwd(), 'frontend', 'index.html');
  const distPath = path.join(process.cwd(), 'dist', 'mashroui-min-beiti-v2.html');
  const frontBuf = fs.readFileSync(frontPath);
  const distBuf = fs.readFileSync(distPath);
  const html = frontBuf.toString('utf8');

  // 1. إزالة أزرار +/- الصامتة والنداء القديم PATCH { delta }
  assert.equal(html.includes('data-stk-inc'), false, 'يجب إزالة زر + الصامت من الواجهة');
  assert.equal(html.includes('data-stk-dec'), false, 'يجب إزالة زر - الصامت من الواجهة');
  assert.equal(/method:\s*'PATCH',\s*body:\s*\{\s*delta:/.test(html), false, 'يجب إزالة نداء PATCH { delta } الصامت');

  // 2. وجود نافذة التسوية الموثقة المرتبطة بـ /adjust ونافذة الصلاحيات الـ 43
  assert.ok(html.includes('id="invAdjustModal"'));
  assert.ok(html.includes('/adjust'));
  assert.ok(html.includes('id="teamPermissionsModal"'));
  assert.ok(html.includes('pos.discount_max_pct'));
  for (const perm of CANONICAL_PERMISSIONS) {
    assert.ok(html.includes(`'${perm}'`), `الصلاحية ${perm} يجب أن تظهر في لوحة الصلاحيات الـ 43`);
  }

  // 3. تطابق بايت-لبايت (SHA-256) بين frontend/index.html و dist/mashroui-min-beiti-v2.html
  const shaFront = crypto.createHash('sha256').update(frontBuf).digest('hex');
  const shaDist = crypto.createHash('sha256').update(distBuf).digest('hex');
  assert.equal(shaFront, shaDist, 'يجب تطابق النسخة المستقلة بايت-لبايت مع frontend/index.html');
});
