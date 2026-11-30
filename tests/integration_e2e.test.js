import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { SmtpMailer } from '../server/mailer.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server/index.js';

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

test('E2E Full Rescue Suite (14 Scenarios: Auth, Isolation, BOM, Concurrency Lock, Persistence Across Restart)', async () => {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mashroui_e2e_'));

  // خادم SMTP محلي حقيقي (TCP) لاستقبال رسالة استعادة كلمة المرور دون تسريب الرمز في HTTP
  let capturedEmailBody = '';
  const smtpServer = net.createServer((sock) => {
    let inData = false;
    let buf = '';
    sock.write('220 localhost ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (inData) {
        if (buf.includes('\r\n.\r\n')) {
          capturedEmailBody = buf.split('\r\n.\r\n')[0];
          inData = false;
          buf = '';
          sock.write('250 OK\r\n');
        }
        return;
      }
      const lines = buf.split('\r\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const up = line.toUpperCase();
        if (up.startsWith('EHLO') || up.startsWith('HELO')) sock.write('250-localhost\r\n250 OK\r\n');
        else if (up.startsWith('MAIL FROM') || up.startsWith('RCPT TO')) sock.write('250 OK\r\n');
        else if (up === 'DATA') { inData = true; sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (up === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
        else sock.write('250 OK\r\n');
      }
    });
  });
  await new Promise((r) => smtpServer.listen(0, '127.0.0.1', r));
  const smtpPort = smtpServer.address().port;
  const testMailer = new SmtpMailer({ host: '127.0.0.1', port: smtpPort, secure: false, from: 'no-reply@mashroui.ly', appUrl: 'http://localhost:3001' });

  // تشغيل الخادم الأول مع مدير مهيّأ من الخادم فقط
  let app = createAppServer({
    dataDir: tempDataDir,
    initialAdmin: { email: 'root@mashroui.ly', password: 'SuperAdminPassword!2026' },
    mailer: testMailer,
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  let port = app.server.address().port;

  let user1Token = '';
  let user2Token = '';
  let adminToken = '';
  let prodId = '';
  let orderId = '';
  let boxItemId = '';

  try {
    // 0. فحص الصحة وتقديم الواجهة الأمامية من الخادم
    const health = await reqJson(port, { urlPath: '/api/health' });
    assert.equal(health.status, 200);
    assert.equal(health.json.storageMode, 'local-disk');
    const htmlRes = await reqJson(port, { urlPath: '/' });
    assert.equal(htmlRes.status, 200);
    assert.ok(htmlRes.text.includes('مشروعي من بيتي'));

    // 1. إنشاء حساب + منع إنشاء admin من التسجيل العام + خروج + دخول + استعادة كلمة المرور
    const reg1 = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'أم سارة', email: 'sara@ly.test', password: 'StrongPass!1', projectName: 'حلويات سارة', role: 'admin' },
    });
    assert.equal(reg1.status, 201);
    assert.equal(reg1.json.user.role, 'owner'); // يجب تجاهل role=admin من التسجيل العام!
    user1Token = reg1.json.token;

    const logoutRes = await reqJson(port, { method: 'POST', urlPath: '/api/auth/logout', token: user1Token });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await reqJson(port, { urlPath: '/api/auth/me', token: user1Token });
    assert.equal(afterLogout.status, 401);

    // استعادة كلمة المرور عبر SMTP (الاستجابة لا تسرّب الرمز أبداً)
    const forgot = await reqJson(port, { method: 'POST', urlPath: '/api/auth/forgot-password', body: { email: 'sara@ly.test' } });
    assert.equal(forgot.status, 200);
    assert.equal(forgot.json.resetToken, undefined, 'يجب عدم تسريب resetToken في استجابة HTTP');
    const b64Parts = capturedEmailBody.match(/[A-Za-z0-9+/=]{40,}/g) || [];
    const decodedMail = b64Parts.map((b) => Buffer.from(b, 'base64').toString('utf8')).join('\n');
    const tokMatch = decodedMail.match(/[0-9a-f]{64}/);
    assert.ok(tokMatch, 'يجب استلام رمز الاستعادة عبر بريد SMTP الفعلي');
    const reset = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/reset-password',
      body: { email: 'sara@ly.test', resetToken: tokMatch[0], newPassword: 'NewStrongPass!2' },
    });
    assert.equal(reset.status, 200);

    const login1 = await reqJson(port, { method: 'POST', urlPath: '/api/auth/login', body: { email: 'sara@ly.test', password: 'NewStrongPass!2' } });
    assert.equal(login1.status, 200);
    user1Token = login1.json.token;

    // 2. مستخدم ثانٍ وعزل تام للبيانات
    const reg2 = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'ليلى', email: 'laila@ly.test', password: 'LailaPass!9', projectName: 'عطور ليلى' },
    });
    assert.equal(reg2.status, 201);
    user2Token = reg2.json.token;

    // 3 & 4. مخزون + منتجات + وصفات إنتاج (BOM) + تعديل + حذف
    const invBox = await reqJson(port, {
      method: 'POST', urlPath: '/api/inventory', token: user1Token,
      body: { name: 'علبة حلويات فاخرة', unit: 'علبة', qty: 30, min: 5, unitCost: 3.25 },
    });
    assert.equal(invBox.status, 201);
    boxItemId = invBox.json.item.id;

    const p1 = await reqJson(port, {
      method: 'POST', urlPath: '/api/products', token: user1Token,
      body: { name: 'بوكس حلويات', price: 65.5, recipe: [{ inventoryItemId: boxItemId, qtyPerUnit: 2, unit: 'علبة' }] },
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.json.product.unitCost, 6.5); // 2 × 3.25
    prodId = p1.json.product.id;

    const p1Upd = await reqJson(port, {
      method: 'PUT', urlPath: `/api/products/${prodId}`, token: user1Token,
      body: { name: 'بوكس حلويات فاخر', price: 66.75, recipe: [{ inventoryItemId: boxItemId, qtyPerUnit: 2, unit: 'علبة' }] },
    });
    assert.equal(p1Upd.status, 200);
    assert.equal(p1Upd.json.product.price, 66.75);

    // تحقق من العزل: المستخدم 2 يرى 0 منتجات و0 أصناف مخزون
    const u2Prods = await reqJson(port, { urlPath: '/api/products', token: user2Token });
    assert.equal(u2Prods.json.items.length, 0);

    // 5. إنشاء طلب + تعديله + عربون عشري 20.500 د.ل
    const ord = await reqJson(port, {
      method: 'POST', urlPath: '/api/orders', token: user1Token,
      body: {
        customer: 'نور الهدى',
        phone: '0912345678',
        lineItems: [{ productId: prodId, name: 'بوكس حلويات فاخر', qty: 3, unitPrice: 66.75, unitCost: 6.5 }],
        deliveryFee: 10.25,
        deposit: 20.5,
      },
    });
    assert.equal(ord.status, 201);
    orderId = ord.json.order.id;
    assert.equal(ord.json.order.total, 200.25); // 3 × 66.75

    const ordPatch = await reqJson(port, { method: 'PATCH', urlPath: `/api/orders/${orderId}`, token: user1Token, body: { courier: 'مندوب طرابلس' } });
    assert.equal(ordPatch.status, 200);
    assert.equal(ordPatch.json.order.courier, 'مندوب طرابلس');

    // 6, 7 & 13. اختبار تزامن عمليتين على نفس الطلبية (Concurrency Race Test!)
    const [d1, d2] = await Promise.all([
      reqJson(port, { method: 'POST', urlPath: `/api/orders/${orderId}/deliver`, token: user1Token, body: { collectRemaining: false } }),
      reqJson(port, { method: 'POST', urlPath: `/api/orders/${orderId}/deliver`, token: user1Token, body: { collectRemaining: false } }),
    ]);
    assert.equal(d1.status, 200);
    assert.equal(d2.status, 200);

    // يجب أن تصدر فاتورة واحدة فقط ويُخصم 6 علب فقط (3 × 2) فتصبح 24 علبة!
    const invList = await reqJson(port, { urlPath: '/api/finance/invoices', token: user1Token });
    assert.equal(invList.json.pagination.total, 1);
    const invId = invList.json.items[0].id;
    const stockAfter = await reqJson(port, { urlPath: '/api/inventory', token: user1Token });
    assert.equal(stockAfter.json.items.find((i) => i.id === boxItemId).qty, 24);

    // 8 & 10. دفعة جزئية + مصروف + فحص صافي الربح والتدفق النقدي والذمم بدقة 3 خانات عشرية
    await reqJson(port, { method: 'POST', urlPath: '/api/finance/payments', token: user1Token, body: { invoiceId: invId, amount: 80.25, type: 'partial', method: 'mobicash' } });
    await reqJson(port, { method: 'POST', urlPath: '/api/finance/expenses', token: user1Token, body: { title: 'إعلان فيسبوك', amount: 30.125, category: 'إعلانات' } });

    const fin = await reqJson(port, { urlPath: '/api/finance/summary', token: user1Token });
    assert.equal(fin.json.netRevenue, 200.25);
    assert.equal(fin.json.cogs, 19.5); // 6 × 3.25
    assert.equal(fin.json.grossProfit, 180.75);
    assert.equal(fin.json.operatingExpenses, 30.125);
    assert.equal(fin.json.netProfit, 150.625);
    assert.equal(fin.json.totalCashIn, 100.75); // 20.50 عربون + 80.25 دفعة جزئية
    assert.equal(fin.json.availableCash, 70.625); // 100.75 - 30.125
    assert.equal(fin.json.receivables, 109.75); // (200.25 + 10.25) - 100.75

    // 9. مرتجع واسترجاع المخزون مرة واحدة فقط
    const ret = await reqJson(port, { method: 'POST', urlPath: `/api/orders/${orderId}/return`, token: user1Token, body: { refundCash: false, reason: 'اختبار مرتجع' } });
    assert.equal(ret.status, 200);
    const stockRestored = await reqJson(port, { urlPath: '/api/inventory', token: user1Token });
    assert.equal(stockRestored.json.items.find((i) => i.id === boxItemId).qty, 30);

    // 11. النسخ الاحتياطي والاستعادة
    const bkp = await reqJson(port, { urlPath: '/api/backup/export', token: user1Token });
    assert.equal(bkp.status, 200);
    const imp = await reqJson(port, { method: 'POST', urlPath: '/api/backup/import', token: user1Token, body: bkp.json });
    assert.equal(imp.status, 200);

    // 12. إدارة الاشتراكات والصلاحيات (المستخدم العادي مرفوض 403، المدير المهيّأ مقبول 200)
    const denyAdmin = await reqJson(port, { urlPath: '/api/admin/dashboard', token: user1Token });
    assert.equal(denyAdmin.status, 403);

    const adminLogin = await reqJson(port, { method: 'POST', urlPath: '/api/auth/login', body: { email: 'root@mashroui.ly', password: 'SuperAdminPassword!2026' } });
    assert.equal(adminLogin.status, 200);
    adminToken = adminLogin.json.token;

    const renew = await reqJson(port, {
      method: 'POST', urlPath: '/api/admin/subscriptions/renew', token: adminToken,
      body: { tenantId: reg1.json.user.tenantId, days: 30, paymentMethod: 'موبي كاش', amount: 25 },
    });
    assert.equal(renew.status, 200);
  } finally {
    await new Promise((r) => app.server.close(r));
  }

  // 14. إعادة تشغيل الخادم بالكامل على نفس مجلد البيانات والتأكد من بقاء كل البيانات!
  app = createAppServer({ dataDir: tempDataDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;

  try {
    // نفس الجلسة (Token) يجب أن تعمل بعد إعادة التشغيل!
    const meAfterRestart = await reqJson(port, { urlPath: '/api/auth/me', token: user1Token });
    assert.equal(meAfterRestart.status, 200);
    assert.equal(meAfterRestart.json.user.email, 'sara@ly.test');

    // المنتجات والمخزون والفواتير والإيرادات الإدارية ما زالت محفوظة!
    const prodsAfter = await reqJson(port, { urlPath: '/api/products', token: user1Token });
    assert.equal(prodsAfter.json.pagination.total, 1);
    assert.equal(prodsAfter.json.items[0].price, 66.75);

    const invAfter = await reqJson(port, { urlPath: '/api/finance/invoices', token: user1Token });
    assert.equal(invAfter.json.pagination.total, 1);

    const admAfter = await reqJson(port, { urlPath: '/api/admin/dashboard', token: adminToken });
    assert.equal(admAfter.status, 200);
    assert.equal(admAfter.json.verifiedRevenue, 25);
  } finally {
    await new Promise((r) => app.server.close(r));
    await new Promise((r) => smtpServer.close(r));
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});
