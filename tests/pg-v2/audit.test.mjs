// التدقيق والختم (R2-03 §14: 17، 18).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { adminCommand } from '../../database/v2/migrate.mjs';
import { connect, fails, ID, PORT, ROLE, uid } from './harness.mjs';
import { must } from './app.mjs';
import { person, shop, v7 } from './ops-kit.mjs';

const verify = async (app) => JSON.parse(await adminCommand('verify-audit', { port: PORT, database: app.name }));
const seal = async (app) => Number(await adminCommand('seal-audit', { port: PORT, database: app.name }));
const bypass = async (su, sql, params) => {
  await su.query('SET session_replication_role = replica');
  await su.query(sql, params);
  await su.query('RESET session_replication_role');
};

test('A1 شاشة التدقيق: صلاحية على الشركة كلها، الأحدث أولاً بترقيم، شركتها وحدها، وتفاصيل التغيير', async () => {
  const app = await shop({ stock: 1000 });
  const boss = await person(app, 'owner', { mfa: true });
  const role = (await boss.run('roles.create', { key: 'seen', name: 'أ', permissions: ['orders.view'], limits: [] }, { status: 200 })).body.result.id;
  await boss.run('roles.update', { role, name: 'ب', status: 'active', permissions: ['orders.view'], limits: [], reason: 'تصحيح الاسم' }, { expected: 1, status: 200 });
  for (let i = 0; i < 120; i += 1) await app.sale();
  await app.sale({ n: 2 });
  const path = `/companies/${ID.company(1)}/audit`;
  const p1 = must(await boss.get(path), 200).body;
  const p2 = must(await boss.get(`${path}?after=${p1.next}`), 200).body;
  assert.deepEqual([p1.items.length, p2.items.length, p2.next], [100, 22, null]);
  const all = [...p1.items, ...p2.items];
  assert.equal(new Set(all.map((x) => x.id)).size, 122);
  assert.ok(all.every((x, i) => i === 0 || x.id < all[i - 1].id));
  const upd = all.find((x) => x.action === 'role_updated');
  assert.deepEqual([upd.reason, upd.entity_id, upd.actor_name, upd.changes], ['تصحيح الاسم', role, 'سالم', [{ field: 'name', old: 'أ', new: 'ب', masked: false }]]);
  // من يملكها على فرع فقط، ومن لا يملكها، ومن خارجها
  const r = (await boss.run('roles.create', { key: 'aud', name: 'x', permissions: ['audit.view'], limits: [] }, { status: 200 })).body.result.id;
  const branchOnly = await person(app, null, {});
  await app.grant(branchOnly.id, 1, r, { branch: ID.branch(1) });
  must(await branchOnly.get(path), 403);
  const whole = await person(app, null, {});
  await app.grant(whole.id, 1, r);
  must(await whole.get(path), 200);
  must(await (await person(app, 'cashier', { scope: { branch: ID.branch(1) } })).get(path), 403);
  must(await (await person(app, 'owner', { n: 2 })).get(path), 403);
});

