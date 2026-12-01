// مشغّل ترحيلات v2 (R3-01 §3). محلي فقط؛ لا يقرأ .env ولا متغيرات Supabase.
// node database/v2/migrate.mjs <up|ensure-key|rotate-key|purge-keys|post-restore|purge-auth|seal-audit|verify-audit> --db qayd_v2_dev [--port 5432] [--host 127.0.0.1] [--user qayd_migrator]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const LOCK_KEY = '7234001001';

export function assertLocalV2({ host, database }) {
  if (!LOCAL_HOSTS.has(host)) throw new Error(`REFUSED_HOST: ${host}`);
  if (!/^qayd_v2[a-z0-9_]*$/.test(String(database))) throw new Error(`REFUSED_DATABASE: ${database}`);
}

export async function connectLocal({ host = '127.0.0.1', port = 5432, user = 'qayd_migrator', database, password }) {
  assertLocalV2({ host, database });
  const client = new pg.Client({ host, port: Number(port), user, database, password, ssl: false });
  await client.connect();
  return client;
}

export function readMigrations(dir = MIGRATIONS_DIR) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  return files.map((file, i) => {
    const m = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(file);
    if (!m || Number(m[1]) !== i + 1) throw new Error(`MIGRATION_SEQUENCE: ${file}`);
    const sql = fs.readFileSync(path.join(dir, file), 'utf8').replaceAll('\r\n', '\n');
    if (/^\s*(BEGIN|COMMIT|ROLLBACK|START TRANSACTION|END)\s*;/im.test(sql.replace(/\$\$[\s\S]*?\$\$/g, ''))) {
      throw new Error(`MIGRATION_TRANSACTION_CONTROL: ${file}`);
    }
    return { version: i + 1, file, sql, sha256: crypto.createHash('sha256').update(sql).digest('hex') };
  });
}

export async function migrate(options) {
  const migrations = readMigrations(options.dir);
  const client = await connectLocal(options);
  const applied = [];
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [LOCK_KEY]);
    await client.query(`
      BEGIN;
      SET LOCAL ROLE qayd_owner;
      CREATE SCHEMA IF NOT EXISTS app_migrations;
      CREATE TABLE IF NOT EXISTS app_migrations.ledger (
        version integer PRIMARY KEY, name text NOT NULL, sha256 text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now());
      GRANT USAGE ON SCHEMA app_migrations TO qayd_migrator, qayd_backup;
      GRANT SELECT ON app_migrations.ledger TO qayd_migrator, qayd_backup;
      COMMIT;`);
    const { rows } = await client.query('SELECT version, name, sha256 FROM app_migrations.ledger ORDER BY version');
    for (const [i, row] of rows.entries()) {
      const m = migrations[i];
      if (!m || row.version !== m.version || row.name !== m.file) throw new Error(`LEDGER_MISMATCH: ${row.name}`);
      if (row.sha256 !== m.sha256) throw new Error(`MIGRATION_CHANGED: ${m.file}`);
    }
    for (const m of migrations.slice(rows.length)) {
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('SET LOCAL ROLE qayd_owner');
        await client.query('INSERT INTO app_migrations.ledger (version, name, sha256) VALUES ($1, $2, $3)', [m.version, m.file, m.sha256]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`MIGRATION_FAILED: ${m.file}: ${err.message}`, { cause: err });
      }
      applied.push(m.file);
    }
  } finally {
    await client.end();
  }
  return applied;
}

const COMMANDS = {
  'ensure-key': ['qayd_context', 'app_private.ensure_context_key()'],
  'rotate-key': ['qayd_context', 'app_private.rotate_context_key()'],
  'purge-keys': ['qayd_context', 'app_private.purge_context_keys()'],
  'post-restore': ['qayd_auth', 'app_private.post_restore()'], // إلزامي بعد كل استعادة (R3-02 H9)
  'purge-auth': ['qayd_auth', 'app_private.purge_auth()'],
  'seal-audit': ['qayd_ops', 'app_private.seal_audit()'],
  'verify-audit': ['qayd_ops', 'app_private.verify_audit()'], // خلاصته تُحفظ خارج القاعدة مع كل نسخة
};

export async function adminCommand(command, options) {
  const [role, call] = COMMANDS[command] || [];
  if (!call) throw new Error(`UNKNOWN_COMMAND: ${command}`);
  const client = await connectLocal(options);
  try {
    await client.query(`SET ROLE ${role}`);
    const { rows } = await client.query(`SELECT ${call}::text AS result`);
    return rows[0].result;
  } finally {
    await client.end();
  }
}

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = { '--db': 'database', '--port': 'port', '--host': 'host', '--user': 'user' }[argv[i]];
    if (!key || argv[i + 1] === undefined) throw new Error(`BAD_ARGUMENT: ${argv[i]}`);
    out[key] = argv[i + 1];
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command = 'up', ...rest] = process.argv.slice(2);
  try {
    const options = parseArgs(rest);
    const result = command === 'up' ? await migrate(options) : await adminCommand(command, options);
    console.log(JSON.stringify({ command, result }));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
