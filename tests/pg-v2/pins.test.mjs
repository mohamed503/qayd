// PIN الكاشير على الجهاز (R3-05 §6: P1–P6؛ R2-06 قبول 9 و11).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { ID } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';
import { readyDevice } from './device-kit.mjs';
import { pinProblem } from '../../server/v2/devices/pins.js';

const C1 = ID.company(1);
const PIN = '480917';
const pinRow = async (app, m) => (await app.su.query('SELECT * FROM app.member_pins WHERE membership_id = $1', [m])).rows[0];

test('P1 وضع الرمز: إعادة مصادقة، لا سهل، الإعادة بصمة واحدة، ولا نص في القاعدة', async () => {
  const app = await startApp();
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) }, fresh: false });
  assert.equal(must(await cashier.run('pins.set', { pin: PIN }), 403).body.error, 'REAUTH_REQUIRED');
  await app.su.query('UPDATE app.sessions SET reauth_at = now() WHERE user_id = $1', [cashier.id]);
  for (const pin of ['123456', '654321', '111111', '121212', '384384', '123321', '024680', '890123', '000000', '112233']) {
    const r = must(await cashier.run('pins.set', { pin }), 422).body;
    assert.deepEqual([r.error, r.field], ['PIN_WEAK', 'pin'], pin);
  }
  for (const pin of ['12345', '1234567', '12a456', 123456, '١٢٣٤٥٦']) must(await cashier.run('pins.set', { pin }), 422);
  for (const pin of [PIN, '730158', '205948']) assert.equal(pinProblem(pin), null, pin);
  assert.equal(await app.su.query('SELECT 1 FROM app.member_pins').then((r) => r.rowCount), 0);
  const op = v7();
  must(await cashier.run('pins.set', { pin: PIN }, { op }), 200);
  const first = await pinRow(app, cashier.membership);
  const again = must(await cashier.run('pins.set', { pin: PIN }, { op }), 200).body;
  assert.equal(again.replayed, true);
  assert.deepEqual(await pinRow(app, cashier.membership), first);
  // رمز جديد بأمر جديد: ملح جديد
  must(await cashier.run('pins.set', { pin: '730158' }), 200);
  const second = await pinRow(app, cashier.membership);
  assert.notDeepEqual(second.salt, first.salt);
  assert.equal(second.memory_kib, app.config.argon2.memory);
  // لا نص ولا ناتج اشتقاق إلا بصمته
  const dump = (await app.su.query("SELECT string_agg(x, ' ') AS t FROM (SELECT p::text AS x FROM app.member_pins p UNION ALL SELECT o::text FROM app.operations o UNION ALL SELECT a::text FROM app.audit_events a UNION ALL SELECT c::text FROM app.audit_changes c) q")).rows[0].t;
  assert.ok(!dump.includes(PIN) && !dump.includes('730158'));
  assert.ok(!JSON.stringify(app.logs).includes(PIN));
  // الشركة الموقوفة أو بلا عضوية: لا رمز
  const outsider = await person(app, 'cashier', { n: 2, scope: { branch: ID.branch(2) } });
  must(await outsider.run('pins.set', { pin: PIN }, { company: C1 }), 403);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('P2 الرمز على جهاز غير معتمد أو غير مربوط أو موقوف ⇒ رفض', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  must(await cashier.run('pins.set', { pin: PIN }), 200);
  // بلا جلسة جهاز أصلاً (معلّق لا يدخل)، أو بجلسة مستخدم
  must(await app.client().post('/devices/pin', { membershipId: cashier.membership, pin: PIN }), 401);
  must(await cashier.post('/devices/pin', { membershipId: cashier.membership, pin: PIN }), 401);
  // معتمد غير مربوط
  const loose = await readyDevice(app, boss, { register: null });
  assert.equal(must(await loose.pin(cashier.membership, PIN), 403).body.error, 'DEVICE_NOT_READY');
  assert.deepEqual(must(await loose.get('/devices/operators'), 200).body.items, []);
  // مربوط: ضابط
  const dev = await readyDevice(app, boss);
  must(await dev.pin(cashier.membership, PIN), 200);
  assert.equal((await pinRow(app, cashier.membership)).attempts, 0);
  // جهاز شركة أخرى لا يقبل عضو هذه الشركة
  const boss2 = await person(app, 'owner', { n: 2, mfa: true });
  const dev2 = await readyDevice(app, boss2, { n: 2, register: ID.register(2) });
  must(await dev2.pin(cashier.membership, PIN), 401);
  // الشركة صارت للقراءة فقط
  await app.su.query("UPDATE app.companies SET status = 'read_only' WHERE id = $1", [C1]);
  must(await dev.pin(cashier.membership, PIN), 401);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('P3 خمس محاولات ثم قفل حتى رمز جديد؛ المتزامنة لا تتجاوز خمساً؛ وحد الجهاز', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  const other = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  must(await cashier.run('pins.set', { pin: PIN }), 200);
  must(await other.run('pins.set', { pin: '730158' }), 200);
  const dev = await readyDevice(app, boss);
  const codes = [];
  for (let i = 0; i < 5; i += 1) codes.push(must(await dev.pin(cashier.membership, '205948'), i < 4 ? 401 : 403).body.error);
  assert.deepEqual(codes, ['AUTH_FAILED', 'AUTH_FAILED', 'AUTH_FAILED', 'AUTH_FAILED', 'PIN_LOCKED']);
  await app.resetThrottle();
  assert.equal(must(await dev.pin(cashier.membership, PIN), 403).body.error, 'PIN_LOCKED');
  assert.ok((await pinRow(app, cashier.membership)).locked_at);
  assert.deepEqual(must(await dev.get('/devices/operators'), 200).body.items.find((x) => x.membershipId === cashier.membership).locked, true);
  assert.equal((await app.su.query("SELECT count(*)::int AS n FROM app.audit_events WHERE action = 'pin_locked' AND entity_id = $1 AND actor_id = $2", [cashier.membership, cashier.id])).rows[0].n, 1);
  // صاحب الرمز يضع جديداً بعد إعادة مصادقة ⇒ يفتح
  must(await cashier.run('pins.set', { pin: PIN }), 200);
  must(await dev.pin(cashier.membership, PIN), 200);

  // عشر متزامنة خاطئة: خمس مقارنات على الأكثر
  await app.resetThrottle();
  const many = await Promise.all(Array.from({ length: 10 }, () => dev.pin(other.membership, '205948')));
  const row = await pinRow(app, other.membership);
  assert.equal(row.attempts, 5);
  assert.ok(many.every((r) => [401, 403, 429].includes(r.status)), many.map((r) => r.status).join());
  assert.ok(many.filter((r) => r.status === 401).length <= 5);
  await app.resetThrottle();
  assert.equal(must(await dev.pin(other.membership, '730158'), 403).body.error, 'PIN_LOCKED');

  // حد الجهاز: خمسة أخطاء متتالية عبر الموظفين ثم انتظار متصاعد؛ والنجاح يصفّره
  must(await other.run('pins.set', { pin: '730158' }), 200);
  must(await cashier.run('pins.set', { pin: PIN }), 200);
  await app.resetThrottle();
  for (const m of [cashier, other, cashier, other]) must(await dev.pin(m.membership, '205948'), 401);
  must(await dev.pin(other.membership, '730158'), 200);
  // cashier عنده محاولتان: الثالثة والرابعة 401، والخامسة تقفل رمزه؛ والجهاز بلغ خمسة أخطاء متتالية
  const statuses = [];
  for (const m of [cashier, other, cashier, other, cashier]) statuses.push((await dev.pin(m.membership, '205948')).status);
  assert.deepEqual(statuses, [401, 401, 401, 401, 403]);
  const w = must(await dev.pin(other.membership, '730158'), 429);
  assert.ok(Number(w.headers['retry-after']) >= 1);
  // الجواب بلا تحدٍّ لا يُقارن أصلاً
  const tokenOf = Buffer.from(dev.jar['__Host-qpos'], 'base64url');
  const blind = await app.pool.query('SELECT * FROM app.pin_complete($1, $2, $3, $4)', [tokenOf, other.membership, Buffer.alloc(32), Buffer.alloc(32, 1)]);
  assert.deepEqual(blind.rows[0], { ok: false, locked: false });
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('P4 كاشيران على جهاز واحد: كل دخول باسم صاحبه، والثاني ينهي الأول', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const a = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  const b = await person(app, 'cashier', { scope: { register: ID.register(1) } });
  must(await a.run('pins.set', { pin: PIN }), 200);
  must(await b.run('pins.set', { pin: '730158' }), 200);
  const dev = await readyDevice(app, boss);
  const names = must(await dev.get('/devices/operators'), 200).body.items.map((x) => x.membershipId).sort();
  assert.deepEqual(names, [a.membership, b.membership].sort());
  const ra = must(await dev.pin(a.membership, PIN), 200);
  assert.match(ra.headers['set-cookie'].join(), /__Host-qop=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=43200/);
  const aCookie = dev.jar['__Host-qop'];
  assert.equal(must(await dev.me(), 200).body.operator.membershipId, a.membership);
  must(await dev.pin(b.membership, '730158'), 200);
  assert.equal(must(await dev.me(), 200).body.operator.membershipId, b.membership);
  // رمز a القديم لم يعد يعمل
  const meA = must(await dev.raw('GET', '/api/v2/devices/me', { cookies: { ...dev.jar, '__Host-qop': aCookie } }), 200).body;
  assert.equal(meA.operator, null);
  const sessions = (await app.su.query('SELECT user_id, end_reason, device_id FROM app.operator_sessions ORDER BY created_at')).rows;
  assert.deepEqual(sessions.map((s) => [s.user_id, s.end_reason, s.device_id]), [[a.id, 'switched', dev.id], [b.id, null, dev.id]]);
  const events = (await app.su.query("SELECT action, actor_id FROM app.audit_events WHERE entity_type = 'operator_session' ORDER BY id")).rows;
  assert.deepEqual(events.map((e) => [e.action, e.actor_id]), [['operator_signed_in', a.id], ['operator_signed_in', b.id]]);
  must(await dev.post('/devices/pin/logout'), 200);
  assert.equal(must(await dev.me(), 200).body.operator, null);
  assert.deepEqual((await app.su.query("SELECT action, actor_id FROM app.audit_events WHERE action = 'operator_signed_out'")).rows, [{ action: 'operator_signed_out', actor_id: b.id }]);
  // خمول 15 دقيقة
  must(await dev.pin(a.membership, PIN), 200);
  await app.su.query("UPDATE app.operator_sessions SET last_seen_at = now() - interval '16 minutes' WHERE ended_at IS NULL");
  assert.equal(must(await dev.me(), 200).body.operator, null);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('P5 بلا pos.sell على نقطة الجهاز ⇒ رفض؛ إيقاف العضوية أو سحب الصلاحية أو مسح الرمز يسري في الطلب التالي', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const keeper = await person(app, 'warehouse_keeper', { scope: { warehouse: ID.warehouse(1) } });
  const far = await person(app, 'cashier', { scope: { register: ID.register(1, 2) } });
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  for (const u of [keeper, far, cashier]) must(await u.run('pins.set', { pin: PIN }), 200);
  const dev = await readyDevice(app, boss);
  assert.deepEqual(must(await dev.get('/devices/operators'), 200).body.items.map((x) => x.membershipId), [cashier.membership]);
  for (const u of [keeper, far]) assert.equal(must(await dev.pin(u.membership, PIN), 401).body.error, 'AUTH_FAILED');
  // محاولات من لا يصلح لا تُحسب على رمزه
  assert.equal((await pinRow(app, keeper.membership)).attempts, 0);
  // سحب المنح: المشغّل الحي يسقط في الطلب التالي
  must(await dev.pin(cashier.membership, PIN), 200);
  await app.revoke(cashier.id, 1);
  assert.equal(must(await dev.me(), 200).body.operator, null);
  await app.grant(cashier.id, 1, (await app.su.query("SELECT id FROM app.roles WHERE key = 'cashier' AND company_id IS NULL")).rows[0].id, { branch: ID.branch(1) });
  must(await dev.pin(cashier.membership, PIN), 200);
  // مسح الرمز من المدير
  must(await boss.run('pins.clear', { membership: cashier.membership, reason: 'هاتفه سُرق' }), 200);
  assert.equal(must(await dev.me(), 200).body.operator, null);
  assert.equal(must(await boss.run('pins.clear', { membership: cashier.membership, reason: 'مرة ثانية' }), 409).body.error, 'STATE_CONFLICT');
  must(await dev.pin(cashier.membership, PIN), 401);
  // إيقاف العضوية: الرمز ممسوح والجلسة منتهية، من أي باب
  must(await cashier.run('pins.set', { pin: PIN }), 200);
  must(await dev.pin(cashier.membership, PIN), 200);
  const v = (await app.su.query('SELECT version FROM app.company_memberships WHERE id = $1', [cashier.membership])).rows[0].version;
  must(await boss.run('members.set_status', { membership: cashier.membership, status: 'suspended', reason: 'تحقيق' }, { expected: v }), 200);
  assert.equal(await pinRow(app, cashier.membership), undefined);
  assert.equal(must(await dev.me(), 200).body.operator, null);
  assert.equal((await app.su.query('SELECT end_reason FROM app.operator_sessions WHERE membership_id = $1 ORDER BY created_at DESC LIMIT 1', [cashier.membership])).rows[0].end_reason, 'membership');
  must(await boss.run('members.set_status', { membership: cashier.membership, status: 'active' }, { expected: v + 1 }), 200);
  must(await dev.pin(cashier.membership, PIN), 401);
  // الطريق المباشر (ترحيل أو دعم) يمر بالقيد نفسه
  must(await keeper.run('pins.set', { pin: PIN }), 200);
  await app.su.query("UPDATE app.company_memberships SET status = 'ended', ended_at = now() WHERE id = $1", [keeper.membership]);
  assert.equal(await pinRow(app, keeper.membership), undefined);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('P6 لا رمز PIN ولا رمز جلسة في السجلات ولا سجل القاعدة', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  must(await cashier.run('pins.set', { pin: PIN }), 200);
  const dev = await readyDevice(app, boss);
  must(await dev.pin(cashier.membership, '205948'), 401);
  must(await dev.pin(cashier.membership, PIN), 200);
  const secrets = [PIN, '205948', dev.jar['__Host-qpos'], dev.jar['__Host-qop'], Buffer.from(dev.jar['__Host-qpos'], 'base64url').toString('hex')];
  const logs = JSON.stringify(app.logs);
  for (const s of secrets) assert.ok(!logs.includes(s), 'server log');
  const pgLog = fs.readFileSync(process.env.PGV2_LOG, 'utf8');
  for (const s of secrets) assert.ok(!pgLog.includes(s), 'postgres log');
  assert.ok(app.logs.some((l) => l.route === '/api/v2/devices/pin' && l.status === 200));
});