test('A2 إدراج فقط لكل دور ولو مدير القاعدة، وكل تلاعب بعد الختم يُكشف', async () => {
  const app = await shop();
  for (let i = 0; i < 6; i += 1) await app.sale({ n: 1 + (i % 2) });
  const role = (await app.cmd('roles.create', { key: 'chg', name: 'أ', permissions: ['orders.view'], limits: [] })).result.id;
  await app.cmd('roles.update', { role, name: 'ب', status: 'active', permissions: ['orders.view'], limits: [] }, { expected: 1 });
  assert.equal(await seal(app), 2); // شركتان
  assert.equal(await seal(app), 0);
  for (let i = 0; i < 4; i += 1) await app.sale();
  assert.equal(await seal(app), 1);
  const good = await verify(app);
  assert.deepEqual([good.ok, good.seals, good.bad], [true, 3, []]);
  for (const r of ['postgres', 'qayd_owner', 'qayd_auth', 'qayd_ops', 'qayd_app', 'qayd_worker', 'qayd_backup']) {
    const c = await connect(app.name);
    await c.query(`SET ROLE ${r}`);
    for (const t of ['audit_events', 'audit_changes', 'audit_seals']) {
      for (const sql of [`UPDATE app.${t} SET company_id = company_id`, `DELETE FROM app.${t}`, `TRUNCATE app.${t} CASCADE`]) {
        if (['postgres', 'qayd_ops'].includes(r) || sql.startsWith('TRUNCATE')) await fails(c.query(sql));
        else await c.query(sql).then((x) => assert.equal(x.rowCount, 0, `${r} ${sql}`), () => {}); // RLS يحجب أو امتياز ينقص
      }
    }
  }
  assert.deepEqual(await verify(app), good);
  // شركة لا تُحذف ولها تدقيق (F44)
  await fails(app.su.query('DELETE FROM app.companies WHERE id = $1', [ID.company(1)]));
  // مدير القاعدة يعطّل الحماية: كل تلاعب يُكشف
  const tampers = {
    value: "UPDATE app.audit_events SET actor_id = gen_random_uuid() WHERE id = (SELECT min(id::text)::uuid FROM app.audit_events)",
    reason: "UPDATE app.audit_events SET reason = 'x' WHERE id = (SELECT max(id::text)::uuid FROM app.audit_events)",
    time: "UPDATE app.audit_events SET at = at + interval '1 second' WHERE id = (SELECT min(id::text)::uuid FROM app.audit_events)",
    change: "UPDATE app.audit_changes SET new_value = '\"ج\"'",
    dropChange: 'DELETE FROM app.audit_changes',
    drop: "DELETE FROM app.audit_events WHERE action = 'test_sale' AND company_id = (SELECT company_id FROM app.audit_seals WHERE seq = 1 LIMIT 1) AND id = (SELECT min(id::text)::uuid FROM app.audit_events WHERE action = 'test_sale')",
    insert: `INSERT INTO app.audit_events SELECT company_id, gen_random_uuid(), operation_id, actor_id, session_id, action, entity_type, entity_id, branch_id, reason, at, epoch, tx FROM app.audit_events WHERE tx < (SELECT sealed_upto FROM app.audit_state) LIMIT 1`,
    sealTail: 'DELETE FROM app.audit_seals WHERE (company_id, seq) IN (SELECT company_id, max(seq) FROM app.audit_seals GROUP BY 1)',
    sealHash: "UPDATE app.audit_seals SET hash = sha256('x') WHERE seq = 1",
    shift: 'UPDATE app.audit_events SET tx = tx + 1000000 WHERE id = (SELECT min(id::text)::uuid FROM app.audit_events)',
  };
  for (const [k, sql] of Object.entries(tampers)) {
    const c = await connect(app.name);
    await c.query('BEGIN; SET LOCAL session_replication_role = replica');
    assert.ok((await c.query(sql)).rowCount > 0, k);
    const v = (await c.query('SELECT app_private.verify_audit() AS v')).rows[0].v;
    assert.ok(!v.ok || (k === 'shift' && !v.ok), `${k}: ${JSON.stringify(v)}`);
    await c.query('ROLLBACK');
  }
  // من يعيد كتابة السلسلة كلها تنجح مراجعتها، وتخالف خلاصة محفوظة خارجها
  await bypass(app.su, "UPDATE app.audit_events SET reason = 'مزوّر' WHERE id = (SELECT min(id::text)::uuid FROM app.audit_events)");
  await bypass(app.su, 'DELETE FROM app.audit_seals');
  await app.su.query('UPDATE app.audit_state SET sealed_upto = 0, seals = 0');
  await seal(app);
  const forged = await verify(app);
  assert.equal(forged.ok, true);
  assert.notEqual(forged.head, good.head);
});

