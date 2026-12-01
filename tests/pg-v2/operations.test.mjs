// الغلاف ومنع التكرار (R2-03 §14: 1–10، 12، 19، 24).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { classify, ERRORS } from '../../server/v2/errors.js';
import { connect, ID, pool as makePool, ROLE, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, SABOTAGE, shop, snapshot, v7 } from './ops-kit.mjs';

const codeOf = (p) => p.then(() => 'OK', (e) => classify(e, { command: true }).code);
const DAY = 86400e3;

test('O1 ‏50 إرسالاً متزامناً بالمعرّف نفسه من خادمين ⇒ أثر واحد ونتيجة واحدة', async () => {
  const app = await shop({ max: 14 });
  const other = await startApp({ db: { name: app.name, su: app.su }, environment: app.environment, max: 14 });
  const op = v7();
  const all = await Promise.all(Array.from({ length: 50 }, (_, i) => app.sale({ op, pool: i % 2 ? app.pool : other.pool })));
  assert.equal(all.filter((r) => !r.replayed).length, 1);
  assert.equal(new Set(all.map((r) => JSON.stringify(r.result))).size, 1);
  assert.deepEqual([await app.count('test_domain.docs'), await app.count('operations'), await app.count('audit_events'), await app.count('outbox'), await app.qty()], [1, 1, 1, 1, 999]);
  const row = (await app.su.query('SELECT o.*, d.id AS doc FROM app.operations o, test_domain.docs d')).rows[0];
  assert.deepEqual([row.result_type, row.result_id, row.result_version, row.actor_id, row.session_id, row.type], ['doc', row.doc, 1, ID.user(1), uid(950001), 'test.sale']);
  // ضابط: معرّفات مختلفة ⇒ آثار مختلفة، والشركة الأخرى بالمعرّف نفسه عملية مستقلة
  await Promise.all(Array.from({ length: 20 }, () => app.sale()));
  assert.equal(await app.count('test_domain.docs'), 21);
  assert.equal((await app.sale({ op, n: 2 })).replayed, false);
  assert.equal(await app.qty(2), 999);
  // جملة واحدة لكل أمر: رحلة واحدة
  let n = 0;
  const counting = { connect: async () => { const c = await app.pool.connect(); return new Proxy(c, { get: (t, k) => (k === 'query' ? (...a) => { n += 1; return t.query(...a); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }); } };
  await app.sale({ pool: counting });
  assert.equal(n, 1);
});

test('O2 عطل بعد كل خطوة في الدورة (خطأ، وقتل اتصال) ⇒ كامل أو لا شيء، والإعادة بالمعرّف نفسه تنجح مرة', async () => {
  const app = await shop();
  await app.su.query(SABOTAGE);
  const steps = [['app.operations', 'AFTER INSERT'], ['test_domain.stock', 'AFTER UPDATE'], ['app.document_counters', 'AFTER INSERT OR UPDATE'], ['test_domain.docs', 'AFTER INSERT'],
    ['app.audit_events', 'AFTER INSERT'], ['app.outbox', 'AFTER INSERT'], ['app.operations', 'AFTER UPDATE'], ['test_domain.docs', 'COMMIT']];
  let docs = 0;
  for (const fn of ['boom', 'die']) {
    for (const [t, when] of steps) {
      const op = v7();
      const before = await snapshot(app.su);
      await app.su.query(when === 'COMMIT' ? `CREATE CONSTRAINT TRIGGER zz_sab AFTER INSERT ON ${t} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.${fn}()`
        : `CREATE TRIGGER zz_sab ${when} ON ${t} FOR EACH ROW EXECUTE FUNCTION public.${fn}()`);
      assert.equal(await codeOf(app.sale({ op })), fn === 'boom' ? 'INTERNAL' : 'OUTCOME_UNKNOWN', `${fn} ${t} ${when}`);
      await app.su.query(`DROP TRIGGER zz_sab ON ${t}`);
      assert.deepEqual(await snapshot(app.su), before, `${fn} ${t} ${when}`);
      const r = await app.sale({ op });
      assert.equal(r.replayed, false);
      assert.equal((await app.sale({ op })).replayed, true);
      docs += 1;
      assert.equal(await app.count('test_domain.docs'), docs);
      assert.equal(await app.qty(), 1000 - docs);
    }
  }
  // أرقام بلا فجوة رغم كل ذلك
  assert.deepEqual((await app.su.query('SELECT no::int AS n FROM test_domain.docs ORDER BY no')).rows.map((r) => r.n), Array.from({ length: docs }, (_, i) => i + 1));
  // أمر حقيقي بفروق تدقيق: عطل عند كتابة الفرق
  const role = (await app.cmd('roles.create', { key: 'sabo', name: 'دور', permissions: ['orders.view'], limits: [] })).result;
  const before = await snapshot(app.su);
  await app.su.query('CREATE TRIGGER zz_sab AFTER INSERT ON app.audit_changes FOR EACH ROW EXECUTE FUNCTION public.boom()');
  const change = { role: role.id, name: 'اسم آخر', status: 'active', permissions: ['orders.view'], limits: [] };
  assert.equal(await codeOf(app.cmd('roles.update', change, { expected: 1 })), 'INTERNAL');
  assert.deepEqual(await snapshot(app.su), before);
  await app.su.query('DROP TRIGGER zz_sab ON app.audit_changes');
  assert.equal((await app.cmd('roles.update', change, { expected: 1 })).result.version, 2);
});

test('O3 قطع بعد COMMIT وقبل الرد ⇒ 503 OUTCOME_UNKNOWN، وإعادة المعرّف تكشف الحقيقة', async () => {
  const app = await shop();
  const lost = { connect: async () => { const c = await app.pool.connect(); return { on() {}, removeListener() {}, release: () => c.release(true), query: async (...a) => { await c.query(...a); throw new Error('Connection terminated unexpectedly'); } }; } };
  const op = v7();
  assert.equal(await codeOf(app.sale({ op, pool: lost })), 'OUTCOME_UNKNOWN');
  assert.equal(await app.count('test_domain.docs'), 1);
  assert.equal((await app.sale({ op })).replayed, true);
  assert.equal(await app.count('test_domain.docs'), 1);
  // لا اتصال أصلاً ⇒ لم يُرسل شيء
  const down = { connect: async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); } };
  assert.equal(await codeOf(app.sale({ pool: down })), 'BUSY');
  // إيقاف القاعدة (57P01) نتيجة مجهولة لا خطأ عمل
  assert.equal(classify(new Error('x'), { command: true }).code, 'INTERNAL');
  assert.deepEqual([ERRORS.OUTCOME_UNKNOWN.status, ERRORS.OUTCOME_UNKNOWN.retry, ERRORS.BUSY.status], [503, 'auto', 503]);
  // عبر HTTP: العميل يقطع قبل الرد ثم يعيد ⇒ أثر واحد
  const c = await person(app, 'owner', { mfa: true });
  const key = { op: v7() };
  const body = { key: 'httpcut', name: 'دور', permissions: ['orders.view'], limits: [] };
  const cut = c.raw('POST', `/api/v2/companies/${ID.company(1)}/commands/roles.create`, { body: JSON.stringify({ operationId: key.op, version: 1, payload: body }), headers: { origin: 'https://qayd.test', 'content-type': 'application/json', 'x-qayd-request': '1' } });
  app.su.query('SELECT 1');
  await cut.catch(() => {});
  const again = await c.run('roles.create', body, { op: key.op, status: 200 });
  assert.equal(again.body.replayed, true);
  assert.equal(await app.count('roles', "key = 'httpcut'"), 1);
});

