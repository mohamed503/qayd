import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { connect, fails, ID, ROLE, uid } from './harness.mjs';
import { world } from './authz.mjs';

const owners = async (w, n = 1) => (await w.su.query(`SELECT count(*)::int AS n FROM app.role_grants g JOIN app.company_memberships m ON m.id = g.membership_id AND m.status = 'active'
  JOIN app.users u ON u.id = m.user_id AND u.status = 'active' WHERE g.company_id = $1 AND g.role_id = $2 AND g.revoked_at IS NULL`, [ID.company(n), ROLE.owner])).rows[0].n;

test('P12 مالكان يخرجان متزامنين بكل طريق (100 محاولة) ⇒ يبقى واحد', async () => {
  const w = await world();
  const [c1, c2] = [await connect(w.name, 'qayd_app'), await connect(w.name, 'qayd_app')];
  const [s1, s2] = [await connect(w.name), await connect(w.name)];
  // u1 يخرج من الملكية أولاً: مالكان فقط في كل محاولة
  const keeper = await w.user();
  await w.grant(keeper, 'owner');
  await w.su.query('UPDATE app.role_grants SET revoked_at = now() WHERE membership_id = $1', [w.OWNER.membership]);
  // وحيد: كل طريق يُرفض
  const kg = (await w.su.query('SELECT id FROM app.role_grants WHERE membership_id = $1', [keeper.membership])).rows[0].id;
  const mv = () => w.version('company_memberships', keeper.membership);
  await fails(w.cmd(keeper, 'revoke_grant', [kg, 1]), '23514', 'company_has_owner');
  for (const st of ['suspended', 'ended']) await fails(w.cmd(keeper, 'set_membership_status', [keeper.membership, st, await mv()]), '23514', 'company_has_owner');
  await fails(w.su.query("UPDATE app.users SET status = 'disabled' WHERE id = $1", [keeper.user]), '23514', 'company_has_owner');
  await fails(w.su.query("UPDATE app.company_memberships SET status = 'suspended' WHERE id = $1", [keeper.membership]), '23514', 'company_has_owner');
  await fails(w.su.query('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [kg]), '23514', 'company_has_owner');
  let deadlocks = 0;
  const ways = ['grant', 'suspend', 'end', 'disable', 'raw'];
  for (let i = 0; i < 100; i += 1) {
    const two = [await w.user(), await w.user()];
    const grants = [await w.grant(two[0], 'owner'), await w.grant(two[1], 'owner')];
    await w.su.query('UPDATE app.role_grants SET revoked_at = now() WHERE company_id = $1 AND role_id = $2 AND revoked_at IS NULL AND NOT (id = ANY ($3))', [ID.company(1), ROLE.owner, grants]);
    const leave = async (k, way, client, su) => {
      const u = two[k];
      if (way === 'grant') return w.cmd(u, 'revoke_grant', [grants[k], 1], { client });
      if (way === 'suspend') return w.cmd(u, 'set_membership_status', [u.membership, 'suspended', 1], { client });
      if (way === 'end') return w.cmd(u, 'set_membership_status', [u.membership, 'ended', 1], { client });
      if (way === 'disable') return su.query("UPDATE app.users SET status = 'disabled' WHERE id = $1", [u.user]);
      return su.query('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [grants[k]]);
    };
    const out = await Promise.all([leave(0, ways[i % 5], c1, s1), leave(1, ways[Math.floor(i / 5) % 5], c2, s2)].map((p) => p.then(() => 'ok', (e) => { if (e.code === '40P01') deadlocks += 1; else assert.ok(['23514'].includes(e.code), `${e.code} ${e.message}`); return 'no'; })));
    assert.ok(out.includes('ok'), `${i} ${out}`);
    assert.equal(await owners(w), 1, `${ways[i % 5]} × ${ways[Math.floor(i / 5) % 5]}`);
  }
  assert.equal(deadlocks, 0);
  // لقطة ثابتة لا تتجاوز: القفل يرفض غير READ COMMITTED
  const rr = await connect(w.name);
  await rr.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  await fails(rr.query('UPDATE app.role_grants SET revoked_at = now() WHERE role_id = $1 AND revoked_at IS NULL', [ROLE.owner]), '25001');
  await rr.query('ROLLBACK');
  // K15: معلّقة بأمر صريح لا تمنع تعطيل صاحبها، وتفعيلها بلا مالك يُرفض
  const last = (await w.su.query('SELECT m.user_id AS u FROM app.role_grants g JOIN app.company_memberships m ON m.id = g.membership_id WHERE g.company_id = $1 AND g.role_id = $2 AND g.revoked_at IS NULL', [ID.company(1), ROLE.owner])).rows[0].u;
  await w.su.query("UPDATE app.companies SET status = 'suspended' WHERE id = $1", [ID.company(1)]);
  await w.su.query("UPDATE app.users SET status = 'disabled' WHERE id = $1", [last]);
  for (const st of ['active', 'read_only']) await fails(w.su.query('UPDATE app.companies SET status = $2 WHERE id = $1', [ID.company(1), st]), '23514', 'company_has_owner');
  await w.su.query("UPDATE app.companies SET status = 'archived' WHERE id = $1", [ID.company(1)]); // المؤرشفة معفاة
  await fails(w.su.query("INSERT INTO app.companies (id, group_id, name, base_currency, timezone) VALUES ($1, $2, 'بلا مالك', 'LYD', 'UTC')", [uid(7000001), uid(1)]), '23514');
});

test('P13 نقل الملكية: قبول وإعادة مصادقة ومهلة وعارض ما زال مالكاً', async () => {
  const w = await world();
  const [u, v] = [await w.user(), await w.user()];
  const offer = async (from, to) => { const id = crypto.randomUUID(); await w.cmd(from, 'offer_ownership', [id, to.membership]); return id; };
  const accept = (who, id, client) => w.cmd(who, 'accept_ownership', [id], { client });
  const isOwner = async (x) => (await w.su.query('SELECT app_private.is_owner_member($1, $2) AS r', [ID.company(1), x.membership])).rows[0].r;
  const stale = (x, on) => w.su.query(`UPDATE app.sessions SET reauth_at = now() - interval '${on ? '10 minutes 1 second' : '0'}' WHERE id = $1`, [x.session]);
  await fails(offer(u, v), '42501'); // غير مالك
  await stale(w.OWNER, true);
  await fails(offer(w.OWNER, u), 'QDRAU');
  await stale(w.OWNER, false);
  await fails(offer(w.OWNER, w.OWNER), 'P0002');
  const sus = await w.user({ 1: 'suspended' });
  await fails(offer(w.OWNER, sus), 'P0002');
  const a = await offer(w.OWNER, u);
  assert.equal(await isOwner(u), false); // بلا قبول لا شيء
  await fails(accept(v, a), 'P0002'); // ليس صاحبه
  await fails(accept(w.OWNER, a), 'P0002');
  await stale(u, true);
  await fails(accept(u, a), 'QDRAU');
  await stale(u, false);
  // منتهٍ بالحد، وملغى، ومستبدل
  await w.su.query('ALTER TABLE app.ownership_offers DISABLE TRIGGER USER');
  await w.su.query('UPDATE app.ownership_offers SET expires_at = now() WHERE id = $1', [a]);
  await fails(accept(u, a), 'P0002');
  const b = await offer(w.OWNER, u);
  const c = await offer(w.OWNER, u);
  await fails(accept(u, b), 'P0002');
  await fails(w.cmd(v, 'cancel_ownership', [c]), '42501');
  await w.cmd(w.OWNER, 'cancel_ownership', [c]);
  await fails(accept(u, c), 'P0002');
  await w.su.query('ALTER TABLE app.ownership_offers ENABLE TRIGGER USER');
  // قبولان متزامنان ⇒ ملكية واحدة
  const d = await offer(w.OWNER, u);
  const [c1, c2] = [await connect(w.name, 'qayd_app'), await connect(w.name, 'qayd_app')];
  const out = await Promise.all([accept(u, d, c1), accept(u, d, c2)].map((p) => p.then(() => 1, (e) => { assert.equal(e.code, 'P0002'); return 0; })));
  assert.equal(out.reduce((x, y) => x + y), 1);
  assert.equal(await isOwner(u), true);
  assert.equal(await owners(w), 2);
  await fails(offer(w.OWNER, u), 'P0002'); // مالك أصلاً
  // مهلة MFA بدأت للمالك الجديد
  assert.ok((await w.su.query('SELECT mfa_grace_started_at AS g FROM app.users WHERE id = $1', [u.user])).rows[0].g);
  // العارض فقد ملكيته أو عضويته أو عُطّل قبل القبول
  const e = await offer(u, v);
  const ug = (await w.su.query('SELECT id FROM app.role_grants WHERE membership_id = $1 AND revoked_at IS NULL', [u.membership])).rows[0].id;
  await w.cmd(w.OWNER, 'revoke_grant', [ug, 1]);
  await fails(accept(v, e), 'P0002');
  await w.grant(u, 'owner');
  const f = await offer(u, v);
  await w.su.query("UPDATE app.company_memberships SET status = 'suspended' WHERE id = $1", [u.membership]);
  await fails(accept(v, f), 'P0002');
  await w.su.query("UPDATE app.company_memberships SET status = 'active' WHERE id = $1", [u.membership]);
  await w.su.query("UPDATE app.users SET status = 'disabled' WHERE id = $1", [u.user]);
  await fails(accept(v, f), 'P0002');
  await w.su.query("UPDATE app.users SET status = 'active' WHERE id = $1", [u.user]);
  await accept(v, f);
  // إخراج مالك لشريكه: مالك بإعادة مصادقة
  await stale(v, true);
  const row = (await w.su.query('SELECT id, version FROM app.company_memberships WHERE id = $1', [u.membership])).rows[0];
  await fails(w.cmd(v, 'set_membership_status', [row.id, 'ended', row.version]), 'QDRAU');
  await fails(w.cmd(v, 'revoke_grant', [(await w.su.query('SELECT id FROM app.role_grants WHERE membership_id = $1 AND revoked_at IS NULL', [u.membership])).rows[0].id, 1]), 'QDRAU');
  await stale(v, false);
  await w.cmd(v, 'set_membership_status', [row.id, 'ended', row.version]);
  // ثم يخرج العارض الأول: انتقلت الملكية
  await w.cmd(w.OWNER, 'revoke_grant', [(await w.su.query('SELECT id FROM app.role_grants WHERE membership_id = $1', [w.OWNER.membership])).rows[0].id, 1]);
  assert.equal(await owners(w), 1);
  assert.equal(await w.can(w.OWNER, 'orders.view'), false);
  // عرض شركة أخرى
  const other = crypto.randomUUID();
  const z = await w.user({ 2: 'active' });
  await w.cmd(w.OWNER, 'offer_ownership', [other, z.m[2]], { n: 2 });
  await fails(accept(v, other), 'P0002');
});

test('P22 فرع افتراضي واحد تماماً: حذف، تبديل متزامن، شركة بلا فرع', async () => {
  const w = await world();
  const [a, b] = [await connect(w.name), await connect(w.name)];
  const D = 'company_has_default_branch';
  const tx = async (c, sqls, params = []) => {
    await c.query('BEGIN');
    try { for (const s of sqls) await c.query(s, params); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK'); throw e; }
  };
  const c1 = ID.company(1);
  await fails(tx(a, ['UPDATE app.branches SET is_default = false WHERE company_id = $1'], [c1]), '23514', D);
  await fails(tx(a, ["UPDATE app.branches SET is_default = false, status = 'inactive' WHERE is_default AND company_id = $1"], [c1]), '23514', D);
  // حذف الافتراضي: فرع بلا تابع في شركة جديدة
  const mk = async (n, branch) => {
    const id = uid(7100000 + n);
    await a.query('BEGIN');
    await a.query("INSERT INTO app.companies (id, group_id, name, base_currency, timezone) VALUES ($1, $2, 'ج', 'LYD', 'UTC')", [id, uid(1)]);
    await a.query('INSERT INTO app.company_memberships (id, company_id, user_id) VALUES ($1, $2, $3)', [uid(7200000 + n), id, ID.user(1)]);
    await a.query('INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by) VALUES (gen_random_uuid(), $1, $2, $3, $4)', [id, uid(7200000 + n), ROLE.owner, ID.user(1)]);
    if (branch) await a.query("INSERT INTO app.branches (id, company_id, code, name, is_default) VALUES ($1, $2, 'M', 'ف', $3)", [uid(7300000 + n), id, branch === 'default']);
    await a.query('COMMIT').catch(async (e) => { await a.query('ROLLBACK'); throw e; });
    return id;
  };
  await fails(mk(1, null), '23514', D);
  await fails(mk(2, 'plain'), '23514', D);
  const ok = await mk(3, 'default');
  await fails(tx(a, ['DELETE FROM app.branches WHERE company_id = $1'], [ok]), '23514', D);
  // الترتيب داخل المعاملة حر
  await tx(a, [`UPDATE app.branches SET is_default = false WHERE id = '${ID.branch(1, 1)}'`, `UPDATE app.branches SET is_default = true WHERE id = '${ID.branch(1, 2)}'`]);
  const one = async () => (await w.su.query("SELECT count(*)::int AS n FROM app.branches WHERE company_id = $1 AND is_default AND status = 'active'", [c1])).rows[0].n;
  assert.equal(await one(), 1);
  // تبديل متزامن وتعطيل متزامن (40 محاولة) ⇒ واحد دائماً
  await w.su.query("INSERT INTO app.branches (id, company_id, code, name) VALUES ($1, $2, 'B3', 'ف')", [uid(7400000), c1]);
  const ids = [ID.branch(1, 1), ID.branch(1, 2), uid(7400000)];
  for (let i = 0; i < 40; i += 1) {
    const swap = (to) => [`UPDATE app.branches SET is_default = false WHERE is_default AND company_id = '${c1}'`, `UPDATE app.branches SET is_default = true, status = 'active' WHERE id = '${to}'`];
    const drop = [`UPDATE app.branches SET status = 'inactive', is_default = false WHERE id = '${ids[i % 3]}'`];
    await Promise.all([tx(a, swap(ids[i % 3])), tx(b, i % 2 ? swap(ids[(i + 1) % 3]) : drop)].map((p) => p.catch((e) => assert.ok(['23505', '23514', '40P01'].includes(e.code), e.message))));
    assert.equal(await one(), 1, `${i}`);
  }
});
