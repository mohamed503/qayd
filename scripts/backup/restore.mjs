/**
 * ============================================================================
 * RESTORE RUNBOOK (Embedded Operational Guide - R1a Verified Encrypted Restore)
 * ============================================================================
 * Purpose:
 *   Verifies manifest checksum, decrypts `backup.dump.enc` using `BACKUP_PASSPHRASE`
 *   (AES-256-GCM + async scrypt), enforces a strictly EMPTY target database,
 *   restores via `pg_restore --exit-on-error`, deletes the temporary plaintext dump
 *   in `finally`, and verifies every table's rowCount + content SHA-256 against
 *   `manifest.json`.
 *
 * Usage:
 *   set BACKUP_PASSPHRASE=<strong-16+-char-passphrase>
 *   set PGPASSWORD=<target-db-password>
 *   node scripts/backup/restore.mjs --in ./backups/2026-11-30 \
 *     --host 127.0.0.1 --port 5432 --db target_empty_db --user postgres
 *
 * Safety Rules:
 *   - NEVER overwrites or restores into a non-empty database (`TARGET_DB_NOT_EMPTY`).
 *   - Verifies encrypted file SHA-256 AND AES-256-GCM auth tag BEFORE `pg_restore`.
 *   - Temporary plaintext dump lives in a restricted temp folder and is always deleted.
 * ============================================================================
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import {
  PsqlSnapshotSession,
  buildPgEnv,
  computeFileSha256,
  deriveKeyAsync,
  manifestMac,
  splitKey,
  parseCliArgs,
  requirePassphraseFromEnv,
  resolvePgTool,
} from './common.mjs';

function runPsqlQuery(connEnv, sql) {
  const psqlBin = resolvePgTool('psql');
  return execFileSync(psqlBin, ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    env: connEnv,
    encoding: 'utf8',
  });
}

async function assertTargetDatabaseEmpty(connEnv, schemas) {
  const schemaList = schemas.map((s) => `'${String(s).replace(/'/g, "''")}'`).join(', ');
  const existingTables = runPsqlQuery(
    connEnv,
    `SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' ORDER BY 1;`
  )
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (existingTables.length > 0) {
    throw new Error(`TARGET_DB_NOT_EMPTY: Target database already has ${existingTables.length} relation(s): ${existingTables.slice(0, 5).join(', ')}`);
  }

  const existingFuncs = Number(
    runPsqlQuery(
      connEnv,
      `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN (${schemaList});`
    ).trim() || '0'
  );
  if (existingFuncs > 0) {
    throw new Error(`TARGET_DB_NOT_EMPTY: Target database already contains ${existingFuncs} function(s) in schemas [${schemas.join(', ')}].`);
  }
}

export async function runRestore(options = {}) {
  const inDir = path.resolve(options.in || options.inDir || '');
  if (!options.in && !options.inDir) {
    throw new Error('Missing required --in <backup-directory> argument.');
  }

  const passphrase = requirePassphraseFromEnv();
  const manifestPath = path.join(inDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json in ${inDir}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest?.encryptedFile || !manifest?.encryptedSha256 || !manifest?.cipher || !manifest?.tables) {
    throw new Error('INVALID_MANIFEST: Required backup metadata fields are missing.');
  }

  const schemas = Array.isArray(manifest.schemas) && manifest.schemas.length > 0 ? manifest.schemas : ['public', 'auth'];
  const connEnv = buildPgEnv({
    host: options.host || process.env.PGHOST || '127.0.0.1',
    port: options.port || process.env.PGPORT || '5432',
    db: options.db || process.env.PGDATABASE || 'postgres',
    user: options.user || process.env.PGUSER || 'postgres',
    pgpassFile: options['pgpass-file'],
  });

  // 1. Refuse restoring into a non-empty database BEFORE decrypting or running pg_restore
  await assertTargetDatabaseEmpty(connEnv, schemas);

  // 2. Verify ciphertext SHA-256 BEFORE decryption
  const encPath = path.join(inDir, path.basename(manifest.encryptedFile));
  if (!fs.existsSync(encPath)) {
    throw new Error(`Missing encrypted dump file: ${encPath}`);
  }
  const actualEncSha = await computeFileSha256(encPath);
  if (actualEncSha !== manifest.encryptedSha256) {
    throw new Error(`CORRUPTED_BACKUP_SHA256: Expected ${manifest.encryptedSha256}, got ${actualEncSha}`);
  }

  // 3. Stream-decrypt into restricted temp file and validate AES-256-GCM authTag BEFORE pg_restore
  const { kdfParams, saltHex, ivHex, tagHex } = manifest.cipher;
  const { encKey, macKey } = splitKey(await deriveKeyAsync(passphrase, Buffer.from(saltHex, 'hex'), kdfParams));
  const mac = Buffer.from(manifestMac(manifest, macKey), 'hex');
  const given = Buffer.from(String(manifest.hmacSha256 || ''), 'hex');
  if (given.length !== mac.length || !crypto.timingSafeEqual(mac, given)) {
    throw new Error('MANIFEST_AUTH_FAILED: wrong passphrase or tampered manifest');
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-restore-'));
  const tmpDumpPath = path.join(tmpDir, 'decrypted.dump');

  try {
    await new Promise((resolve, reject) => {
      const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      const rs = fs.createReadStream(encPath);
      const ws = fs.createWriteStream(tmpDumpPath, { mode: 0o600 });
      let finished = false;

      const fail = (err) => {
        if (finished) return;
        finished = true;
        try { rs.destroy(); } catch {}
        try { ws.destroy(); } catch {}
        reject(new Error(`DECRYPT_OR_AUTH_FAILED: ${err.message}`));
      };

      rs.on('error', fail);
      decipher.on('error', fail);
      ws.on('error', fail);
      ws.on('finish', () => {
        if (!finished) {
          finished = true;
          resolve();
        }
      });

      rs.pipe(decipher).pipe(ws);
    });

    // 4. Execute pg_restore against the verified empty database
    const pgRestoreBin = resolvePgTool('pg_restore');
    await new Promise((resolve, reject) => {
      const child = spawn(
        pgRestoreBin,
        [
          '-h', connEnv.PGHOST,
          '-p', String(connEnv.PGPORT),
          '-U', connEnv.PGUSER,
          '-d', connEnv.PGDATABASE,
          '--exit-on-error',
          '--single-transaction',
          tmpDumpPath,
        ],
        { env: connEnv, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      const stderr = [];
      child.stderr.on('data', (c) => stderr.push(c));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`pg_restore exited with code ${code}: ${Buffer.concat(stderr).toString('utf8').trim()}`));
        } else {
          resolve();
        }
      });
    });
  } finally {
    // Always delete decrypted plaintext dump
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }

  // 5. Post-restore verification: compare every table's row count + content SHA-256
  const verifySession = new PsqlSnapshotSession(connEnv);
  try {
    await verifySession.open({ exportSnapshot: false });
    const restoredTables = await verifySession.computeTableManifest(schemas);
    await verifySession.commitAndClose();

    const expectedNames = Object.keys(manifest.tables).sort();
    const actualNames = Object.keys(restoredTables).sort();

    if (JSON.stringify(expectedNames) !== JSON.stringify(actualNames)) {
      throw new Error(`VERIFY_TABLE_MISMATCH: expected=[${expectedNames.length}] actual=[${actualNames.length}]`);
    }

    const mismatches = [];
    for (const tbl of expectedNames) {
      const exp = manifest.tables[tbl];
      const act = restoredTables[tbl];
      if (!act || exp.rowCount !== act.rowCount || exp.contentSha256 !== act.contentSha256) {
        mismatches.push({ tbl, expected: exp, actual: act });
      }
    }

    if (mismatches.length > 0) {
      throw new Error(`VERIFY_HASH_MISMATCH: ${JSON.stringify(mismatches.slice(0, 5))}`);
    }

    return {
      ok: true,
      verifiedTables: expectedNames.length,
      verifiedRows: manifest.totalRows,
    };
  } catch (err) {
    await verifySession.abort();
    throw err;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  (async () => {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = await runRestore(opts);
    console.log(JSON.stringify(result));
  })().catch((err) => {
    console.error(`RESTORE_FAILED: ${err.message}`);
    process.exitCode = 1;
  });
}
