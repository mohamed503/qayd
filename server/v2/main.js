// عملية v2 مستقلة عن server/index.js. محلية حتى خطة الانتقال.
import http from 'node:http';
import pg from 'pg';
import { createMailer } from '../mailer.js';
import { assertRegistry } from './authz/registry.js';
import { assertCommands } from './commands/registry.js';
import { loadConfig } from './config.js';
import { createHandler } from './http/router.js';
import { Worker } from './worker/worker.js';

const config = loadConfig(process.env);
const db = { host: process.env.QAYD_DB_HOST || '127.0.0.1', port: Number(process.env.QAYD_DB_PORT || 5432), database: process.env.QAYD_DB_NAME || 'qayd_v2' };
const poolOpts = { ...db, connectionTimeoutMillis: 3000, idleTimeoutMillis: 30000 };
const pool = new pg.Pool({ ...poolOpts, user: 'qayd_app', password: process.env.QAYD_DB_PASSWORD, max: 20 });
const workerPool = new pg.Pool({ ...poolOpts, user: 'qayd_worker', password: process.env.QAYD_WORKER_DB_PASSWORD, max: 4 });
const log = (entry) => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));
for (const p of [pool, workerPool]) p.on('error', (err) => log({ level: 'error', event: 'pool', code: err.code }));
await assertRegistry(pool);
await assertCommands(pool);
const { listener } = createHandler({ pool, config, log });
const server = http.createServer({ headersTimeout: 10000, requestTimeout: 15000, maxHeaderSize: 8192 }, listener);
server.listen(config.port, '127.0.0.1', () => log({ level: 'info', event: 'listening', port: server.address().port }));
const worker = new Worker({ pool: workerPool, origin: config.origin, mailer: { send: (m) => createMailer().sendMail(m) }, log, fxFeed: { apiKey: process.env.DINARIX_API_KEY } });
worker.start();

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log({ level: 'info', event: 'shutdown_start', signal });
  const forceTimer = setTimeout(() => {
    log({ level: 'error', event: 'shutdown_timeout' });
    process.exit(1);
  }, 10000);
  forceTimer.unref();
  try {
    await new Promise((resolve) => server.close(resolve));
    await worker.stop();
    await Promise.allSettled([pool.end(), workerPool.end()]);
    log({ level: 'info', event: 'shutdown_complete' });
    process.exit(0);
  } catch (err) {
    log({ level: 'error', event: 'shutdown_error', message: err?.message });
    process.exit(1);
  }
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { shutdown(sig); });
