import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));

export function readMigrations(dir = MIGRATIONS_DIR) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  return files.map((file, i) => {
    const m = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(file);
    if (!m || Number(m[1]) !== i + 1) throw new Error(`MIGRATION_SEQUENCE: ${file}`);
    const sql = fs.readFileSync(path.join(dir, file), 'utf8').replaceAll('\r\n', '\n');
    if (/^\s*(BEGIN|COMMIT|ROLLBACK|START TRANSACTION|END)\s*;/im.test(sql.replace(/\$\$[\s\S]*?\$\$/g, ''))) {
      throw new Error(`MIGRATION_TRANSACTION_CONTROL: ${file}`);
    }
    const noTransaction = /^--\s*no-transaction\b/im.test(sql.split('\n', 5).join('\n'));
    return { version: i + 1, file, sql, noTransaction, sha256: crypto.createHash('sha256').update(sql).digest('hex') };
  });
}

export function splitSqlStatements(sql) {
  const out = [];
  let buf = '';
  let i = 0;
  let single = false;
  let dbl = false;
  let dollarTag = null;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (!single && !dbl && !dollarTag && ch === '-' && next === '-') {
      const nl = sql.indexOf('\n', i);
      if (nl === -1) break;
      buf += '\n';
      i = nl + 1;
      continue;
    }
    if (!single && !dbl && !dollarTag && ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (!dbl && !dollarTag && ch === "'") {
      buf += ch;
      if (single && next === "'") { buf += next; i += 2; continue; }
      single = !single;
      i += 1;
      continue;
    }
    if (!single && !dollarTag && ch === '"') {
      buf += ch;
      if (dbl && next === '"') { buf += next; i += 2; continue; }
      dbl = !dbl;
      i += 1;
      continue;
    }
    if (!single && !dbl && ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        buf += tag;
        if (!dollarTag) dollarTag = tag;
        else if (dollarTag === tag) dollarTag = null;
        i += tag.length;
        continue;
      }
    }
    if (!single && !dbl && !dollarTag && ch === ';') {
      const stmt = buf.trim();
      if (stmt) out.push(stmt);
      buf = '';
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}
