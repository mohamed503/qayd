import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAppServer } from '../server/index.js';
import { EXPECTED_MIGRATIONS } from '../scripts/live-diagnostics.js';
import {
  computeAvailableSlots,
  createAppointment,
  rescheduleAppointment,
  transitionAppointmentStatus,
  updateAppointmentSettings,
} from '../src/core/appointments.js';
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

test('STEP 70 [1/5] — ساعات العمل وأيام الإجازة والتواريخ المغلقة وحساب الفترات المتاحة بصفر تسريب لبيانات العملاء', () => {
  const st = createEmptyProjectState({ projectName: 'استوديو تصوير ليبيا' });
  updateAppointmentSettings(st, {
    slotStepMinutes: 30,
    defaultDurationMinutes: 60,
    bufferMinutes: 15,
    minAdvanceMinutes: 0,
    workingDays: [0, 1, 2, 3, 4, 6], // 5 = Friday off
    workingHours: { start: '10:00', end: '14:00' },
    blockedDates: ['2027-02-09'],
  });

  // 2027-02-12 is Friday -> 0 slots
  const fri = computeAvailableSlots(st, { date: '2027-02-12', nowIso: '2027-02-01T00:00:00Z' });
  assert.equal(fri.slots.length, 0, 'يوم الجمعة إجازة يجب أن يعيد 0 فترات');

  // Blocked date -> 0 slots
  const blk = computeAvailableSlots(st, { date: '2027-02-09', nowIso: '2027-02-01T00:00:00Z' });
  assert.equal(blk.slots.length, 0, 'التاريخ المغلق يجب أن يعيد 0 فترات');

  // Working day 2027-02-10 (Wednesday): book 11:00-12:00 for a customer
  createAppointment(st, {
    customerName: 'عميلة سرية للغاية',
    customerPhone: '0918887766',
    startAt: '2027-02-10T11:00:00+02:00',
    durationMinutes: 60,
    price: 150,
  });

  const wed = computeAvailableSlots(st, { date: '2027-02-10', nowIso: '2027-02-01T00:00:00Z' });
  const serialized = JSON.stringify(wed);
  assert.equal(serialized.includes('عميلة سرية للغاية'), false);
  assert.equal(serialized.includes('0918887766'), false);
  // 11:00 and 11:30 and 12:00 (due to 15-min buffer until 12:15) must NOT be available
  const labels = wed.slots.map((s) => s.label);
  assert.equal(labels.some((l) => l.startsWith('11:00')), false);
  assert.equal(labels.some((l) => l.startsWith('12:00')), false);
  assert.ok(labels.some((l) => l.startsWith('12:30')), 'الفترة 12:30 يجب أن تكون متاحة بعد الفاصل');
});

test('STEP 70 [2/5] — منع التضارب + تعدد الموظفين مقابل المشروع الفردي + إعادة الجدولة باستثناء الموعد نفسه', () => {
  const st = createEmptyProjectState({ projectName: 'مركز تجميل' });
  updateAppointmentSettings(st, { bufferMinutes: 10, minAdvanceMinutes: 0 });

  const a1 = createAppointment(st, {
    customerName: 'آمنة',
    customerPhone: '0911002003',
    staffId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    startAt: '2027-02-16T10:00:00+02:00',
    durationMinutes: 60,
    price: 80,
  });

  // Same staff overlap inside buffer -> throws 409
  assert.throws(() => createAppointment(st, {
    customerName: 'بثينة',
    customerPhone: '0912003004',
    staffId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    startAt: '2027-02-16T11:05:00+02:00',
    durationMinutes: 45,
    price: 80,
  }), (err) => err.statusCode === 409 && err.code === 'APPOINTMENT_CONFLICT');

  // Different staff at same time -> succeeds
  const a2 = createAppointment(st, {
    customerName: 'جنان',
    customerPhone: '0913004005',
    staffId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    startAt: '2027-02-16T10:00:00+02:00',
    durationMinutes: 60,
    price: 90,
  });
  assert.ok(a2.id);

  // Reschedule a1 by 15 minutes (overlaps its OWN previous time, must exclude itself and succeed)
  const moved = rescheduleAppointment(st, a1.id, { startAt: '2027-02-16T10:15:00+02:00', durationMinutes: 60 });
  assert.equal(moved.startAt, new Date('2027-02-16T10:15:00+02:00').toISOString());

  // Cancel a2 -> frees 10:00-11:00 for staff B immediately
  transitionAppointmentStatus(st, a2.id, { status: 'cancelled' });
  const a3 = createAppointment(st, {
    customerName: 'دلال',
    customerPhone: '0914005006',
    staffId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    startAt: '2027-02-16T10:00:00+02:00',
    durationMinutes: 60,
    price: 90,
  });
  assert.ok(a3.id);
});

