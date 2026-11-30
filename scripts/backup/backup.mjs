/**
 * ============================================================================
 * BACKUP RUNBOOK (Embedded Operational Guide - R1a Free-Tier Encrypted Backup)
 * ============================================================================
 * Purpose:
 *   Produces a transactionally consistent, encrypted PostgreSQL custom-format
 *   backup (`backup.dump.enc`) paired with a deterministic verification manifest
 *   (`manifest.json`) using standard PostgreSQL tools (`pg_dump`, `psql`) and
 *   Node.js built-in cryptography (AES-256-GCM + async scrypt). No Supabase
 *   paid add-ons, Management API tokens, or third-party npm packages required.
 *
 * Prerequisites:
 *   1. PostgreSQL client binaries (`pg_dump`, `psql`) on PATH or PG_BIN set.
 *   2. Node.js >= 20.
 *   3. `BACKUP_PASSPHRASE` env var (>= 16 chars). NEVER pass it as a CLI arg.
 *   4. PostgreSQL credentials via `PGPASSWORD` env var or `--pgpass-file` (`PGPASSFILE`).
 *
 * Usage:
 *   set BACKUP_PASSPHRASE=<strong-16+-char-passphrase>
 *   set PGPASSWORD=<db-password>
 *   node scripts/backup/backup.mjs --out ./backups/2026-11-30 \
 *     --host 127.0.0.1 --port 5432 --db postgres --user postgres
 *
 * Guarantees:
 *   - Uses `REPEATABLE READ READ ONLY` + `pg_export_snapshot()` + `pg_dump --snapshot`
 *     so the binary dump and every table's rowCount/SHA-256 match the exact same point-in-time.
 *   - Writes atomically to `.partial` files before final rename; failed runs remove `.partial`.
 *   - Store `BACKUP_PASSPHRASE` separately from the backup folder. Verify restores
 *     regularly against an empty target DB using `scripts/backup/restore.mjs`.
 * ============================================================================
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  PsqlSnapshotSession,
  SCRYPT_PARAMS,
  buildPgEnv,
  deriveKeyAsync,
  manifestMac,
  splitKey,
  parseCliArgs,
  requirePassphraseFromEnv,
  resolvePgTool,
} from './common.mjs';

export async function runBackup(options = {}) {
  const outDir = path.resolve(options.out || options.outDir || '');
  if (!options.out && !options.outDir) {
    throw new Error('Missing required --out <output-directory> argument.');
  }

  const passphrase = requirePassphraseFromEnv();
  const schemas = (options.schemas ? String(options.schemas).split(',') : ['public', 'auth'])
    .map((s) => s.trim())
    .filter(Boolean);

  const connEnv = buildPgEnv({
    host: options.host || process.env.PGHOST || '127.0.0.1',
    port: options.port || process.env.PGPORT || '5432',
    db: options.db || process.env.PGDATABASE || 'postgres',
    user: options.user || process.env.PGUSER || 'postgres',
    pgpassFile: options['pgpass-file'],
  });

  fs.mkdirSync(outDir, { recursive: true });
  const encFileName = 'backup.dump.enc';
  const encFinalPath = path.join(outDir, encFileName);
  const encPartialPath = path.join(outDir, `${encFileName}.partial`);
  const manifestFinalPath = path.join(outDir, 'manifest.json');
  const manifestPartialPath = path.join(outDir, 'manifest.json.partial');

  // لا كتابة فوق نسخة سابقة: كل نسخة في مجلد مستقل
  for (const p of [encFinalPath, manifestFinalPath]) {
    if (fs.existsSync(p)) throw new Error('BACKUP_DIR_NOT_EMPTY: use a new --out directory');
  }
  for (const p of [encPartialPath, manifestPartialPath]) {
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const { encKey, macKey } = splitKey(await deriveKeyAsync(passphrase, salt, SCRYPT_PARAMS));

  const session = new PsqlSnapshotSession(connEnv);
  let dumpChild = null;
  let plainBytes = 0;
  let encryptedBytes = 0;
  let authTagHex = '';
  let encryptedSha256 = '';

  try {
    const snapshotId = await session.open({ exportSnapshot: true });

    const pgDumpBin = resolvePgTool('pg_dump');
    const dumpArgs = [
      '-h', connEnv.PGHOST,
      '-p', String(connEnv.PGPORT),
      '-U', connEnv.PGUSER,
      '-d', connEnv.PGDATABASE,
      '-Fc',
      `--snapshot=${snapshotId}`,
    ];

    await new Promise((resolve, reject) => {
      const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
      const encHasher = crypto.createHash('sha256');
      const ws = fs.createWriteStream(encPartialPath, { mode: 0o600 });
      const stderrChunks = [];
      let dumpExitCode = null;
      let streamFinished = false;
      let settled = false;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        try { ws.destroy(); } catch {}
        reject(err);
      };

      const maybeFinish = () => {
        if (settled || dumpExitCode === null || !streamFinished) return;
        if (dumpExitCode !== 0) {
          fail(new Error(`pg_dump exited with code ${dumpExitCode}: ${Buffer.concat(stderrChunks).toString('utf8').trim()}`));
          return;
        }
        settled = true;
        resolve();
      };

      dumpChild = spawn(pgDumpBin, dumpArgs, { env: connEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      dumpChild.on('error', fail);
      dumpChild.stderr.on('data', (c) => stderrChunks.push(c));

      dumpChild.stdout.on('data', (chunk) => {
        plainBytes += chunk.length;
        const encChunk = cipher.update(chunk);
        if (encChunk.length > 0) {
          encryptedBytes += encChunk.length;
          encHasher.update(encChunk);
          if (!ws.write(encChunk)) {
            dumpChild.stdout.pause();
            ws.once('drain', () => dumpChild.stdout.resume());
          }
        }
      });

      dumpChild.stdout.on('error', fail);
      cipher.on('error', fail);
      ws.on('error', fail);

      dumpChild.stdout.on('end', () => {
        try {
          const finalEnc = cipher.final();
          if (finalEnc.length > 0) {
            encryptedBytes += finalEnc.length;
            encHasher.update(finalEnc);
            ws.write(finalEnc);
          }
          authTagHex = cipher.getAuthTag().toString('hex');
          encryptedSha256 = encHasher.digest('hex');
          ws.end();
        } catch (err) {
          fail(err);
        }
      });

      ws.on('finish', () => {
        streamFinished = true;
        maybeFinish();
      });

      dumpChild.on('close', (code) => {
        dumpExitCode = code;
        maybeFinish();
      });
    });

    // Compute per-table row counts and order-independent SHA-256 inside the EXACT SAME snapshot
    const tables = await session.computeTableManifest(schemas);
    const totalRows = Object.values(tables).reduce((acc, t) => acc + t.rowCount, 0);

    await session.commitAndClose();

    fs.renameSync(encPartialPath, encFinalPath);

    const manifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      schemas,
      snapshot: {
        id: snapshotId,
        isolation: 'REPEATABLE READ READ ONLY',
        timeZone: 'UTC',
        extraFloatDigits: 3,
        dateStyle: 'ISO, MDY',
      },
      encryptedFile: encFileName,
      plainSizeBytes: plainBytes,
      encryptedSizeBytes: encryptedBytes,
      encryptedSha256,
      cipher: {
        algorithm: 'aes-256-gcm',
        kdf: 'scrypt',
        kdfParams: SCRYPT_PARAMS,
        saltHex: salt.toString('hex'),
        ivHex: iv.toString('hex'),
        tagHex: authTagHex,
      },
      tableCount: Object.keys(tables).length,
      totalRows,
      tables,
    };

    manifest.hmacSha256 = manifestMac(manifest, macKey);
    fs.writeFileSync(manifestPartialPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(manifestPartialPath, manifestFinalPath);

    return manifest;
  } catch (err) {
    try { dumpChild?.kill(); } catch {}
    await session.abort();
    for (const p of [encPartialPath, manifestPartialPath]) {
      try { if (fs.existsSync(p)) fs.rmSync(p, { force: true }); } catch {}
    }
    throw err;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  (async () => {
    const opts = parseCliArgs(process.argv.slice(2));
    const manifest = await runBackup(opts);
    console.log(JSON.stringify({
      ok: true,
      outDir: path.resolve(opts.out || ''),
      tableCount: manifest.tableCount,
      totalRows: manifest.totalRows,
      encryptedSizeBytes: manifest.encryptedSizeBytes,
      encryptedSha256: manifest.encryptedSha256,
    }));
  })().catch((err) => {
    console.error(`BACKUP_FAILED: ${err.message}`);
    process.exitCode = 1;
  });
}
