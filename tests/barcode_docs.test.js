import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

import { createAppServer } from '../server/index.js';
import {
  encodeCode128,
  renderBarcodeSvg,
  generateCode128Svg,
  validateEan13,
  encodeQrMatrix,
  renderQrSvg,
  generateQrSvg,
  buildInvoiceQrPayload,
  buildInvoiceCodesBundle,
  buildEntityQrBundle,
  buildVariantLabelHtml,
} from '../src/core/barcode.js';

function reqJson(port, { method = 'GET', path: reqPath = '/', token = null, body = null } = {}) {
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

test('STEP 98 [1/4] — ترميز Code128 القياسي (Modulo 103) + فحص EAN-13 + رفض الأحرف غير الصالحة (400)', () => {
  const enc = encodeCode128('INV-2026-0042');
  assert.equal(enc.values[0], 104, 'يبدأ بـ Start Code B (104)');
  assert.equal(enc.values[enc.values.length - 1], 106, 'ينتهي بـ Stop Code (106)');
  assert.ok(enc.checkDigit >= 0 && enc.checkDigit < 103);

  const svg = generateCode128Svg('SKU-JKT-M-BLK');
  assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
  assert.ok(svg.includes('SKU-JKT-M-BLK'));

  // رفض الباركود الفارغ أو المحتوي على أحرف غير ASCII
  assert.throws(() => encodeCode128(''), (e) => e.code === 'INVALID_BARCODE_CHARS' && e.statusCode === 400);
  assert.throws(() => encodeCode128('عربي123'), (e) => e.code === 'INVALID_BARCODE_CHARS' && e.statusCode === 400);

  // فحص EAN-13 قياسي (4006381333931 صالح، و4006381333932 غير صالح)
  assert.equal(validateEan13('4006381333931').valid, true);
  assert.equal(validateEan13('4006381333932').valid, false);
  assert.equal(validateEan13('12345').valid, false);
});

test('STEP 98 [2/4] — محرك QR النقي (ISO/IEC 18004 + Quiet Zone >= 4) + حماية XSS + صفر تسريب للتكلفة والهامش', () => {
  const qr = encodeQrMatrix('https://mashroui.ly/store/libya-fashion');
  assert.equal(qr.errorCorrection, 'M');
  assert.equal(qr.quietZone, 4);
  assert.equal(qr.matrix.length, qr.size);
  // التحقق من Finder Pattern العلوي الأيسر (7x7)
  assert.equal(qr.matrix[0][0], 1);
  assert.equal(qr.matrix[0][6], 1);
  assert.equal(qr.matrix[6][0], 1);
  assert.equal(qr.matrix[3][3], 1);
  assert.equal(qr.matrix[1][1], 0);

  const qrSvg = generateQrSvg('https://mashroui.ly/store/libya-fashion');
  assert.ok(qrSvg.startsWith('<svg') && qrSvg.includes('<path d="M'));

  // رفض النص الفارغ أو المفرط الطول (400 INVALID_QR_PAYLOAD)
  assert.throws(() => encodeQrMatrix(''), (e) => e.code === 'INVALID_QR_PAYLOAD' && e.statusCode === 400);
  assert.throws(() => encodeQrMatrix('A'.repeat(300)), (e) => e.code === 'INVALID_QR_PAYLOAD' && e.statusCode === 400);

  // حماية XSS في قوالب الملصقات + دعم مقاس 40x25 (باركود فقط) ومقاس 50x30 (باركود + QR)
  const label40 = buildVariantLabelHtml(
    { name: '<script>alert(1)</script>جاكيت', color: '<b>أسود</b>', size: 'M', sku: 'JKT-M', barcode: 'JKT-M-001', price: 150 },
    { sizePreset: '40x25', includeQr: true }
  );
  assert.equal(label40.includes('<script>'), false, 'صفر XSS في قالب الملصق');
  assert.ok(label40.includes('&lt;script&gt;'));
  assert.equal((label40.match(/<svg/g) || []).length, 1, 'في مقاس 40x25 الصغير نكتفي بالباركود فقط لوضوح المسح');

  const label50 = buildVariantLabelHtml(
    { name: 'حقيبة جلد', color: 'بني', size: 'وسط', material: 'جلد طبيعي', sku: 'BAG-BRN', barcode: 'BAG-BRN-01', price: 220 },
    { sizePreset: '50x30', includeQr: true, qrPayload: 'https://mashroui.ly/store/demo?sku=BAG-BRN' }
  );
  assert.equal((label50.match(/<svg/g) || []).length, 2, 'مقاس 50x30 يعرض الباركود + QR معاً');

  // صفر تسريب للتكلفة أو هامش الربح في QR الفاتورة + تغطية الجهات السبع
  const invBundle = buildInvoiceCodesBundle(
    { invoiceNo: 'INV-2026-0099', date: '2026-11-29', total: 350, status: 'paid', cost: 145.5, cogs: 145.5, profit: 204.5, margin: 58.4 },
    { storeName: 'متجر طرابلس', currency: 'LYD' }
  );
  assert.ok(invBundle.barcodeSvg.includes('<svg'));
  assert.ok(invBundle.qrSvg.includes('<svg'));
  assert.equal(invBundle.qrPayload.includes('145.5'), false, 'صفر تسريب للتكلفة داخل QR الفاتورة');
  assert.equal(invBundle.qrPayload.includes('204.5'), false, 'صفر تسريب للربح داخل QR الفاتورة');

  for (const [kind, payload] of [
    ['store', { storeSlug: 'my-shop', storeName: 'متجري', baseUrl: 'https://mashroui.ly' }],
    ['booking', { storeSlug: 'my-salon', storeName: 'صالون', baseUrl: 'https://mashroui.ly' }],
    ['product', { sku: 'SKU-1', storeSlug: 'my-shop', baseUrl: 'https://mashroui.ly' }],
    ['order', { orderNo: 'ORD-101' }],
    ['repair', { ticketNo: 'REP-55', serial: 'IMEI998877' }],
    ['whatsapp', { phone: '+218 91 123 4567', storeName: 'متجري' }],
  ]) {
    const b = buildEntityQrBundle(kind, payload);
    assert.ok(b.qrSvg.startsWith('<svg'), `توليد QR سليم للجهة ${kind}`);
  }
});

test('STEP 98 [3/4] — HTTP API: توليد الباركود (409 للتكرار) + البحث الموحّد بالسكانر (صنف/متغير/فاتورة) + رموز الفاتورة والمتجر', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step98-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'المالك', email: 'own98@example.com', password: 'password123', projectName: 'متجر الباركود' },
    });
    const tok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    // إنشاء صنفين في المخزون
    const i1 = await reqJson(port, { method: 'POST', path: '/api/inventory', token: tok, body: { name: 'قميص قطني', unit: 'قطعة', qty: 10, unitCost: 25 } });
    const i2 = await reqJson(port, { method: 'POST', path: '/api/inventory', token: tok, body: { name: 'بنطال جينز', unit: 'قطعة', qty: 8, unitCost: 40 } });
    const id1 = i1.json.item.id;
    const id2 = i2.json.item.id;

    // توليد باركود للصنف الأول
    const gen1 = await reqJson(port, { method: 'POST', path: '/api/barcodes/generate', token: tok, body: { inventoryItemId: id1, code: 'SHIRT-001' } });
    assert.equal(gen1.status, 201);
    assert.equal(gen1.json.code, 'SHIRT-001');
    assert.ok(gen1.json.svg.includes('<svg'));
    assert.ok(gen1.json.qrSvg.includes('<svg'));

    // رفض تكرار نفس الباركود لصنف آخر (409 BARCODE_ALREADY_EXISTS)
    const dup = await reqJson(port, { method: 'POST', path: '/api/barcodes/generate', token: tok, body: { inventoryItemId: id2, code: 'SHIRT-001' } });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.code, 'BARCODE_ALREADY_EXISTS');

    // البحث الموحّد بالسكانر (صنف + غير موجود 404)
    const lk1 = await reqJson(port, { method: 'GET', path: '/api/barcodes/lookup?code=SHIRT-001', token: tok });
    assert.equal(lk1.status, 200);
    assert.equal(lk1.json.targetType, 'inventory_item');
    assert.equal(lk1.json.target.id, id1);

    const lk404 = await reqJson(port, { method: 'GET', path: '/api/barcodes/lookup?code=NO-SUCH-CODE', token: tok });
    assert.equal(lk404.status, 404);
    assert.equal(lk404.json.code, 'BARCODE_NOT_FOUND');

    // إنشاء طلبية وإصدار فاتورة ثم اختبار البحث الموحّد عن الفاتورة و /api/invoices/:id/codes
    const st = await app.getOrCreateTenantState(reg.json.user.tenantId, 'متجر الباركود', reg.json.user.id);
    st.invoices.push({ id: 'inv-98-1', invoiceNo: 'INV-98-0001', customerName: 'عميل', total: 120, status: 'paid', date: '2026-11-29' });

    const lkInv = await reqJson(port, { method: 'GET', path: '/api/barcodes/lookup?code=INV-98-0001', token: tok });
    assert.equal(lkInv.status, 200);
    assert.equal(lkInv.json.targetType, 'invoice');
    assert.ok(lkInv.json.qrSvg.includes('<svg'));

    const invCodes = await reqJson(port, { method: 'GET', path: '/api/invoices/inv-98-1/codes', token: tok });
    assert.equal(invCodes.status, 200);
    assert.equal(invCodes.json.invoiceNo, 'INV-98-0001');
    assert.ok(invCodes.json.barcodeSvg.includes('<svg'));
    assert.ok(invCodes.json.qrSvg.includes('<svg'));

    // QR المتجر وواتساب عبر /api/qr/entity
    const storeQr = await reqJson(port, { method: 'GET', path: '/api/qr/entity?type=store&baseUrl=https://mashroui.ly', token: tok });
    assert.equal(storeQr.status, 200);
    assert.ok(storeQr.json.qrSvg.includes('<svg'));

    const waQr = await reqJson(port, { method: 'GET', path: '/api/qr/entity?type=whatsapp&phone=218911234567', token: tok });
    assert.equal(waQr.status, 200);
    assert.ok(waQr.json.qrPayload.includes('https://wa.me/218911234567'));
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 98 [4/4] — حماية RBAC وعزل admin (403) وعزل المستأجرين (Tenant A / B = 100%)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step98-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const regA = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'أ', email: 'ta98@example.com', password: 'password123', projectName: 'مشروع أ' } });
    const regB = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'ب', email: 'tb98@example.com', password: 'password123', projectName: 'مشروع ب' } });
    await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'إدارة', email: 'adm98@example.com', password: 'password123', projectName: 'منصة' } });
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    const admUser = Array.from(app.auth.users.values()).find((u) => u.email === 'adm98@example.com');
    admUser.role = 'admin';
    const admTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'adm98@example.com', password: 'password123' } })).json.token;

    // عزل admin تماماً (403)
    assert.equal((await reqJson(port, { method: 'POST', path: '/api/barcodes/generate', token: admTok, body: { code: 'ADM-1' } })).status, 403);
    assert.equal((await reqJson(port, { method: 'GET', path: '/api/barcodes/lookup?code=ADM-1', token: admTok })).status, 403);
    assert.equal((await reqJson(port, { method: 'GET', path: '/api/qr/entity?type=store', token: admTok })).status, 403);

    // عزل المستأجرين Tenant A / Tenant B
    const tokA = regA.json.token;
    const tokB = regB.json.token;
    const iA = await reqJson(port, { method: 'POST', path: '/api/inventory', token: tokA, body: { name: 'صنف أ', unit: 'قطعة', qty: 5, unitCost: 10 } });
    await reqJson(port, { method: 'POST', path: '/api/barcodes/generate', token: tokA, body: { inventoryItemId: iA.json.item.id, code: 'TENANT-A-ONLY' } });

    const bLookup = await reqJson(port, { method: 'GET', path: '/api/barcodes/lookup?code=TENANT-A-ONLY', token: tokB });
    assert.equal(bLookup.status, 404, 'المستأجر ب لا يرى باركود المستأجر أ');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 99 [UI 1/2] — نافذة طباعة الباركود ومركز QR الموحّد (#barcodePrintModal) بمقاسات 40x25/50x30/A4 وتطابق dist بايت-لبايت', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend/index.html'), 'utf8');
  const dist = fs.readFileSync(path.resolve(process.cwd(), 'dist/mashroui-min-beiti-v2.html'), 'utf8');
  const h1 = crypto.createHash('sha256').update(html).digest('hex');
  const h2 = crypto.createHash('sha256').update(dist).digest('hex');
  assert.equal(h1, h2, 'يجب تطابق frontend/index.html مع dist/mashroui-min-beiti-v2.html بايت-لبايت');

  for (const token of [
    'id="btnOpenBarcodePrint"',
    'id="btnOpenStoreQrCenter"',
    'id="barcodePrintModal"',
    'id="bpSizePreset"',
    'value="40x25"',
    'value="50x30"',
    'value="A4"',
    'id="bpIncludeQr"',
    'id="bpQrEntityType"',
    'id="bpLookupInput"',
    '/api/barcodes/generate',
    '/api/barcodes/lookup',
    '/api/qr/entity',
    '@media print',
  ]) {
    assert.ok(html.includes(token), `يجب وجود العنصر ${token} في واجهة المرحلة 99`);
  }
});

