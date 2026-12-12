import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { connect, count, database, fails, inContext, pool, secondOwner, token, uid, ID, TABLES } from './harness.mjs';
import { withCompanyContext } from '../../server/v2/db/context.js';
import { adminCommand } from '../../database/v2/migrate.mjs';
import { PORT } from './harness.mjs';

const begin = (c, t, co) => c.query('SELECT * FROM app.begin_context($1, $2)', [t, co]);

test('T9 تزوير السياق ⇒ صفر صفوف بلا خطأ', async () => {
  const { name, su } = await database({ direct: true });
  const app = await connect(name, 'qayd_app');
  const other = await connect(name, 'qayd_app');
  await app.query('BEGIN');
  await begin(app, token('u1'), ID.company(1));
  const real = (await app.query("SELECT current_setting('app.ctx') AS c")).rows[0].c;
  assert.equal(await count(app, 'branches'), 2);
  const p = real.split('|');
  assert.equal(p.length, 6);
  // الصيغة كما اعتُمدت: الحقول + رقم العملية + وقت بدء المعاملة بالميكروثانية
  const bind = (await app.query('SELECT pg_backend_pid() AS pid, ((extract(epoch FROM transaction_timestamp()) * 1000000)::bigint)::text AS us')).rows[0];
  const key = (await su.query('SELECT secret FROM app_secret.context_keys WHERE active')).rows[0].secret;
  const mac = crypto.createHmac('sha256', key).update([...p.slice(0, 5), bind.pid, bind.us].join('|')).digest('hex');
  assert.equal(p[5], mac);
  const swap = (i, v) => p.map((x, j) => (j === i ? v : x)).join('|');
  const forged = ['', 'x', '|||||', 'a'.repeat(5000), swap(2, ID.company(2)), swap(3, ID.user(2)), swap(4, uid(1)), swap(1, '999'),
    swap(1, '99999999999999999'), swap(1, '-1'), swap(1, 'x'), swap(0, 'v2'), swap(5, ''), swap(5, '0'.repeat(64)), swap(2, 'not-a-uuid'), `${real}|x`, `${real} `, p.slice(0, 5).join('|')];
  const check = async (c, v, label) => {
    await c.query("SELECT set_config('app.ctx', $1, true)", [v]);
    for (const t of TABLES) assert.equal(await count(c, t), 0, `${label}: ${t}`);
    assert.deepEqual((await c.query('SELECT app.company_id() AS c, app.user_id() AS u, app.session_id() AS s')).rows[0], { c: null, u: null, s: null });
  };
  for (const v of forged) await check(app, v, v.slice(0, 60));
  // ضابط: الأصل في معاملته ما زال صالحاً
  await app.query("SELECT set_config('app.ctx', $1, true)", [real]);
  assert.equal(await count(app, 'branches'), 2);
  // من اتصال آخر متزامن
  await other.query('BEGIN');
  await check(other, real, 'other connection');
  await other.query('ROLLBACK');
  await app.query('COMMIT');
  // إعادة في معاملة لاحقة على الاتصال نفسه، محلياً وعلى مستوى الجلسة
  await app.query('BEGIN');
  await check(app, real, 'replay');
  await app.query('COMMIT');
  await app.query("SELECT set_config('app.ctx', $1, false)", [real]);
  assert.equal(await count(app, 'branches'), 0);
});

test('T10 qayd_app لا يصل للمفتاح ولا للتوقيع ولا للعقد', async () => {
  const { name, su } = await database({ direct: true });
  const app = await connect(name, 'qayd_app');
  for (const sql of ['SELECT * FROM app_secret.context_keys', `SELECT app_private.sign_context('${ID.company(1)}', '${ID.user(1)}', '${uid(1)}')`,
    "SELECT app_private.context_mac('x', 1)", 'SELECT app_private.read_context()', "SELECT app_private.resolve_session('\\x00')",
    `SELECT app_private.membership_active('${ID.company(1)}', '${ID.user(1)}')`, 'SELECT app_private.rotate_context_key()', 'SELECT app_private.ensure_context_key()']) {
    await fails(app.query(sql), '42501');
  }
  // مالك الجداول ودور النسخ لا يقرآن المفتاح
  for (const r of ['qayd_owner', 'qayd_backup']) {
    await su.query(`SET ROLE ${r}`);
    await fails(su.query('SELECT * FROM app_secret.context_keys'), '42501');
    await su.query('RESET ROLE');
  }
});

