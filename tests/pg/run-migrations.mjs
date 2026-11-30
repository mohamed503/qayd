import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTempPgCluster, listMigrationFiles } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const STUB_PATH = path.join(__dirname, 'stub.sql');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
const BEHAVIOR_DIR = path.join(__dirname, 'behavior');

// عيوب معروفة في مخطط تقرر استبداله (PLAN_OF_RECORD): تُثبت ولا تُرقّع
const KNOWN_DEFECTS = { 'b1_f2.sql': { id: 'F2', pattern: /record "new" has no field "referred_by"/ } };

async function main() {
  const cluster = await createTempPgCluster({ prefix: 'mig' });
  let failed = false;

  try {
    cluster.createDatabase('qayd_test_tpl');

    try {
      cluster.psqlFile(STUB_PATH, { db: 'qayd_test_tpl', relName: 'stub.sql' });
      console.log('OK stub.sql');
    } catch (err) {
      console.error(`FAIL stub.sql :: ${(err.stderr || err.message || '').trim()}`);
      process.exitCode = 1;
      return;
    }

    const migrations = listMigrationFiles(MIGRATIONS_DIR);
    for (const file of migrations) {
      try {
        cluster.psqlFile(path.join(MIGRATIONS_DIR, file), {
          db: 'qayd_test_tpl',
          relName: `migrations/${file}`,
        });
        console.log(`OK ${file}`);
      } catch (err) {
        console.error(`FAIL ${file} :: ${(err.stderr || err.message || '').trim()}`);
        process.exitCode = 1;
        return;
      }
    }

    const behaviorFiles = fs.existsSync(BEHAVIOR_DIR)
      ? fs.readdirSync(BEHAVIOR_DIR).filter((f) => f.endsWith('.sql')).sort()
      : [];

    for (let i = 0; i < behaviorFiles.length; i++) {
      const bf = behaviorFiles[i];
      const testDb = `qayd_beh_${i}`;
      cluster.createDatabase(testDb, { template: 'qayd_test_tpl' });
      try {
        cluster.psqlFile(path.join(BEHAVIOR_DIR, bf), {
          db: testDb,
          relName: `behavior/${bf}`,
        });
        if (KNOWN_DEFECTS[bf]) { console.error(`FAIL ${bf} :: known defect no longer reproduces; update KNOWN_DEFECTS`); failed = true; }
        else console.log(`OK ${bf}`);
      } catch (err) {
        const msg = (err.stderr || err.message || '').trim().split(/\r?\n/)[0];
        const known = KNOWN_DEFECTS[bf];
        if (known && known.pattern.test(msg)) console.log(`KNOWN-DEFECT ${known.id} REPRODUCED ${bf}`);
        else { console.error(`FAIL ${bf} :: ${msg}`); failed = true; }
      } finally {
        cluster.dropDatabase(testDb);
      }
    }

    if (failed) {
      process.exitCode = 1;
    }
  } finally {
    cluster.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
