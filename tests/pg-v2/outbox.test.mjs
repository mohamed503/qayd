// outbox والعامل وinbox والمهام والبريد (R2-03 §14: 13–16، 22؛ H4).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { classify } from '../../server/v2/errors.js';
import { receiveEvent, verifySignature } from '../../server/v2/inbox.js';
import { Worker } from '../../server/v2/worker/worker.js';
import { connect, fails, ID, pool as makePool, ROLE, uid } from './harness.mjs';
import { must, PW, PW2, startApp } from './app.mjs';
import { person, shop, v7 } from './ops-kit.mjs';

const workerOf = (app, options = {}) => new Worker({ pool: makePool(app.name, { user: 'qayd_worker', max: 2, idleTimeoutMillis: 200 }), origin: app.config.origin, mailer: app.mailer, log: (x) => app.logs.push(x), ...options });
const due = (app) => app.su.query("UPDATE app.outbox SET available_at = now() WHERE status = 'pending'");
const put = (app, n, { company = ID.company(1), topic = 'test.receipt', key = null } = {}) => app.su.query(
  `INSERT INTO app.outbox (id, company_id, topic, aggregate_key, entity_id) SELECT app_private.new_id(), $1, $2, coalesce($3, 'k:' || i), gen_random_uuid() FROM generate_series(1, $4) i`, [company, topic, key, n]);

test('B1 الأثر الخارجي مع معاملته: تراجعت فلا رسالة، ثبتت فرسالة واحدة بعملية سببها', async () => {
  const app = await shop();
  await app.mode('divide');
  await app.sale().catch(() => {});
  assert.equal(await app.count('outbox'), 0);
  await app.mode('none');
  const op = v7();
  const r = await app.sale({ op });
  const row = (await app.su.query('SELECT * FROM app.outbox')).rows[0];
  assert.deepEqual([row.operation_id, row.entity_id, row.company_id, row.status, row.topic], [op, r.result.id, ID.company(1), 'pending', 'test.receipt']);
  const sent = [];
  const w = workerOf(app, { topics: { 'test.receipt': async (m) => { sent.push(m.entity_id); return 'sent'; } } });
  await Promise.all([w.deliverOnce(), workerOf(app, { topics: { 'test.receipt': async (m) => { sent.push(m.entity_id); return 'sent'; } } }).deliverOnce()]);
  await w.deliverOnce();
  assert.deepEqual(sent, [r.result.id]);
  assert.equal(await app.count('outbox', "status = 'sent' AND attempts = 1 AND closed_at IS NOT NULL"), 1);
  // العامل لا يرى الجداول ولا ينفذ أمراً
  const c = await connect(app.name, 'qayd_worker');
  for (const t of ['outbox', 'jobs', 'inbox', 'operations', 'audit_events', 'user_identities']) await fails(c.query(`SELECT 1 FROM app.${t}`), '42501');
  await fails(c.query("SELECT app.run_command(NULL, NULL, NULL, NULL, 1, '{}', NULL, NULL, NULL)"), '42501');
  for (const bad of [[0, 1, '10 s'], [10, 501, '10 s'], [10, 1, '1 hour']]) await fails(c.query('SELECT * FROM app.worker_claim($1, $2, $3::interval, NULL)', bad), '22023');
});

test('B2 مزود يتوقف: تأخير متزايد ثم رسالة ميتة بتنبيه، وترتيب المفتاح محفوظ، وميت لا يوقف ما بعده', async () => {
  const app = await shop();
  await put(app, 3, { key: 'same' });
  await put(app, 1, { key: 'other' });
  const log = [];
  let up = false;
  const w = workerOf(app, { topics: { 'test.receipt': async (m) => { if (!up && m.aggregate !== 'x') throw Object.assign(new Error('0912345678 down'), { code: 'EDOWN' }); log.push(m.id); return 'sent'; } } });
  assert.equal(await w.deliverOnce(), 2); // أول «same» و«other» فقط
  assert.equal(await w.deliverOnce(), 0); // مؤجلتان
  const wait = async () => (await app.su.query("SELECT extract(epoch FROM available_at - now())::int AS s FROM app.outbox WHERE aggregate_key = 'other'")).rows[0].s;
  const seen = [await wait()];
  for (let i = 0; i < 3; i += 1) { await due(app); await w.deliverOnce(); seen.push(await wait()); }
  assert.ok(seen.every((s, i) => Math.abs(s - 30 * 2 ** i) <= 3), seen.join());
  for (let i = 0; i < 4; i += 1) { await due(app); await w.deliverOnce(); }
  assert.equal(await app.count('outbox', "status = 'dead' AND attempts = 8"), 2);
  const dead = app.logs.filter((l) => l.event === 'outbox_dead');
  assert.deepEqual([dead.length, dead[0].level, dead[0].code], [2, 'error', 'EDOWN']);
  assert.ok(!JSON.stringify(app.logs).includes('0912345678'));
  assert.equal(await app.count('outbox_attempts', "outcome = 'failed' AND code = 'EDOWN'"), 16);
  up = true;
  for (let i = 0; i < 4; i += 1) { await due(app); await w.deliverOnce(); }
  const order = (await app.su.query("SELECT id FROM app.outbox WHERE aggregate_key = 'same' AND status = 'sent' ORDER BY seq")).rows.map((r) => r.id);
  assert.deepEqual(log, order);
  assert.equal(order.length, 2);
});