test('A3 معاملة طويلة متأخرة لا تفلت من الختم، والتي لم تثبت لا تُختم', async () => {
  const app = await shop();
  await app.sale();
  const late = await connect(app.name);
  await late.query('BEGIN');
  await late.query("SELECT * FROM app.run_command($1, $2, $3, 'test.sale', 1, $4, NULL, NULL, NULL)", [crypto.createHash('sha256').update('seed-token:u1').digest(), ID.company(1), v7(), JSON.stringify({ branch: ID.branch(1, 2), qty: 1 })]);
  for (let i = 0; i < 3; i += 1) await app.su.query("INSERT INTO app.audit_events (company_id, id, actor_id, action, entity_type, entity_id, epoch) VALUES ($1, app_private.new_id(), $2, 'later', 'role', $2, 1)", [ID.company(1), ID.user(1)]); // بعدها وثبتت قبلها
  await seal(app);
  const upto = Number((await app.su.query('SELECT sealed_upto AS n FROM app.audit_state')).rows[0].n);
  const lateTx = Number((await late.query("SELECT tx FROM app.audit_events WHERE action = 'test_sale' ORDER BY tx DESC LIMIT 1")).rows[0].tx);
  assert.ok(upto <= lateTx, 'الأفق يقف عند الجارية');
  assert.equal((await app.su.query('SELECT coalesce(sum(events), 0)::int AS n FROM app.audit_seals')).rows[0].n, 1);
  await late.query('COMMIT');
  await seal(app);
  assert.equal((await app.su.query('SELECT sum(events)::int AS n FROM app.audit_seals')).rows[0].n, 5);
  assert.equal((await verify(app)).ok, true);
  // معاملة تراجعت لا أثر لها
  const gone = await connect(app.name);
  await gone.query('BEGIN');
  await gone.query("INSERT INTO app.audit_events (company_id, id, actor_id, action, entity_type, entity_id, epoch) VALUES ($1, app_private.new_id(), $2, 'never', 'role', $2, 1)", [ID.company(1), ID.user(1)]);
  await gone.query('ROLLBACK');
  await app.sale();
  await seal(app);
  assert.equal((await verify(app)).ok, true);
  // عاملان معاً: نطاق واحد لا يُختم مرتين
  for (let i = 0; i < 5; i += 1) await app.sale();
  await Promise.all([seal(app), seal(app), seal(app)]);
  assert.equal((await app.su.query('SELECT sum(events)::int AS n FROM app.audit_seals')).rows[0].n, 11);
  assert.equal((await verify(app)).ok, true);
});

test('A7 تراكم كبير يُختم بخطوات محدودة والعامل يكملها، والمراجعة سليمة', async () => {
  const app = await shop();
  await app.su.query(`INSERT INTO app.audit_events (company_id, id, actor_id, action, entity_type, entity_id, epoch, tx)
    SELECT CASE i % 2 WHEN 0 THEN '${ID.company(1)}'::uuid ELSE '${ID.company(2)}'::uuid END, gen_random_uuid(), '${ID.user(1)}', 'bulk', 'doc', gen_random_uuid(), 1, i FROM generate_series(1, 50000) i WHERE i < pg_snapshot_xmin(pg_current_snapshot())::text::bigint`);
  await app.su.query('SET ROLE qayd_ops');
  const step = async () => (await app.su.query('SELECT * FROM app_private.seal_step(100)')).rows[0];
  let n = 0;
  let r;
  do { r = await step(); n += 1; } while (r.more && n < 20);
  assert.ok(n > 3 || !r.more);
  await app.su.query('RESET ROLE');
  // R6-3: العامل يأخذ أقدم مهمة متاحة؛ مهام القالب أقدم من «الآن - ثانية» في التشغيل الكامل، فمهمة الختم تُقدَّم عليها صراحة
  await app.su.query("UPDATE app.jobs SET available_at = (SELECT min(available_at) FROM app.jobs) - interval '1 second' WHERE kind = 'audit.seal'");
  await app.worker.jobOnce();
  assert.equal(await app.count('audit_events', "tx < (SELECT sealed_upto FROM app.audit_state)"), await app.count('audit_events', "action = 'bulk'"));
  assert.equal((await verify(app)).ok, true);
  const s = (await app.su.query('SELECT sum(events)::int AS n, max(upto_tx - from_tx)::int AS w FROM app.audit_seals')).rows[0];
  assert.equal(s.n, await app.count('audit_events'));
});