test('STEP 70 [3/5] — سباق التزامن HTTP (201/409) + دقة 0.001 د.ل للعربون والفوترة والرد + عزل المستأجرين', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-step70-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const r1 = await httpReq(port, {
      method: 'POST',
      reqPath: '/api/auth/register',
      body: { name: 'مدربة', email: 'coach1@mashroui.ly', password: 'Password123!', projectName: 'أكاديمية دروس' },
    });
    const r2 = await httpReq(port, {
      method: 'POST',
      reqPath: '/api/auth/register',
      body: { name: 'مصور', email: 'photo2@mashroui.ly', password: 'Password123!', projectName: 'عدسة طرابلس' },
    });
    const tok1 = r1.json.token;
    const tok2 = r2.json.token;

    await httpReq(port, { method: 'PUT', reqPath: '/api/appointments/settings', token: tok1, body: { minAdvanceMinutes: 0, bufferMinutes: 15 } });
    await httpReq(port, { method: 'PUT', reqPath: '/api/appointments/settings', token: tok2, body: { minAdvanceMinutes: 0, bufferMinutes: 15 } });

    // Concurrent double-booking inside Tenant 1
    const [b1, b2] = await Promise.all([
      httpReq(port, {
        method: 'POST',
        reqPath: '/api/appointments',
        token: tok1,
        body: { customerName: 'طالب 1', customerPhone: '0911111111', startAt: '2027-02-17T12:00:00+02:00', durationMinutes: 60, price: 75.5, deposit: 25.25 },
      }),
      httpReq(port, {
        method: 'POST',
        reqPath: '/api/appointments',
        token: tok1,
        body: { customerName: 'طالب 2', customerPhone: '0912222222', startAt: '2027-02-17T12:00:00+02:00', durationMinutes: 60, price: 75.5, deposit: 25.25 },
      }),
    ]);
    assert.deepEqual([b1.status, b2.status].sort((a, b) => a - b), [201, 409]);

    // Same exact time in Tenant 2 MUST succeed (tenant isolation)
    const t2Book = await httpReq(port, {
      method: 'POST',
      reqPath: '/api/appointments',
      token: tok2,
      body: { customerName: 'زبون تصوير', customerPhone: '0923333333', startAt: '2027-02-17T12:00:00+02:00', durationMinutes: 60, price: 200, deposit: 50 },
    });
    assert.equal(t2Book.status, 201);

    // Tenant 2 cannot see Tenant 1's appointments
    const list2 = await httpReq(port, { reqPath: '/api/appointments', token: tok2 });
    assert.equal(list2.status, 200);
    assert.equal(list2.json.items.length, 1);
    assert.equal(list2.json.items[0].customerName, 'زبون تصوير');

    // Complete Tenant 1 winning appointment -> exact 75.500 invoice & 50.250 settlement
    const winner = b1.status === 201 ? b1.json.appointment : b2.json.appointment;
    const comp = await httpReq(port, {
      method: 'POST',
      reqPath: `/api/appointments/${winner.id}/status`,
      token: tok1,
      body: { status: 'completed', collectRemaining: true, paymentMethod: 'mobicash' },
    });
    assert.equal(comp.status, 200);
    assert.equal(comp.json.invoice.total, 75.5);
    assert.equal(comp.json.payment.amount, 50.25);
  } finally {
    app.server.closeAllConnections?.();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 70 [4/5] — واجهة التقويم والمواعيد في frontend/index.html وتطابق النسخة المستقلة + حجز الموعد في frontend/storefront.html', () => {
  const frontHtml = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'), 'utf8');
  const storeHtml = fs.readFileSync(path.resolve('frontend/storefront.html'), 'utf8');

  assert.equal(frontHtml, distHtml, 'يجب تطابق frontend/index.html مع dist/mashroui-min-beiti-v2.html بايت-لبايت');

  for (const id of [
    'data-ops-sub="appointments"',
    'id="opsSubAppointments"',
    'id="aptCreateDrawer"',
    'id="aptSettingsDrawer"',
    'id="aptCustomerName"',
    'id="aptDateInput"',
    'id="aptTimeInput"',
    'id="saveAppointmentBtn"',
    'id="appointmentsList"',
    'id="aptViewDailyBtn"',
    'id="aptViewWeeklyBtn"',
  ]) {
    assert.ok(frontHtml.includes(id), `frontend/index.html يفتقد العنصر: ${id}`);
  }

  for (const token of [
    'id="storeBookingSection"',
    'id="bookDateInput"',
    'id="loadSlotsBtn"',
    'id="bookSlotsGrid"',
    'id="submitBookingBtn"',
    '/api/public/store/',
    '/slots',
    '/appointment',
  ]) {
    assert.ok(storeHtml.includes(token), `frontend/storefront.html يفتقد العنصر: ${token}`);
  }

  // Verify JS syntax in both HTML files
  for (const [label, html] of [['frontend/index.html', frontHtml], ['frontend/storefront.html', storeHtml]]) {
    const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length >= 1, `${label} يجب أن يحتوي سكربتاً`);
    for (const m of scripts) {
      new Function(m[1]);
    }
  }
});

test('STEP 70 [5/5] — عقد Migration 017 وتسلسل EXPECTED_MIGRATIONS المتصل (001–017)', () => {
  const sql = fs.readFileSync(path.resolve('supabase/migrations/017_pro_appointments_engine.sql'), 'utf8');
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.appointment_settings'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.appointments'));
  assert.ok(sql.includes('save_tenant_appointments_atomic'));
  assert.ok(EXPECTED_MIGRATIONS.length >= 17);
  for (let i = 1; i <= 17; i++) {
    assert.equal(EXPECTED_MIGRATIONS[i - 1].version, String(i).padStart(3, '0'));
  }
});
