import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

import { createAppServer } from '../server/index.js';
import {
  ADVISOR_QUESTIONS,
  sanitizeVerifiedFactsForAI,
  stripPIIFromText,
} from '../src/core/advisor-queries.js';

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
          ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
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
    body: { name: 'مالك المستشار', email, password: 'Password123!', projectName: 'مشروع المستشار الموثق' },
  });
  assert.equal(reg.status, 201);
  return { tmpDir, app, port, token: reg.json.token };
}

test('STEP 108 [1/4]: تنفيذ الأسئلة الستة الحتمية عبر POST /api/advisor/query ومطابقة الأرقام الفعلية للمشروع', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-108-all6-');
  try {
    const wh = await reqJson(port, { method: 'GET', path: '/api/warehouses', token });
    const whId = wh.json.warehouses[0].id;

    // إنشاء صنف بمتغيرين (أحدهما نافد والآخر رصيده 1 لإثبات اليتيم + DEC-09)
    const prod = await reqJson(port, {
      method: 'POST', path: '/api/products', token,
      body: {
        name: 'حذاء رياضي',
        price: 200,
        cost: 100,
        variants: [
          { sku: 'SH-42', attributes: { المقاس: '42' }, price: 200, cost: 100, stock: 5 },
          { sku: 'SH-43', attributes: { المقاس: '43' }, price: 200, cost: 100, stock: 0 },
        ],
      },
    });
    const v42 = prod.json.product.variants.find((v) => v.sku === 'SH-42');

    // إصدار فاتورة مبيعات آجلة (2 × 200 = 400 د.ل، كلفة 200 د.ل)
    const inv = await reqJson(port, {
      method: 'POST', path: '/api/invoices', token,
      body: {
        warehouseId: whId,
        customerName: 'عميل المستشار',
        customerPhone: '0911234567',
        items: [{ productId: prod.json.product.id, variantId: v42.id, qty: 2 }],
        payments: [],
        idempotencyKey: 'adv-108-inv1',
      },
    });
    assert.equal(inv.status, 201);

    // جلب قائمة الأسئلة الستة
    const qList = await reqJson(port, { method: 'GET', path: '/api/advisor/questions', token });
    assert.equal(qList.status, 200);
    assert.equal(qList.json.questions.length, 6);

    // تشغيل كل سؤال من الـ 6 والتحقق من اكتمال العقد (verifiedFacts + metrics + sources + piiStripped)
    for (const q of ADVISOR_QUESTIONS) {
      const res = await reqJson(port, {
        method: 'POST', path: '/api/advisor/query', token,
        body: { questionKey: q.key },
      });
      assert.equal(res.status, 200, `فشل السؤال ${q.key}`);
      assert.equal(res.json.questionKey, q.key);
      assert.equal(res.json.piiStripped, true);
      assert.ok(Array.isArray(res.json.metrics) && res.json.metrics.length >= 3);
      assert.ok(Array.isArray(res.json.sources) && res.json.sources.length >= 1);
      assert.ok(typeof res.json.answer === 'string' && res.json.answer.length > 10);
      // تأكد من عدم وجود رقم الهاتف في أي إجابة
      assert.ok(!JSON.stringify(res.json).includes('0911234567'), `تسرّب PII في السؤال ${q.key}`);
    }

    // مطابقة رقمية دقيقة لسؤال الخزينة (ذمم العملاء = 400 د.ل)
    const cashRes = await reqJson(port, { method: 'POST', path: '/api/advisor/query', token, body: { questionKey: 'cash_and_treasury_position' } });
    assert.equal(cashRes.json.verifiedFacts.customerReceivablesLYD, 400);

    // مطابقة رقمية دقيقة لسؤال تقييم المخزون (3 قطع متبقية × 100 د.ل = 300 د.ل وفق DEC-09)
    const invRes = await reqJson(port, { method: 'POST', path: '/api/advisor/query', token, body: { questionKey: 'inventory_valuation_and_risk' } });
    assert.equal(invRes.json.verifiedFacts.variantsAssetValueLYD, 300);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 108 [2/4]: رفض مفتاح سؤال غير معروف برمز 400 UNKNOWN_QUESTION_KEY', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-108-unk-');
  try {
    const res = await reqJson(port, {
      method: 'POST', path: '/api/advisor/query', token,
      body: { questionKey: 'invent_fake_revenue' },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.code, 'UNKNOWN_QUESTION_KEY');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 108 [3/4]: حماية RBAC (منع staff من الأسئلة المالية برمز 403 مع السماح بالأسئلة المخزنية إن امتلك صلاحيتها)', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-108-rbac-');
  try {
    const stfEmail = `stf-${crypto.randomUUID().slice(0, 8)}@test.ly`;
    await reqJson(port, { method: 'POST', path: '/api/project/members', token, body: { name: 'موظف', email: stfEmail, password: 'Password123!', role: 'staff' } });
    const stfLogin = await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: stfEmail, password: 'Password123!' } });
    const stfTok = stfLogin.json.token;

    const denied = await reqJson(port, {
      method: 'POST', path: '/api/advisor/query', token: stfTok,
      body: { questionKey: 'net_profit_summary' },
    });
    assert.equal(denied.status, 403);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 108 [4/4]: اختبار تعقيم البيانات الشخصية PII (حذف الهواتف والإيميلات والعناوين قبل تمريرها لطبقة الذكاء)', () => {
  const dirty = {
    revenueLYD: 1200,
    customerPhone: '0911234567',
    ownerEmail: 'owner@example.com',
    address: 'طرابلس',
    note: 'تواصل مع 0925554433 أو user@test.ly',
  };
  const clean = sanitizeVerifiedFactsForAI(dirty);
  assert.equal(clean.revenueLYD, 1200);
  assert.equal(clean.customerPhone, undefined);
  assert.equal(clean.ownerEmail, undefined);
  assert.equal(clean.address, undefined);
  assert.equal(stripPIIFromText(dirty.note), 'تواصل مع [REDACTED_PHONE] أو [REDACTED_EMAIL]');
});

test('STEP 109 [5/6]: عقد واجهة بطاقة المستشار الموثّق (#verifiedAdvisorCard + /api/advisor/questions + /api/advisor/query + صفر transition: all)', () => {
  const html = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  assert.ok(html.includes('id="verifiedAdvisorCard"'), 'يجب وجود #verifiedAdvisorCard');
  assert.ok(html.includes('id="vaQuestionsGrid"'), 'يجب وجود #vaQuestionsGrid');
  assert.ok(html.includes('id="vaResultPanel"'), 'يجب وجود #vaResultPanel');
  assert.ok(html.includes('/api/advisor/questions'), 'يجب ربط GET /api/advisor/questions');
  assert.ok(html.includes('/api/advisor/query'), 'يجب ربط POST /api/advisor/query');
  assert.ok(html.includes('async function vaRunQuestion('), 'يجب وجود دالة vaRunQuestion');
  assert.ok(!/transition\s*:\s*all\b/i.test(html), 'يُمنع استخدام transition: all');
});

test('STEP 109 [6/6]: تطابق بايت-لبايت SHA-256 بين frontend/index.html و dist/mashroui-min-beiti-v2.html بعد دمج STEP 109', () => {
  const srcSha = crypto.createHash('sha256').update(fs.readFileSync(path.resolve('frontend/index.html'))).digest('hex');
  const distSha = crypto.createHash('sha256').update(fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'))).digest('hex');
  assert.equal(srcSha, distSha, 'يجب أن يطابق dist/mashroui-min-beiti-v2.html ملف frontend/index.html بايت-لبايت');
});
