// يقيم عنقود PostgreSQL 16 مؤقتاً، يبني قالب v2، ثم يشغّل الاختبارات. المسارات نسبية بـ cwd لأن المسار عربي.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTempPgCluster, cleanEnv } from '../pg/lib.mjs';
import { migrate } from '../../database/v2/migrate.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const BOOT = path.join(ROOT, 'database/v2/bootstrap');
const perf = process.argv.find((x) => x.startsWith('--perf'));
const only = perf ? undefined : process.argv[2];

const cluster = await createTempPgCluster({ prefix: 'v2',
  // نحو 170 قاعدة مؤقتة: كل DROP DATABASE يفرض checkpoint يزامنها كلها على القرص. لا اختبار يعيد تشغيل الخادم؛ والقياس يبقى بـfsync.
  options: perf ? '' : '-c fsync=off' });
let status = 1;
try {
  cluster.psqlFile(path.join(BOOT, '01_roles.sql'));
  cluster.psqlFile(path.join(BOOT, '01_roles.sql')); // قابل للإعادة
  cluster.createDatabase('qayd_v2_tpl');
  cluster.psqlFile(path.join(BOOT, '02_database.sql'), { db: 'qayd_v2_tpl' });
  cluster.psqlFile(path.join(BOOT, '02_database.sql'), { db: 'qayd_v2_tpl' });
  const applied = await migrate({ port: cluster.port, database: 'qayd_v2_tpl', dir: process.env.PGV2_MIGRATIONS });
  console.log(`migrations: ${applied.join(', ')}`);
  const files = perf ? [{ '--perf-auth': 'perf-auth.mjs', '--perf-authz': 'perf-authz.mjs', '--perf-envelope': 'perf-envelope.mjs', '--perf-stock': 'perf-stock.mjs', '--perf-ledger': 'perf-ledger.mjs', '--perf-sales': '../perf/sales-gate.mjs' }[perf] ?? 'perf.mjs'] : fs.readdirSync(HERE).filter((f) => f.endsWith('.test.mjs') && (!only || f.startsWith(only))).sort();
  const args = perf ? files : ['--test', '--test-concurrency=1', '--test-timeout=120000', '--test-reporter=spec', ...files];
  const r = spawnSync(process.execPath, args, {
    cwd: HERE,
    stdio: 'inherit',
    env: cleanEnv({ PGV2_PORT: String(cluster.port), PGV2_BIN: cluster.pg.binDir, PGV2_LOG: path.join(cluster.workDir, 'pg.log'), PGV2_TMP: cluster.workDir,
      // طفرات dry-run على نسخة مؤقتة (R3-5)
      ...(process.env.PGV2_TRANSFER ? { PGV2_TRANSFER: process.env.PGV2_TRANSFER } : {}) }),
  });
  status = r.status ?? 1;
  if (!perf && !only) {
    // حذف آخر قاعدة يحذف الأدوار كلها (R3-01 §11)
    const leftovers = cluster.psql("SELECT datname FROM pg_database WHERE starts_with(datname, 'qayd_v2_t') AND datname <> 'qayd_v2_tpl'", { tuplesOnly: true });
    for (const db of leftovers.split(/\s+/).filter(Boolean)) cluster.dropDatabase(db);
    const { dropDev } = await import('../../database/v2/drop-dev.mjs');
    const dropped = await dropDev({ port: cluster.port, database: 'qayd_v2_tpl', user: 'postgres' });
    const rest = cluster.psql("SELECT count(*) FROM pg_roles WHERE rolname LIKE 'qayd%'", { tuplesOnly: true }).trim();
    console.log(`rollback: dropped ${dropped.length} roles, remaining ${rest}`);
    if (dropped.length !== 10 || rest !== '0') status = 1;
  }
} catch (err) {
  status = 1;
  console.error(err);
} finally {
  cluster.stop();
}
process.exit(status);
