import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { fails, ID, ROLE } from './harness.mjs';
import { enableMfa, must, startApp } from './app.mjs';
import { roleVersion, world } from './authz.mjs';

const A = ID.branch(1, 1);
const PAIR = ['reservations.record_collection', 'reservations.settle'];

test('P16 فصل المهام: الخانات الأربع، التحول إلى الفرض، والمالك', async () => {
  const w = await world();
  const mode = (m, n = 1) => w.su.query('UPDATE app.companies SET sod_mode = $2 WHERE id = $1', [ID.company(n), m]);
  const [a, b] = [await w.role([PAIR[0], 'reservations.view']), await w.role([PAIR[1]])];
  const both = await w.role(PAIR);
  const set = (m) => w.cmd(w.OWNER, 'set_sod_mode', [m]);
  const doc = (u, prior, who, reason, p = PAIR[1]) => w.tx(u, 1, async (c) => (await c.query('SELECT app.t_sod_check_document($1, $2, $3, $4) AS r', [p, prior, who, reason])).rows[0].r);
  for (const m of ['self_approval_logged', 'enforced']) {
    await mode(m);
    const logged = m === 'self_approval_logged';
    // same_user × الوضع: بمنحين، وبدور واحد، وباستثناء، وبتعديل دور، وبدعوة
    const u = await w.user();
    await w.grantCmd(w.OWNER, u.membership, a, { branch: A });
    await fails(w.grantCmd(w.OWNER, u.membership, b), 'QDSOD');
    await fails(w.grantCmd(w.OWNER, u.membership, b, { reason: ' ' }), 'QDSOD');
    const withReason = w.grantCmd(w.OWNER, u.membership, b, { reason: 'متجر شخص واحد' });
    if (logged) await withReason; else await fails(withReason, 'QDSOD');
    const v = await w.user();
    await fails(w.grantCmd(w.OWNER, v.membership, both), 'QDSOD');
    const e = await w.user();
    await w.grantCmd(w.OWNER, e.membership, a);
    const ex = w.exceptionCmd(w.OWNER, e.membership, PAIR[1], 'allow', { reason: 'تغطية إجازة' });
    if (logged) await ex; else await fails(ex, 'QDSOD');
    const h = await w.user();
    const grow = await w.role([PAIR[0]]);
    await w.grantCmd(w.OWNER, h.membership, grow);
    const up = async (reason) => w.cmd(w.OWNER, 'update_role', [grow, await roleVersion(w, grow), 'دور', 'active', PAIR, '[]', reason]);
    await fails(up(null), 'QDSOD');
    if (logged) await up('سبب مكتوب'); else await fails(up('سبب مكتوب'), 'QDSOD');
    const inv = (grants) => w.cmd(w.OWNER, 'invite', [crypto.randomUUID(), `s${crypto.randomUUID().slice(0, 8)}@x.test`, crypto.randomBytes(32), JSON.stringify(grants)]);
    await fails(inv([{ role: a }, { role: b }]), 'QDSOD');
    if (logged) await inv([{ role: a }, { role: b, reason: 'سبب مكتوب' }]); else await fails(inv([{ role: a }, { role: b, reason: 'سبب مكتوب' }]), 'QDSOD');
    // منح لا يكمل زوجاً لا يُسأل عن سبب، ولو كان عنده زوج مقبول سابقاً
    if (logged) await w.grantCmd(w.OWNER, u.membership, await w.role(['orders.view']));
    // same_document × الوضع؛ والمالك كغيره
    const s = await w.user();
    await w.grantCmd(w.OWNER, s.membership, b);
    for (const who of [s, w.OWNER]) {
      assert.equal(await doc(who, PAIR[0], ID.user(2), null), false); // منشئ آخر
      await fails(doc(who, PAIR[0], who.user, null), 'QDSOD');
      if (logged) assert.equal(await doc(who, PAIR[0], who.user, 'وحدي اليوم'), true);
      else await fails(doc(who, PAIR[0], who.user, 'وحدي اليوم'), 'QDSOD');
      assert.equal(await doc(who, 'orders.view', who.user, null), false); // لا قاعدة
      assert.equal(await doc(who, 'treasury.transfer', who.user, null, 'treasury.count'), false); // same_user فقط
      await fails(doc(who, 'transfers.create', who.user, null, 'transfers.approve'), 'QDSOD'); // ترتيب الزوج لا يهم
    }
    await fails(doc(s, 'nothing.here', s.user, 'سبب'), '22023');
    await fails(doc(s, PAIR[0], null, 'سبب'), '22023');
  }
  // القبول بعد التحول إلى الفرض: الدعوة المقبول سببها تُرفض لأن الوضع تغيّر
  await mode('self_approval_logged');
  const c = await w.user({});
  const token = crypto.randomBytes(32);
  await w.cmd(w.OWNER, 'invite', [crypto.randomUUID(), c.email, crypto.createHash('sha256').update(token).digest(), JSON.stringify([{ role: a }, { role: b, reason: 'سبب مكتوب' }])]);
  await mode('enforced');
  assert.equal((await w.app.query('SELECT app.accept_invitation($1, $2) AS r', [c.token, token])).rows[0].r, null);
  await mode('self_approval_logged');
  assert.equal((await w.app.query('SELECT app.accept_invitation($1, $2) AS r', [c.token, token])).rows[0].r, ID.company(1));
  // المالك: كل الأزواج بلا سؤال وقت المنح
  await w.grantCmd({ ...w.OWNER }, (await w.user()).membership, 'cashier');

  // شركة 2: مالك وحده ⇒ لا فرض، ويسمّي الأزواج
  const set2 = (m) => w.cmd(w.OWNER, 'set_sod_mode', [m], { n: 2 });
  assert.match((await fails(set2('enforced'), 'QDSOD')).message, /audit\.approve x audit\.count.*treasury\.count x treasury\.transfer/);
  assert.doesNotMatch((await fails(set2('enforced'), 'QDSOD')).message, /rentals/); // قدرة غير مبنية لا تمنع
  const p = await w.user({ 2: 'active' });
  await w.grant(p, await w.role(['audit.approve', 'expenses.create', 'fx.enter', 'payments.disburse', 'payroll.approve', 'reservations.settle', 'stock_requests.respond', 'transfers.approve',
    'reservations.take_deposit', 'shipments.dispatch', 'courier.remittance.record'], { n: 2 }), { n: 2 }); // R6-9: + زوجا شطب العجز وإيراد الزيادة
  assert.match((await fails(set2('enforced'), 'QDSOD')).message, /: treasury\.count x treasury\.transfer$/); // زوج واحد بقي بلا ثانٍ
  const q = await w.user({ 2: 'active' });
  const tr = await w.role(['treasury.count', 'treasury.transfer'], { n: 2 });
  const g = await w.grant(q, tr, { n: 2 });
  assert.match((await fails(set2('enforced'), 'QDSOD')).message, /: treasury\.count x treasury\.transfer$/); // غير مالك يجمع الزوج
  await w.su.query('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [g]);
  const count = await w.role(['treasury.count'], { n: 2 });
  const cg = await w.grant(q, count, { n: 2 });
  await w.su.query("UPDATE app.company_memberships SET status = 'suspended' WHERE id = $1", [q.m[2]]);
  await fails(set2('enforced'), 'QDSOD'); // موقوف ليس مؤهلاً
  await w.su.query("UPDATE app.company_memberships SET status = 'active' WHERE id = $1", [q.m[2]]);
  const ban = await w.exception(q, 'treasury.count', 'deny', { n: 2 });
  await fails(set2('enforced'), 'QDSOD'); // ممنوع ليس مؤهلاً
  await w.su.query('UPDATE app.permission_exceptions SET revoked_at = now() WHERE id = $1', [ban]);
  await w.su.query("UPDATE app.sessions SET reauth_at = now() - interval '11 minutes' WHERE id = $1", [w.OWNER.session]);
  await fails(set2('enforced'), 'QDRAU');
  await w.su.query('UPDATE app.sessions SET reauth_at = now() WHERE id = $1', [w.OWNER.session]);
  await set2('enforced');
  await set2('self_approval_logged');
  await fails(w.cmd(q, 'set_sod_mode', ['self_approval_logged'], { n: 2 }), '42501');
  assert.ok(cg && ROLE && set);
});

const day = (n) => `now() - interval '${n} days'`;

test('P18 مهلة MFA: تُكتب مرة، تُفرض بعد 14 يوماً، ولا تُصفَّر بأي طريق', async () => {
  const w = await world();
  const grace = async (u) => (await w.su.query('SELECT mfa_grace_started_at AS g FROM app.users WHERE id = $1', [u.user])).rows[0].g;
  const age = async (u, n) => {
    await w.su.query('ALTER TABLE app.users DISABLE TRIGGER t30_grace');
    await w.su.query(`UPDATE app.users SET mfa_grace_started_at = ${day(n)} WHERE id = $1`, [u.user]);
    await w.su.query('ALTER TABLE app.users ENABLE TRIGGER t30_grace');
  };
  const high = await w.role(['journal.reverse', 'orders.view']);
  const u = await w.user();
  await w.grantCmd(w.OWNER, u.membership, 'cashier');
  assert.equal(await grace(u), null); // لا خطر ⇒ لا مهلة
  const g = crypto.randomUUID();
  await w.grantCmd(w.OWNER, u.membership, high, { id: g });
  const started = await grace(u);
  assert.ok(started);
  assert.equal(await w.can(u, 'journal.reverse'), true); // داخل المهلة
  // الحد بالميكروثانية
  for (const [us, ok] of [[1, true], [0, false], [-1, false]]) {
    await w.su.query('ALTER TABLE app.users DISABLE TRIGGER t30_grace');
    await w.su.query('BEGIN');
    await w.su.query("UPDATE app.users SET mfa_grace_started_at = now() - interval '14 days' + make_interval(secs => $2::numeric / 1000000) WHERE id = $1", [u.user, us]);
    assert.equal(await w.decide(u, 'journal.reverse'), ok ? 'ok' : 'mfa', `${us}`);
    await w.su.query('ROLLBACK');
    await w.su.query('ALTER TABLE app.users ENABLE TRIGGER t30_grace');
  }
  await age(u, 15);
  await fails(w.tx(u, 1, (c) => c.query("SELECT app.t_require('journal.reverse', NULL, NULL, NULL, NULL)")), 'QDMFA');
  // سحب ثم إعادة منح لا يبدأ مهلة جديدة
  await w.cmd(w.OWNER, 'revoke_grant', [g, 1]);
  await w.grantCmd(w.OWNER, u.membership, high);
  assert.equal(await w.can(u, 'journal.reverse'), false);
  await fails(w.su.query('UPDATE app.users SET mfa_grace_started_at = now() WHERE id = $1', [u.user]), '23514');
  await fails(w.su.query('UPDATE app.users SET mfa_grace_started_at = NULL WHERE id = $1', [u.user]), '23514');
  // عبر شركة أخرى: مهلة المستخدم واحدة
  await w.su.query("INSERT INTO app.company_memberships (id, company_id, user_id) VALUES (gen_random_uuid(), $1, $2)", [ID.company(2), u.user]);
  const m2 = (await w.su.query('SELECT id FROM app.company_memberships WHERE company_id = $1 AND user_id = $2', [ID.company(2), u.user])).rows[0].id;
  await w.grantCmd(w.OWNER, m2, 'accountant', { n: 2 });
  assert.equal(await w.can(u, 'journal.reverse', {}, 2), false);
  // جلسة بـMFA تعمل، وجلسة أخرى للمستخدم نفسه بلا MFA لا
  await w.su.query('UPDATE app.sessions SET mfa_at = now() WHERE id = $1', [u.session]);
  assert.equal(await w.can(u, 'journal.reverse'), true);
  const s2 = crypto.randomBytes(32);
  await w.su.query("INSERT INTO app.sessions (id, user_id, token_hash, pending_mfa, expires_at) VALUES (gen_random_uuid(), $1, $2, false, now() + interval '1 day')", [u.user, crypto.createHash('sha256').update(s2).digest()]);
  assert.equal(await w.can({ ...u, token: s2 }, 'journal.reverse'), false);
  // دور يكتسب مفتاحاً خطراً يبدأ مهلة حامليه
  const soft = await w.role(['orders.view']);
  const h = await w.user();
  await w.grantCmd(w.OWNER, h.membership, soft);
  assert.equal(await grace(h), null);
  await w.cmd(w.OWNER, 'update_role', [soft, 1, 'دور', 'active', ['orders.view', 'journal.reverse'], '[]', null]);
  assert.ok(await grace(h));
  // قبول دعوة بمنح خطر يبدأها
  const c = await w.user({});
  const token = crypto.randomBytes(32);
  await w.cmd(w.OWNER, 'invite', [crypto.randomUUID(), c.email, crypto.createHash('sha256').update(token).digest(), JSON.stringify([{ role: high }])]);
  assert.ok((await w.app.query('SELECT app.accept_invitation($1, $2) AS r', [c.token, token])).rows[0].r);
  assert.ok(await grace(c));
  // الحقيقي عبر HTTP: تفعيل ⇒ يعمل؛ تعطيل ⇒ أثره يسقط عن الجلسة نفسها؛ تفعيل ثانٍ ⇒ يعمل
  const app = await startApp({ db: { name: w.name, su: w.su } });
  const x = await app.user('p18@x.test');
  x.user = x.id;
  await app.member(x.id, 1);
  await app.grant(x.id, 1, ROLE.accountant);
  await age(x, 20);
  const perms = async () => must(await x.get(`/companies/${ID.company(1)}/my-permissions`), 200).body.permissions;
  assert.equal('journal.reverse' in await perms(), false);
  assert.equal('orders.view' in await perms(), true);
  await enableMfa(app, x);
  assert.deepEqual((await perms())['journal.reverse'], { all: true });
  must(await x.post('/auth/mfa/disable'), 200);
  assert.equal('journal.reverse' in await perms(), false);
  await enableMfa(app, x);
  assert.equal('journal.reverse' in await perms(), true);
  // إعادة ضبط MFA بعد 48 ساعة تسقطه أيضاً
  await w.su.query('DELETE FROM app.mfa_totp WHERE user_id = $1', [x.id]);
  assert.equal('journal.reverse' in await perms(), false);
});

test('P19 بعد المهلة يُرفض عالي الخطر وحده، برمز MFA_REQUIRED، والباقي يعمل', async () => {
  const w = await world();
  const app = await startApp({ db: { name: w.name, su: w.su } });
  const x = await app.user('p19@x.test');
  await app.member(x.id, 1);
  await app.grant(x.id, 1, ROLE.owner);
  await w.su.query('ALTER TABLE app.users DISABLE TRIGGER t30_grace');
  await w.su.query(`UPDATE app.users SET mfa_grace_started_at = ${day(30)} WHERE id = $1`, [x.id]);
  const u = { user: x.id, session: (await x.get('/auth/me'), (await w.su.query('SELECT id FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL', [x.id])).rows[0].id) };
  const keys = (await w.su.query('SELECT p.key, p.risk FROM app.permissions p JOIN app.role_permissions r ON r.permission_key = p.key AND r.role_id = $1', [ROLE.owner])).rows;
  for (const k of keys) assert.equal(await w.decide(u, k.key), k.risk === 'high' ? 'mfa' : 'ok', k.key);
  for (const p of ['', '/branches', '/warehouses', '/registers', '/activities', '/my-permissions']) must(await x.get(`/companies/${ID.company(1)}${p}`), 200);
  for (const p of ['/members', '/roles', `/roles/${ROLE.cashier}/holders`]) assert.equal(must(await x.get(`/companies/${ID.company(1)}${p}`), 403).body.error, 'MFA_REQUIRED', p);
  // من لا صلاحية له أصلاً لا يعرف أن MFA هي السبب
  const y = await app.user('p19b@x.test');
  await app.member(y.id, 1);
  await app.grant(y.id, 1, ROLE.cashier);
  assert.equal(must(await y.get(`/companies/${ID.company(1)}/members`), 403).body.error, 'FORBIDDEN');
  await enableMfa(app, x);
  for (const p of ['/members', '/roles']) must(await x.get(`/companies/${ID.company(1)}${p}`), 200);
});