test('STEP 99 [UI 2/2] — ضوابط أمان الواجهة: تعقيم esc() في معاينة وطباعة الملصق ومنع الطباعة لرمز فارغ وتسجيل barcodePrintModal في MODAL_IDS', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend/index.html'), 'utf8');
  assert.ok(html.includes("'barcodePrintModal'"), 'تسجيل barcodePrintModal في MODAL_IDS');
  assert.ok(html.includes("if (!code) return showToast('لا يمكن الطباعة لرمز باركود فارغ', 'error');"), 'منع الطباعة لرمز فارغ');
  assert.ok(html.includes('const nameSafe = showName ? esc(tgt?.name || code) :'), 'تعقيم اسم الصنف في الملصق');
});

test('STEP 100 [UI 1/2] — مركز المستندات الموحّد (#docPreviewModal) لـ 5 أنواع مستندات بمقاسات A4/80mm/58mm وتطابق dist بايت-لبايت', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend/index.html'), 'utf8');
  const dist = fs.readFileSync(path.resolve(process.cwd(), 'dist/mashroui-min-beiti-v2.html'), 'utf8');
  const h1 = crypto.createHash('sha256').update(html).digest('hex');
  const h2 = crypto.createHash('sha256').update(dist).digest('hex');
  assert.equal(h1, h2, 'يجب تطابق frontend/index.html مع dist/mashroui-min-beiti-v2.html بايت-لبايت');

  for (const token of [
    'id="btnOpenDocPreviewCenter"',
    'id="docPreviewModal"',
    'id="docPrevTypeSelect"',
    'id="docPrevPaperSelect"',
    'value="a4"',
    'value="80mm"',
    'value="58mm"',
    'function renderDocumentHtml(',
    'id="btnDocPrevPrint"',
    'id="btnDocPrevWhatsApp"',
    'id="btnDocPrevReturn"',
  ]) {
    assert.ok(html.includes(token), `يجب وجود العنصر ${token} في مركز المستندات الموحّد`);
  }
});

test('STEP 100 [UI 2/2] — ضوابط أمان مركز المستندات: رفض مقاس الورق غير الصالح (INVALID_PAPER_SIZE) والمستند المفقود (DOCUMENT_NOT_FOUND) وتسجيل docPreviewModal في MODAL_IDS', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend/index.html'), 'utf8');
  assert.ok(html.includes("'docPreviewModal'"), 'تسجيل docPreviewModal في MODAL_IDS');
  assert.ok(html.includes("err.code = 'INVALID_PAPER_SIZE'"), 'فحص INVALID_PAPER_SIZE');
  assert.ok(html.includes("e.code = 'DOCUMENT_NOT_FOUND'"), 'فحص DOCUMENT_NOT_FOUND');
  assert.ok(html.includes('توقيت الإنشاء:'), 'عرض توقيت الإنشاء على المستند');
});
