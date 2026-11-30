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

test('STEP 80C [1/3] — فصل logistics.manage_partners عن logistics.settle وحماية المشتريات والخزينة والرواتب', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step80c-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'عمر المالك', email: 'owner80c@example.com', password: 'password123', projectName: 'أحذية وحقائب ليبيا' },
    });
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) {
      sub.plan = 'full';
      sub.status = 'active';
    }

    const mStaff = await httpRequest(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'موظف', email: 'staff80c@example.com', password: 'password123', role: 'staff' } });
    const staffId = mStaff.json.member.id;
    await httpRequest(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'مدير', email: 'mgr80c@example.com', password: 'password123', role: 'manager' } });
    await httpRequest(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'محاسب', email: 'acc80c@example.com', password: 'password123', role: 'accountant' } });

    const staffTok = (await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'staff80c@example.com', password: 'password123' } })).json.token;
    const mgrTok = (await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'mgr80c@example.com', password: 'password123' } })).json.token;
    const accTok = (await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'acc80c@example.com', password: 'password123' } })).json.token;

    // 1. manager ينشئ شركة توصيل (201) لكنه يُرفض في تسوية التوصيل (403) — فصل logistics.manage_partners عن logistics.settle
    const partnerRes = await httpRequest(port, {
      method: 'POST',
      path: '/api/logistics/partners',
      token: mgrTok,
      body: { name: 'شركة النجم السريع', phone: '0912222222', deliveryFee: 10 },
    });
    assert.equal(partnerRes.status, 201);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/logistics/settle', token: mgrTok, body: { courierName: 'شركة النجم السريع', amount: 50 } })).status, 403);

    // 2. accountant يُرفض في إنشاء شركة توصيل (403) لكنه ينجح في تسوية التوصيل (201) وفي عرض الرواتب (200) ويُرفض في صرف الرواتب (403 Owner-Only)
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/logistics/partners', token: accTok, body: { name: 'شركة أخرى' } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/logistics/settle', token: accTok, body: { courierName: 'شركة النجم السريع', amount: 50, targetAccount: 'cash' } })).status, 201);
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/payroll/summary', token: accTok })).status, 200);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/payroll/employees', token: accTok, body: { name: 'موظف 1', monthlySalary: 1000 } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/payroll/salaries', token: accTok, body: { employeeId: 'x', amount: 1000 } })).status, 403);

    // 3. staff يُرفض في كل مسارات التوصيل والمشتريات والخزينة والرواتب (403)
    for (const [method, urlPath, body] of [
      ['POST', '/api/logistics/partners', { name: 'x' }],
      ['POST', '/api/logistics/settle', { courierName: 'x', amount: 10 }],
      ['POST', '/api/procurement/suppliers', { name: 'مورد' }],
      ['POST', '/api/procurement/invoices', { supplierName: 'مورد', total: 100 }],
      ['POST', '/api/procurement/pay', { supplierId: 'x', amount: 50 }],
      ['POST', '/api/treasury/transfer', { from: 'cash', to: 'bank', amount: 50 }],
      ['GET', '/api/payroll/summary', null],
      ['POST', '/api/payroll/salaries', { employeeId: 'x', amount: 100 }],
    ]) {
      assert.equal((await httpRequest(port, { method, path: urlPath, token: staffTok, body })).status, 403, `staff must get 403 on ${method} ${urlPath}`);
    }

    // 4. منح staff صلاحية inventory.receive -> ينجح في /api/procurement/invoices (201) ويبقى مرفوضاً في /api/procurement/pay (403)
    const sup = await httpRequest(port, { method: 'POST', path: '/api/procurement/suppliers', token: ownerTok, body: { name: 'مورد الجلود' } });
    assert.equal(sup.status, 201);
    const supId = sup.json.supplier?.id || sup.json.id;

    await httpRequest(port, { method: 'PUT', path: `/api/members/${staffId}/permissions`, token: ownerTok, body: { permissionsJson: { 'inventory.receive': true } } });
    const invRes = await httpRequest(port, {
      method: 'POST',
      path: '/api/procurement/invoices',
      token: staffTok,
      body: { supplierId: supId, supplierName: 'مورد الجلود', totalAmount: 200, paidAmount: 0 },
    });
    assert.equal(invRes.status, 201);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/procurement/pay', token: staffTok, body: { supplierId: supId, amount: 50 } })).status, 403);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 80C [2/3] — المالك ينجح في الرواتب (Owner-Only) وتحويل الخزينة بينما يُرفض manager في تحويل الخزينة', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step80c-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await httpRequest(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'own80c2@example.com', password: 'password123', projectName: 'مشروع' } });
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }
    await httpRequest(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'مدير', email: 'mgr80c2@example.com', password: 'password123', role: 'manager' } });
    const mgrTok = (await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'mgr80c2@example.com', password: 'password123' } })).json.token;

    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/treasury/transfer', token: mgrTok, body: { fromAccount: 'cash', toAccount: 'mobicash', amount: 100 } })).status, 403);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/treasury/transfer', token: ownerTok, body: { fromAccount: 'cash', toAccount: 'mobicash', amount: 100 } })).status, 201);

    const emp = await httpRequest(port, { method: 'POST', path: '/api/payroll/employees', token: ownerTok, body: { name: 'أحمد', role: 'بائع', monthlySalary: 1200 } });
    assert.equal(emp.status, 201);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 80C [3/3] — عزل platform_admin (admin) تماماً عن مسارات التوصيل والموردين والخزينة والرواتب (403)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step80c-3-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'admin80c@example.com', password: 'password123', name: 'مدير المنصة' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const adminTok = (await httpRequest(port, { method: 'POST', path: '/api/auth/login', body: { email: 'admin80c@example.com', password: 'password123' } })).json.token;
    for (const [method, urlPath, body] of [
      ['GET', '/api/treasury/summary', null],
      ['POST', '/api/treasury/transfer', { fromAccount: 'cash', toAccount: 'bank', amount: 10 }],
      ['POST', '/api/logistics/partners', { name: 'x' }],
      ['POST', '/api/logistics/settle', { courierName: 'x', amount: 10 }],
      ['GET', '/api/procurement/summary', null],
      ['POST', '/api/procurement/invoices', { total: 10 }],
      ['GET', '/api/payroll/summary', null],
      ['POST', '/api/payroll/salaries', { employeeId: 'x', amount: 10 }],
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