test('B3 عامل مات: قبل الإرسال أو بعده وقبل التثبيت ⇒ إعادة واحدة للرسالة، وما يمس المال للمراجعة، والمتأخر لا يثبت', async () => {
  const app = await shop();
  await put(app, 1, { key: 'mail' });
  await put(app, 1, { key: 'money', topic: 'test.money' });
  const sent = [];
  const c = await connect(app.name, 'qayd_worker');
  const claim = async () => (await c.query("SELECT * FROM app.worker_claim(10, 10, '30 seconds', NULL)")).rows;
  const first = await claim();
  assert.equal(first.length, 2);
  sent.push(...first.map((m) => m.topic)); // أرسل ثم مات قبل التثبيت
  assert.equal((await claim()).length, 0); // الإيجار قائم
  await due(app);
  const second = await claim();
  assert.deepEqual(second.map((m) => [m.topic, m.attempt]), [['test.receipt', 2]]);
  assert.equal(await app.count('outbox', "status = 'review' AND topic = 'test.money' AND attempts = 1"), 1);
  // العامل الأول يعود متأخراً: لا يثبت شيئاً
  const stale = first.find((m) => m.topic === 'test.receipt');
  assert.equal((await c.query("SELECT app.worker_finish($1, $2, 'sent', NULL) AS s", [stale.id, stale.lease_id])).rows[0].s, null);
  // مات ثانية ⇒ ميتة (إعادة واحدة فقط)
  await due(app);
  assert.equal((await claim()).length, 0);
  assert.equal(await app.count('outbox', "status = 'dead' AND topic = 'test.receipt'"), 1);
  assert.deepEqual((await app.su.query('SELECT outcome, code FROM app.outbox_attempts ORDER BY at')).rows.map((r) => `${r.outcome}:${r.code}`), Array(3).fill('unknown:LEASE_EXPIRED'));
  // نتيجة مجهولة معلنة من المرسل نفسه
  await put(app, 1, { key: 'mail2' });
  await put(app, 1, { key: 'pay2', topic: 'test.money' });
  const boom = async () => { throw Object.assign(new Error('x'), { code: 'TIMEOUT', unknown: true }); };
  const w = workerOf(app, { topics: { 'test.receipt': boom, 'test.money': boom } });
  await w.deliverOnce();
  assert.equal(await app.count('outbox', "status = 'review'"), 2);
  await due(app);
  await w.deliverOnce();
  assert.equal(await app.count('outbox', "status = 'dead'"), 2);
  // إيجار أقصر من مهلة الإرسال خطأ إعداد
  assert.throws(() => workerOf(app, { leaseSeconds: 10, sendTimeoutMs: 10000 }), /WORKER_LEASE/);
  // إرسال معلّق يُقطع
  app.mailer.send = () => new Promise(() => {});
  must(await app.client().post('/auth/register', { email: 'hang@x.test' }), 202);
  while (app.service.background.size) await Promise.all([...app.service.background]);
  await workerOf(app, { leaseSeconds: 5, sendTimeoutMs: 300 }).deliverOnce();
  assert.equal(await app.count('outbox_attempts', "outcome = 'unknown' AND code = 'SEND_TIMEOUT'"), 1);
  assert.equal(await app.count('outbox', "topic = 'mail.verify' AND status = 'pending' AND unknowns = 1 AND lease_id IS NULL"), 1);
});