test('O4 محتوى مختلف 422، وفاعل آخر 403، وشركة أخرى بلا كشف، وإعادة بلا صلاحية 403', async () => {
  const app = await shop();
  const a = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  const b = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  const out = await person(app, null, { n: 2 });
  const op = v7();
  await app.sale({ op, as: a.session, payload: { branch: ID.branch(1), qty: 1 } });
  // ترتيب المفاتيح لا يغيّر المحتوى
  assert.equal((await app.sale({ op, as: a.session, payload: { qty: 1, branch: ID.branch(1) } })).replayed, true);
  for (const payload of [{ branch: ID.branch(1), qty: 2 }, { branch: ID.branch(1, 2), qty: 1 }, { branch: ID.branch(1), qty: 1, reason: 'سبب' }]) {
    const before = await snapshot(app.su);
    assert.equal(await codeOf(app.sale({ op, as: a.session, payload })), 'OPERATION_ID_REUSED');
    assert.deepEqual(await snapshot(app.su), before);
  }
  // فاعل آخر: المحتوى نفسه أو غيره رد واحد
  for (const qty of [1, 2]) assert.equal(await codeOf(app.sale({ op, as: b.session, qty })), 'FORBIDDEN');
  // من شركة أخرى: كالشركة المجهولة
  assert.equal(await codeOf(app.sale({ op, as: out.session })), 'COMPANY_FORBIDDEN');
  assert.equal(await codeOf(app.sale({ op, as: crypto.randomBytes(32) })), 'COMPANY_FORBIDDEN');
  // سُحبت صلاحيته بعد الأولى: لا يرى نتيجتها
  await app.revoke(a.id, 1);
  assert.equal(await codeOf(app.sale({ op, as: a.session, payload: { branch: ID.branch(1), qty: 1 } })), 'FORBIDDEN');
  assert.equal(await app.count('test_domain.docs'), 1);
  assert.equal(await app.count('operations'), 1);
});