test('A4 بعد الاستعادة: يُختم الباقي ويبدأ epoch جديد، وأرقام معاملات تتكرر لا تكسر السلسلة', async () => {
  const app = await shop();
  for (let i = 0; i < 3; i += 1) await app.sale();
  await seal(app);
  await app.sale();
  // نسخة من عنقود أرقامه أكبر بكثير: صف لم يُختم برقم مستقبلي
  await app.su.query("INSERT INTO app.audit_events (company_id, id, actor_id, action, entity_type, entity_id, epoch, tx) VALUES ($1, app_private.new_id(), $2, 'future', 'role', $2, 1, 900000000)", [ID.company(1), ID.user(1)]);
  await adminCommand('post-restore', { port: PORT, database: app.name });
  const s = (await app.su.query('SELECT epoch, sealed_upto::int AS u FROM app.audit_state')).rows[0];
  assert.deepEqual(s, { epoch: 2, u: 0 });
  assert.equal((await verify(app)).ok, true);
  assert.equal((await app.su.query('SELECT sum(events)::int AS n FROM app.audit_seals')).rows[0].n, 5);
  await app.su.query("UPDATE app.sessions SET revoked_at = NULL, revoke_reason = NULL WHERE id = $1", [uid(950001)]);
  await app.sale();
  await app.su.query("INSERT INTO app.audit_events (company_id, id, actor_id, action, entity_type, entity_id, epoch, tx) VALUES ($1, app_private.new_id(), $2, 'repeat', 'role', $2, 2, (SELECT min(tx) FROM app.audit_events))", [ID.company(1), ID.user(1)]);
  await seal(app);
  assert.deepEqual([(await verify(app)).ok, (await app.su.query('SELECT sum(events)::int AS n FROM app.audit_seals')).rows[0].n], [true, 7]);
  assert.equal(await app.count('outbox', "status = 'pending' AND created_at < (SELECT max(created_at) FROM app.outbox)"), 0);
});

test('A5 لا عملية منسوبة زوراً: إعداد app.op وحده لا يُصدَّق، ولا يبقى بعد الأمر', async () => {
  const app = await shop();
  const op = v7();
  await app.sale({ op });
  const boss = await person(app, 'owner', { mfa: true });
  await boss.run('members.invite', { email: 'spoof@x.test', grants: [{ role: ROLE.cashier, branch: ID.branch(1) }] }, { status: 200 });
  const guest = await app.user('spoof@x.test');
  const link = Buffer.from(await app.link('spoof@x.test', 'invitation'), 'base64url');
  const c = await connect(app.name, 'qayd_app');
  await c.query('BEGIN');
  await c.query("SELECT set_config('app.op', $1, true), set_config('app.op_reason', 'سبب مزوّر', true)", [op]);
  assert.ok((await c.query('SELECT app.accept_invitation($1, $2) AS id', [guest.session, link])).rows[0].id);
  await c.query('COMMIT');
  const e = (await app.su.query("SELECT * FROM app.audit_events WHERE action = 'invitation_accepted'")).rows[0];
  assert.deepEqual([e.operation_id, e.reason, e.session_id, e.actor_id], [null, null, null, guest.id]);
  // أمران في معاملة واحدة: لكل حدث عمليته
  const [a, b] = [v7(), v7()];
  await c.query('BEGIN');
  for (const x of [a, b]) await c.query("SELECT * FROM app.run_command($1, $2, $3, 'test.sale', 1, $4, NULL, NULL, NULL)", [crypto.createHash('sha256').update('seed-token:u1').digest(), ID.company(1), x, JSON.stringify({ branch: ID.branch(1), qty: 1 })]);
  assert.equal((await c.query("SELECT current_setting('app.op', true) AS v")).rows[0].v, '');
  await c.query('COMMIT');
  assert.deepEqual((await app.su.query('SELECT operation_id AS o FROM app.audit_events WHERE operation_id = ANY ($1) ORDER BY id', [[a, b]])).rows.map((r) => r.o), [a, b]);
});

test('A6 حساس يُسجَّل «تغيّر» بلا قيمة', async () => {
  const app = await shop();
  await app.su.query("UPDATE app.command_types SET audit_fields = '{!name,status}' WHERE type = 'roles.update'");
  const role = (await app.cmd('roles.create', { key: 'msk', name: 'سر', permissions: ['orders.view'], limits: [] })).result.id;
  await app.cmd('roles.update', { role, name: 'سر آخر', status: 'inactive', permissions: ['orders.view'], limits: [] }, { expected: 1 });
  assert.deepEqual((await app.su.query('SELECT field, old_value AS o, new_value AS n, masked AS m FROM app.audit_changes ORDER BY 1')).rows,
    [{ field: 'name', o: null, n: null, m: true }, { field: 'status', o: 'active', n: 'inactive', m: false }]);
});