test('B4 عدالة: شركة بعشرة آلاف رسالة لا تؤخر أخرى، والتأجير والخطة لا يمسحان الجدول', async () => {
  const app = await shop();
  await put(app, 10000);
  await put(app, 3, { company: ID.company(2) });
  await put(app, 2, { company: null, topic: 'test.receipt' });
  await app.su.query('ANALYZE app.outbox');
  const got = [];
  const w = workerOf(app, { batch: 50, perLane: 10, topics: { 'test.receipt': async (m) => { got.push(m.lane); return 'sent'; } } });
  const t = Date.now();
  await w.deliverOnce();
  assert.ok(Date.now() - t < 3000);
  assert.equal(got.filter((l) => l === ID.company(2)).length, 3);
  assert.equal(got.filter((l) => l.startsWith('00000000-0000-0000')).length, 2);
  assert.equal(got.filter((l) => l === ID.company(1)).length, 10);
  // 5 عمال معاً: لا رسالة مرتين
  const more = [];
  const ws = Array.from({ length: 3 }, () => workerOf(app, { topics: { 'test.receipt': async (m) => { more.push(m.id); return 'sent'; } } }));
  await Promise.all(ws.map(async (x) => { for (let i = 0; i < 4; i += 1) await x.deliverOnce(); }));
  assert.equal(new Set(more).size, more.length);
  assert.ok(more.length >= 50, `${more.length}`);
  // الحجم: التأجير يبقى سريعاً مع 10 آلاف معلّقة ومثلها مرسلة
  await app.su.query("INSERT INTO app.outbox (id, company_id, topic, aggregate_key, entity_id, status, closed_at) SELECT gen_random_uuid(), $1, 'test.receipt', 'old:' || i, gen_random_uuid(), 'sent', now() - interval '40 days' FROM generate_series(1, 20000) i", [ID.company(1)]);
  const c = await connect(app.name, 'qayd_worker');
  const times = [];
  for (let i = 0; i < 20; i += 1) { const s = process.hrtime.bigint(); await c.query("SELECT * FROM app.worker_claim(50, 10, '60 seconds', NULL)"); times.push(Number(process.hrtime.bigint() - s) / 1e6); }
  times.sort((a, b) => a - b);
  assert.ok(times[15] < 100, `claim ${times[15]}ms`);
  // الحذف: المرسل القديم فقط
  let n = 0;
  while ((await c.query('SELECT app.worker_purge_outbox() AS more')).rows[0].more) n += 1;
  assert.equal(n, 4);
  assert.equal(await app.count('outbox', "closed_at < now() - interval '30 days'"), 0);
  assert.ok(await app.count('outbox') > 9000);
});

test('B5 inbox: مكرر مرة واحدة، وغير الموقّع والقديم والمعدَّل لا يُحفظ', async () => {
  const app = await shop();
  const secret = crypto.randomBytes(32);
  const ts = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify({ amount: 10 });
  const sign = (t, r, k = secret) => crypto.createHmac('sha256', k).update(`${t}.`).update(r).digest('hex');
  const send = (o = {}) => receiveEvent(app.pool, { provider: 'prov', account: 'acc1', eventId: 'e1', secret, timestamp: ts, raw, signature: sign(ts, raw), ...o });
  const all = await Promise.all(Array.from({ length: 20 }, () => send()));
  assert.equal(all.filter((r) => !r.duplicate).length, 1);
  assert.equal(new Set(all.map((r) => r.operationId)).size, 1);
  assert.equal(await app.count('inbox'), 1);
  assert.equal((await send({ account: 'acc2' })).duplicate, false); // حساب آخر للمزود
  const old = String(Number(ts) - 301);
  for (const o of [{ signature: sign(ts, raw, crypto.randomBytes(32)) }, { signature: undefined }, { signature: 'zz' }, { signature: sign(ts, raw).toUpperCase() }, { raw: `${raw} ` }, { timestamp: old, signature: sign(old, raw) }, { timestamp: 'x' }, { timestamp: String(Number(ts) + 1) }]) {
    assert.equal(classify(await send({ eventId: 'e9', ...o }).catch((e) => e)).code, 'ORIGIN_REFUSED');
  }
  const bad = 'not json';
  assert.equal(classify(await send({ eventId: 'e9', raw: bad, signature: sign(ts, bad) }).catch((e) => e)).code, 'BAD_JSON');
  assert.equal(await app.count('inbox'), 2);
  assert.equal(verifySignature({ secret, timestamp: ts, raw, signature: sign(ts, raw) }), true); // ضابط
  // يُعالَج أمراً بالمعرّف المحفوظ: مرتان ⇒ أثر واحد
  await app.sale({ op: all[0].operationId });
  assert.equal((await app.sale({ op: all[0].operationId })).replayed, true);
});