test('O5 رفض عمل لا يُحفظ: المعرّف نفسه ينجح مرة بعد توفر الرصيد', async () => {
  const app = await shop({ stock: 0 });
  const op = v7();
  for (let i = 0; i < 3; i += 1) assert.equal(await codeOf(app.sale({ op })), 'STATE_CONFLICT');
  assert.equal(await app.count('operations'), 0);
  await app.su.query('UPDATE test_domain.stock SET qty = 5');
  const all = await Promise.all(Array.from({ length: 10 }, () => app.sale({ op })));
  assert.equal(all.filter((r) => !r.replayed).length, 1);
  assert.equal(await app.qty(), 4);
});

test('O6 عمر المعرّف: قديم أو مستقبلي أو ليس v7 ⇒ لا ينفذ، وبعد التصحيح ينجح مرة، والحذف لا يعيد تنفيذ شيء', async () => {
  const app = await shop();
  const now = Date.now();
  for (const at of [now + 11 * 60e3, now + 400 * DAY, now - 400 * DAY, 0]) {
    const e = await app.sale({ op: v7(at) }).catch((x) => x);
    const c = classify(e, { command: true });
    assert.equal(c.code, 'OPERATION_TIME_INVALID', String(at));
    assert.ok(Math.abs(c.details.serverTime - Date.now()) < 60e3);
  }
  for (const op of [crypto.randomUUID(), uid(1).replace('-7000-', '-1000-'), '00000000-0000-0000-0000-000000000000']) assert.equal(await codeOf(app.sale({ op })), 'VALIDATION');
  assert.equal(await app.count('operations'), 0);
  for (const at of [now + 9 * 60e3, now - 390 * DAY, now]) await app.sale({ op: v7(at) }); // ضابط: داخل النافذة
  assert.equal(await app.count('test_domain.docs'), 3);
  // الاحتفاظ: يُحذف ما صار مرفوضاً بيوم، ويبقى ما يُقبل؛ والمحذوف لا ينفذ ثانية
  const old = v7(now - 398 * DAY);
  const edge = v7(Math.floor(Number((await app.su.query("SELECT extract(epoch FROM now() - interval '13 months' - interval '12 hours') * 1000 AS t")).rows[0].t)));
  for (const op of [old, edge]) await app.su.query("INSERT INTO app.operations SELECT company_id, $1, type, payload_version, request_hash, actor_id, session_id FROM app.operations LIMIT 1", [op]);
  for (let i = 0; i < 30; i += 1) await app.su.query("INSERT INTO app.operations SELECT company_id, $1, type, payload_version, request_hash, actor_id, session_id FROM app.operations LIMIT 1", [v7(now - 500 * DAY + i)]);
  await app.su.query('SET ROLE qayd_ops');
  assert.equal((await app.su.query('SELECT app_private.purge_operations(10) AS n')).rows[0].n, 10);
  assert.equal((await app.su.query('SELECT app_private.purge_operations(1000) AS n')).rows[0].n, 21);
  await app.su.query('RESET ROLE');
  assert.equal(await app.count('operations', `operation_id = '${edge}'`), 1);
  assert.equal(await codeOf(app.sale({ op: old })), 'OPERATION_TIME_INVALID');
  // الوقت المُدّعى يُحفظ ولا يحكم
  await app.sale({ occurredAt: '2020-01-01T00:00:00.000Z' });
  assert.equal(await app.count('operations', "occurred_at = '2020-01-01Z' AND committed_at > now() - interval '1 minute'"), 1);
});

