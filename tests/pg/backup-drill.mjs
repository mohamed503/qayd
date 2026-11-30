// K1–K7: نسخ واستعادة على PostgreSQL 16 مؤقت حقيقي (لا Mock، لا اتصال خارجي).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, createTempPgCluster, listMigrationFiles, runExecFile, safeRemoveTempDir } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PASS = 'drill-passphrase-0123456789';
const src = await createTempPgCluster({ prefix: 'bk-src' });
let dst = null;
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-pg-bk-out-'));
let allOutput = '';
let failed = 0;

function node(script, args, { pass = PASS, port, db, killOn = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/backup', script), ...args,
      '--host', '127.0.0.1', '--port', String(port), '--db', db, '--user', 'postgres'],
    { env: cleanEnv({ BACKUP_PASSPHRASE: pass }), stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (c) => { text += c; });
    child.stderr.on('data', (c) => { text += c; });
    let timer = null;
    if (killOn) timer = setInterval(() => { if (fs.existsSync(killOn)) { clearInterval(timer); child.kill('SIGKILL'); } }, 2);
    child.on('close', (code) => { clearInterval(timer); allOutput += text; resolve({ code, text }); });
  });
}
const backup = (name, o = {}) => node('backup.mjs', ['--out', path.join(out, name)], { port: src.port, db: 'app', ...o });
const restore = (name, db, o = {}) => node('restore.mjs', ['--in', path.join(out, name)], { port: dst.port, db, ...o });
const scalar = (c, db, sql) => c.psql(sql, { db, tuplesOnly: true }).trim();
const EMPTY_SQL = `SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname IN ('public','auth')) + (SELECT count(*) FROM pg_namespace WHERE nspname='auth')`;
function freshDb(name) { dst.createDatabase(name, { template: 'template0' }); return name; }
function schemaDump(c, db) {
  return runExecFile(c.pg.pgDump, ['-h', '127.0.0.1', '-p', String(c.port), '-U', 'postgres', '-d', db, '--schema-only'])
    .split(/\r?\n/).filter((l) => l && !/^(--|\\(un)?restrict)/.test(l)).join('\n');
}
async function check(id, fn) {
  try { await fn(); console.log(`PASS ${id}`); } catch (e) { failed += 1; console.error(`FAIL ${id} :: ${e.message.slice(0, 600)}`); }
}