test('B6 مهمة استيراد تنقطع في كل موضع وتُستأنف من مؤشرها بلا تكرار؛ والدورية تعمل لعامل واحد', async () => {
  const app = await shop();
  const id = crypto.randomUUID();
  await app.su.query("UPDATE app.jobs SET available_at = now() + interval '1 day'");
  await app.su.query("INSERT INTO app.jobs (id, company_id, kind, next_operation_id) VALUES ($1, $2, 'test.import', app_private.new_id())", [id, ID.company(1)]);
  let crash = null;
  const run = async (j) => {
    for (let at = j.cursor.at ?? 0; at < 5; at += 1) {
      if (crash === `before${at}`) { crash = null; throw Object.assign(new Error('x'), { code: 'CRASH' }); }
      await app.sale({ op: j.operationId });
      if (crash === `after${at}`) { crash = null; throw Object.assign(new Error('x'), { code: 'CRASH' }); }
      await j.step({ at: at + 1 });
    }
  };
  const w = workerOf(app, { jobs: { 'test.import': run } });
  const again = () => app.su.query('UPDATE app.jobs SET available_at = now() WHERE id = $1', [id]);
  for (const c of ['before0', 'after0', 'before2', 'after3']) { crash = c; await w.jobOnce(); await again(); }
  assert.ok(await w.jobOnce());
  assert.equal(await app.count('test_domain.docs'), 5);
  assert.equal(await app.count('jobs', `id = '${id}' AND status = 'done'`), 1);
  assert.equal(app.logs.filter((l) => l.event === 'job_failed' && l.code === 'CRASH').length, 4);
  // فقد الإيجار: خطوة العامل القديم مرفوضة
  const id2 = crypto.randomUUID();
  await app.su.query("INSERT INTO app.jobs (id, kind, next_operation_id) VALUES ($1, 'test.lost', app_private.new_id())", [id2]);
  let lost;
  const w2 = workerOf(app, { jobs: { 'test.lost': async (j) => { await app.su.query('UPDATE app.jobs SET lease_id = gen_random_uuid() WHERE id = $1', [id2]); lost = await j.step({}).catch((e) => e.code); throw Object.assign(new Error('x'), { code: lost }); } } });
  await w2.jobOnce();
  assert.equal(lost, 'LEASE_LOST');
  // 8 مرات ثم فشل نهائي
  const id3 = crypto.randomUUID();
  await app.su.query("INSERT INTO app.jobs (id, kind, next_operation_id) VALUES ($1, 'test.none', app_private.new_id())", [id3]);
  for (let i = 0; i < 8; i += 1) { await app.su.query('UPDATE app.jobs SET available_at = now() - interval \'1 hour\' WHERE id = $1', [id3]); await w.jobOnce(); }
  assert.deepEqual((await app.su.query('SELECT status, last_code FROM app.jobs WHERE id = $1', [id3])).rows[0], { status: 'failed', last_code: 'NO_HANDLER' });
  // الدورية: عاملان ⇒ مرة، وموعد تالٍ، وتختم فعلاً
  await app.su.query("DELETE FROM app.jobs WHERE every IS NULL");
  await app.su.query("UPDATE app.jobs SET available_at = now() - interval '1 second', lease_id = NULL");
  await Promise.all([w, w2, workerOf(app)].map(async (x) => { while (await x.jobOnce()); }));
  const jobs = (await app.su.query('SELECT kind, last_code AS c, finished_at IS NOT NULL AS f, available_at > now() AS later, attempts FROM app.jobs ORDER BY 1')).rows;
  assert.deepEqual(jobs, ['audit.seal', 'auth.purge', 'fx.feed_fetch', 'ledger.check', 'ledger.daily_totals', 'ledger.seal', 'operations.purge', 'outbox.purge', 'reservations.expire', 'stock.check', 'stock_requests.expire'].map((kind) => ({ kind, c: null, f: true, later: true, attempts: 0 })));
  assert.ok(await app.count('audit_seals') > 0);
});

