// F17: التصدير ثم الاستيراد لا يُسقط حقول المتغير ولا يغيّرها بصمت. F19: تجاوز الحجم ⇒ 413 واضح.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEmptyProjectState, exportFullBackup, importFullBackup } from '../src/core/migration.js';
import { createAppServer } from '../server/index.js';
import { DiskPersistenceAdapter } from '../server/storage.js';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '33333333-3333-4333-8333-333333333333';
const V1 = '22222222-2222-4222-8222-222222222222';
const V2 = '44444444-4444-4444-8444-444444444444';
const fullVariant = (over = {}) => ({
  id: V1, sku: 'K-1', barcode: '620001', label: 'أسود / 42', size: '42', color: 'أسود',
  attributes: { اللون: 'أسود', المقاس: '42', الخامة: 'جلد' }, price: 85.125, cost: 40.5, costPrice: 40.5,
  stock: 7, qty: 5, minStock: 2, img: 'https://example.test/a.webp', isActive: false, updatedAt: '2026-11-01T10:00:00.000Z', ...over,
});
function stateWith(...products) {
  const st = createEmptyProjectState({ projectName: 'متجر' });
  st.menuItems = products;
  return st;
}
const roundTrip = (st, report) => importFullBackup(exportFullBackup(st), st.tenantId, null, { report });

test('F17: كل حقول المتغير تبقى كما هي بعد التصدير والاستيراد', () => {
  const back = roundTrip(stateWith({ id: P1, name: 'حذاء', price: 10, variants: [fullVariant()] }));
  assert.deepEqual(back.menuItems[0].variants[0], fullVariant());
});

test('F17: أكثر من 50 متغيراً لا تُقصّ', () => {
  const variants = Array.from({ length: 130 }, (_, n) => fullVariant({ id: `v-${n}`, sku: `S-${n}`, barcode: `B-${n}` }));
  assert.equal(roundTrip(stateWith({ id: P1, name: 'حذاء', price: 10, variants })).menuItems[0].variants.length, 130);
});

test('F17: اختلاف qty عن stock يُحفظ ويُبلَّغ ولا يُختار أحدهما', () => {
  const report = [];
  const back = roundTrip(stateWith({ id: P1, name: 'حذاء', price: 10, variants: [fullVariant()] }), report);
  assert.equal(back.menuItems[0].variants[0].stock, 7);
  assert.equal(back.menuItems[0].variants[0].qty, 5);
  assert.ok(report.some((r) => r.kind === 'STOCK_MISMATCH' && r.variantId === V1 && r.stock === 7 && r.qty === 5));
});

test('F17: حقل غير معروف يُحفظ ويظهر في التقرير، والتغيير القسري يظهر', () => {
  const report = [];
  const back = roundTrip(stateWith({ id: P1, name: 'حذاء', price: 10, variants: [fullVariant({ futureField: 'x', stock: -3 })] }), report);
  assert.equal(back.menuItems[0].variants[0].futureField, 'x');
  assert.ok(report.some((r) => r.kind === 'UNKNOWN_FIELD' && r.field === 'futureField'));
  assert.ok(report.some((r) => r.kind === 'VALUE_CHANGED' && r.field === 'stock'));
});

test('F17: حقول النموذج الأولي الخطرة لا تدخل الكائن', () => {
  const st = stateWith({ id: P1, name: 'حذاء', price: 10, variants: [fullVariant()] });
  const json = exportFullBackup(st).replace('"sku"', '"__proto__": {"hacked": true}, "constructor": 1, "sku"');
  const v = importFullBackup(json, st.tenantId).menuItems[0].variants[0];
  assert.equal(v.hacked, undefined);
  assert.equal(Object.hasOwn(v, '__proto__'), false);
  assert.equal(Object.hasOwn(v, 'constructor'), false);
});

test('F17: تكرار الباركود أو SKU بين منتجين يوقف الاستيراد', () => {
  for (const [over, code] of [[{ id: V2, sku: 'K-2' }, 'DUPLICATE_BARCODE'], [{ id: V2, barcode: '620002' }, 'DUPLICATE_SKU']]) {
    const st = stateWith({ id: P1, name: 'أ', price: 10, variants: [fullVariant()] }, { id: P2, name: 'ب', price: 10, variants: [fullVariant(over)] });
    assert.throws(() => roundTrip(st), (e) => e.code === code && e.statusCode === 409);
  }
});

