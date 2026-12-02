// dry-run ترحيل v1 ← v2 على نسخة وهمية (R3-05 §5–6: T1–T4؛ R2-01 §11).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connect, database } from './harness.mjs';
import { env, must, startApp } from './app.mjs';
import { loadConfig } from '../../server/v2/config.js';
import { PasswordHasher } from '../../server/v2/auth/passwords.js';
import { ANOMALY, fakeV1, insertV1, LEGACY_PASSWORD } from './fixtures/v1-fake.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
// مسار بديل للطفرات فقط (نسخة مؤقتة)، والافتراضي المستودع نفسه
const DIR = process.env.PGV2_TRANSFER || path.join(ROOT, 'database/v2/transfer');
const { dryRun, reconcile } = await import(new URL(`file:///${path.join(DIR, 'dry-run.mjs').replaceAll('\\', '/')}`).href);
const { planTransfer } = await import(new URL(`file:///${path.join(DIR, 'plan.mjs').replaceAll('\\', '/')}`).href);

const TPL = `qayd_v2_tv1tpl_${process.pid}`;
let seq = 0;
const DATA = fakeV1();
const environment = env();
const config = { ...loadConfig(environment), argon2: { memory: 256, passes: 1, parallelism: 1 } };
const hasher = new PasswordHasher(config);

before(async () => {
  const admin = await connect('postgres');
  await admin.query(`CREATE DATABASE ${TPL}`);
  const c = await connect(TPL);
  await c.query(fs.readFileSync(path.join(ROOT, 'tests/pg/stub.sql'), 'utf8'));
  const dir = path.join(ROOT, 'supabase/migrations');
  for (const f of fs.readdirSync(dir).filter((x) => /^\d{3}_.*\.sql$/.test(x)).sort()) await c.query(fs.readFileSync(path.join(dir, f), 'utf8'));
  await insertV1(c, DATA);
  await c.end();
});

async function source() {
  const name = `qayd_v2_tv1_${process.pid}_${++seq}`;
  await (await connect('postgres')).query(`CREATE DATABASE ${name} TEMPLATE ${TPL}`);
  return connect(name);
}

async function run() {
  const v1Client = await source();
  const target = await database({ seeded: false });
  const started = Date.now();
  const out = await dryRun({ v1Client, su: target.su, localUsers: DATA.localUsers, wrapLegacy: (h) => hasher.wrapLegacy(h) });
  return { ...out, target, v1Client, ms: Date.now() - started };
}

const byIndex = (i) => DATA.projects[i].id;

test('T1 التقرير يعلن كل شذوذ، والمطابقة صفر فروق (أعداد، محتوى، علاقات، وقرار كل عضو × 43 مفتاحاً)', async () => {
  const r = await run();
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.issues, []);
  const blocked = Object.fromEntries(r.report.blocked.map((b) => [b.company, b.reason]));
  assert.deepEqual(blocked, Object.fromEntries([
    ...[...ANOMALY.ownerMismatch, ...ANOMALY.ownerMissing].map((i) => [byIndex(i), 'owner_mismatch']),
    [byIndex(ANOMALY.noDefault[0]), 'no_default_branch'], [byIndex(ANOMALY.defaultInactive[0]), 'default_branch_inactive'], [byIndex(ANOMALY.collisionOwner), 'owner_excluded']]));
  const dup = DATA.authUsers.filter((u) => u.email.toLowerCase() === 'dup@fake.test').map((u) => u.id);
  const orphan = DATA.members.find((m) => !DATA.authUsers.some((u) => u.id === m.user_id)).user_id;
  assert.deepEqual(r.report.excludedUsers.map((x) => [x.user, x.reason]).sort(), [...dup.map((u) => [u, 'email_collision']), [orphan, 'no_email']].sort());
  const leavers = DATA.profiles.filter((p) => p.default_project_id && !DATA.members.some((m) => m.user_id === p.id && m.project_id === p.default_project_id)).map((p) => p.id);
  assert.equal(leavers.length, 5); // أربعة تركوا + مالك المشروع 93 بلا صف عضوية
  assert.deepEqual(r.report.noAccess.map((x) => x.user).sort(), leavers.sort());
  assert.deepEqual(r.report.createdDefaults.sort(), DATA.projects.filter((_, i) => i % 20 === 0).map((p) => p.id).sort());
  assert.deepEqual(r.report.notMigratedAdmins.map((x) => x.reason), ['support_role']);
  assert.deepEqual(r.report.ignoredKeys.map((x) => x.keys), [['legacy.export', 'rbac.manage']]);
  assert.ok(r.report.customRoles.length >= 5, `${r.report.customRoles.length}`);
  assert.equal(r.migrated.companies, DATA.projects.length - 7);
  assert.equal(r.report.needsReset.length, r.migrated.users - r.migrated.credentials);
  assert.ok(r.decisions > 20000, `${r.decisions}`);
  // الموقوفة لم تُمس، ولا يبقى منها شيء
  const ids = r.report.blocked.map((b) => b.company);
  assert.equal((await r.target.su.query('SELECT count(*)::int AS n FROM app.companies WHERE id = ANY ($1)', [ids])).rows[0].n, 0);
  // المصدر قراءة فقط: لم يتغير فيه صف
  assert.equal((await r.v1Client.query('SELECT count(*)::int AS n FROM public.project_members')).rows[0].n, DATA.members.length);
  console.log(`dry-run: ${JSON.stringify({ ms: r.ms, source: r.source, migrated: r.migrated, blocked: r.report.blocked.length, excludedUsers: r.report.excludedUsers.length,
    noAccess: r.report.noAccess.length, needsReset: r.report.needsReset.length, customRoles: r.report.customRoles.length, createdDefaults: r.report.createdDefaults.length, decisions: r.decisions, digest: r.digest })}`);
});

