import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'supabase', 'migrations');
const BEHAVIOR_DIR = path.join(__dirname, 'behavior');
const PG_BIN = process.env.PG_BIN || 'C:/Program Files/PostgreSQL/16/bin';

function exe(name) {
  return path.join(PG_BIN, process.platform === 'win32' ? `${name}.exe` : name);
}

if (!fs.existsSync(PG_BIN) || !fs.existsSync(exe('initdb')) || !fs.existsSync(exe('pg_ctl')) || !fs.existsSync(exe('psql'))) {
  console.error(`NOT RUN: PG_BIN missing (${PG_BIN})`);
  process.exit(2);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : null;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function cleanEnv() {
  return {
    PATH: process.env.PATH || '',
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    TEMP: process.env.TEMP || os.tmpdir(),
    PGCLIENTENCODING: 'UTF8',
  };
}

function runTool(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    env: cleanEnv(),
    encoding: 'utf8',
    ...opts,
  });
}

function runPsqlAsync(args) {
  return new Promise((resolve) => {
    const child = spawn(exe('psql'), args, { env: cleanEnv() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.on('error', (err) => resolve({ status: 1, stdout, stderr: `${stderr}\n${err.message}` }));
  });
}

function psqlFile(port, dbName, filePath) {
  return runTool(exe('psql'), [
    '-X',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-h',
    '127.0.0.1',
    '-p',
    String(port),
    '-U',
    'postgres',
    '-d',
    dbName,
    '-f',
    filePath,
  ]);
}

function psqlCmd(port, dbName, sql) {
  return runTool(exe('psql'), [
    '-X',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-h',
    '127.0.0.1',
    '-p',
    String(port),
    '-U',
    'postgres',
    '-d',
    dbName,
    '-c',
    sql,
  ]);
}

function firstErrorLine(output) {
  const lines = String(output || '').split(/\r?\n/);
  const err = lines.find((l) => /ERROR:/i.test(l)) || lines.find((l) => l.trim().length > 0);
  return (err || 'unknown error').trim();
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-pg-'));
const sqlWorkDir = path.join(work, 'sql');
const behaviorWorkDir = path.join(sqlWorkDir, 'behavior');
const dataDir = path.join(work, 'data');
const logFile = path.join(work, 'pg.log');
let started = false;
let exitCode = 0;

try {
  fs.mkdirSync(behaviorWorkDir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'stub.sql'), path.join(sqlWorkDir, 'stub.sql'));

  const migrationFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, 'en'));

  for (const file of migrationFiles) {
    fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(sqlWorkDir, file));
  }

  const behaviorFiles = fs.existsSync(BEHAVIOR_DIR)
    ? fs.readdirSync(BEHAVIOR_DIR).filter((f) => f.endsWith('.sql')).sort((a, b) => a.localeCompare(b, 'en'))
    : [];

  for (const file of behaviorFiles) {
    fs.copyFileSync(path.join(BEHAVIOR_DIR, file), path.join(behaviorWorkDir, file));
  }

  const port = await getFreePort();
  if (!port) {
    throw new Error('Failed to allocate a free port on 127.0.0.1');
  }

  const initRes = runTool(exe('initdb'), ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C']);
  if (initRes.status !== 0) {
    console.error(`FAIL initdb :: ${firstErrorLine(initRes.stderr || initRes.stdout)}`);
    exitCode = 1;
  } else {
    const startRes = runTool(
      exe('pg_ctl'),
      ['-D', dataDir, '-o', `-p ${port} -c listen_addresses=127.0.0.1`, '-l', logFile, '-w', 'start'],
      { stdio: 'ignore' }
    );
    if (startRes.status !== 0) {
      const pgLog = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
      console.error(`FAIL pg_ctl start :: ${firstErrorLine(pgLog)}`);
      exitCode = 1;
    } else {
      started = true;
      const tplRes = psqlCmd(port, 'postgres', 'CREATE DATABASE qayd_tpl;');
      if (tplRes.status !== 0) {
        console.log(`FAIL create qayd_tpl :: ${firstErrorLine(tplRes.stderr || tplRes.stdout)}`);
        exitCode = 1;
      }

      if (exitCode === 0) {
        const orderedFiles = ['stub.sql', ...migrationFiles];
        for (const file of orderedFiles) {
          const res = psqlFile(port, 'qayd_tpl', path.join(sqlWorkDir, file));
          if (res.status !== 0) {
            console.log(`FAIL ${file} :: ${firstErrorLine(`${res.stderr || ''}\n${res.stdout || ''}`)}`);
            exitCode = 1;
            break;
          }
          console.log(`OK ${file}`);
        }
      }

      if (exitCode === 0 && behaviorFiles.length > 0) {
        for (let idx = 0; idx < behaviorFiles.length; idx += 1) {
          const file = behaviorFiles[idx];
          const dbName = `qayd_b_${idx}`;
          const cr = psqlCmd(port, 'postgres', `CREATE DATABASE ${dbName} TEMPLATE qayd_tpl;`);
          if (cr.status !== 0) {
            console.log(`FAIL ${file} :: ${firstErrorLine(`${cr.stderr || ''}\n${cr.stdout || ''}`)}`);
            exitCode = 1;
            continue;
          }
          const res = psqlFile(port, dbName, path.join(behaviorWorkDir, file));
          psqlCmd(port, 'postgres', `DROP DATABASE IF EXISTS ${dbName};`);
          if (res.status !== 0) {
            console.log(`FAIL ${file} :: ${firstErrorLine(`${res.stderr || ''}\n${res.stdout || ''}`)}`);
            exitCode = 1;
          } else {
            console.log(`PASS ${file}`);
          }
        }
      }

      // B12: تزامن حقيقي عبر عمليتي psql غير متزامنتين عندما تتوفر save_tenant_complete_atomic (024)
      if (exitCode === 0 && fs.existsSync(path.join(behaviorWorkDir, 'b12_concurrent_setup.sql.tpl'))) {
        // يُنفَّذ فقط إذا وُجد ملف الإعداد المخصص (يُضاف في T3)
      }
      const has024 = migrationFiles.some((f) => f.startsWith('024_'));
      const b12SetupPath = path.join(__dirname, 'b12_concurrent_check.mjs');
      if (exitCode === 0 && has024 && fs.existsSync(b12SetupPath)) {
        const { runB12ConcurrencyCheck } = await import('./b12_concurrent_check.mjs');
        const b12Ok = await runB12ConcurrencyCheck({ port, exe, psqlCmd, runPsqlAsync, sqlWorkDir, firstErrorLine });
        if (!b12Ok) exitCode = 1;
      }
    }
  }
} finally {
  if (started) {
    runTool(exe('pg_ctl'), ['-D', dataDir, '-m', 'fast', 'stop'], { stdio: 'ignore' });
  }
  const resolvedTmp = path.resolve(os.tmpdir());
  const resolvedWork = path.resolve(work);
  const baseName = path.basename(resolvedWork);
  if (resolvedWork.startsWith(resolvedTmp) && baseName.startsWith('qayd-pg-')) {
    fs.rmSync(resolvedWork, { recursive: true, force: true });
  }
}

process.exit(exitCode);
