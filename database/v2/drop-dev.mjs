// حذف قاعدة تطوير v2 (R3-01 §11). يرفض غير المحلي، وأي قاعدة فيها شركة خارج بذور الاختبار.
// node database/v2/drop-dev.mjs --db qayd_v2_dev --user postgres [--port 5432]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { assertLocalV2, connectLocal, parseArgs } from './migrate.mjs';

export const SEED_PREFIX = '00000000-0000-7000-8000-';

export async function dropDev(options) {
  assertLocalV2({ host: options.host || '127.0.0.1', database: options.database });
  const client = await connectLocal(options);
  try {
    // غير الـsuperuser يحجبه RLS فيرى صفراً كاذباً.
    const su = await client.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
    if (!su.rows[0].rolsuper) throw new Error('REFUSED_NOT_SUPERUSER');
    const { rows } = await client.query("SELECT to_regclass('app.companies') IS NOT NULL AS built");
    if (rows[0].built) {
      const real = await client.query('SELECT count(*)::int AS n FROM app.companies WHERE left(id::text, $1) <> $2', [SEED_PREFIX.length, SEED_PREFIX]);
      if (real.rows[0].n > 0) throw new Error(`REFUSED_HAS_DATA: ${real.rows[0].n}`);
    }
  } finally {
    await client.end();
  }
  const admin = new pg.Client({ host: options.host || '127.0.0.1', port: Number(options.port || 5432), user: options.user, database: 'postgres', ssl: false });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE ${admin.escapeIdentifier(options.database)}`);
    // الأدوار مشتركة: تُحذف مع آخر قاعدة v2 فقط، كلها أو لا شيء.
    const left = await admin.query("SELECT 1 FROM pg_database WHERE starts_with(datname, 'qayd_v2')");
    if (left.rowCount > 0) return [];
    const dropped = [];
    for (const role of ['qayd_migrator', 'qayd_app', 'qayd_worker', 'qayd_backup', 'qayd_support', 'qayd_auth', 'qayd_authz', 'qayd_ops', 'qayd_context', 'qayd_owner']) {
      await admin.query(`DROP ROLE IF EXISTS ${role}`);
      dropped.push(role);
    }
    return dropped;
  } finally {
    await admin.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify({ droppedRoles: await dropDev(parseArgs(process.argv.slice(2))) }));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