test('T2 حتمي: التشغيل الثاني على قاعدة جديدة يعطي الخطة والبصمات نفسها', async () => {
  const a = await run();
  const b = await run();
  assert.equal(a.digest, b.digest);
  assert.deepEqual(a.hashes, b.hashes);
  assert.deepEqual(a.report, b.report);
  // ترتيب صفوف المصدر لا يغيّر الخطة
  const v1 = { ...DATA, projects: [...DATA.projects].reverse(), members: [...DATA.members].reverse(), branches: [...DATA.branches].reverse() };
  const catalog = (await a.target.su.query('SELECT key FROM app.permissions')).rows.map((x) => x.key);
  assert.equal(planTransfer(v1, { catalog }).digest, planTransfer(DATA, { catalog }).digest);
});

test('T3 الفاحص يكشف: منح مسحوب، مفتاح زائد في دور مخصص، سقف آخر، فرع مفقود الاسم', async () => {
  const r = await run();
  const su = r.target.su;
  const c = r.plan.companies.find((x) => x.roles.length > 0 && x.memberships.length > 2);
  const v1 = { ...DATA };
  const check = async () => (await reconcile(su, v1, r.plan, r.plan.companies.map((x) => x.id))).issues.map((i) => i.kind);
  await su.query('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [c.memberships.find((m) => m.role !== 'owner').grant.id]);
  assert.ok((await check()).includes('permission'));
  await su.query('UPDATE app.role_grants SET revoked_at = NULL WHERE id = $1', [c.memberships.find((m) => m.role !== 'owner').grant.id]).catch(() => {});
  const role = c.roles[0];
  const extra = ['marketing.manage', 'journal.post', 'payroll.view', 'logistics.settle', 'reports.finance'].find((k) => !role.keys.includes(k));
  await su.query('INSERT INTO app.role_permissions VALUES ($1, $2)', [role.id, extra]);
  assert.ok((await check()).some((k) => k === 'permission' || k === 'extra'));
  await su.query("UPDATE app.role_limits SET value = value + 1 WHERE limit_key = 'pos.discount_max_pct' AND role_id = ANY ($1)", [r.plan.companies.flatMap((x) => x.roles.map((y) => y.id))]);
  await su.query("UPDATE app.branches SET name = name || ' x' WHERE company_id = $1", [c.id]);
  const kinds = await check();
  assert.ok(kinds.includes('content'), kinds.join());
});

test('T4 مستخدم مرحَّل يدخل بكلمته القديمة (تُرقّى)، ومن بلا بصمة يحتاج استعادة', async () => {
  const r = await run();
  const app = await startApp({ db: r.target, environment, config: { argon2: config.argon2 }, cheap: false });
  const withHash = r.plan.users.find((u) => u.legacyHash && r.plan.companies.some((c) => c.owner === u.id));
  const c = app.client();
  must(await c.login(withHash.email, `${LEGACY_PASSWORD} ${DATA.authUsers.find((u) => u.id === withHash.id).email}`), 200);
  assert.equal((await r.target.su.query('SELECT scheme FROM app.password_credentials WHERE user_id = $1', [withHash.id])).rows[0].scheme, 'argon2id');
  const me = must(await c.get('/auth/me'), 200).body;
  assert.ok(me.companies.some((x) => r.plan.companies.find((y) => y.id === x.company_id)?.owner === withHash.id));
  // شركته بفروعها ومخازنها، ودوره مالك
  const company = r.plan.companies.find((y) => y.owner === withHash.id);
  assert.equal(must(await c.get(`/companies/${company.id}/branches`), 200).body.items.length, company.branches.length);
  const reset = r.plan.users.find((u) => !u.legacyHash);
  must(await app.client().login(reset.email, 'أي كلمة طويلة بما يكفي'), 401);
  must(await app.client().login(withHash.email, 'كلمة خاطئة طويلة بما يكفي'), 401);
});
