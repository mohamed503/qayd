import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cleanEnv } from '../pg/lib.mjs';
import { contextKey, migrate, MIGRATIONS_DIR, readMigrations } from '../../database/v2/migrate.mjs';
import { dropDev } from '../../database/v2/drop-dev.mjs';
import { connect, count, database, fails, HOST, inContext, PORT, token, uid, ID, TABLES } from './harness.mjs';

const copyDir = (label) => {
  const dir = path.join(process.env.PGV2_TMP, `mig_${label}`);
  fs.cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  return dir;
};

test('T24 المشغّل: تكرار، تزامن، تعديل، فشل، ورفض غير المحلي', async () => {
  for (const host of ['db.example.com', '10.0.0.1', '127.0.0.1.evil.com', '']) await assert.rejects(migrate({ host, database: 'qayd_v2_x' }), /REFUSED_HOST/);
  for (const db of ['postgres', 'app', 'qayd', 'x_qayd_v2', 'qayd_v2;drop', undefined]) await assert.rejects(migrate({ port: PORT, database: db }), /REFUSED_DATABASE/);

  const { name, su } = await database({ bare: true });
  const o = { port: PORT, database: name };
  const files = readMigrations().map((m) => m.file);
  const both = await Promise.all([migrate(o), migrate(o)]);
  assert.deepEqual(both.flat().sort(), files);
  assert.deepEqual(await migrate(o), []);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app_migrations.ledger')).rows[0].n, files.length);

  const changed = copyDir('changed');
  fs.appendFileSync(path.join(changed, files[1]), '\n-- x\n');
  await assert.rejects(migrate({ ...o, dir: changed }), /MIGRATION_CHANGED/);
  const missing = copyDir('missing');
  fs.rmSync(path.join(missing, files.at(-1)));
  await assert.rejects(migrate({ ...o, dir: missing }), /LEDGER_MISMATCH/);
  const gap = copyDir('gap');
  fs.rmSync(path.join(gap, files[0]));
  await assert.rejects(migrate({ ...o, dir: gap }), /MIGRATION_SEQUENCE/);
  const tx = copyDir('tx');
  fs.writeFileSync(path.join(tx, `000${files.length + 1}_tx.sql`), 'SELECT 1;\nCOMMIT;\n');
  await assert.rejects(migrate({ ...o, dir: tx }), /MIGRATION_TRANSACTION_CONTROL/);
  // نهايات الأسطر لا تغيّر البصمة
  const crlf = copyDir('crlf');
  for (const f of files) fs.writeFileSync(path.join(crlf, f), fs.readFileSync(path.join(crlf, f), 'utf8').replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'));
  assert.deepEqual(await migrate({ ...o, dir: crlf }), []);

  const bad = copyDir('bad');
  fs.writeFileSync(path.join(bad, `000${files.length + 1}_bad.sql`), 'SET LOCAL ROLE qayd_owner; CREATE TABLE app.half (id int); SELECT 1/0;');
  await assert.rejects(migrate({ ...o, dir: bad }), /MIGRATION_FAILED/);
  assert.equal((await su.query("SELECT to_regclass('app.half') AS t")).rows[0].t, null);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app_migrations.ledger')).rows[0].n, files.length);

  // drop-dev
  const seeded = await database();
  await seeded.su.query(`INSERT INTO app.companies (id, group_id, name, base_currency, timezone) VALUES (gen_random_uuid(), '${uid(1)}', 'حقيقية', 'LYD', 'Africa/Tripoli')`);
  await assert.rejects(dropDev({ port: PORT, database: seeded.name, user: 'postgres' }), /REFUSED_HAS_DATA/);
  await assert.rejects(dropDev({ port: PORT, database: seeded.name, user: 'qayd_migrator' }), /REFUSED_NOT_SUPERUSER/);
  await assert.rejects(dropDev({ host: 'db.example.com', database: 'qayd_v2_x', user: 'postgres' }), /REFUSED_HOST/);
  await assert.rejects(dropDev({ port: PORT, database: 'postgres', user: 'postgres' }), /REFUSED_DATABASE/);
  const clean = await database();
  await clean.su.end();
  assert.deepEqual(await dropDev({ port: PORT, database: clean.name, user: 'postgres' }), [], 'shared roles are kept');
  assert.equal((await su.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'qayd%'")).rows[0].n, 7);
  await fails(connect(clean.name), '3D000');
});

test('T25 نسخة واستعادة بدور النسخ: تطابق كامل، بلا مفتاح التوقيع', async () => {
  const src = await database();
  const run = (bin, args) => {
    const r = spawnSync(path.join(process.env.PGV2_BIN, process.platform === 'win32' ? `${bin}.exe` : bin), args, { env: cleanEnv(), encoding: 'utf8', maxBuffer: 64 << 20 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const file = path.join(process.env.PGV2_TMP, 'v2.dump.sql');
  run('pg_dump', ['-h', HOST, '-p', String(PORT), '-U', 'qayd_backup', '--exclude-schema=app_secret', '--exclude-schema=ext', '--exclude-schema=test_fixture', '-f', file, src.name]);
  const dump = fs.readFileSync(file, 'utf8');
  const secret = (await src.su.query("SELECT encode(secret, 'hex') AS s FROM app_secret.context_keys")).rows[0].s;
  assert.ok(!dump.includes(secret));
  assert.doesNotMatch(dump, /CREATE (SCHEMA|TABLE) app_secret/);

  const dst = await database({ bare: true });
  run('psql', ['-h', HOST, '-p', String(PORT), '-U', 'postgres', '-d', dst.name, '-Xq', '-v', 'ON_ERROR_STOP=1', '-f', file]);
  for (const t of [...TABLES, 'company_groups']) {
    const sig = `SELECT count(*)::int AS n, md5(string_agg(x::text, ',' ORDER BY x::text)) AS h FROM app.${t} x`;
    const [a, b] = [(await src.su.query(sig)).rows[0], (await dst.su.query(sig)).rows[0]];
    assert.ok(a.n > 0);
    assert.deepEqual(b, a, t);
  }
  const structure = `SELECT md5(string_agg(d, E'\\n' ORDER BY d)) AS h FROM (
    SELECT pg_get_functiondef(p.oid) || pg_get_userbyid(p.proowner) || coalesce(p.proacl::text, '') AS d FROM pg_proc p WHERE p.pronamespace IN ('app'::regnamespace, 'app_private'::regnamespace)
    UNION ALL SELECT tablename || policyname || roles::text || qual || coalesce(with_check, '') FROM pg_policies WHERE schemaname = 'app'
    UNION ALL SELECT relname || relrowsecurity || relforcerowsecurity || pg_get_userbyid(relowner) FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind = 'r'
    UNION ALL SELECT pg_get_constraintdef(oid) || conname FROM pg_constraint WHERE connamespace = 'app'::regnamespace
    UNION ALL SELECT indexdef FROM pg_indexes WHERE schemaname = 'app') s`;
  assert.equal((await dst.su.query(structure)).rows[0].h, (await src.su.query(structure)).rows[0].h);

  // الجلسات الاختبارية خارج النسخة: تُنقل للتحقق من المفتاح وحده
  await dst.su.query(`CREATE SCHEMA test_fixture; CREATE TABLE test_fixture.sessions AS SELECT sha256('x') AS token_hash, '${ID.user(1)}'::uuid AS user_id, '${uid(1)}'::uuid AS session_id, false AS revoked;
    CREATE TABLE test_fixture.memberships AS SELECT '${ID.company(1)}'::uuid AS company_id, '${ID.user(1)}'::uuid AS user_id, true AS active;
    GRANT USAGE ON SCHEMA test_fixture TO qayd_context; GRANT SELECT ON ALL TABLES IN SCHEMA test_fixture TO qayd_context`);
  await dst.su.query('UPDATE test_fixture.sessions SET token_hash = sha256($1)', [token('u1')]);
  const app = await connect(dst.name, 'qayd_app');
  await fails(inContext(app, token('u1'), ID.company(1), () => {})); // بلا مفتاح
  assert.equal(await count(app, 'branches'), 0);
  assert.deepEqual(await migrate({ port: PORT, database: dst.name }), []);
  await contextKey('ensure-key', { port: PORT, database: dst.name });
  assert.equal(await inContext(app, token('u1'), ID.company(1), () => count(app, 'branches')), 2);
});

test('T26 خطط شاشات الهيكل على 10 آلاف شركة', async () => {
  const { name, su } = await database();
  await su.query(`
    INSERT INTO app.companies (id, group_id, name, base_currency, timezone)
      SELECT md5('c' || i)::uuid, '${uid(1)}', 'c' || i, 'LYD', 'Africa/Tripoli' FROM generate_series(1, 10000) i;
    INSERT INTO app.branches (id, company_id, code, name) SELECT md5('b' || i || '-' || j)::uuid, md5('c' || i)::uuid, 'B' || j, 'x' FROM generate_series(1, 10000) i, generate_series(1, 3) j;
    INSERT INTO app.activities (id, company_id, code, name, sector_key) SELECT md5('a' || i || '-' || j)::uuid, md5('c' || i)::uuid, 'A' || j, 'x', 'shop' FROM generate_series(1, 10000) i, generate_series(1, 2) j;
    INSERT INTO app.branch_activities SELECT company_id, id, md5('a' || substr(code, 2))::uuid FROM app.branches WHERE false;
    INSERT INTO app.branch_activities (company_id, branch_id, activity_id) SELECT md5('c' || i)::uuid, md5('b' || i || '-1')::uuid, md5('a' || i || '-' || j)::uuid FROM generate_series(1, 10000) i, generate_series(1, 2) j;
    INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) SELECT md5('w' || i || '-' || j)::uuid, md5('c' || i)::uuid, md5('b' || i || '-' || j)::uuid, 'W' || j, 'x', 'sales' FROM generate_series(1, 10000) i, generate_series(1, 3) j;
    INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) SELECT md5('c' || i)::uuid, md5('b' || i || '-' || j)::uuid, md5('w' || i || '-' || j)::uuid FROM generate_series(1, 10000) i, generate_series(1, 3) j;
    INSERT INTO app.pos_registers (id, company_id, branch_id, default_warehouse_id, code, name) SELECT md5('r' || i || '-' || j)::uuid, md5('c' || i)::uuid, md5('b' || i || '-' || j)::uuid, md5('w' || i || '-' || j)::uuid, 'R' || j, 'x' FROM generate_series(1, 10000) i, generate_series(1, 3) j`);
  await su.query('VACUUM ANALYZE');
  const app = await connect(name, 'qayd_app');
  await inContext(app, token('u1'), ID.company(1), async () => {
    const plan = async (sql, params = []) => (await app.query(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF) ${sql}`, params)).rows.map((r) => r['QUERY PLAN']).join('\n');
    for (let i = 0; i < 3; i += 1) await app.query('SELECT app.company_id()'); // إحماء ذاكرة الكتالوج
    const screens = {
      company: ['SELECT id, name, status FROM app.companies'],
      ...Object.fromEntries(['activities', 'branches', 'warehouses', 'pos_registers'].map((t) => [t, [`SELECT id, code, name FROM app.${t} WHERE lower(code) > $1 ORDER BY company_id, lower(code) LIMIT 100`, ['a']]])),
      branchWarehouses: ['SELECT warehouse_id FROM app.branch_warehouses WHERE branch_id = $1 ORDER BY priority, warehouse_id LIMIT 100', [ID.branch(1)]],
      warehouseBranches: ['SELECT branch_id FROM app.branch_warehouses WHERE warehouse_id = $1', [ID.warehouse(1)]],
      homeWarehouses: ['SELECT id FROM app.warehouses WHERE home_branch_id = $1', [ID.branch(1)]],
      branchRegisters: ['SELECT id FROM app.pos_registers WHERE branch_id = $1', [ID.branch(1)]],
      branchActivities: ['SELECT activity_id FROM app.branch_activities WHERE branch_id = $1', [ID.branch(1)]],
      activityBranches: ['SELECT branch_id FROM app.branch_activities WHERE activity_id = $1', [ID.activity(1)]],
    };
    for (const [k, [sql, params]] of Object.entries(screens)) {
      const p = await plan(sql, params);
      assert.doesNotMatch(p, /Seq Scan/, `${k}\n${p}`);
      assert.match(p, k === 'company' ? /Index Cond: \(id = \$0\)/ : /Index Cond: \(+company_id = \$0/, `${k}\n${p}`);
      const buffers = Number(/Buffers: shared hit=(\d+)/.exec(p)?.[1] ?? 0);
      assert.ok(buffers <= 30, `${k}: ${buffers} buffers\n${p}`);
    }
  });
});
