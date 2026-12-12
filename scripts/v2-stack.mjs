// عنقود PostgreSQL مؤقت + ترحيلات v2 + خادم v2 + بذور تجريبية عبر API نفسه (R6-0 T2).
// يشترك فيه npm run dev:v2 واختبارات المتصفح (globalSetup في playwright.v2.config.mjs). لا SQL مباشر للبذور.
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { migrate } from '../database/v2/migrate.mjs';
import { loadConfig } from '../server/v2/config.js';
import { createHandler } from '../server/v2/http/router.js';
import { Worker } from '../server/v2/worker/worker.js';
import { createTempPgCluster } from '../tests/pg/lib.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BOOT = path.join(ROOT, 'database/v2/bootstrap');

const b64 = () => crypto.randomBytes(32).toString('base64');

// operationId يجب أن يكون UUIDv7 (نسخة الفحص: app_private.check_operation_time): النسخة '7'
// وبِتَا التنوع '8-b'، وإلا VALIDATION/operationId من القاعدة. crypto.randomUUID() ينتج v4 فيُرفض.
export function newOperationId(at = Date.now()) {
  const b = crypto.randomBytes(16);
  b.writeUIntBE(at, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function request(port, method, apiPath, { body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : undefined;
    const headers = { ...(cookie ? { cookie } : {}) };
    if (data !== undefined) Object.assign(headers, { 'content-type': 'application/json', origin: `http://localhost:${port}`, 'x-qayd-request': '1', 'content-length': Buffer.byteLength(data) });
    const req = http.request({ host: '127.0.0.1', port, method, path: apiPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* ليس JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

function cookieOf(res) {
  const set = res.headers['set-cookie'] || [];
  return set.map((x) => /^([^=]+)=([^;]*)/.exec(x)).filter((m) => m && m[2]).map((m) => `${m[1]}=${m[2]}`).join('; ');
}

/** عنقود مؤقت كامل + خادم v2 + عامل تطويري (بريد في الذاكرة). استدعِ stop() مرة واحدة دوماً (dev وE2E). */
export async function startStack({ port = 0, dbPrefix = 'dev' } = {}) {
  const cluster = await createTempPgCluster({ prefix: dbPrefix });
  cluster.psqlFile(path.join(BOOT, '01_roles.sql'));
  cluster.createDatabase('qayd_v2_dev');
  cluster.psqlFile(path.join(BOOT, '02_database.sql'), { db: 'qayd_v2_dev' });
  const applied = await migrate({ port: cluster.port, database: 'qayd_v2_dev' });

  const environment = { QAYD_ORIGIN: `http://localhost:${port || 1}`, QAYD_HMAC_KEY: b64(), QAYD_PEPPER_1: b64(), QAYD_MFA_KEY_1: b64() };
  const pool = new pg.Pool({ host: '127.0.0.1', port: cluster.port, user: 'qayd_app', database: 'qayd_v2_dev', max: 10 });
  const workerPool = new pg.Pool({ host: '127.0.0.1', port: cluster.port, user: 'qayd_worker', database: 'qayd_v2_dev', max: 4 });
  const logs = [];
  const sent = [];
  const mailer = { async send(m) { sent.push(m); } };

  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  const origin = `http://localhost:${actualPort}`;
  const config = loadConfig({ ...environment, QAYD_ORIGIN: origin });
  const { listener } = createHandler({ pool, config, log: (e) => logs.push(e) });
  server.on('request', listener);
  const worker = new Worker({ pool: workerPool, origin, mailer, log: (e) => logs.push(e) });

  const req = (method, apiPath, opts) => request(actualPort, method, apiPath, opts);
  async function drainMail() { while (await worker.deliverOnce() > 0); /* دفعة ففراغ */ }
  function linkFor(to, name) {
    const m = sent.filter((x) => x.to === to).findLast((x) => x.text.includes(`/${name}#`));
    return m ? new RegExp(`/${name}#([\\w-]{43})`).exec(m.text)?.[1] : null;
  }

  // الخادم يضع البريد في الطابور من مهمة خلفية (#later في auth/service.js) بعد أن يردّ، فقد لا يكون
  // في الطابور لحظة drainMail الأولى: يُعاد التفريغ والبحث حتى ~10 ثوانٍ. (وُجد في R6-0 T5/T7: فشل متقطع.)
  async function waitForLink(to, name) {
    for (let i = 0; i < 40; i += 1) {
      await drainMail();
      const token = linkFor(to, name);
      if (token) return token;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  }

  /** تسجيل مستخدم جديد كاملاً (بريد + تأكيد)، ويعيد كوكي جلسته. */
  async function registerUser(email, name, password) {
    await req('POST', '/api/v2/auth/register', { body: { email } });
    const token = await waitForLink(email, 'verify');
    if (!token) throw new Error(`لم يصل بريد التأكيد لـ${email}`);
    const r = await req('POST', '/api/v2/auth/verify-email', { body: { token, displayName: name, password } });
    if (r.status !== 200) throw new Error(`فشل تأكيد ${email}: ${JSON.stringify(r.body)}`);
    return { email, id: r.body.id, cookie: cookieOf(r) };
  }

  /** دعوة بريد إلى شركة بدور (ودعم نطاق فرع)، وقبولها بتسجيل جديد. */
  async function inviteAndRegister(companyId, ownerCookie, { email, name, password, role, branch }) {
    const op = newOperationId();
    const grants = [{ role, ...(branch ? { branch } : {}) }];
    const inv = await req('POST', `/api/v2/companies/${companyId}/commands/members.invite`, {
      body: { operationId: op, version: 1, payload: { email, grants } }, cookie: ownerCookie,
    });
    if (inv.status !== 200) throw new Error(`فشلت دعوة ${email}: ${JSON.stringify(inv.body)}`);
    const token = await waitForLink(email, 'invitation');
    if (!token) throw new Error(`لم تصل دعوة ${email}`);
    const r = await req('POST', '/api/v2/auth/invitations/register', { body: { token, displayName: name, password } });
    if (r.status !== 200) throw new Error(`فشل قبول دعوة ${email}: ${JSON.stringify(r.body)}`);
    return { email, id: r.body.id, cookie: cookieOf(r) };
  }

  async function stop() {
    await worker.stop().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    await pool.end().catch(() => {});
    await workerPool.end().catch(() => {});
    cluster.stop();
  }

  return { port: actualPort, origin, config, cluster, pool, workerPool, worker, logs, applied, req, drainMail, linkFor, waitForLink, registerUser, inviteAndRegister, stop };
}

// الأدوار العامة المزروعة بالترحيل (0010_rbac_catalog.sql): قوالب تُمنح مباشرة بلا نسخ.
export const ROLE_ID = { owner: '00000000-0000-7000-9000-000000000001', accountant: '00000000-0000-7000-9000-000000000004', cashier: '00000000-0000-7000-9000-000000000005' };

/** يبني شركة تجريبية كاملة: مالك + فرع طرابلس + مخزن رئيسي + كاشير على الفرع + محاسب على الشركة. */
export async function seedDemo(stack) {
  const owner = await stack.registerUser('owner@demo.qayd.test', 'سالم', 'قطة بيضاء تنام بسلام 1');
  const create = await stack.req('POST', '/api/v2/account/commands/org.create_company', {
    cookie: owner.cookie,
    body: {
      operationId: newOperationId(), version: 1,
      payload: { name: 'محل تجريبي', currency: 'LYD', timezone: 'Africa/Tripoli',
        activity: { code: 'RETAIL', name: 'تجزئة', sector: 'retail' }, branch: { code: 'TRP', name: 'طرابلس' }, warehouse: { code: 'MAIN', name: 'رئيسي' } },
    },
  });
  if (create.status !== 200) throw new Error(`فشل إنشاء الشركة التجريبية: ${JSON.stringify(create.body)}`);
  const companyId = create.body.result.id;
  const branches = await stack.req('GET', `/api/v2/companies/${companyId}/branches`, { cookie: owner.cookie });
  const branchId = branches.body.items[0].id;
  const cashier = await stack.inviteAndRegister(companyId, owner.cookie, { email: 'cashier@demo.qayd.test', name: 'ليلى', password: 'سيارة حمراء سريعة جدا 2', role: ROLE_ID.cashier, branch: branchId });
  const accountant = await stack.inviteAndRegister(companyId, owner.cookie, { email: 'accountant@demo.qayd.test', name: 'يوسف', password: 'شجرة زيتون عمرها طويل 3', role: ROLE_ID.accountant });
  return { companyId, branchId, owner, cashier, accountant };
}