test('B7 حلقة العامل: تبدأ وتتوقف نظيفة، وانقطاع القاعدة لا يقتلها', async () => {
  const app = await shop();
  const got = [];
  const w = workerOf(app, { pollMs: 30, topics: { 'test.receipt': async (m) => { got.push(m.id); return 'sent'; } } });
  w.start();
  await put(app, 5);
  const until = async (fn) => { for (let i = 0; i < 200 && !(await fn()); i += 1) await new Promise((r) => { setTimeout(r, 25); }); assert.ok(await fn()); };
  await until(() => got.length === 5);
  await app.su.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'qayd_worker' AND datname = current_database()");
  await put(app, 5, { company: ID.company(2) });
  await until(() => got.length === 10);
  await w.stop();
  await put(app, 1);
  await new Promise((r) => { setTimeout(r, 150); });
  assert.equal(got.length, 10);
});

test('M1 بريد الدخول مع حدثه: كل حدث حساب يصف رسالته في معاملته، وبلا عنوان ولا رمز في الصف', async () => {
  const app = await startApp();
  const c = await app.user('m1@x.test');
  const subjects = async () => (await app.mails('m1@x.test')).map((m) => m.subject);
  assert.deepEqual(await subjects(), ['تأكيد بريدك في قيد']);
  must(await app.client().post('/auth/register', { email: 'm1@x.test' }), 202);
  must(await c.post('/auth/reauth', { password: PW }), 200);
  must(await c.post('/auth/password/change', { password: PW2 }), 200);
  assert.deepEqual((await subjects()).sort(), ['تأكيد بريدك في قيد', 'تغيّرت كلمة المرور', 'لديك حساب في قيد'].sort());
  const rows = (await app.su.query('SELECT o::text AS t, topic FROM app.outbox o')).rows;
  assert.equal(rows.length, 3);
  for (const r of rows) assert.ok(!r.t.includes('m1@x.test') && !/[A-Za-z0-9_-]{43}/.test(r.t));
  // الحدث بلا رسالته لا يثبت
  await app.su.query('ALTER TABLE app.outbox ADD CONSTRAINT stop CHECK (false) NOT VALID');
  must(await c.post('/auth/password/change', { password: PW }), 500);
  await app.su.query('ALTER TABLE app.outbox DROP CONSTRAINT stop');
  must(await app.client().login('m1@x.test', PW2), 200);
  must(await app.client().login('m1@x.test', PW), 401);
});

test('M2 الرمز يولد لحظة الإرسال: ما في القاعدة قبله لا يفتح شيئاً، والإعادة تبطل الرابط السابق ولا تعيد المستعمل', async () => {
  const app = await startApp();
  const reg = async (email) => { must(await app.client().post('/auth/register', { email }), 202); while (app.service.background.size) await Promise.all([...app.service.background]); };
  await reg('m2@x.test');
  assert.equal(app.mailer.sent.length, 0); // لا إرسال في الطلب
  const c = await connect(app.name, 'qayd_worker');
  const take = async () => (await c.query("SELECT * FROM app.worker_claim(10, 10, '30 seconds', NULL)")).rows[0];
  const m = await take();
  const sha = (b) => crypto.createHash('sha256').update(b).digest();
  const [t1, t2] = [crypto.randomBytes(32), crypto.randomBytes(32)];
  const prepare = (x, t) => c.query('SELECT app.worker_mail_prepare($1, $2, $3, $4) AS contact', [x.id, x.lease_id, sha(t), sha(crypto.randomBytes(32))]).then((r) => r.rows[0].contact);
  assert.equal(await prepare(m, t1), 'm2@x.test');
  // أُرسل t1 ومات العامل ⇒ إعادة برمز t2: t1 لا يعمل
  await due(app);
  const m2 = await take();
  assert.equal(await prepare({ ...m2, lease_id: m.lease_id }, t2), null); // إيجار قديم لا يُعدّ رسالة
  assert.equal(await prepare(m2, t2), 'm2@x.test');
  const use = (t) => app.client().post('/auth/verify-email', { token: t.toString('base64url'), displayName: 'x', password: PW });
  must(await use(t1), 400);
  must(await use(t2), 200);
  // استُعمل ثم أُعيدت ⇒ تُلغى ولا يُفتح رمز جديد
  await due(app);
  assert.equal(await prepare(m2, crypto.randomBytes(32)), null);
  // فشل ثم نجاح عبر العامل، وطلب قديم لا يُمد عمره
  app.mailer.fail = true;
  must(await app.client().post('/auth/password/forgot', { email: 'm2@x.test' }), 202);
  await app.mails();
  app.mailer.fail = false;
  await due(app);
  const link = await app.link('m2@x.test', 'reset');
  must(await app.client().post('/auth/password/reset', { token: link, password: PW2 }), 200);
  must(await app.client().post('/auth/password/forgot', { email: 'm2@x.test' }), 202);
  while (app.service.background.size) await Promise.all([...app.service.background]);
  await app.su.query("UPDATE app.outbox SET created_at = now() - interval '61 minutes' WHERE status = 'pending'");
  const n = app.mailer.sent.filter((x) => x.text.includes('/reset#')).length;
  await app.mails();
  assert.equal(app.mailer.sent.filter((x) => x.text.includes('/reset#')).length, n);
  assert.ok((await app.su.query("SELECT count(*)::int AS n FROM app.outbox WHERE status = 'cancelled' AND topic = 'mail.reset'")).rows[0].n >= 1);
});

