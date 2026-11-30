import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

import { createAppServer } from '../server/index.js';
import {
  normalizeArabicText,
  TenantSearchEngine,
  NotificationQueue,
  RecentHistoryStack,
} from '../src/core/search-index.js';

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
    body: { name: 'مالك البحث', email, password: 'Password123!', projectName: 'مشروع محرك البحث' },
  });
  assert.equal(reg.status, 201);
  return { tmpDir, app, port, token: reg.json.token };
}

test('STEP 107 [1/8]: البحث المطابق HashMap O(1) للباركود وSKU ورقم الفاتورة والهاتف', () => {
  const engine = new TenantSearchEngine();
  engine.addDocument({ id: 'p1', type: 'product', title: 'قميص كتان', code: '6281001234567', exactKeys: ['KT-XL', '6281001234567'] });
  engine.addDocument({ id: 'inv1', type: 'invoice', title: 'فاتورة INV-905', code: 'INV-905', exactKeys: ['INV-905', '0911234567'] });

  const h1 = engine.lookupExact('6281001234567');
  assert.equal(h1.length, 1);
  assert.equal(h1[0].id, 'p1');
  assert.equal(h1[0].matchKind, 'exact');

  const h2 = engine.search('inv-905');
  assert.equal(h2[0].id, 'inv1');
  assert.equal(h2[0].score, 100);
});

test('STEP 107 [2/8]: شجرة الحروف Trie O(k) مع التطبيع العربي (أحمد/احمد، تاء مربوطة، تشكيل)', () => {
  assert.equal(normalizeArabicText('أَحْمَد الإِسْمَاعِيلِيّة'), 'احمد الاسماعيليه');
  const engine = new TenantSearchEngine();
  engine.addDocument({ id: 'c1', type: 'customer', title: 'أحمد الطرابلسي', searchText: 'أحمد الطرابلسي' });
  engine.addDocument({ id: 'c2', type: 'customer', title: 'أحلام المصراتي', searchText: 'أحلام المصراتي' });
  engine.addDocument({ id: 'c3', type: 'customer', title: 'سارة بنغازي', searchText: 'سارة بنغازي' });

  const hits = engine.search('اح');
  const ids = hits.map((h) => h.id).sort();
  assert.deepEqual(ids, ['c1', 'c2']);
  assert.equal(hits[0].matchKind, 'prefix');
});

test('STEP 107 [3/8]: فهرس الثلاثيات Trigram Inverted Index (نظير pg_trgm GIN) وتقاطع عدة كلمات', () => {
  const engine = new TenantSearchEngine();
  engine.addDocument({ id: 'p1', type: 'product', title: 'قميص كتان إيطالي أزرق', searchText: 'قميص كتان إيطالي أزرق' });
  engine.addDocument({ id: 'p2', type: 'product', title: 'بنطلون جينز أزرق', searchText: 'بنطلون جينز أزرق' });

  // بحث داخل منتصف كلمة "إيطالي" -> "طالي"
  const midHit = engine.search('طالي');
  assert.equal(midHit.length, 1);
  assert.equal(midHit[0].id, 'p1');
  assert.equal(midHit[0].matchKind, 'trigram');

  // تقاطع كلمتين (Multi-token AND)
  const multiHit = engine.search('قميص ازرق');
  assert.equal(multiHit.length, 1);
  assert.equal(multiHit[0].id, 'p1');
});

