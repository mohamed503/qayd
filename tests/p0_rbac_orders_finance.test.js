import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAppServer } from '../server/index.js';

function httpRequest(port, { method = 'GET', path: urlPath = '/', token = null, body = null } = {}) {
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

test('STEP 80B [1/3] — فصل invoices.create عن payments.collect وحماية مسارات الطلبيات والتقارير للأدوار (staff / accountant / manager)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step80b-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'ليلى المالكة', email: 'owner80b@example.com', password: 'password123', projectName: 'دار الأزياء' },
    });
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) {
      sub.plan = 'full';
      sub.status = 'active';
    }

    // إنشاء staff و accountant
    const mStaff = await httpRequest(port, {
      method: 'POST',
      path: '/api/project/members',
      token: ownerTok,
      body: { name: 'موظف مبيعات', email: 'staff80b@example.com', password: 'password123', role: 'staff' },
    });
    assert.equal(mStaff.status, 201);
    const staffId = mStaff.json.member.id;

    const mAcc = await httpRequest(port, {
      method: 'POST',
      path: '/api/project/members',
      token: ownerTok,
      body: { name: 'محاسب', email: 'acc80b@example.com', password: 'password123', role: 'accountant' },
    });
    assert.equal(mAcc.status, 201);

    const staffTok = (await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'staff80b@example.com', password: 'password123' } })).json.token;
    const accTok = (await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'acc80b@example.com', password: 'password123' } })).json.token;

    // 1. staff ينشئ طلبية (201) ويُرفض في cancel/return/invoices/payments/reports/export.csv (403)
    const ordRes = await httpRequest(port, {
      method: 'POST',
      path: '/api/orders',
      token: staffTok,
      body: { customer: 'عميلة 1', phone: '0911111111', items: 'فستان', total: 150, deliveryFee: 10 },
    });
    assert.equal(ordRes.status, 201);
    const orderId = ordRes.json.order.id;

    assert.equal((await httpRequest(port, { method: 'POST', path: `/api/orders/${orderId}/cancel`, token: staffTok, body: { reason: 'إلغاء' } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: `/api/orders/${orderId}/return`, token: staffTok, body: { amount: 50, reason: 'مرتجع' } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/finance/invoices', token: staffTok, body: { orderId } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/finance/payments', token: staffTok, body: { orderId, amount: 50, method: 'cod' } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/reports/bundle', token: staffTok })).status, 403);
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/finance/export.csv', token: staffTok })).status, 403);
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/finance/summary', token: staffTok })).status, 403);

    // 2. فصل invoices.create عن payments.collect: منح staff صلاحية invoices.create فقط -> يصدر فاتورة (201) ويُرفض في التحصيل (403)
    const grantInvOnly = await httpRequest(port, {
      method: 'PUT',
      path: `/api/members/${staffId}/permissions`,
      token: ownerTok,
      body: { permissionsJson: { 'invoices.create': true, 'payments.collect': false } },
    });
    assert.equal(grantInvOnly.status, 200);

    const invRes = await httpRequest(port, {
      method: 'POST',
      path: '/api/finance/invoices',
      token: staffTok,
      body: { orderId, customerName: 'عميلة 1', item: 'فستان', subtotal: 150, deliveryFee: 10 },
    });
    assert.equal(invRes.status, 201);
    const invoiceId = invRes.json.invoice.id;

    const payDenied = await httpRequest(port, {
      method: 'POST',
      path: '/api/finance/payments',
      token: staffTok,
      body: { invoiceId, amount: 50, method: 'cod' },
    });
    assert.equal(payDenied.status, 403);

    // 3. منح staff صلاحية payments.collect فقط وسحب invoices.create -> ينجح التحصيل (201) وتُرفض الفوترة (403)
    await httpRequest(port, {
      method: 'PUT',
      path: `/api/members/${staffId}/permissions`,
      token: ownerTok,
      body: { permissionsJson: { 'invoices.create': false, 'payments.collect': true } },
    });
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/finance/payments', token: staffTok, body: { invoiceId, amount: 50, method: 'cod' } })).status, 201);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/finance/invoices', token: staffTok, body: { customer: 'عميلة 2', item: 'حقيبة', total: 100 } })).status, 403);

    // 4. accountant ينجح في التقارير وexport.csv (200) ويُرفض في إنشاء طلبية جديدة (403)
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/reports/bundle', token: accTok })).status, 200);
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/finance/export.csv', token: accTok })).status, 200);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/orders', token: accTok, body: { customer: 'x', items: 'y', total: 10 } })).status, 403);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 80B [2/3] — إزالة وراثة admin من requireOwner وعزل admin تماماً عن مسارات الطلبيات والمالية والتقارير (403)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step80b-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'admin80b@example.com', password: 'password123', name: 'مدير المنصة' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const adminTok = (await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'admin80b@example.com', password: 'password123' } })).json.token;

    for (const [method, urlPath, body] of [
      ['GET', '/api/orders', null],
      ['POST', '/api/orders', { customer: 'x', total: 10 }],
      ['POST', '/api/finance/invoices', { customer: 'x', total: 10 }],
      ['POST', '/api/finance/payments', { amount: 10 }],
      ['GET', '/api/reports/bundle', null],
      ['GET', '/api/finance/export.csv', null],
      ['GET', '/api/backup/export', null],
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

test('STEP 80B [3/3] — التحقق الثابت من خلو requireOwner في server/index.js من دور admin', () => {
  const srvSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'index.js'), 'utf8');
  const m = srvSrc.match(/function requireOwner\(session\)[\s\S]*?\n  \}/);
  assert.ok(m, 'requireOwner must exist');
  assert.equal(/session\.role\s*!==\s*'admin'|session\.role\s*===\s*'admin'/.test(m[0]), false, 'requireOwner must never allow admin');
});
