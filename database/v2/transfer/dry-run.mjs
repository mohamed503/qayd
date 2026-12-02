// dry-run الترحيل (R2-01 §11، R3-05 §5): قراءة v1 بلقطة واحدة ← خطة نقية ← تحميل في قاعدة v2 جديدة (معاملة لكل شركة) ← مطابقة.
// على نسخة وهمية فقط. التحميل الفعلي ودوره في القاعدة يُحسمان مع الانتقال (R12).
import crypto from 'node:crypto';
import { CANONICAL_PERMISSIONS, DISCOUNT_MAX_PCT_KEY } from '../../../src/core/rbac.js';
import { ADDITIONS, KEY_MAP, planTransfer, TEMPLATE, TEMPLATE_KEY, templateExpectation } from './plan.mjs';

const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const digestOf = (rows) => crypto.createHash('sha256').update(rows.map((r) => JSON.stringify(r)).sort().join('\n')).digest('hex');

/** لقطة v1 واحدة متسقة، قراءة فقط. */
export async function extract(client) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const q = async (sql) => (await client.query(sql)).rows;
    const v1 = {
      projects: await q('SELECT id, owner_id, name, category FROM public.projects'),
      members: await q('SELECT project_id, user_id, role, permissions_json FROM public.project_members'),
      profiles: await q('SELECT id, email, name, role, default_project_id FROM public.user_profiles'),
      authUsers: await q('SELECT id, email, raw_user_meta_data FROM auth.users'),
      branches: await q('SELECT id, project_id, code, name, is_default, is_active FROM public.branches'),
      warehouses: await q('SELECT id, project_id, branch_id, code, name, is_active FROM public.warehouses'),
      admins: await q('SELECT user_id, role FROM public.platform_admins'),
    };
    await client.query('COMMIT');
    return v1;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/** التحميل: المستخدمون معاً، ثم كل شركة في معاملتها؛ قيود v2 وtriggers تعمل كما هي (المالك والفرع الافتراضي عند COMMIT). */
