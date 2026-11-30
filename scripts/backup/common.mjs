import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';
const DEFAULT_PG_BIN = 'C:/Program Files/PostgreSQL/16/bin';

export const SCRYPT_PARAMS = { N: 131072, r: 8, p: 1, keylen: 64 };
export const MIN_PASSPHRASE_LENGTH = 16;

function exeName(base) {
  return IS_WIN ? `${base}.exe` : base;
}

export function resolvePgTool(toolName) {
  const binDir = process.env.PG_BIN || DEFAULT_PG_BIN;
  const candidate = path.join(binDir, exeName(toolName));
  if (fs.existsSync(candidate)) return candidate;
  // Fall back to executable name on PATH
  return exeName(toolName);
}

export function buildPgEnv({ host, port, db, user, pgpassFile, password } = {}) {
  const env = {
    PATH: process.env.PATH || process.env.Path || '',
    PGCLIENTENCODING: 'UTF8',
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  if (process.env.TEMP) env.TEMP = process.env.TEMP;
  if (process.env.TMP) env.TMP = process.env.TMP;
  if (process.env.COMSPEC) env.COMSPEC = process.env.COMSPEC;
  if (host) env.PGHOST = String(host);
  if (port) env.PGPORT = String(port);
  if (db) env.PGDATABASE = String(db);
  if (user) env.PGUSER = String(user);
  if (pgpassFile || process.env.PGPASSFILE) {
    env.PGPASSFILE = pgpassFile || process.env.PGPASSFILE;
  }
  const effectivePass = password ?? process.env.PGPASSWORD;
  if (effectivePass !== undefined && effectivePass !== '') {
    env.PGPASSWORD = effectivePass;
  }
  return env;
}

export function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--passphrase' || arg === '--password' || arg.startsWith('--passphrase=') || arg.startsWith('--password=')) {
      throw new Error('SECURITY_ERROR: Secrets (--passphrase/--password) are forbidden in CLI arguments; use environment variables BACKUP_PASSPHRASE and PGPASSWORD/PGPASSFILE.');
    }
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 2) {
      opts[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        opts[key] = next;
        i++;
      } else {
        opts[key] = 'true';
      }
    }
  }
  return opts;
}