test('M3 الدعوة: لا رمز في الرد ولا في القاعدة قبل الإرسال، ومسحوبة أو منتهية أو شركة موقوفة لا تُرسل', async () => {
  const app = await shop();
  const boss = await person(app, 'owner', { mfa: true });
  const invite = async (email) => (await boss.run('members.invite', { email, grants: [{ role: ROLE.cashier, branch: ID.branch(1) }] }, { status: 200 }));
  const r = await invite('i1@x.test');
  assert.doesNotMatch(r.text, /[A-Za-z0-9_-]{43}/);
  assert.ok(await app.link('i1@x.test', 'invitation'));
  const i2 = (await invite('i2@x.test')).body.result.id;
  await boss.run('members.revoke_invitation', { invitation: i2 }, { status: 200 });
  await invite('i3@x.test');
  await app.su.query("UPDATE app.invitations SET revoked_at = now() WHERE contact = 'zz'");
  await app.su.query('SET session_replication_role = replica');
  await app.su.query("UPDATE app.invitations SET expires_at = now() WHERE contact = 'i3@x.test'");
  await app.su.query('RESET session_replication_role');
  // إعادة الدعوة: القديمة تُسحب فلا تُرسل، والجديدة تُرسل
  await invite('i4@x.test');
  await invite('i4@x.test');
  await app.mails();
  const to = (e) => app.mailer.sent.filter((m) => m.to === e).length;
  assert.deepEqual([to('i2@x.test'), to('i3@x.test'), to('i4@x.test')], [0, 0, 1]);
  await invite('i5@x.test');
  await app.su.query("UPDATE app.companies SET status = 'suspended' WHERE id = $1", [ID.company(1)]);
  await app.mails();
  assert.equal(to('i5@x.test'), 0);
  assert.equal(await app.count('outbox', "status = 'cancelled' AND topic = 'mail.invitation'"), 4);
  await app.su.query("UPDATE app.companies SET status = 'active' WHERE id = $1", [ID.company(1)]);
  // العنوان الواحد: 5 في الساعة ولو من شركات؛ والشركة: 100 في اليوم
  for (let i = 0; i < 8; i += 1) { await invite('i6@x.test'); await app.mails(); }
  assert.equal(to('i6@x.test'), 5);
  const used = await app.count('invitations');
  for (let i = used; i < 100; i += 1) await invite(`bulk${i}@x.test`);
  const over = must(await boss.run('members.invite', { email: 'over@x.test', grants: [] }), 409);
  assert.equal(over.body.error, 'LIMIT_REACHED');
});

test('M4 زمن الطلب لا يكشف الحساب بعد النقل: لا كتابة outbox قبل الرد', async () => {
  const app = await startApp();
  await app.user('m4@x.test');
  await app.mails();
  // كل كتابة في outbox من طلب البريد تأتي من دالة الخلفية بعد الرد
  await app.su.query(`CREATE FUNCTION public.slow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.7); RETURN NULL; END $$;
    CREATE TRIGGER zz_slow AFTER INSERT ON app.outbox FOR EACH ROW EXECUTE FUNCTION public.slow()`);
  for (const [path, email] of [['forgot', 'm4@x.test'], ['forgot', 'nobody@x.test']]) {
    const t = Date.now();
    must(await app.client().post(`/auth/password/${path}`, { email }), 202);
    assert.ok(Date.now() - t < 500, email);
  }
  const t = Date.now();
  must(await app.client().post('/auth/register', { email: 'm4@x.test' }), 202);
  assert.ok(Date.now() - t < 500);
  while (app.service.background.size) await Promise.all([...app.service.background]);
});
