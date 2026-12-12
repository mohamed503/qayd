// globalSetup لاختبارات المتصفح v2 (R6-0 T9): عنقود PostgreSQL مؤقت + خادم v2 على PORT، وبذور عبر API فقط:
// الشركة التجريبية (مالك/كاشير/محاسب)، 130 صنفاً (أولها بباركود) وصنف اسمه حمولة XSS، ولكل مشروع (desktop/mobile)
// مستخدم بلا شركة، ومستخدم بـMFA، ورابط تأكيد بريد لم يُستعمل. الجلسات تُحفظ مرة واحدة (حد الدخول 100/10 دقائق لكل IP).
import fs from 'node:fs';
import { request } from '@playwright/test';
import { startStack, seedDemo, newOperationId } from '../../scripts/v2-stack.mjs';
import { STATE_DIR, STATE_FILE, PORT, ORIGIN, PROJECTS, authFile } from './paths.mjs';
import { totp, totpStep } from './totp.mjs';

export const PASSWORDS = {
  owner: 'قطة بيضاء تنام بسلام 1',
  cashier: 'سيارة حمراء سريعة جدا 2',
  accountant: 'شجرة زيتون عمرها طويل 3',
  other: 'وردة حمراء في الحديقة 4',
};
export const XSS_NAME = '<img src=x onerror=alert(1)>';
export const BARCODE = '6210000000001';

export default async function globalSetup() {
  fs.rmSync(STATE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const stack = await startStack({ port: PORT, dbPrefix: 'e2e' });
  try {
    const demo = await seedDemo(stack);
    const run = async (type, payload) => {
      const r = await stack.req('POST', `/api/v2/companies/${demo.companyId}/commands/${type}`, { cookie: demo.owner.cookie, body: { operationId: newOperationId(), version: 1, payload } });
      if (r.status !== 200) throw new Error(`${type}: ${JSON.stringify(r.body)}`);
      return r.body.result;
    };
    for (let i = 1; i <= 130; i += 1) {
      await run('catalog.create_product', { kind: 'goods', name: `صنف تجريبي ${String(i).padStart(3, '0')}`, unit: 'قطعة', price: 10 + i, options: [], variants: [i === 1 ? { values: [], barcodes: [BARCODE] } : { values: [] }] });
    }
    await run('catalog.create_product', { kind: 'goods', name: XSS_NAME, unit: 'قطعة', price: 1, options: [], variants: [{ values: [] }] });

    const perProject = {};
    for (const p of PROJECTS) {
      const founder = await stack.registerUser(`founder-${p}@demo.qayd.test`, `مؤسس ${p}`, PASSWORDS.other);
      const mfaUser = await stack.registerUser(`mfa-${p}@demo.qayd.test`, `محمي ${p}`, PASSWORDS.other);
      const enroll = await stack.req('POST', '/api/v2/auth/mfa/enroll', { cookie: mfaUser.cookie, body: {} });
      if (enroll.status !== 200) throw new Error(`mfa enroll: ${JSON.stringify(enroll.body)}`);
      const usedStep = totpStep();
      const confirm = await stack.req('POST', '/api/v2/auth/mfa/confirm', { cookie: mfaUser.cookie, body: { code: totp(enroll.body.secret, usedStep) } });
      if (confirm.status !== 200) throw new Error(`mfa confirm: ${JSON.stringify(confirm.body)}`);
      const verifyEmail = `verify-${p}@demo.qayd.test`;
      await stack.req('POST', '/api/v2/auth/register', { body: { email: verifyEmail } });
      const verifyToken = await stack.waitForLink(verifyEmail, 'verify');
      if (!verifyToken) throw new Error(`no verify link for ${verifyEmail}`);
      perProject[p] = {
        founder: { email: founder.email, password: PASSWORDS.other },
        mfa: { email: mfaUser.email, password: PASSWORDS.other, secret: enroll.body.secret, usedStep },
        verify: { email: verifyEmail, token: verifyToken },
      };
    }

    // جلسة محفوظة لكل دور ولكل مشروع (جلستان منفصلتان: خروج أحدهما لا يُسقط الآخر).
    const logins = {
      owner: [demo.owner.email, PASSWORDS.owner], cashier: [demo.cashier.email, PASSWORDS.cashier], accountant: [demo.accountant.email, PASSWORDS.accountant],
    };
    for (const p of PROJECTS) {
      for (const [role, [email, password]] of Object.entries({ ...logins, founder: [perProject[p].founder.email, PASSWORDS.other] })) {
        const ctx = await request.newContext({ baseURL: ORIGIN, extraHTTPHeaders: { origin: ORIGIN, 'x-qayd-request': '1' } });
        const r = await ctx.post('/api/v2/auth/login', { data: { email, password } });
        if (!r.ok()) throw new Error(`login ${role}/${p}: ${r.status()} ${await r.text()}`);
        await ctx.storageState({ path: authFile(role, p) });
        await ctx.dispose();
      }
    }

    fs.writeFileSync(STATE_FILE, JSON.stringify({
      origin: ORIGIN,
      db: { host: stack.cluster.host, port: stack.cluster.port, user: stack.cluster.user, database: 'qayd_v2_dev' },
      companyId: demo.companyId,
      users: { owner: { email: demo.owner.email, password: PASSWORDS.owner }, cashier: { email: demo.cashier.email, password: PASSWORDS.cashier }, accountant: { email: demo.accountant.email, password: PASSWORDS.accountant } },
      perProject,
      barcode: BARCODE,
      xssName: XSS_NAME,
    }, null, 2));
  } catch (err) {
    await stack.stop();
    throw err;
  }
  return async () => {
    try {
      await stack.stop();
    } catch (err) {
      // Windows قد يُبقي مجلد العنقود مقفلاً لحظات بعد إيقاف postgres (EPERM/EBUSY، خاصة مع تشغيل آخر متزامن).
      // postgres نفسه أُوقف قبل محاولة الحذف؛ نعيد الحذف حتى ~15 ثانية، ثم تحذير صريح بالمسار بدل إفشال تشغيل نجحت اختباراته.
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(err.code)) throw err;
      const dir = stack.cluster.workDir;
      for (let i = 0; i < 30 && fs.existsSync(dir); i += 1) {
        await new Promise((r) => setTimeout(r, 500));
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* يُعاد */ }
      }
      if (fs.existsSync(dir)) console.warn(`تحذير: تعذّر حذف مجلد العنقود المؤقت (مقفل من Windows): ${dir}`);
    }
  };
}