export function requirePassphraseFromEnv() {
  const passphrase = process.env.BACKUP_PASSPHRASE || '';
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`BACKUP_PASSPHRASE environment variable is required and must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  return passphrase;
}

export function deriveKeyAsync(passphrase, salt, params = SCRYPT_PARAMS) {
  // المعاملات مثبتة في الكود: لا تُقبل من manifest غير موثوق (منع إضعاف المفتاح أو استنزاف الذاكرة)
  if (['N', 'r', 'p', 'keylen'].some((k) => params?.[k] !== SCRYPT_PARAMS[k])) throw new Error('UNSUPPORTED_KDF_PARAMS');
  return new Promise((resolve, reject) => {
    crypto.scrypt(passphrase, salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: 256 * 1024 * 1024 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

export function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

/** يفصل مفتاح التشفير عن مفتاح توثيق manifest. */
export function splitKey(key) {
  return { encKey: key.subarray(0, 32), macKey: key.subarray(32, 64) };
}

export function manifestMac(manifest, macKey) {
  const { hmacSha256, ...body } = manifest;
  return crypto.createHmac('sha256', macKey).update(JSON.stringify(body)).digest('hex');
}

/**
 * Interactive psql session held inside a single REPEATABLE READ READ ONLY transaction.
 * Supports exporting a consistent PG snapshot and streaming deterministic SHA-256 table hashes.
 */
export class PsqlSnapshotSession {
  constructor(connEnv) {
    this.connEnv = connEnv;
    this.child = null;
    this.buffer = '';
    this.stderr = '';
    this.closed = false;
    this.closePromise = null;
    this.lineWaiters = [];
  }

  async open({ exportSnapshot = false } = {}) {
    const psqlBin = resolvePgTool('psql');
    this.child = spawn(
      psqlBin,
      ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
      { env: this.connEnv, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');

    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      this._drainLines();
    });
    this.child.stderr.on('data', (chunk) => {
      this.stderr += chunk;
    });

    this.closePromise = new Promise((resolve, reject) => {
      this.child.on('error', (err) => {
        this.closed = true;
        this._rejectWaiters(err);
        reject(err);
      });
      this.child.on('close', (code) => {
        this.closed = true;
        if (this.buffer.length > 0) {
          this.buffer += '\n';
          this._drainLines();
        }
        const err = code !== 0 ? new Error(`psql exited with code ${code}: ${this.stderr.trim()}`) : null;
        if (err) {
          this._rejectWaiters(err);
          reject(err);
        } else {
          this._rejectWaiters(new Error('psql closed unexpectedly while waiting for output'));
          resolve();
        }
      });
    });

    this.closePromise.catch(() => {});
    const beginSql = [
      'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;',
      "SET LOCAL TimeZone = 'UTC';",
      'SET LOCAL extra_float_digits = 3;',
      "SET LOCAL DateStyle = 'ISO, MDY';",
      exportSnapshot ? "SELECT 'QAYD_SNAPSHOT:' || pg_export_snapshot();" : "SELECT 'QAYD_NO_SNAPSHOT';",
      '\\echo QAYD_BEGIN_DONE',
    ].join('\n');

    const lines = await this._runUntilMarker(beginSql, 'QAYD_BEGIN_DONE');
    if (exportSnapshot) {
      const snapLine = lines.find((l) => l.startsWith('QAYD_SNAPSHOT:'));
      if (!snapLine) throw new Error(`Failed to export PG snapshot. stderr=${this.stderr}`);
      return snapLine.slice('QAYD_SNAPSHOT:'.length).trim();
    }
    return null;
  }

  _drainLines() {
    while (true) {
      const idx = this.buffer.indexOf('\n');
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (this.lineWaiters.length > 0) {
        const w = this.lineWaiters[0];
        if (line === w.marker) {
          this.lineWaiters.shift();
          w.resolve(w.collected);
        } else {
          w.onLine(line);
        }
      }
    }
  }

  _rejectWaiters(err) {
    while (this.lineWaiters.length > 0) {
      const w = this.lineWaiters.shift();
      w.reject(err);
    }
  }

  _runUntilMarker(sql, marker, onLineFn = null) {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error(`psql session already closed: ${this.stderr.trim()}`));
        return;
      }
      const collected = [];
      this.lineWaiters.push({
        marker,
        collected,
        onLine: onLineFn || ((line) => collected.push(line)),
        resolve,
        reject,
      });
      this.child.stdin.write(`${sql}\n`);
    });
  }

  async queryLines(sql) {
    const marker = `QAYD_Q_${crypto.randomBytes(6).toString('hex')}`;
    return this._runUntilMarker(`${sql}\n\\echo ${marker}`, marker);
  }

  async computeTableManifest(schemas = ['public', 'auth']) {
    const schemaList = schemas.map((s) => `'${String(s).replace(/'/g, "''")}'`).join(', ');
    const tblLines = await this.queryLines(`
      SELECT schemaname || '.' || tablename
      FROM pg_tables
      WHERE schemaname IN (${schemaList})
      ORDER BY schemaname COLLATE "C", tablename COLLATE "C";
    `);
    const tables = tblLines.map((l) => l.trim()).filter(Boolean);
    const results = {};

    for (const fqName of tables) {
      const dotIdx = fqName.indexOf('.');
      const schema = fqName.slice(0, dotIdx);
      const table = fqName.slice(dotIdx + 1);
      const qSchema = `"${schema.replace(/"/g, '""')}"`;
      const qTable = `"${table.replace(/"/g, '""')}"`;
      const marker = `QAYD_TBL_${crypto.randomBytes(6).toString('hex')}`;

      const hasher = crypto.createHash('sha256');
      let rowCount = 0;

      // Order-independent deterministic SHA-256 over canonical UTC/float/DateStyle JSON rows
      const copyCmd = [
        `\\copy (SELECT h FROM (SELECT encode(sha256(convert_to(row_to_json(t)::text, 'UTF8')), 'hex') AS h FROM ${qSchema}.${qTable} AS t) q ORDER BY h COLLATE "C") TO STDOUT`,
        `\\echo ${marker}`,
      ].join('\n');

      await this._runUntilMarker(copyCmd, marker, (line) => {
        if (!line) return;
        rowCount++;
        hasher.update(line);
        hasher.update('\n');
      });

      results[fqName] = {
        rowCount,
        contentSha256: hasher.digest('hex'),
      };
    }

    return results;
  }

  async commitAndClose() {
    if (!this.child || this.closed) return;
    this.child.stdin.write('COMMIT;\n\\q\n');
    this.child.stdin.end();
    await this.closePromise;
  }

  async abort() {
    if (!this.child || this.closed) return;
    try {
      this.child.stdin.write('ROLLBACK;\n\\q\n');
      this.child.stdin.end();
    } catch {}
    try {
      await this.closePromise;
    } catch {}
  }
}