test('O7 تعديلان بالنسخة نفسها ⇒ واحد، والآخر 409 بالنسخة الحالية', async () => {
  const app = await shop();
  const role = (await app.cmd('roles.create', { key: 'ver', name: 'دور', permissions: ['orders.view'], limits: [] })).result.id;
  const update = (name, expected) => app.cmd('roles.update', { role, name, status: 'active', permissions: ['orders.view'], limits: [] }, { expected });
  const r = await Promise.all(['أ', 'ب', 'ج', 'د'].map((n) => update(n, 1).then(() => 'OK', (e) => classify(e, { command: true }))));
  assert.equal(r.filter((x) => x === 'OK').length, 1);
  assert.deepEqual(r.filter((x) => x !== 'OK'), Array(3).fill({ code: 'VERSION_CONFLICT', details: { currentVersion: 2 } }));
  assert.equal((await update('هـ', 2)).result.version, 3);
  assert.equal(await app.count('audit_events', "action = 'role_updated'"), 2);
  assert.equal(await codeOf(app.cmd('roles.update', { role, name: 'x', status: 'active', permissions: [], limits: [] })), 'VALIDATION'); // بلا نسخة
  assert.equal(await codeOf(app.cmd('roles.create', { key: 'x1', name: 'x', permissions: [], limits: [] }, { expected: 1 })), 'VALIDATION'); // نسخة بلا لزوم
});

test('O8 ‏100 بيع متزامن وفشل متخلل ⇒ أرقام بلا فجوة ولا تكرار، لكل فرع عدّاده', async () => {
  const app = await shop({ max: 20 });
  await app.mode('failsome');
  const results = await Promise.all(Array.from({ length: 100 }, (_, i) => codeOf(app.sale({ branch: ID.branch(1, 1 + (i % 2)) }))));
  const ok = results.filter((x) => x === 'OK').length;
  assert.ok(ok > 20 && ok < 100, `${ok}`);
  assert.ok(results.every((x) => ['OK', 'STATE_CONFLICT'].includes(x)), results.join());
  for (const b of [1, 2]) {
    const last = (await app.su.query('SELECT last_no::int AS n FROM app.document_counters WHERE branch_id = $1', [ID.branch(1, b)])).rows[0].n;
    const nos = (await app.su.query('SELECT d.no::int AS n FROM test_domain.docs d JOIN app.operations o ON o.operation_id = d.operation_id ORDER BY 1')).rows.map((r) => r.n);
    assert.ok(nos.filter((x) => x === last).length >= 1);
  }
  // كل (فرع، رقم) مرة، والمجموع = مجموع العدّادين
  const total = (await app.su.query('SELECT sum(last_no)::int AS n FROM app.document_counters')).rows[0].n;
  assert.equal(total, ok);
  assert.equal(await app.count('test_domain.docs'), ok);
  assert.equal(await app.qty(), 1000 - ok);
  // العدّاد لا يقفز ولا يرجع ولا يُحذف
  for (const sql of ['UPDATE app.document_counters SET last_no = last_no + 2', 'UPDATE app.document_counters SET last_no = last_no - 1', 'DELETE FROM app.document_counters',
    `INSERT INTO app.document_counters VALUES ('${ID.company(1)}', '${ID.branch(1)}', 'other', 2026, 7)`]) await assert.rejects(app.su.query(sql));
});