test('F17: متغير بلا اسم أو خصائص يوقف الاستيراد ولا يُحذف بصمت', () => {
  const st = stateWith({ id: P1, name: 'أ', price: 10, variants: [{ id: V1, price: 5, stock: 9 }] });
  assert.throws(() => roundTrip(st), (e) => e.code === 'INVALID_VARIANT' && e.statusCode === 400);
});

test('F17: الصيغة القديمة (مقاس/لون أو أسماء نصية) تبقى مدعومة', () => {
  const back = roundTrip(stateWith({ id: P1, name: 'أ', price: 12, variants: ['S', { size: 'M', color: 'أحمر', price: 13, stock: 4 }] }));
  const [a, b] = back.menuItems[0].variants;
  assert.equal(a.label, 'S');
  assert.equal(a.price, 12);
  assert.equal(b.label, 'M / أحمر');
  assert.equal(b.size, 'M');
  assert.deepEqual(b.attributes, { المقاس: 'M', اللون: 'أحمر' });
  assert.equal(b.stock, 4);
});

async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-rt-'));
  const app = createAppServer({ storageAdapter: new DiskPersistenceAdapter(dir) });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const { port } = app.server.address();
  const call = (url, payload, token, { chunked = false } = {}) => new Promise((resolve) => {
    const body = Buffer.from(payload);
    const req = http.request({ host: '127.0.0.1', port, path: url, method: 'POST', agent: false, headers: {
      'Content-Type': 'application/json', ...(chunked ? {} : { 'Content-Length': body.length }), ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(t) }));
    });
    req.on('error', (e) => resolve({ status: e.code }));
    for (let i = 0; i < body.length; i += 65536) req.write(body.subarray(i, i + 65536));
    req.end();
  });
  try {
    const reg = (await call('/api/auth/register', JSON.stringify({ name: 'a', email: 'rt@x.test', password: 'pass-123456', projectName: 'p' }))).json;
    await fn({ app, call, token: reg.token, tid: reg.user.tenantId });
  } finally {
    await new Promise((r) => { app.server.close(r); app.server.closeAllConnections?.(); });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('F19: نسخة أكبر من الحد ⇒ 413 برسالة واضحة، والبيانات كما هي، والخادم يعمل', async () => {
  await withServer(async ({ app, call, token, tid }) => {
    const before = JSON.stringify(await app.storage.loadTenantState(tid));
    for (const chunked of [false, true]) {
      const r = await call('/api/backup/import', JSON.stringify({ data: { pad: 'x'.repeat(4 * 1024 * 1024) } }), token, { chunked });
      assert.equal(r.status, 413);
      assert.match(r.json.error, /2MB/);
    }
    assert.equal(JSON.stringify(await app.storage.loadTenantState(tid)), before);
    assert.equal((await call('/api/backup/import', '{bad', token)).status, 400);
  });
});

test('F17: واجهة الاستيراد تعيد التقرير، والتكرار لا يغيّر البيانات المخزنة', async () => {
  await withServer(async ({ app, call, token, tid }) => {
    const good = exportFullBackup(stateWith({ id: P1, name: 'حذاء', price: 10, variants: [fullVariant()] }));
    const ok = await call('/api/backup/import', good, token);
    assert.equal(ok.status, 200);
    assert.ok(ok.json.importReport.some((r) => r.kind === 'STOCK_MISMATCH'));
    const before = JSON.stringify(await app.storage.loadTenantState(tid));
    const bad = exportFullBackup(stateWith({ id: P1, name: 'أ', price: 10, variants: [fullVariant()] }, { id: P2, name: 'ب', price: 10, variants: [fullVariant({ id: V2, sku: 'K-2' })] }));
    assert.equal((await call('/api/backup/import', bad, token)).status, 409);
    assert.equal(JSON.stringify(await app.storage.loadTenantState(tid)), before);
  });
});