export async function load(su, plan, { wrapLegacy }) {
  await su.query('BEGIN');
  try {
    for (const u of plan.users) {
      await su.query('INSERT INTO app.users (id, display_name) VALUES ($1, $2)', [u.id, u.name]);
      await su.query("INSERT INTO app.user_identities (id, user_id, provider, subject, verified_at) VALUES ($1, $2, 'email', $3, now())", [u.identity, u.id, u.email]);
      if (u.legacyHash) {
        const w = await wrapLegacy(u.legacyHash);
        await su.query(`INSERT INTO app.password_credentials (user_id, scheme, salt, legacy_salt, memory_kib, passes, parallelism, pepper_kid, verifier)
          VALUES ($1, 'scrypt_argon2id', $2, $3, $4, $5, $6, $7, $8)`, [u.id, w.salt, w.legacySalt, w.memory, w.passes, w.parallelism, w.kid, sha256(w.derived)]);
      }
    }
    for (const a of plan.admins) await su.query('INSERT INTO app.platform_admins (user_id) VALUES ($1)', [a]);
    await su.query('COMMIT');
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
  const loaded = [];
  const failed = [];
  for (const c of plan.companies) {
    await su.query('BEGIN');
    try {
      await su.query('INSERT INTO app.company_groups (id, name) VALUES ($1, $2)', [c.group.id, c.group.name]);
      await su.query('INSERT INTO app.companies (id, group_id, name, base_currency, timezone, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [c.id, c.group.id, c.name, c.currency, c.timezone, c.owner]);
      await su.query('INSERT INTO app.activities (id, company_id, code, name, sector_key) VALUES ($1, $2, $3, $4, $5)', [c.activity.id, c.id, c.activity.code, c.activity.name, c.activity.sector]);
      for (const b of c.branches) {
        await su.query('INSERT INTO app.branches (id, company_id, code, name, status, is_default) VALUES ($1, $2, $3, $4, $5, $6)', [b.id, c.id, b.code, b.name, b.status, b.isDefault]);
        await su.query('INSERT INTO app.branch_activities (company_id, branch_id, activity_id) VALUES ($1, $2, $3)', [c.id, b.id, c.activity.id]);
      }
      for (const w of c.warehouses) {
        await su.query("INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind, status) VALUES ($1, $2, $3, $4, $5, 'sales', $6)", [w.id, c.id, w.home, w.code, w.name, w.status]);
        await su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1, $2, $3)', [c.id, w.home, w.id]);
      }
      for (const r of c.roles) {
        await su.query('INSERT INTO app.roles (id, company_id, key, name) VALUES ($1, $2, $3, $4)', [r.id, c.id, r.key, r.name]);
        for (const k of r.keys) await su.query('INSERT INTO app.role_permissions (role_id, permission_key) VALUES ($1, $2)', [r.id, k]);
        for (const l of r.limits) await su.query('INSERT INTO app.role_limits (role_id, limit_key, value) VALUES ($1, $2, $3)', [r.id, l.key, l.value]);
      }
      for (const m of c.memberships) {
        await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES ($1, $2, $3, 'active')", [m.id, c.id, m.user]);
        await su.query('INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by) VALUES ($1, $2, $3, $4, $5)', [m.grant.id, c.id, m.id, m.grant.role, c.owner]);
      }
      await su.query('COMMIT');
      loaded.push(c.id);
    } catch (err) {
      await su.query('ROLLBACK');
      failed.push({ company: c.id, code: err.code, constraint: err.constraint ?? null });
    }
  }
  return { loaded, failed };
}

/** المطابقة: أعداد، بصمات محتوى، علاقات، وقرار محرك v2 الفعلي لكل عضو × كل مفتاح من الـ43. */
export async function reconcile(su, v1, plan, loadedIds) {
  const issues = [];
  const loaded = new Set(loadedIds);
  const companies = plan.companies.filter((c) => loaded.has(c.id));
  const ids = companies.map((c) => c.id);
  const rows = async (sql, params = [ids]) => (await su.query(sql, params)).rows;

  // 1. الأعداد
  const want = {
    users: plan.users.length, credentials: plan.users.filter((u) => u.legacyHash).length, companies: companies.length,
    branches: companies.reduce((n, c) => n + c.branches.length, 0), warehouses: companies.reduce((n, c) => n + c.warehouses.length, 0),
    memberships: companies.reduce((n, c) => n + c.memberships.length, 0), roles: companies.reduce((n, c) => n + c.roles.length, 0),
  };
  const [got] = await rows(`SELECT (SELECT count(*) FROM app.users)::int AS users, (SELECT count(*) FROM app.password_credentials)::int AS credentials,
    (SELECT count(*) FROM app.companies WHERE id = ANY ($1))::int AS companies, (SELECT count(*) FROM app.branches WHERE company_id = ANY ($1))::int AS branches,
    (SELECT count(*) FROM app.warehouses WHERE company_id = ANY ($1))::int AS warehouses, (SELECT count(*) FROM app.company_memberships WHERE company_id = ANY ($1))::int AS memberships,
    (SELECT count(*) FROM app.roles WHERE company_id = ANY ($1))::int AS roles`);
  for (const k of Object.keys(want)) if (want[k] !== got[k]) issues.push({ kind: 'count', table: k, want: want[k], got: got[k] });

  // 2. بصمات المحتوى: ما في الخطة = ما في v2، صفاً صفاً
  const pairs = {
    companies: [companies.map((c) => [c.id, c.group.id, c.name, c.currency, c.timezone]), await rows('SELECT id, group_id, name, base_currency, timezone FROM app.companies WHERE id = ANY ($1)')],
    branches: [companies.flatMap((c) => c.branches.map((b) => [b.id, c.id, b.code, b.name, b.status, b.isDefault])), await rows('SELECT id, company_id, code, name, status, is_default FROM app.branches WHERE company_id = ANY ($1)')],
    warehouses: [companies.flatMap((c) => c.warehouses.map((w) => [w.id, c.id, w.home, w.code, w.name, w.status])), await rows('SELECT id, company_id, home_branch_id, code, name, status FROM app.warehouses WHERE company_id = ANY ($1)')],
    memberships: [companies.flatMap((c) => c.memberships.map((m) => [m.id, c.id, m.user, 'active'])), await rows('SELECT id, company_id, user_id, status FROM app.company_memberships WHERE company_id = ANY ($1)')],
    grants: [companies.flatMap((c) => c.memberships.map((m) => [m.grant.id, m.id, m.grant.role, null, null, null, null])),
      await rows('SELECT id, membership_id, role_id, branch_id, warehouse_id, register_id, activity_id FROM app.role_grants WHERE company_id = ANY ($1) AND revoked_at IS NULL')],
    users: [plan.users.map((u) => [u.id, u.name, u.identity, u.email]), await rows("SELECT u.id, u.display_name, i.id AS identity, i.subject FROM app.users u JOIN app.user_identities i ON i.user_id = u.id AND i.provider = 'email'", [])],
  };
  const hashes = {};
  for (const [k, [a, b]] of Object.entries(pairs)) {
    hashes[k] = digestOf(a);
    if (hashes[k] !== digestOf(b.map((r) => Object.values(r)))) issues.push({ kind: 'content', table: k });
  }

  // 3. علاقات: كل معرّف v1 لفرع أو مخزن باقٍ، ولكل شركة مالكها owner_id بمنح حي
  const v1Places = new Set([...v1.branches, ...v1.warehouses].filter((x) => loaded.has(x.project_id)).map((x) => x.id));
  const v2Places = new Set((await rows('SELECT id FROM app.branches WHERE company_id = ANY ($1) UNION ALL SELECT id FROM app.warehouses WHERE company_id = ANY ($1)')).map((r) => r.id));
  for (const id of v1Places) if (!v2Places.has(id)) issues.push({ kind: 'place_lost', id });
  const owners = await rows(`SELECT c.id, (SELECT array_agg(m.user_id) FROM app.role_grants g JOIN app.company_memberships m ON m.company_id = g.company_id AND m.id = g.membership_id
    WHERE g.company_id = c.id AND g.role_id = $2 AND g.revoked_at IS NULL) AS owners FROM app.companies c WHERE c.id = ANY ($1)`, [ids, TEMPLATE.owner]);
  const ownerOf = new Map(companies.map((c) => [c.id, c.owner]));
  for (const o of owners) if ((o.owners ?? []).join() !== ownerOf.get(o.id)) issues.push({ kind: 'owner', company: o.id, got: o.owners });

  // 4. القوالب كما في rbac.js + الزيادات المعلنة
  for (const role of ['manager', 'accountant', 'staff']) {
    const keys = (await rows('SELECT permission_key AS k FROM app.role_permissions WHERE role_id = $1 ORDER BY 1', [TEMPLATE[role]])).map((r) => r.k);
    if (keys.join() !== templateExpectation(role).join()) issues.push({ kind: 'template', role: TEMPLATE_KEY[role] });
  }

  // 5. لكل عضو: قرار v2 الفعلي = rbac.js لكل مفتاح من الـ43، والسقف نفسه، ولا زيادة إلا المعلنة
  let decisions = 0;
  for (const c of companies) {
    for (const m of c.memberships) {
      const keys = CANONICAL_PERMISSIONS.flatMap((k) => KEY_MAP[k].map((x) => [k, x]));
      const got2 = await rows(`SELECT k, app_private.decide($1, $2, NULL, k, NULL, NULL, NULL, NULL, false) = 'ok' AS ok FROM unnest($3::text[]) k`, [c.id, m.user, keys.map(([, x]) => x)]);
      const ok = new Map(got2.map((r) => [r.k, r.ok]));
      for (const [k, x] of keys) {
        decisions += 1;
        if (ok.get(x) !== m.v1Keys.includes(k)) issues.push({ kind: 'permission', company: c.id, user: m.user, v1: k, v2: x, want: m.v1Keys.includes(k) });
      }
      const held = (await rows(`SELECT DISTINCT rp.permission_key AS k FROM app.role_grants g JOIN app.role_permissions rp ON rp.role_id = g.role_id
        WHERE g.company_id = $1 AND g.membership_id = $2 AND g.revoked_at IS NULL`, [c.id, m.id])).map((r) => r.k);
      const extra = held.filter((k) => !m.keys.includes(k));
      const allowed = m.role === 'owner' ? null : m.grant.role === TEMPLATE[m.role] ? new Set((ADDITIONS[TEMPLATE_KEY[m.role]] ?? '').split(/\s+/)) : new Set();
      if (allowed && extra.some((k) => !allowed.has(k))) issues.push({ kind: 'extra', company: c.id, user: m.user, keys: extra.filter((k) => !allowed.has(k)) });
      if (m.keys.includes('pos.discount')) {
        const [{ v }] = await rows("SELECT app_private.limit_for($1, $2, $3, NULL, NULL, NULL, NULL)::float8 AS v", [c.id, m.user, DISCOUNT_MAX_PCT_KEY]);
        if (v !== m.discount) issues.push({ kind: 'discount', company: c.id, user: m.user, want: m.discount, got: v });
      }
    }
  }
  return { issues, want, got, hashes, decisions };
}

/** التشغيل كله. v1Client قراءة فقط؛ su على قاعدة v2 جديدة فارغة. */
export async function dryRun({ v1Client, su, localUsers, wrapLegacy }) {
  const v1 = { ...(await extract(v1Client)), localUsers };
  const catalog = (await su.query('SELECT key FROM app.permissions')).rows.map((r) => r.key);
  const { plan, report, digest } = planTransfer(v1, { catalog });
  const loadResult = await load(su, plan, { wrapLegacy });
  const check = await reconcile(su, v1, plan, loadResult.loaded);
  return {
    digest,
    source: { projects: v1.projects.length, members: v1.members.length, users: new Set([...v1.authUsers.map((u) => u.id), ...v1.profiles.map((p) => p.id)]).size, branches: v1.branches.length, warehouses: v1.warehouses.length },
    migrated: check.got, report, failed: loadResult.failed, issues: check.issues, hashes: check.hashes, decisions: check.decisions, plan,
  };
}