try {
  src.createDatabase('app');
  src.psqlFile(path.join(ROOT, 'tests/pg/stub.sql'), { db: 'app' });
  for (const f of listMigrationFiles(path.join(ROOT, 'supabase/migrations'))) {
    src.psqlFile(path.join(ROOT, 'supabase/migrations', f), { db: 'app' });
  }
  src.psql(`
    INSERT INTO auth.users(id,email,raw_user_meta_data)
      SELECT md5('u'||g)::uuid,'u'||g||'@t.test',jsonb_build_object('اسم','تاجر '||g) FROM generate_series(1,20) g;
    INSERT INTO projects(id,owner_id,slug,name)
      SELECT md5('p'||g)::uuid, md5('u'||g)::uuid,'s'||g,'متجر رقم '||g FROM generate_series(1,20) g;
    INSERT INTO products(id,project_id,name,category,price_lyd)
      SELECT md5('r'||g)::uuid, md5('p'||(1+g%20))::uuid,E'حذاء "خاص"\\n\\t\\\\ '||g,'أحذية',g*1.125 FROM generate_series(1,2000) g;
    INSERT INTO inventory_items(id,project_id,name,unit,qty,unit_cost_lyd)
      SELECT md5('i'||g)::uuid, md5('p'||(1+g%20))::uuid,'مادة '||g,'قطعة',g,0.333 FROM generate_series(1,2000) g;
  `, { db: 'app' });
  dst = await createTempPgCluster({ prefix: 'bk-dst' });
  dst.psql('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');

  await check('K1 استعادة كاملة مطابقة للبيانات والبنية', async () => {
    const b = await backup('k1');
    assert.equal(b.code, 0, b.text);
    const r = await restore('k1', freshDb('k1'));
    assert.equal(r.code, 0, r.text);
    assert.ok(JSON.parse(r.text.trim()).verifiedRows >= 4000);
    const a = schemaDump(src, 'app');
    for (const re of [/CREATE POLICY/, /ENABLE ROW LEVEL SECURITY/, /CREATE TRIGGER/, /GRANT /, /CREATE (UNIQUE )?INDEX/]) assert.match(a, re);
    assert.ok(schemaDump(dst, 'k1') === a, 'البنية غير متطابقة');
  });

  await check('K2 بايت تالف يُرفض قبل لمس القاعدة (حتى مع SHA معدّل)', async () => {
    for (const fixSha of [false, true]) {
      const name = `k2${fixSha}`;
      fs.cpSync(path.join(out, 'k1'), path.join(out, name), { recursive: true });
      const enc = path.join(out, name, 'backup.dump.enc');
      const buf = fs.readFileSync(enc);
      buf[Math.floor(buf.length / 2)] ^= 1;
      fs.writeFileSync(enc, buf);
      if (fixSha) {
        const mp = path.join(out, name, 'manifest.json');
        const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
        m.encryptedSha256 = crypto.createHash('sha256').update(buf).digest('hex');
        fs.writeFileSync(mp, JSON.stringify(m));
      }
      const r = await restore(name, freshDb(name));
      assert.equal(r.code, 1);
      assert.match(r.text, fixSha ? /MANIFEST_AUTH_FAILED/ : /CORRUPTED_BACKUP_SHA256/);
      assert.equal(scalar(dst, name, EMPTY_SQL), '0');
    }
  });

  await check('K3 كلمة مرور خاطئة/قصيرة تُرفض قبل لمس القاعدة', async () => {
    const r = await restore('k1', freshDb('k3'), { pass: 'wrong-passphrase-0123456789' });
    assert.equal(r.code, 1);
    assert.match(r.text, /MANIFEST_AUTH_FAILED/);
    assert.equal(scalar(dst, 'k3', EMPTY_SQL), '0');
    const s = await backup('k3s', { pass: 'short' });
    assert.equal(s.code, 1);
    assert.match(s.text, /at least 16/);
  });

  await check('K4 هدف غير فارغ يُرفض', async () => {
    freshDb('k4');
    dst.psql('CREATE VIEW public.keep AS SELECT 7 AS x;', { db: 'k4' });
    const r = await restore('k1', 'k4');
    assert.equal(r.code, 1);
    assert.match(r.text, /TARGET_DB_NOT_EMPTY/);
    assert.equal(scalar(dst, 'k4', 'SELECT x FROM public.keep'), '7');
    const again = await backup('k1');
    assert.equal(again.code, 1);
    assert.match(again.text, /BACKUP_DIR_NOT_EMPTY/);
  });

  await check('K5 كتابة متزامنة: الاستعادة تطابق لحظة اللقطة', async () => {
    src.psql('CREATE TABLE public.seq_a(n int); CREATE TABLE public.seq_b(n int);', { db: 'app' });
    let stop = false;
    let writes = 0;
    const w = spawn(src.pg.psql, ['-h', '127.0.0.1', '-p', String(src.port), '-U', 'postgres', '-d', 'app', '-X', '-q'],
      { env: cleanEnv(), stdio: ['pipe', 'ignore', 'inherit'] });
    const pump = (async () => {
      while (!stop) {
        writes += 1;
        w.stdin.write(`BEGIN; INSERT INTO seq_a VALUES(${writes}); INSERT INTO seq_b VALUES(${writes}); COMMIT;\n`);
        await new Promise((r) => setTimeout(r, 2));
      }
      w.stdin.end();
      await new Promise((r) => w.on('close', r));
    })();
    await new Promise((r) => setTimeout(r, 300));
    const b = await backup('k5');
    stop = true;
    await pump;
    assert.equal(b.code, 0, b.text);
    const r = await restore('k5', freshDb('k5'));
    assert.equal(r.code, 0, r.text);
    const n = Number(scalar(dst, 'k5', 'SELECT count(*) FROM seq_a'));
    assert.equal(scalar(dst, 'k5', 'SELECT count(*) FROM (TABLE seq_a EXCEPT TABLE seq_b) x'), '0');
    assert.ok(n > 0 && n < Number(scalar(src, 'app', 'SELECT count(*) FROM seq_a')), `لم تحدث كتابة أثناء النسخ: ${n}`);
  });

  await check('K6 قتل العملية لا يترك نسخة تبدو مكتملة', async () => {
    const dir = path.join(out, 'k6');
    const b = await backup('k6', { killOn: path.join(dir, 'backup.dump.enc.partial') });
    assert.notEqual(b.code, 0);
    assert.ok(!fs.existsSync(path.join(dir, 'manifest.json')));
    const r = await restore('k6', freshDb('k6'));
    assert.equal(r.code, 1);
    assert.equal(scalar(dst, 'k6', EMPTY_SQL), '0');
  });

  await check('K7 لا سر في المخرجات أو manifest أو الملف المشفر', async () => {
    const m = fs.readFileSync(path.join(out, 'k1', 'manifest.json'), 'utf8');
    const enc = fs.readFileSync(path.join(out, 'k1', 'backup.dump.enc'));
    for (const t of [allOutput, m]) assert.ok(!t.includes(PASS));
    assert.ok(!enc.includes(Buffer.from('PGDMP')) && !enc.includes(Buffer.from('متجر')));
    const s = await node('backup.mjs', ['--out', path.join(out, 'k7'), '--passphrase', 'x'.repeat(20)], { port: src.port, db: 'app' });
    assert.equal(s.code, 1);
    assert.match(s.text, /SECURITY_ERROR/);
    assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('qayd-restore-')), []);
  });
} finally {
  src.stop();
  dst?.stop();
  safeRemoveTempDir(out, 'qayd-pg-bk-out-');
}
process.exitCode = failed ? 1 : 0;
