// الأجهزة (R3-05 §6: D1–D7؛ R2-06 قبول 12–13، R2-01 قبول 17).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { ID, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';
import { deviceKey, deviceSnapshot as snapshot, deviceVersion, enroll, issue, message, readyDevice } from './device-kit.mjs';

const C1 = ID.company(1);
const audit = async (app, entity) => (await app.su.query('SELECT action, actor_id, entity_type, session_id, operation_id FROM app.audit_events WHERE entity_id = $1 ORDER BY id', [entity])).rows;

test('D1 دورة كاملة: رمز ← تسجيل ← اعتماد بربط ← تحدٍّ وتوقيع ← جلسة؛ والرمز لا يُخزَّن', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const op = v7();
  const first = must(await boss.run('devices.issue_code', { label: 'كاشير الباب' }, { op }), 200).body;
  const again = must(await boss.run('devices.issue_code', { label: 'كاشير الباب' }, { op }), 200).body;
  assert.equal(again.code, first.code);
  assert.equal(again.replayed, true);
  assert.equal(await app.su.query('SELECT 1 FROM app.device_enrollments').then((r) => r.rowCount), 1);
  // لا رمز في أي جدول ولا سجل: بصمته فقط
  const plain = first.code.replaceAll('-', '');
  const dump = (await app.su.query("SELECT string_agg(x::text, ' ') AS t FROM (SELECT d::text AS x FROM app.device_enrollments d UNION ALL SELECT o::text FROM app.operations o UNION ALL SELECT a::text FROM app.audit_events a) q")).rows[0].t;
  assert.ok(!dump.includes(plain) && !JSON.stringify(app.logs).includes(plain));

  // الجهاز يكتب الرمز كما يراه الإنسان: حروف صغيرة ومسافات
  const key = deviceKey();
  const dev = app.client();
  const e = must(await dev.post('/devices/enroll', { code: ` ${first.code.toLowerCase().replaceAll('-', ' ')} `, publicKey: key.spki }), 201).body;
  assert.equal(e.companyId, C1);
  assert.equal(e.fingerprint, crypto.createHash('sha256').update(Buffer.from(key.spki, 'base64')).digest().subarray(0, 8).toString('hex'));
  // المعلّق لا يدخل
  assert.equal(must(await dev.post('/devices/challenge', { companyId: C1, deviceId: e.deviceId }), 403).body.error, 'DEVICE_NOT_ACTIVE');
  const list = must(await boss.get(`/companies/${C1}/devices`), 200).body.items;
  assert.deepEqual(list.map((d) => [d.id, d.label, d.status, d.fingerprint, d.register_id]), [[e.deviceId, 'كاشير الباب', 'pending', e.fingerprint, null]]);

  must(await boss.run('devices.approve', { device: e.deviceId, register: ID.register(1) }, { expected: 1 }), 200);
  const changes = (await app.su.query("SELECT c.field, c.old_value AS o, c.new_value AS n FROM app.audit_changes c JOIN app.audit_events e ON e.id = c.event_id WHERE e.action = 'device_approved' ORDER BY 1")).rows;
  assert.deepEqual(changes, [{ field: 'register', o: null, n: ID.register(1) }, { field: 'status', o: 'pending', n: 'active' }]);

  const c = must(await dev.post('/devices/challenge', { companyId: C1, deviceId: e.deviceId }), 200).body;
  const s = must(await dev.post('/devices/session', { companyId: C1, deviceId: e.deviceId, nonce: c.nonce, signature: key.sign(message(C1, e.deviceId, c.nonce)) }), 200);
  assert.match(s.headers['set-cookie'].join(), /__Host-qpos=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=86400/);
  assert.equal(s.text.includes(dev.jar['__Host-qpos']), false); // الرمز في كوكي HttpOnly وحده
  const me = must(await dev.get('/devices/me'), 200).body;
  assert.deepEqual(me, { deviceId: e.deviceId, companyId: C1, registerId: ID.register(1), label: 'كاشير الباب', operator: null });
  // جلسة الجهاز ليست جلسة مستخدم
  must(await dev.get(`/companies/${C1}/registers`), 401);
  assert.deepEqual((await audit(app, e.deviceId)).map((r) => [r.action, r.actor_id, r.entity_type]), [['device_enrolled', boss.id, 'device'], ['device_approved', boss.id, 'device']]);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.device_assignments WHERE device_id = $1 AND ended_at IS NULL AND epoch = 1', [e.deviceId])).rows[0].n, 1);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('D2 الرمز: مستعمل، منتهٍ، خاطئ، مفتاح ليس P-256 أو مكرر، وتسجيلان متزامنان بالرمز نفسه ⇒ واحد', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const code = await issue(boss);
  const key = deviceKey();
  await enroll(app, code, key);
  assert.equal(must(await app.client().post('/devices/enroll', { code, publicKey: deviceKey().spki }), 422).body.error, 'CODE_INVALID');
  // المفتاح نفسه برمز جديد: الجهاز مسجل أصلاً، والرمز الجديد يبقى صالحاً
  const code2 = await issue(boss);
  assert.equal(must(await app.client().post('/devices/enroll', { code: code2, publicKey: key.spki }), 409).body.error, 'CONFLICT');
  await enroll(app, code2);
  // منتهٍ
  const code3 = await issue(boss);
  await app.su.query("UPDATE app.device_enrollments SET created_at = now() - interval '20 minutes', expires_at = now() - interval '5 minutes' WHERE used_at IS NULL");
  must(await app.client().post('/devices/enroll', { code: code3, publicKey: deviceKey().spki }), 422);
  // مفاتيح مرفوضة: منحنى آخر، RSA، ضغط، نص عشوائي
  const code4 = await issue(boss);
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  // النقطة نفسها مضغوطة (59 بايتاً): WebCrypto يصدّر غير المضغوط، والخادم يطلبه
  const spki = Buffer.from(deviceKey().spki, 'base64');
  const compressed = Buffer.concat([Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex'),
    crypto.ECDH.convertKey(spki.subarray(26), 'prime256v1', undefined, undefined, 'compressed')]).toString('base64');
  for (const publicKey of [deviceKey('P-384').spki, rsa, compressed, 'AAAA', crypto.randomBytes(91).toString('base64')]) {
    assert.equal(must(await app.client().post('/devices/enroll', { code: code4, publicKey }), 422).body.error, 'DEVICE_KEY_INVALID');
  }
  // متزامنان
  const code5 = await issue(boss);
  const both = await Promise.all([0, 1].map(() => app.client().post('/devices/enroll', { code: code5, publicKey: deviceKey().spki })));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 422]);
  // التخمين: 10 لكل عنوان في 15 دقيقة
  await app.resetThrottle();
  const tries = [];
  for (let i = 0; i < 11; i += 1) tries.push((await app.client().post('/devices/enroll', { code: `AAAA-BBBB-CC${i < 10 ? 'C' : 'D'}${i % 8 + 2}`, publicKey: deviceKey().spki })).status);
  assert.deepEqual(tries, [...Array(10).fill(422), 429]);
  // رمز شركة 1 يسجل في شركة 1 وحدها، ومالك شركة 2 لا يراه
  const other = await person(app, 'owner', { n: 2, mfa: true });
  assert.equal(must(await other.get(`/companies/${ID.company(2)}/devices`), 200).body.items.length, 0);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('D3 الدخول: توقيع خاطئ، تحدٍّ مستعمل أو منتهٍ أو لجهاز آخر، وجهاز موقوف أو ملغى ⇒ لا جلسة', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const dev = await readyDevice(app, boss);
  const other = await readyDevice(app, boss, { register: ID.register(1, 2) });
  const nonce = async (d = dev) => must(await d.challenge(), 200).body.nonce;
  // توقيع بمفتاح آخر، أو على جهاز آخر، أو بلا شيء
  let n = await nonce();
  must(await dev.open(n, deviceKey().sign(message(C1, dev.id, n))), 401);
  must(await dev.open(n, dev.key.sign(message(C1, other.id, n))), 401);
  must(await dev.open(n, dev.key.sign(message(ID.company(2), dev.id, n))), 401);
  must(await dev.open(n, Buffer.alloc(64).toString('base64url')), 401);
  // تحدي جهاز آخر لا يفتح هذا ولو وقّعه صاحبه
  const n2 = await nonce(other);
  must(await dev.open(n2, dev.key.sign(message(C1, dev.id, n2))), 401);
  // ضابط ثم إعادة
  must(await dev.open(n), 200);
  must(await dev.open(n), 401);
  // منتهٍ
  n = await nonce();
  await app.su.query("UPDATE app.device_challenges SET expires_at = now() - interval '1 second'");
  must(await dev.open(n), 401);
  // سقف التحديات الحية
  await app.su.query('DELETE FROM app.device_challenges');
  for (let i = 0; i < 10; i += 1) await nonce();
  must(await dev.challenge(), 403);
  await app.su.query('DELETE FROM app.device_challenges');
  // جلسة واحدة حية للجهاز: الدخول الجديد يُبطل القديم
  const old = { ...dev.jar };
  await dev.signIn();
  must(await dev.raw('GET', '/api/v2/devices/me', { cookies: old }), 401);
  must(await dev.me(), 200);
  // موقوف ثم معاد ثم ملغى
  must(await boss.run('devices.set_status', { device: dev.id, status: 'suspended', reason: 'مراجعة' }, { expected: await deviceVersion(app, dev.id) }), 200);
  must(await dev.me(), 401);
  assert.equal(must(await dev.challenge(), 403).body.error, 'DEVICE_NOT_ACTIVE');
  must(await boss.run('devices.set_status', { device: dev.id, status: 'active', reason: 'عاد' }, { expected: await deviceVersion(app, dev.id) }), 200);
  await dev.signIn();
  must(await dev.me(), 200);
  must(await boss.run('devices.set_status', { device: dev.id, status: 'revoked', reason: 'سُرق' }, { expected: await deviceVersion(app, dev.id) }), 200);
  must(await dev.me(), 401);
  must(await dev.challenge(), 403);
  assert.equal(must(await boss.run('devices.set_status', { device: dev.id, status: 'active', reason: 'خطأ' }, { expected: await deviceVersion(app, dev.id) }), 409).body.error, 'STATE_CONFLICT');
  // الإلغاء يحرر نقطة البيع
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.device_assignments WHERE device_id = $1 AND ended_at IS NULL', [dev.id])).rows[0].n, 0);
  // معلّق لا يُوقف ولا يُعاد، والسبب إلزامي
  const pending = await enroll(app, await issue(boss));
  assert.equal(must(await boss.run('devices.set_status', { device: pending.id, status: 'suspended', reason: 'x y z' }, { expected: 1 }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('devices.set_status', { device: pending.id, status: 'revoked' }, { expected: 1 }), 422);
  must(await boss.run('devices.set_status', { device: pending.id, status: 'revoked', reason: 'لا أعرفه' }, { expected: 1 }), 200);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('D4 جهاز على نقطتي بيع أو نقطة لجهازين ⇒ رفض؛ والنقل يزيد epoch ولا يعود', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const a = await readyDevice(app, boss);
  const b = await enroll(app, await issue(boss));
  // نقطة 1 مشغولة: الاعتماد كله يُلغى (الجهاز يبقى معلّقاً)
  const before = await snapshot(app.su);
  assert.equal(must(await boss.run('devices.approve', { device: b.id, register: ID.register(1) }, { expected: 1 }), 409).body.error, 'CONFLICT');
  assert.deepEqual(await snapshot(app.su), before);
  assert.equal((await app.su.query('SELECT status FROM app.devices WHERE id = $1', [b.id])).rows[0].status, 'pending');
  must(await boss.run('devices.approve', { device: b.id }, { expected: 1 }), 200);
  // إلى نقطة مشغولة
  assert.equal(must(await boss.run('devices.assign', { device: b.id, register: ID.register(1) }, { expected: 2 }), 409).body.error, 'CONFLICT');
  // نقل a ذهاباً وإياباً
  must(await boss.run('devices.assign', { device: a.id, register: ID.register(1, 2) }, { expected: 2 }), 200);
  must(await boss.run('devices.assign', { device: b.id, register: ID.register(1) }, { expected: 2 }), 200);
  must(await boss.run('devices.unassign', { device: b.id }, { expected: 3 }), 200);
  must(await boss.run('devices.assign', { device: a.id, register: ID.register(1) }, { expected: 3 }), 200);
  assert.equal(must(await boss.run('devices.assign', { device: a.id, register: ID.register(1) }, { expected: 4 }), 409).body.error, 'STATE_CONFLICT');
  assert.deepEqual((await app.su.query('SELECT epoch, register_id, ended_at IS NULL AS open FROM app.device_assignments WHERE device_id = $1 ORDER BY epoch', [a.id])).rows,
    [{ epoch: 1, register_id: ID.register(1), open: false }, { epoch: 2, register_id: ID.register(1, 2), open: false }, { epoch: 3, register_id: ID.register(1), open: true }]);
  assert.equal(must(await boss.run('devices.unassign', { device: b.id }, { expected: 4 }), 409).body.error, 'STATE_CONFLICT');
  // النسخة القديمة
  assert.deepEqual(must(await boss.run('devices.assign', { device: a.id, register: ID.register(1, 2) }, { expected: 1 }), 409).body.details, { currentVersion: 4 });
  // القاعدة نفسها: ربطان مفتوحان لجهاز واحد، أو لنقطة واحدة، أو نقطة من شركة أخرى
  const row = (device, register, epoch) => app.su.query('INSERT INTO app.device_assignments (id, company_id, device_id, register_id, epoch, started_by) VALUES ($1, $2, $3, $4, $5, $6)', [uid(870000 + epoch), C1, device, register, epoch, boss.id]);
  await assert.rejects(row(a.id, ID.register(1, 2), 9), (e) => e.constraint === 'device_assignments_open_device');
  await assert.rejects(row(b.id, ID.register(1), 9), (e) => e.constraint === 'device_assignments_open_register');
  await assert.rejects(row(b.id, ID.register(2), 9), (e) => e.code === '23503');
  await assert.rejects(app.su.query('UPDATE app.device_assignments SET epoch = 7 WHERE device_id = $1', [a.id]), (e) => e.code === '23514');
  // نقطتا بيع متزامنتان لجهاز واحد: واحدة تنجح
  const v = await deviceVersion(app, b.id);
  const race = await Promise.all([ID.register(1, 2), ID.register(1, 2)].map((register) => boss.run('devices.assign', { device: b.id, register }, { expected: v })));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  // نقطة بيع غير فعالة
  await app.su.query("UPDATE app.pos_registers SET status = 'inactive' WHERE id = $1", [ID.register(1)]);
  must(await boss.run('devices.unassign', { device: a.id }, { expected: 4 }), 200);
  assert.equal(must(await boss.run('devices.assign', { device: a.id, register: ID.register(1) }, { expected: 5 }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('D5 النطاق: مدير فرع 1 يعتمد وينقل داخل فرعه فقط، ويرى أجهزة فرعه والمعلّقة', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const role = must(await boss.run('roles.create', { key: 'devs', name: 'أجهزة الفرع', permissions: ['devices.approve', 'devices.transfer'], limits: [] }), 200).body.result.id;
  const lead = await person(app, null, { mfa: true });
  await app.grant(lead.id, 1, role, { branch: ID.branch(1) });
  // الرمز بأي نطاق؛ الاعتماد بنطاق نقطة البيع
  const mine = await enroll(app, await issue(lead));
  assert.equal(must(await lead.run('devices.approve', { device: mine.id }, { expected: 1 }), 403).body.error, 'FORBIDDEN');
  must(await lead.run('devices.approve', { device: mine.id, register: ID.register(1, 2) }, { expected: 1 }), 403);
  must(await lead.run('devices.approve', { device: mine.id, register: ID.register(1) }, { expected: 1 }), 200);
  // جهاز فرع 2 لا يُرى ولا يُمس: 404 كغير الموجود
  const theirs = await readyDevice(app, boss, { register: ID.register(1, 2) });
  const ghost = crypto.randomUUID();
  for (const [type, payload] of [['devices.set_status', { status: 'suspended', reason: 'تجربة' }], ['devices.unassign', {}], ['devices.assign', { register: ID.register(1) }]]) {
    const x = must(await lead.run(type, { device: theirs.id, ...payload }, { expected: 2 }), 404).body;
    const y = must(await lead.run(type, { device: ghost, ...payload }, { expected: 2 }), 404).body;
    assert.deepEqual([x.error, x.message], [y.error, y.message]);
  }
  // لا يخرج جهازاً من فرعه إلى فرع آخر
  must(await lead.run('devices.assign', { device: mine.id, register: ID.register(1, 2) }, { expected: 2 }), 403);
  const pending = await enroll(app, await issue(boss));
  const seen = must(await lead.get(`/companies/${C1}/devices`), 200).body.items.map((d) => d.id).sort();
  assert.deepEqual(seen, [mine.id, pending.id].sort());
  assert.equal(must(await boss.get(`/companies/${C1}/devices`), 200).body.items.length, 3);
  // المعلّق غير المربوط لا يُلغيه إلا صاحب الشركة كلها
  must(await lead.run('devices.set_status', { device: pending.id, status: 'revoked', reason: 'لا أعرفه' }, { expected: 1 }), 404);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('D6 الإيقاف والإلغاء والنقل تُسقط جلسة الجهاز والمشغّل في الطلب التالي', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  must(await cashier.run('pins.set', { pin: '480917' }), 200);
  const dev = await readyDevice(app, boss);
  must(await dev.pin(cashier.membership, '480917'), 200);
  assert.equal(must(await dev.me(), 200).body.operator.membershipId, cashier.membership);
  // النقل ينهي المشغّل (نقطة البيع تغيّرت) ويبقي الجهاز
  must(await boss.run('devices.assign', { device: dev.id, register: ID.register(1, 2) }, { expected: 2 }), 200);
  assert.equal(must(await dev.me(), 200).body.operator, null);
  assert.equal((await app.su.query('SELECT end_reason FROM app.operator_sessions')).rows[0].end_reason, 'reassigned');
  must(await boss.run('devices.assign', { device: dev.id, register: ID.register(1) }, { expected: 3 }), 200);
  must(await dev.pin(cashier.membership, '480917'), 200);
  must(await boss.run('devices.set_status', { device: dev.id, status: 'suspended', reason: 'مراجعة' }, { expected: 4 }), 200);
  must(await dev.me(), 401);
  must(await dev.pin(cashier.membership, '480917'), 401);
  assert.deepEqual((await app.su.query('SELECT end_reason AS r FROM app.operator_sessions ORDER BY created_at')).rows.map((x) => x.r), ['reassigned', 'device']);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.device_sessions WHERE revoked_at IS NULL')).rows[0].n, 0);
  // الحالة وحدها تكفي: جهاز أُوقف من أي باب لا تبقى جلسته حية ولو لم تُبطل
  must(await boss.run('devices.set_status', { device: dev.id, status: 'active', reason: 'عاد' }, { expected: 5 }), 200);
  await dev.signIn();
  await app.su.query("UPDATE app.devices SET status = 'suspended' WHERE id = $1", [dev.id]);
  must(await dev.me(), 401);
  await app.su.query("UPDATE app.devices SET status = 'active' WHERE id = $1", [dev.id]);
  must(await dev.me(), 200);
  // خروج الجهاز نفسه
  must(await dev.pin(cashier.membership, '480917'), 200);
  const out = must(await dev.post('/devices/logout'), 200);
  assert.match(out.headers['set-cookie'].join(), /__Host-qpos=; .*Max-Age=0/);
  must(await dev.me(), 401);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.operator_sessions WHERE ended_at IS NULL')).rows[0].n, 0);
  // بعد الاستعادة لا يبقى جهاز داخلاً
  await dev.signIn();
  await app.su.query('SET ROLE qayd_auth; SELECT app_private.post_restore(); RESET ROLE');
  must(await dev.me(), 401);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('D7 بلا صلاحية: أوامر الأجهزة تُرفض بلا أثر، والجهاز لا يفتح باب مستخدم', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) }, mfa: true });
  const out = await person(app, 'owner', { n: 2, mfa: true });
  const dev = await readyDevice(app, boss);
  const pending = await enroll(app, await issue(boss));
  const before = await snapshot(app.su);
  for (const u of [cashier, out]) {
    for (const [type, payload, expected] of [['devices.issue_code', { label: 'x' }], ['devices.approve', { device: pending.id, register: ID.register(1, 2) }, 1],
      ['devices.assign', { device: dev.id, register: ID.register(1, 2) }, 2], ['devices.unassign', { device: dev.id }, 2],
      ['devices.set_status', { device: dev.id, status: 'revoked', reason: 'تخريب' }, 2], ['pins.clear', { membership: boss.membership, reason: 'تخريب' }]]) {
      assert.equal((await u.run(type, payload, { expected, company: C1 })).status, 403, `${type}`);
    }
  }
  assert.deepEqual(await snapshot(app.su), before);
  assert.equal((await app.su.query('SELECT status FROM app.devices WHERE id = $1', [dev.id])).rows[0].status, 'active');
  // MFA وإعادة المصادقة تسريان على أوامر الأجهزة (عالية الخطر)
  await app.su.query("UPDATE app.sessions SET mfa_at = NULL WHERE user_id = $1; ALTER TABLE app.users DISABLE TRIGGER t30_grace; UPDATE app.users SET mfa_grace_started_at = now() - interval '15 days' WHERE id = $1; ALTER TABLE app.users ENABLE TRIGGER t30_grace".replaceAll('$1', `'${boss.id}'`));
  assert.equal(must(await boss.run('devices.issue_code', { label: 'x' }), 403).body.error, 'MFA_REQUIRED');
  // رمز الجهاز في كوكي المستخدم لا يفتح شيئاً، والعكس
  const pos = dev.jar['__Host-qpos'];
  const fake = app.client();
  fake.jar['__Host-qayd'] = pos;
  must(await fake.get('/auth/me'), 401);
  const swapped = app.client();
  swapped.jar['__Host-qpos'] = boss.jar['__Host-qayd'];
  must(await swapped.get('/devices/me'), 401);
  // رمز مكرر في الكوكي ⇒ مرفوض
  must(await dev.raw('GET', '/api/v2/devices/me', { headers: { cookie: `__Host-qpos=${pos}; __Host-qpos=${pos}` }, cookies: {} }), 401);
  // CSRF على أبواب الجهاز
  must(await dev.raw('POST', '/api/v2/devices/logout', { body: '{}', headers: { origin: 'https://evil.test', 'content-type': 'application/json', 'x-qayd-request': '1' } }), 403);
  must(await dev.me(), 200);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});