test('T11 كل فشل هو الخطأ نفسه حرفياً', async () => {
  const { name, su } = await database({ direct: true });
  const app = await connect(name, 'qayd_app');
  await su.query("UPDATE app.companies SET status = 'archived' WHERE id = $1", [ID.company(2)]);
  const shape = (e) => JSON.stringify([e.code, e.message, e.detail, e.hint, e.where, e.severity]);
  const cases = { wrong: [Buffer.alloc(32, 7), ID.company(1)], revoked: [token('revoked'), ID.company(1)], short: [Buffer.alloc(5), ID.company(1)],
    long: [Buffer.alloc(64), ID.company(1)], nullToken: [null, ID.company(1)], missingCompany: [token('u1'), uid(5)], nullCompany: [token('u1'), null],
    notMember: [token('u2'), ID.company(2)], archived: [token('u1'), ID.company(2)] };
  const shapes = new Map();
  for (const [k, args] of Object.entries(cases)) shapes.set(k, shape(await fails(begin(app, ...args), '28000')));
  assert.equal(new Set(shapes.values()).size, 1, JSON.stringify([...shapes]));
  // غير عضو في شركة فعّالة (فلا تخفيه حالة الشركة)
  await su.query("UPDATE app.companies SET status = 'active' WHERE id = $1", [ID.company(2)]);
  assert.equal(shape(await fails(begin(app, token('u2'), ID.company(2)), '28000')), shapes.get('wrong'));
  // الموقوفة سياق بلا قراءة (K16): الرد خطأ السياق نفسه للعضوية، ورفض لغيرها
  await app.query('BEGIN');
  assert.equal((await begin(app, token('u1'), ID.company(3))).rows[0].company_status, 'suspended');
  await app.query('SAVEPOINT s');
  for (const [sql, code] of [['SELECT * FROM app.read_company()', '28000'], ['SELECT app.read_my_permissions()', '28000'], ['SELECT * FROM app.list_branches(NULL)', '42501'], ['SELECT * FROM app.list_roles(NULL)', '42501']]) {
    await fails(app.query(sql), code);
    await app.query('ROLLBACK TO s');
  }
  await app.query('ROLLBACK');
  // ضابط: active وread_only يُقبلان ويعيدان القيم الصحيحة
  await su.query("UPDATE app.companies SET status = 'read_only' WHERE id = $1", [ID.company(2)]);
  assert.deepEqual((await begin(app, token('u1'), ID.company(2))).rows[0], { user_id: ID.user(1), session_id: uid(950001), company_status: 'read_only' });
  assert.equal((await begin(app, token('u2'), ID.company(1))).rows[0].company_status, 'active');
});

test('T12 إيقاف عضوية يسري في المعاملة التالية ولا يمس الأخرى', async () => {
  const { name, su } = await database({ direct: true });
  await secondOwner(su);
  const app = await connect(name, 'qayd_app');
  assert.equal(await inContext(app, token('u1'), ID.company(1), () => count(app, 'branches')), 2);
  await su.query("UPDATE app.company_memberships SET status = 'suspended' WHERE company_id = $1 AND user_id = $2", [ID.company(1), ID.user(1)]);
  await fails(inContext(app, token('u1'), ID.company(1), () => {}), '28000');
  assert.equal(await inContext(app, token('u1'), ID.company(2), () => count(app, 'branches')), 2);
  assert.equal(await inContext(app, token('u2'), ID.company(1), () => count(app, 'branches')), 2);
  await su.query("UPDATE app.sessions SET revoked_at = now(), revoke_reason = 'test' WHERE user_id = $1 AND revoked_at IS NULL", [ID.user(1)]);
  await fails(inContext(app, token('u1'), ID.company(2), () => {}), '28000');
});

test('T14 لا تبديل شركة أو مستخدم داخل المعاملة، والرجوع يزيل السياق', async () => {
  const { name } = await database({ direct: true });
  const app = await connect(name, 'qayd_app');
  for (const [t, c] of [['u1', 2], ['u2', 1]]) {
    await app.query('BEGIN');
    await begin(app, token('u1'), ID.company(1));
    await begin(app, token('u1'), ID.company(1)); // الإعادة نفسها مقبولة
    await fails(begin(app, token(t), ID.company(c)), '28000');
    await app.query('ROLLBACK');
  }
  await app.query('BEGIN');
  await app.query('SAVEPOINT s');
  await begin(app, token('u1'), ID.company(1));
  assert.equal(await count(app, 'branches'), 2);
  await app.query('ROLLBACK TO s');
  assert.equal(await count(app, 'branches'), 0);
  await app.query('COMMIT');
});

test('T15 READ ONLY والتوازي المجبر يعطيان العدد الصحيح', async () => {
  const { name, su } = await database({ direct: true });
  await su.query(`INSERT INTO app.branches (id, company_id, code, name, doc_prefix)
    SELECT gen_random_uuid(), CASE WHEN i % 2 = 0 THEN $1 ELSE $2 END::uuid, 'P' || i, 'x', 'P' || upper(to_hex(i)) FROM generate_series(1, 20000) i`, [ID.company(1), ID.company(2)]);
  await su.query('ANALYZE app.branches');
  const app = await connect(name, 'qayd_app');
  await app.query('BEGIN READ ONLY');
  await begin(app, token('u1'), ID.company(1));
  assert.equal(await count(app, 'branches'), 10002);
  await app.query('SET LOCAL debug_parallel_query = on');
  assert.equal(await count(app, 'branches'), 10002);
  for (const s of ['max_parallel_workers_per_gather = 4', 'parallel_setup_cost = 0', 'parallel_tuple_cost = 0', 'min_parallel_table_scan_size = "100kB"',
    'enable_indexscan = off', 'enable_bitmapscan = off', 'enable_indexonlyscan = off', 'debug_parallel_query = off']) await app.query(`SET LOCAL ${s}`);
  const plan = (await app.query('EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT count(*) FROM app.branches')).rows.map((r) => r['QUERY PLAN']).join('\n');
  assert.match(plan, /Workers Launched: [1-4]/);
  assert.equal(await count(app, 'branches'), 10002);
  // دالة السياق مستعملة مباشرة (بلا InitPlan) لا تُنفَّذ في عامل
  const direct = 'SELECT count(*)::int AS n FROM app.branches WHERE company_id = app.company_id()';
  await app.query('SET LOCAL parallel_leader_participation = off'); // وإلا غطى القائد على فشل العمال
  assert.equal((await app.query(direct)).rows[0].n, 10002);
  await app.query('ROLLBACK');
});