test('O9 خطأ برمجي أو قيد غير متوقع أو أمر بلا تدقيق ⇒ 500 بلا تفاصيل ولا أثر', async () => {
  const app = await shop();
  for (const m of ['divide', 'check', 'noaudit']) {
    await app.mode(m);
    const before = await snapshot(app.su);
    assert.deepEqual(classify(await app.sale().catch((e) => e), { command: true }), { code: 'INTERNAL' }, m);
    assert.deepEqual(await snapshot(app.su), before, m);
  }
  // عبر HTTP
  const c = await person(app, 'owner', { mfa: true });
  await app.su.query('ALTER FUNCTION app_private.do_roles_create(uuid, jsonb, integer) RENAME TO do_gone');
  const r = await c.run('roles.create', { key: 'zz', name: 'x', permissions: [], limits: [] }, { status: 500 });
  assert.deepEqual(Object.keys(r.body).sort(), ['error', 'message', 'requestId']);
  assert.doesNotMatch(r.text, /do_|function|app_private|exist|SQL/i);
  assert.ok(app.logs.some((l) => l.event === 'internal' && l.request_id === r.body.requestId));
});

test('O10 السجل المنظم: سطر لكل أمر بحقوله، وبلا حمولة ولا بريد ولا هاتف ولا رمز (فحص آلي والكاشف يعمل)', async () => {
  const app = await shop();
  await app.su.query(`ALTER ROLE qayd_app IN DATABASE ${app.name} SET log_min_duration_statement = 0; ALTER ROLE qayd_worker IN DATABASE ${app.name} SET log_min_duration_statement = 0`);
  const b = await startApp({ db: { name: app.name, su: app.su }, environment: app.environment });
  const c = await person(b, 'owner', { mfa: true });
  const secret = { email: 'leaky.person@private.test', phone: '0912345678', reason: 'سبب سري جدا 0917654321' };
  const r1 = await c.run('members.invite', { email: secret.email, grants: [] }, { status: 200 });
  await c.run('roles.create', { key: 'bad key', name: secret.phone, permissions: [], limits: [] });
  await c.run('roles.grant', { membership: uid(1051), role: ROLE.cashier, branch: ID.branch(1), reason: secret.reason });
  const link = await b.link(secret.email, 'invitation');
  assert.ok(link);
  b.mailer.fail = true;
  await c.run('members.invite', { email: 'second.person@private.test', grants: [] }, { status: 200 });
  await b.mails();
  const line = b.logs.find((l) => l.event === 'command' && l.operation_id === r1.body.operationId);
  assert.deepEqual(Object.keys(line).sort(), ['attempts', 'code', 'company_id', 'db_ms', 'event', 'level', 'lock_wait_ms', 'operation_id', 'replayed', 'request_id', 'total_ms', 'type']);
  assert.deepEqual([line.code, line.type, line.company_id, line.attempts, line.replayed], ['OK', 'members.invite', ID.company(1), 1, false]);
  assert.ok(line.db_ms > 0 && line.total_ms >= line.db_ms && line.lock_wait_ms >= 0);
  assert.equal(b.logs.filter((l) => l.event === 'command' && l.request_id === line.request_id).length, 1);
  assert.ok(b.logs.some((l) => l.event === 'request' && l.request_id === line.request_id && l.status === 200));
  assert.ok(b.logs.some((l) => l.event === 'outbox_retry'));
  await new Promise((res) => { setTimeout(res, 300); });
  const server = JSON.stringify(b.logs);
  const pg = fs.readFileSync(process.env.PGV2_LOG, 'utf8');
  assert.match(pg, /app\.run_command/);
  assert.match(pg, /app\.worker_mail_prepare/);
  const token = Buffer.from(link, 'base64url');
  for (const n of [secret.email, 'private.test', secret.phone, secret.reason, link, token.toString('hex'), crypto.createHash('sha256').update(token).digest('hex'), c.session.toString('hex'), c.session.toString('base64url')]) {
    assert.ok(!server.includes(n), `server log leaks ${n.slice(0, 6)}`);
    assert.ok(!pg.includes(n), `pg log leaks ${n.slice(0, 6)}`);
  }
  // لا بريد ولا رمز في outbox ولا التدقيق ولا العمليات
  const dump = (await app.su.query(`SELECT string_agg(x, ' ') AS t FROM (SELECT o::text AS x FROM app.outbox o UNION ALL SELECT a::text FROM app.outbox_attempts a UNION ALL SELECT e::text FROM app.audit_events e
    UNION ALL SELECT c::text FROM app.audit_changes c UNION ALL SELECT p::text FROM app.operations p) q`)).rows[0].t;
  for (const n of ['private.test', token.toString('hex'), crypto.createHash('sha256').update(token).digest('hex')]) assert.ok(!dump.includes(n));
  assert.ok(dump.includes(r1.body.operationId)); // ضابط
  // كل رمز يرسله الخادم من الجدول، وبنص عربي
  for (const [k, v] of Object.entries(ERRORS)) assert.ok(/^[A-Z_]+$/.test(k) && v.status >= 400 && /[؀-ۿ]/.test(v.ar) && ['no', 'user', 'auto'].includes(v.retry), k);
});

