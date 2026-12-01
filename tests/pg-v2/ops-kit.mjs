// أدوات اختبارات الغلاف: معرّفات UUIDv7، تنفيذ أمر بلا HTTP، أمر بيع تجريبي (مجال وهمي)، وحقن أعطال.
import crypto from 'node:crypto';
import { COMMANDS } from '../../server/v2/commands/registry.js';
import { runCommand } from '../../server/v2/commands/run.js';
import { ID, ROLE, secondOwner, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';

/** UUIDv7 بوقت معلن. */
export function v7(at = Date.now()) {
  const b = crypto.randomBytes(16);
  b.writeUIntBE(at, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const SALE = { scope: 'company', version: 1, needsVersion: false };
/** أمر بيع تجريبي: كمية صف واحد، مستند برقم، تدقيق، outbox. ليس مجال المنتج (R4–R6). */
export const TEST_SALE = `
  CREATE SCHEMA test_domain;
  CREATE TABLE test_domain.stock (company_id uuid PRIMARY KEY, qty int NOT NULL CHECK (qty >= 0));
  CREATE TABLE test_domain.docs (id uuid PRIMARY KEY, company_id uuid NOT NULL, operation_id uuid NOT NULL, no bigint NOT NULL, qty int NOT NULL);
  CREATE TABLE test_domain.knobs (k text PRIMARY KEY, v text);
  CREATE SEQUENCE test_domain.tries;
  CREATE FUNCTION test_domain.late() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
  CREATE CONSTRAINT TRIGGER zz_late AFTER INSERT ON test_domain.docs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_domain.late();
  GRANT USAGE ON SCHEMA test_domain TO qayd_owner; GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA test_domain TO qayd_owner; GRANT USAGE ON SEQUENCE test_domain.tries TO qayd_owner;
  INSERT INTO app.outbox_topics VALUES ('test.receipt', 'retry_once', 8), ('test.money', 'review', 8);
  INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, payload_keys) VALUES ('test.sale', 1, 'company', 'do_test_sale', 'pos.sell', 'payload', 'normal', '{branch,qty,reason}');
  SET ROLE qayd_owner;
  CREATE FUNCTION app_private.do_test_sale(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $f$
  DECLARE v uuid := app_private.new_id(); k text;
  BEGIN
    PERFORM app_private.require('pos.sell', (p ->> 'branch')::uuid);
    SELECT x.v INTO k FROM test_domain.knobs x WHERE x.k = 'mode';
    IF k = 'divide' THEN PERFORM 1 / (p ->> 'qty')::int * 0 / 0; END IF;
    IF k = 'check' THEN UPDATE test_domain.stock SET qty = -1 WHERE company_id = app.company_id(); END IF;
    IF k = 'retry' AND nextval('test_domain.tries') % 3 <> 0 THEN RAISE EXCEPTION 'again' USING ERRCODE = '40001'; END IF;
    IF k = 'always' THEN PERFORM nextval('test_domain.tries'); RAISE EXCEPTION 'again' USING ERRCODE = '40P01'; END IF;
    IF k = 'noaudit' THEN RETURN app_private.res('doc', v); END IF;
    UPDATE test_domain.stock SET qty = qty - (p ->> 'qty')::int WHERE company_id = app.company_id() AND qty >= (p ->> 'qty')::int;
    IF NOT FOUND THEN RAISE EXCEPTION 'short' USING ERRCODE = 'QDSTA'; END IF;
    INSERT INTO test_domain.docs VALUES (v, app.company_id(), p_op, app_private.next_document_no((p ->> 'branch')::uuid, 'invoice', 2026), (p ->> 'qty')::int);
    PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'test_sale', v);
    PERFORM app_private.enqueue(app.company_id(), 'test.receipt', 'doc:' || v, v, p_op);
    IF k = 'failsome' AND random() < 0.4 THEN RAISE EXCEPTION 'late failure' USING ERRCODE = 'QDSTA'; END IF;
    RETURN app_private.res('doc', v, 1);
  END $f$;
  RESET ROLE;`;

/** شركة 1 بمالك u1 (بذرة) وخادم، وأمر بيع تجريبي برصيد. */
export async function shop({ stock = 1000, ...opts } = {}) {
  const app = await startApp(opts);
  await app.su.query(TEST_SALE);
  await app.su.query('INSERT INTO test_domain.stock VALUES ($1, $3), ($2, $3)', [ID.company(1), ID.company(2), stock]);
  await app.su.query('UPDATE app.sessions SET reauth_at = now() WHERE id = $1', [uid(950001)]);
  const token = (n) => crypto.createHash('sha256').update(`seed-token:${n}`).digest();
  const calls = [];
  Object.assign(app, {
    mode: (v) => app.su.query("INSERT INTO test_domain.knobs VALUES ('mode', $1) ON CONFLICT (k) DO UPDATE SET v = $1", [v]),
    sale: ({ op = v7(), qty = 1, n = 1, as = 'u1', pool = app.pool, branch = ID.branch(n), payload, log = (x) => calls.push(x), occurredAt } = {}) => runCommand({ pool, log },
      { type: 'test.sale', command: SALE, token: Buffer.isBuffer(as) ? as : token(as), companyId: ID.company(n), body: { operationId: op, version: 1, payload: payload ?? { branch, qty }, occurredAt }, requestId: crypto.randomUUID() }),
    /** أمر حقيقي بلا HTTP */
    cmd: (type, payload, { op = v7(), expected, n = 1, as = 'u1', pool = app.pool } = {}) => runCommand({ pool, log: (x) => calls.push(x) },
      { type, command: COMMANDS[type], token: Buffer.isBuffer(as) ? as : token(as), companyId: ID.company(n), body: { operationId: op, version: 1, payload, expectedVersion: expected }, requestId: crypto.randomUUID() }),
    calls,
    count: async (t, where = 'true') => (await app.su.query(`SELECT count(*)::int AS n FROM ${t.includes('.') ? t : `app.${t}`} WHERE ${where}`)).rows[0].n,
    qty: async (n = 1) => (await app.su.query('SELECT qty FROM test_domain.stock WHERE company_id = $1', [ID.company(n)])).rows[0].qty,
  });
  return app;
}

/** كل جدول تمسه الأوامر: عدداً ومحتوى. */
export async function snapshot(su) {
  const out = {};
  const tables = (await su.query(`SELECT c.oid::regclass::text AS t FROM pg_class c WHERE c.relkind = 'r' AND (c.relnamespace = 'test_domain'::regnamespace OR (c.relnamespace = 'app'::regnamespace
    AND c.relname IN ('operations','account_operations','audit_events','audit_changes','outbox','document_counters','role_grants','roles','role_permissions','role_limits','company_memberships','invitations','invitation_grants','companies','security_events')))`)).rows;
  for (const { t } of tables) out[t] = (await su.query(`SELECT md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM ${t} x`)).rows[0].h;
  return out;
}

export const SABOTAGE = `
  CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom' USING ERRCODE = 'P0001'; END $$;
  CREATE FUNCTION public.die() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); PERFORM pg_sleep(1); RETURN NULL; END $$;`;

/** عضو جديد بجلسة HTTP وصلاحية. */
export async function person(app, role, { n = 1, scope = {}, mfa = false, fresh = true } = {}) {
  const c = await app.user(`p${crypto.randomUUID().slice(0, 8)}@x.test`);
  if (n) {
    await app.member(c.id, n);
    if (role) c.grantId = await app.grant(c.id, n, ROLE[role] ?? role, scope);
    c.membership = (await app.su.query('SELECT id FROM app.company_memberships WHERE user_id = $1 AND company_id = $2', [c.id, ID.company(n)])).rows[0].id;
  }
  await app.su.query('UPDATE app.sessions SET reauth_at = CASE WHEN $2 THEN now() END, mfa_at = CASE WHEN $3 THEN now() END WHERE user_id = $1', [c.id, fresh, mfa]);
  c.run = (type, payload, { op = v7(), expected, company = ID.company(n || 1), status, ...extra } = {}) => c.post(COMMANDS[type].scope === 'company' ? `/companies/${company}/commands/${type}` : `/account/commands/${type}`,
    { operationId: op, version: 1, payload, ...(expected === undefined ? {} : { expectedVersion: expected }), ...extra }).then((r) => (status ? must(r, status) : r));
  return c;
}

export { secondOwner };