test('T16 العقد يرفض كل ما ليس جلسة حية وعضوية فعالة، ولا بذور في database/v2', async () => {
  const { name, su } = await database({ direct: true });
  await secondOwner(su);
  await su.query('ALTER TABLE app.users DISABLE TRIGGER t90_owner'); // u1 مالك وحيد لغيرها؛ وP12 يفحص تعطيله
  const app = await connect(name, 'qayd_app');
  const ask = async () => (await begin(app, token('u1'), ID.company(1)).then(() => true, (e) => { assert.equal(e.code, '28000'); return false; }));
  const broken = {
    users: ["status = 'disabled'", "status = 'active'", ID.user(1)],
    sessions: ['pending_mfa = true', 'pending_mfa = false', uid(950001)],
    company_memberships: ["status = 'suspended'", "status = 'active'", uid(1051)],
  };
  assert.equal(await ask(), true);
  for (const [t, [bad, good, id]] of Object.entries(broken)) {
    await su.query(`UPDATE app.${t} SET ${bad} WHERE id = $1`, [id]);
    assert.equal(await ask(), false, t);
    await su.query(`UPDATE app.${t} SET ${good} WHERE id = $1`, [id]);
    assert.equal(await ask(), true, t);
  }
  for (const set of ['expires_at = now()', "last_seen_at = now() - interval '12 hours 1 second'", "revoked_at = now(), revoke_reason = 'x'"]) {
    await su.query('BEGIN');
    await su.query(`UPDATE app.sessions SET ${set} WHERE id = $1`, [uid(950001)]);
    await su.query('SET LOCAL ROLE qayd_context');
    assert.equal((await su.query('SELECT * FROM app_private.resolve_session($1)', [token('u1')])).rowCount, 0, set);
    await su.query('ROLLBACK');
  }
  const dir = fileURLToPath(new URL('../../database/v2', import.meta.url));
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    const full = path.join(dir, f);
    if (fs.statSync(full).isFile()) assert.doesNotMatch(fs.readFileSync(full, 'utf8'), /test_fixture|seed-token|PASSWORD\s+'/i, f);
  }
});

test('T17 تدوير المفتاح تحت الحمل بلا فشل، وبلا مفتاح ⇒ رفض', async () => {
  const { name, su } = await database({ direct: true });
  const p = pool(name);
  let done = false;
  let ok = 0;
  const load = Array.from({ length: 4 }, async () => {
    while (!done) {
      const n = await withCompanyContext(p, { token: token('u1'), companyId: ID.company(1) }, async (c) => {
        const a = await count(c, 'branches');
        await c.query('SELECT pg_sleep(0.01)');
        return a + (await count(c, 'branches'));
      });
      assert.equal(n, 4);
      ok += 1;
    }
  });
  const opts = { port: PORT, database: name };
  for (let i = 0; i < 10; i += 1) {
    await adminCommand('rotate-key', opts);
    await adminCommand('purge-keys', opts); // أحدث من دقيقة: لا يُحذف
    await new Promise((r) => setTimeout(r, 40));
  }
  done = true;
  await Promise.all(load);
  assert.ok(ok > 20, `${ok}`);
  const keys = () => su.query('SELECT count(*)::int AS n, count(*) FILTER (WHERE active)::int AS a FROM app_secret.context_keys');
  assert.deepEqual((await keys()).rows[0], { n: 11, a: 1 });
  await su.query("UPDATE app_secret.context_keys SET retired_at = now() - interval '2 minutes' WHERE NOT active");
  await adminCommand('purge-keys', opts);
  assert.deepEqual((await keys()).rows[0], { n: 1, a: 1 });
  // حذف المفتاح أثناء معاملة: السياق القائم يسقط، والجديد يُرفض
  const app = await connect(name, 'qayd_app');
  await app.query('BEGIN');
  await begin(app, token('u1'), ID.company(1));
  await su.query('DELETE FROM app_secret.context_keys');
  assert.equal(await count(app, 'branches'), 0);
  await app.query('ROLLBACK');
  await fails(begin(app, token('u1'), ID.company(1)), '28000');
  await adminCommand('ensure-key', opts);
  assert.equal(await inContext(app, token('u1'), ID.company(1), () => count(app, 'branches')), 2);
});