test('O11 ‏40001/40P01 يُعاد 3 مرات ثم 409، والمهلة على قفل ⇒ 409 يُعاد، ومهلات الدور موجودة', async () => {
  const app = await shop();
  await app.mode('retry');
  await app.sale();
  assert.deepEqual([app.calls.at(-1).attempts, app.calls.at(-1).code], [3, 'OK']);
  await app.mode('always');
  const from = Number((await app.su.query('SELECT last_value FROM test_domain.tries')).rows[0].last_value);
  assert.equal(await codeOf(app.sale()), 'LOCK_TIMEOUT');
  assert.equal(Number((await app.su.query('SELECT last_value FROM test_domain.tries')).rows[0].last_value) - from, 4);
  assert.equal(app.calls.at(-1).attempts, 4);
  await app.mode('none');
  // قفل ممسوك خارجياً: انتظار ثانيتين ثم رد واضح وRetry-After
  const c = await person(app, 'owner', { mfa: true });
  const holder = await connect(app.name);
  await holder.query('BEGIN');
  await holder.query('SELECT 1 FROM app.companies WHERE id = $1 FOR UPDATE', [ID.company(1)]);
  const t = Date.now();
  const r = await c.run('roles.create', { key: 'wait', name: 'x', permissions: [], limits: [] }, { status: 409 });
  assert.equal(r.body.error, 'LOCK_TIMEOUT');
  assert.equal(r.headers['retry-after'], '2');
  assert.ok(Date.now() - t > 1500 && Date.now() - t < 5000);
  await holder.query('ROLLBACK');
  const waited = new Promise((res) => { setTimeout(res, 0); });
  await waited;
  // انتظار قصير يُقاس
  await holder.query('BEGIN');
  await holder.query('SELECT 1 FROM app.companies WHERE id = $1 FOR UPDATE', [ID.company(1)]);
  const slow = c.run('roles.create', { key: 'wait', name: 'x', permissions: [], limits: [] }, { status: 200 });
  await new Promise((res) => { setTimeout(res, 400); });
  await holder.query('ROLLBACK');
  await slow;
  assert.ok(app.logs.findLast((l) => l.event === 'command').lock_wait_ms > 200);
  const cfg = (await app.su.query("SELECT r.rolname AS r, s.setconfig AS c FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE s.setdatabase = 0 AND r.rolname IN ('qayd_app', 'qayd_worker')")).rows;
  for (const x of cfg) for (const k of ['lock_timeout=2s', 'statement_timeout=', 'log_parameter_max_length=0']) assert.ok(x.c.some((y) => y.startsWith(k)), `${x.r} ${k}`);
  assert.equal(cfg.length, 2);
});

test('O12 حالة الشركة: قراءة فقط 402 لأصحابها، ومعلّقة ومؤرشفة رفض، وجلسة مُبطلة', async () => {
  const app = await shop();
  const c = await person(app, 'owner', { mfa: true });
  const out = await person(app, null, { n: 2 });
  const make = (u = c) => u.run('roles.create', { key: 'st', name: 'x', permissions: [], limits: [] }, { company: ID.company(1) });
  const set = (s) => app.su.query('UPDATE app.companies SET status = $2 WHERE id = $1', [ID.company(1), s]);
  await set('read_only');
  const r = must(await make(), 402);
  assert.equal(r.body.error, 'SUBSCRIPTION_READ_ONLY');
  must(await make(out), 403);
  await set('suspended');
  must(await make(), 403);
  await set('archived');
  assert.equal(must(await make(), 403).body.error, 'COMPANY_FORBIDDEN');
  assert.equal(await app.count('operations'), 0);
  await set('active');
  must(await make(), 200);
  await app.su.query("UPDATE app.sessions SET revoked_at = now(), revoke_reason = 't' WHERE user_id = $1", [c.id]);
  must(await make(), 401);
});
