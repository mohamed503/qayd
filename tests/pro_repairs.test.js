import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAppServer } from '../server/index.js';
import { EXPECTED_MIGRATIONS } from '../scripts/live-diagnostics.js';
import {
  createRepairTicket,
  transitionRepairStatus,
  checkWarrantyStatus,
  buildRepairWhatsAppMessage,
} from '../src/core/repairs.js';
import { createEmptyProjectState } from '../src/core/migration.js';

function httpReq(port, { method = 'GET', reqPath = '/', token = null, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders }, (res) => {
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

test('STEP 73 [1/5] — آلة الحالات الصارمة: قبول المسار النظامي ورفض القفز العشوائي وإعادة فتح الملغى', () => {
  const st = createEmptyProjectState({ projectName: 'ورشة النخبة' });
  const t = createRepairTicket(st, {
    customerName: 'عماد الدين',
    customerPhone: '0915556677',
    deviceType: 'لابتوب',
    deviceBrandModel: 'Dell XPS 15',
    faultDescription: 'لا يعمل الشحن',
    inspectionFee: 20,
    laborFee: 55,
    warrantyDays: 30,
  });

  // Illegal direct jump received -> delivered
  assert.throws(
    () => transitionRepairStatus(st, t.id, { status: 'delivered' }),
    (err) => err.statusCode === 400 && err.code === 'INVALID_REPAIR_TRANSITION'
  );

  // Valid pipeline: received -> diagnosing -> awaiting_approval -> repairing -> ready -> delivered
  transitionRepairStatus(st, t.id, { status: 'diagnosing' });
  transitionRepairStatus(st, t.id, { status: 'awaiting_approval' });
  transitionRepairStatus(st, t.id, { status: 'repairing' });
  transitionRepairStatus(st, t.id, { status: 'ready' });
  const deliv = transitionRepairStatus(st, t.id, { status: 'delivered', collectRemaining: true });
  assert.equal(deliv.ticket.status, 'delivered');
  assert.ok(deliv.invoice && deliv.invoice.total === 75);

  // Cancelled ticket cannot transition to anything
  const t2 = createRepairTicket(st, { customerName: 'عميل ملغي', deviceType: 'هاتف', deviceBrandModel: 'Samsung S24' });
  transitionRepairStatus(st, t2.id, { status: 'cancelled' });
  assert.throws(
    () => transitionRepairStatus(st, t2.id, { status: 'repairing' }),
    (err) => err.statusCode === 400 && err.code === 'INVALID_REPAIR_TRANSITION'
  );
});

test('STEP 73 [2/5] — خصم قطع الغيار الذري All-or-Nothing عند نقص قطعة واحدة + الاسترجاع الكامل عند الإلغاء', () => {
  const st = createEmptyProjectState({ projectName: 'مركز صيانة' });
  st.inventory.push(
    { id: 'part-1', name: 'بطارية أصلية', qty: 5, unitCost: 30 },
    { id: 'part-2', name: 'منفذ شحن', qty: 1, unitCost: 10 }
  );

  // Request qty 1 of part-1 (OK) AND qty 2 of part-2 (SHORTAGE) -> MUST reject 409 and NOT deduct part-1!
  const tShort = createRepairTicket(st, {
    customerName: 'سعيد',
    deviceBrandModel: 'iPhone 13',
    parts: [
      { inventoryItemId: 'part-1', name: 'بطارية أصلية', qty: 1, unitCost: 30, unitPrice: 60 },
      { inventoryItemId: 'part-2', name: 'منفذ شحن', qty: 2, unitCost: 10, unitPrice: 25 },
    ],
  });
  assert.throws(
    () => transitionRepairStatus(st, tShort.id, { status: 'repairing' }),
    (err) => err.statusCode === 409 && err.code === 'INSUFFICIENT_PART_STOCK'
  );
  assert.equal(st.inventory.find((i) => i.id === 'part-1').qty, 5, 'يجب ألا يُخصم أي جزء عند فشل قطعة أخرى (All-or-Nothing)');
  assert.equal(st.inventory.find((i) => i.id === 'part-2').qty, 1);

  // Valid ticket deducts once on repairing and restores on cancel
  const tOk = createRepairTicket(st, {
    customerName: 'وليد',
    deviceBrandModel: 'iPhone 13',
    parts: [{ inventoryItemId: 'part-1', name: 'بطارية أصلية', qty: 2, unitCost: 30, unitPrice: 60 }],
  });
  transitionRepairStatus(st, tOk.id, { status: 'repairing' });
  assert.equal(st.inventory.find((i) => i.id === 'part-1').qty, 3);
  transitionRepairStatus(st, tOk.id, { status: 'cancelled' });
  assert.equal(st.inventory.find((i) => i.id === 'part-1').qty, 5, 'يجب إرجاع الكمية المخصومة عند الإلغاء');
});

test('STEP 73 [3/5] — دقة 0.001 د.ل لصافي الربح والفوترة غير المكررة + التحقق بالضمان وواتساب وعزل المستأجرين', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-step73-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const r1 = await httpReq(port, {
      method: 'POST', reqPath: '/api/auth/register',
      body: { name: 'ورشة 1', email: 'w1-73@mashroui.ly', password: 'Password123!', projectName: 'ورشة الأمل' },
    });
    const r2 = await httpReq(port, {
      method: 'POST', reqPath: '/api/auth/register',
      body: { name: 'ورشة 2', email: 'w2-73@mashroui.ly', password: 'Password123!', projectName: 'ورشة السلام' },
    });
    const tok1 = r1.json.token;
    const tok2 = r2.json.token;

    const c = await httpReq(port, {
      method: 'POST', reqPath: '/api/repairs', token: tok1,
      body: {
        customerName: 'منصور',
        customerPhone: '0924445566',
        deviceType: 'مكيف',
        deviceBrandModel: 'LG Inverter 18000',
        serialOrImei: 'SN-LG-2026-9988',
        inspectionFee: 25.125,
        laborFee: 60.375,
        deposit: 30.5,
        warrantyDays: 90,
        parts: [{ name: 'مكثف كهربائي', qty: 1, unitCost: 14.25, unitPrice: 34.5 }],
      },
    });
    assert.equal(c.status, 201);
    const tk = c.json.ticket;
    // total = 25.125 + 60.375 + 34.500 = 120.000; netProfit = 120.000 - 14.250 = 105.750
    assert.equal(tk.total, 120);
    assert.equal(tk.netProfit, 105.75);

    await httpReq(port, { method: 'POST', reqPath: `/api/repairs/${tk.id}/status`, token: tok1, body: { status: 'repairing' } });
    await httpReq(port, { method: 'POST', reqPath: `/api/repairs/${tk.id}/status`, token: tok1, body: { status: 'ready' } });
    const d1 = await httpReq(port, { method: 'POST', reqPath: `/api/repairs/${tk.id}/status`, token: tok1, body: { status: 'delivered', collectRemaining: true } });
    assert.equal(d1.status, 200);
    assert.equal(d1.json.invoice.total, 120);
    assert.equal(d1.json.payment.amount, 89.5); // 120 - 30.5

    // Repeating delivered must NOT duplicate invoice
    const d2 = await httpReq(port, { method: 'POST', reqPath: `/api/repairs/${tk.id}/status`, token: tok1, body: { status: 'delivered' } });
    assert.equal(d2.status, 200);
    assert.equal(d2.json.invoice, null);

    // Warranty lookup by Serial in Tenant 1 vs Tenant 2
    const wOk = await httpReq(port, { reqPath: '/api/repairs/warranty-check?query=SN-LG-2026-9988', token: tok1 });
    assert.equal(wOk.json.found, true);
    assert.equal(wOk.json.valid, true);
    const wIso = await httpReq(port, { reqPath: '/api/repairs/warranty-check?query=SN-LG-2026-9988', token: tok2 });
    assert.equal(wIso.json.found, false);

    // Core WhatsApp receipt builder
    const localSt = createEmptyProjectState({ projectName: 'ورشة الأمل' });
    localSt.repairTickets.push(d1.json.ticket);
    const wa = buildRepairWhatsAppMessage(localSt, tk.id, { kind: 'warranty' });
    assert.ok(wa.whatsappUrl.includes('wa.me/218924445566'));
    assert.ok(checkWarrantyStatus(localSt, tk.ticketNo).valid);
  } finally {
    app.server.closeAllConnections?.();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 73 [4/5] — واجهة تذاكر الصيانة والبحث عن الضمان والطباعة في frontend/index.html وتطابق النسخة المستقلة', () => {
  const frontHtml = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'), 'utf8');
  assert.equal(frontHtml, distHtml, 'يجب تطابق frontend/index.html مع dist/mashroui-min-beiti-v2.html بايت-لبايت');

  for (const token of [
    'data-ops-sub="repairs"',
    'id="opsSubRepairs"',
    'id="repairCreateDrawer"',
    'id="repairWarrantySearchInput"',
    'id="repairWarrantyCheckBtn"',
    'id="saveRepairTicketBtn"',
    'id="repairsList"',
    'data-rep-print',
    'data-rep-wa',
  ]) {
    assert.ok(frontHtml.includes(token), `frontend/index.html يفتقد العنصر: ${token}`);
  }

  const scripts = [...frontHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length >= 1);
  for (const m of scripts) new Function(m[1]);
});

test('STEP 73 [5/5] — عقد Migration 018 وتسلسل EXPECTED_MIGRATIONS المتصل (001–018)', () => {
  const sql = fs.readFileSync(path.resolve('supabase/migrations/018_pro_repairs_warranty_engine.sql'), 'utf8');
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.repair_tickets'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.repair_ticket_parts'));
  assert.ok(sql.includes('save_tenant_repairs_atomic'));
  assert.ok(EXPECTED_MIGRATIONS.length >= 18);
  for (let i = 1; i <= 18; i++) {
    assert.equal(EXPECTED_MIGRATIONS[i - 1].version, String(i).padStart(3, '0'));
  }
});