test('STEP 107 [4/8]: إثبات الأداء بالأرقام (Benchmark على 50,000 سجل): HashMap + Trie + Trigram مقابل Array + Loop', () => {
  const N = 50_000;
  const engine = new TenantSearchEngine();
  const flatArray = [];
  for (let i = 0; i < N; i += 1) {
    const sku = `SKU-${String(i).padStart(6, '0')}`;
    const name = i === 49_999 ? 'قميص كتان طرابلسي مميز' : `صنف تجاري رقم ${i} مخزن ${i % 10}`;
    const doc = { id: `d-${i}`, type: 'product', title: name, code: sku, exactKeys: [sku], searchText: `${name} ${sku}` };
    flatArray.push(doc);
    engine.addDocument(doc);
  }

  // قياس 50 عملية بحث مطابقة + Prefix على 50,000 سجل
  const runs = 50;
  const tLinear0 = performance.now();
  for (let r = 0; r < runs; r += 1) {
    flatArray.find((x) => x.code === 'SKU-049999');
    flatArray.filter((x) => x.searchText.includes('طرابلسي')).slice(0, 10);
  }
  const linearMs = performance.now() - tLinear0;

  const tIndexed0 = performance.now();
  let exactHit = null;
  let prefixHit = null;
  for (let r = 0; r < runs; r += 1) {
    exactHit = engine.lookupExact('SKU-049999');
    prefixHit = engine.search('طرابلسي', { limit: 10 });
  }
  const indexedMs = performance.now() - tIndexed0;

  assert.equal(exactHit.length, 1);
  assert.equal(exactHit[0].id, 'd-49999');
  assert.equal(prefixHit.length, 1);
  assert.equal(prefixHit[0].id, 'd-49999');

  const avgIndexedPerQueryMs = indexedMs / (runs * 2);
  console.log(`[STEP 107 Benchmark 50k records] Linear O(n): ${linearMs.toFixed(2)}ms vs Indexed (HashMap+Trie+Trigram): ${indexedMs.toFixed(2)}ms (avg ${avgIndexedPerQueryMs.toFixed(3)}ms/query, speedup ${(linearMs / Math.max(0.01, indexedMs)).toFixed(1)}x)`);
  assert.ok(indexedMs < linearMs, `يجب أن يتفوق المحرك المفهرس (${indexedMs.toFixed(2)}ms) على البحث الخطي (${linearMs.toFixed(2)}ms)`);
  assert.ok(avgIndexedPerQueryMs < 15, `متوسط زمن الاستعلام (${avgIndexedPerQueryMs.toFixed(3)}ms) يجب أن يكون أقل من 15ms`);
});

