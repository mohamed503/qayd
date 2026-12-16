import crypto from 'node:crypto';
import fs from 'node:fs';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const PORT = Number(process.env.PGV2_PORT);
if (!PORT) throw new Error('run through: npm run test:pg2');
export const HOST = '127.0.0.1';
const fixture = (f) => fs.readFileSync(fileURLToPath(new URL(`./fixtures/${f}`, import.meta.url)), 'utf8');

export const token = (name) => crypto.createHash('sha256').update(`seed-token:${name}`).digest();
export const uid = (n) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
// n: شركة 1..3؛ انظر fixtures/seed.sql
export const ID = {
  company: (n) => uid(n * 1000),
  branch: (n, i = 1) => uid(n * 1000 + 10 + i),
  activity: (n, i = 1) => uid(n * 1000 + 20 + i),
  warehouse: (n, i = 1) => uid(n * 1000 + 30 + i), // 1,2 مبيعات لفرعيهما، 3 مركزي، 4 تالف
  register: (n, i = 1) => uid(n * 1000 + 40 + i),
  user: (n) => uid(900000 + n),
};
export const TABLES = ['companies', 'activities', 'branches', 'branch_activities', 'warehouses', 'branch_warehouses', 'pos_registers'];

const open = [];
export async function connect(database, user = 'postgres') {
  const c = new pg.Client({ host: HOST, port: PORT, user, database, ssl: false });
  c.on('error', () => {});
  await c.connect();
  open.push(c);
  return c;
}
export function pool(database, options = {}) {
  const p = new pg.Pool({ host: HOST, port: PORT, user: 'qayd_app', database, ssl: false, max: 4, ...options });
  p.on('error', () => {});
  open.push(p);
  return p;
}

/** إدراج شركات كثيرة بلا مالك ولا فرع افتراضي (قياس وخطط فقط). */
export const BULK = `ALTER TABLE app.companies DISABLE TRIGGER t90_owner_new; ALTER TABLE app.companies DISABLE TRIGGER t91_default_new;
  ALTER TABLE app.branches DISABLE TRIGGER t91_default;`;
export const ROLE = Object.fromEntries(['owner', 'company_manager', 'branch_manager', 'accountant', 'cashier', 'warehouse_keeper', 'reservations_officer', 'courier_settler', 'purchasing_officer'] // R6-4C: + مسؤول المشتريات (…009)
  .map((k, i) => [k, `00000000-0000-7000-9000-00000000000${i + 1}`]));

/** u2 مالك ثانٍ لشركة 1، فيُوقَف u1 بلا كسر «آخر مالك». */
export const secondOwner = (su) => su.query(`INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by) VALUES ('${uid(1062)}', '${ID.company(1)}', '${uid(1052)}', '${ROLE.owner}', '${ID.user(1)}')`);

let seq = 0;
const created = [];
const RUN = crypto.randomBytes(4).toString('hex');
/** قاعدة جديدة من القالب؛ seeded: مع البذور. */
export async function database({ seeded = true, template = 'qayd_v2_tpl', bare = false, direct = false } = {}) {
  // ويندوز يعيد أرقام العمليات: جزء عشوائي يمنع تصادم ملف اختبار مع قواعد ملف سابق لم تُحذف بعد
  const name = `qayd_v2_t${process.pid}_${RUN}_${++seq}`;
  created.push(name);
  const admin = await connect('postgres');
  await admin.query(`CREATE DATABASE ${name}${bare ? '' : ` TEMPLATE ${template}`}`);
  const boot = fs.readFileSync(fileURLToPath(new URL('../../database/v2/bootstrap/02_database.sql', import.meta.url)), 'utf8');
  const su = await connect(name);
  await su.query(boot); // امتيازات القاعدة لا تُنسخ مع القالب
  if (seeded && !bare) {
    await su.query(fixture('seed.sql'));
    for (const [t, u] of [['u1', 1], ['u2', 2], ['revoked', 1]]) {
      await su.query(`INSERT INTO app.sessions (id, token_hash, user_id, pending_mfa, expires_at, revoked_at, revoke_reason)
        VALUES ($3, $1, $2, false, now() + interval '7 days', CASE WHEN $4::boolean THEN now() END, CASE WHEN $4::boolean THEN 'test' END)`,
        [crypto.createHash('sha256').update(token(t)).digest(), ID.user(u), uid(950000 + (t === 'revoked' ? 9 : u)), t === 'revoked']);
    }
  }
  // direct: جدار RLS وحده (الدفاع الثاني)؛ التطبيق الحقيقي بلا SELECT.
  if (direct) await su.query(`GRANT SELECT ON ${TABLES.map((t) => `app.${t}`).join(', ')} TO qayd_app`);
  return { name, su };
}

after(async () => {
  for (const c of open.reverse()) await c.end().catch(() => {});
  // قواعد هذا الملف تُحذف في آخره، فلا تتراكم عبر الحزمة كلها على القرص (أكثر من 10GB في التشغيل الكامل).
  if (!created.length) return;
  const admin = new pg.Client({ host: HOST, port: PORT, user: 'postgres', database: 'postgres', ssl: false });
  admin.on('error', () => {});
  try {
    await admin.connect();
    for (const name of created) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
  } finally {
    await admin.end().catch(() => {});
  }
});

export async function fails(promise, code, constraint) {
  try {
    await promise;
  } catch (err) {
    if (code && err.code !== code) throw new Error(`expected ${code}, got ${err.code}: ${err.message}`);
    if (constraint && err.constraint !== constraint) throw new Error(`expected ${constraint}, got ${err.constraint}`);
    return err;
  }
  throw new Error(`expected failure ${code || ''}`);
}

/** معاملة بسياق على اتصال مفتوح. */
export async function inContext(client, tok, company, fn) {
  await client.query('BEGIN');
  try {
    await client.query('SELECT * FROM app.begin_context($1, $2)', [tok, company]);
    return await fn();
  } finally {
    await client.query('ROLLBACK');
  }
}

export const count = async (c, table) => (await c.query(`SELECT count(*)::int AS n FROM app.${table}`)).rows[0].n;