test('STEP 107 [5/8]: طابور الإشعارات FIFO Queue + منع التكرار Dedupe Set + مكدّس LIFO + مسار GET /api/notifications', async () => {
  // اختبار FIFO + Dedupe
  const q = new NotificationQueue(10);
  assert.equal(q.enqueue({ dedupeKey: 'k1', title: 'أول تنبيه' }), true);
  assert.equal(q.enqueue({ dedupeKey: 'k1', title: 'مكرر' }), false);
  assert.equal(q.enqueue({ dedupeKey: 'k2', title: 'ثاني تنبيه' }), true);
  assert.equal(q.dequeue().title, 'أول تنبيه');
  assert.equal(q.dequeue().title, 'ثاني تنبيه');

  // اختبار LIFO Stack
  const st = new RecentHistoryStack(3);
  st.push({ id: 'a', title: 'A' });
  st.push({ id: 'b', title: 'B' });
  st.push({ id: 'c', title: 'C' });
  assert.equal(st.listMostRecent()[0].id, 'c');

  // اختبار HTTP GET /api/notifications على صنف مخزونه 0
  const { tmpDir, app, port, token } = await setupApp('mbv5-107-notif-');
  try {
    await reqJson(port, { method: 'POST', path: '/api/inventory', token, body: { name: 'خام نافد', unit: 'قطعة', qty: 0, unitCost: 10 } });
    const res = await reqJson(port, { method: 'GET', path: '/api/notifications', token });
    assert.equal(res.status, 200);
    assert.ok(res.json.notifications.some((n) => n.category === 'inventory' && n.severity === 'critical'));
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 107 [6/8]: حماية RBAC وعزل المستأجرين في GET /api/search', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-107-rbac-');
  try {
    // إنشاء مورد + صنف + موظف staff في المستأجر الأول
    await reqJson(port, { method: 'POST', path: '/api/procurement/suppliers', token, body: { name: 'مورد سري للمالك', phone: '0919998888' } });
    await reqJson(port, { method: 'POST', path: '/api/products', token, body: { name: 'منتج عام', price: 30, cost: 15, stock: 10 } });

    const stfEmail = `stf-${crypto.randomUUID().slice(0, 8)}@test.ly`;
    await reqJson(port, { method: 'POST', path: '/api/project/members', token, body: { name: 'موظف', email: stfEmail, password: 'Password123!', role: 'staff' } });
    const stfLogin = await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: stfEmail, password: 'Password123!' } });
    const stfTok = stfLogin.json.token;

    // المالك يرى المورد
    const ownerRes = await reqJson(port, { method: 'GET', path: `/api/search?q=${encodeURIComponent('سري')}`, token });
    assert.equal(ownerRes.status, 200);
    assert.ok(ownerRes.json.hits.some((h) => h.type === 'supplier'));

    // الموظف staff لا يرى المورد (RBAC)
    const staffRes = await reqJson(port, { method: 'GET', path: `/api/search?q=${encodeURIComponent('سري')}`, token: stfTok });
    assert.equal(staffRes.status, 200);
    assert.equal(staffRes.json.hits.some((h) => h.type === 'supplier'), false);

    // مستأجر ثانٍ معزول تماماً لا يرى بيانات المستأجر الأول
    const reg2 = await reqJson(port, {
      method: 'POST', path: '/api/auth/register',
      body: { name: 'مالك ثان', email: `o2-${crypto.randomUUID().slice(0, 8)}@test.ly`, password: 'Password123!', projectName: 'مشروع معزول' },
    });
    const t2Res = await reqJson(port, { method: 'GET', path: `/api/search?q=${encodeURIComponent('منتج عام')}`, token: reg2.json.token });
    assert.equal(t2Res.status, 200);
    assert.equal(t2Res.json.hits.length, 0);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 107 [7/8]: إبطال الكاش الذكي (ظهور صنف جديد فوراً في GET /api/search بعد mutateTenant)', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-107-cache-');
  try {
    const before = await reqJson(port, { method: 'GET', path: `/api/search?q=${encodeURIComponent('عباية فاخرة')}`, token });
    assert.equal(before.json.hits.length, 0);

    await reqJson(port, { method: 'POST', path: '/api/products', token, body: { name: 'عباية فاخرة', price: 220, cost: 120, variants: [{ sku: 'ABY-777', attributes: { المقاس: 'L' }, price: 220, cost: 120, stock: 5 }] } });

    const after = await reqJson(port, { method: 'GET', path: `/api/search?q=${encodeURIComponent('ABY-777')}`, token });
    assert.equal(after.status, 200);
    assert.equal(after.json.hits.length, 1);
    assert.equal(after.json.hits[0].matchKind, 'exact');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 107 [8/8]: عقد واجهة Ctrl+K ومركز الإشعارات وربط POS/Vouchers وتطابق dist بايت-لبايت SHA-256', () => {
  const html = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  assert.ok(html.includes('id="cmdPaletteModal"'), 'يجب وجود #cmdPaletteModal');
  assert.ok(html.includes('id="notifDrawerModal"'), 'يجب وجود #notifDrawerModal');
  assert.ok(html.includes('id="notifBellBtn"'), 'يجب وجود جرس الإشعارات #notifBellBtn');
  assert.ok(html.includes("'cmdPaletteModal', 'notifDrawerModal'"), 'يجب تسجيل المودالين في MODAL_IDS');
  assert.ok(html.includes('function clientSearchFindProductFast('), 'يجب ربط POS بالبحث المفهرس O(1)');
  assert.ok(html.includes('function clientSearchVoucherEntries('), 'يجب ربط شاشة الفواتير بالبحث المفهرس');
  assert.ok(!/transition\s*:\s*all\b/i.test(html), 'يُمنع استخدام transition: all');

  const srcSha = crypto.createHash('sha256').update(fs.readFileSync(path.resolve('frontend/index.html'))).digest('hex');
  const distSha = crypto.createHash('sha256').update(fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'))).digest('hex');
  assert.equal(srcSha, distSha, 'يجب أن يطابق dist/mashroui-min-beiti-v2.html ملف frontend/index.html بايت-لبايت');
});
