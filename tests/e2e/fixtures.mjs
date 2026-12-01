// خادم حقيقي لكل اختبار على قرص مؤقت: بلا .env وبلا شبكة خارجية.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { createAppServer } from '../../server/index.js';
import { DiskPersistenceAdapter } from '../../server/storage.js';

export const test = base.extend({
  app: async ({}, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-e2e-'));
    const app = createAppServer({ storageAdapter: new DiskPersistenceAdapter(dir) });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${app.server.address().port}`;
    await use({ ...app, url });
    await new Promise((r) => { app.server.close(r); app.server.closeAllConnections(); });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  },
  // أخطاء JavaScript والطلبات الخارجية تُجمع؛ الخارجي يُمنع ولا يُنفّذ.
  problems: async ({ page, app }, use) => {
    const problems = { errors: [], external: [] };
    page.on('pageerror', (e) => problems.errors.push(e.message));
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.origin === app.url || u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
      problems.external.push(u.origin);
      return route.abort();
    });
    await use(problems);
  },
  merchant: async ({ app, request }, use) => {
    const res = await request.post(`${app.url}/api/auth/register`, { data: { name: 'تاجر', email: 'e2e@x.test', password: 'pass-123456', projectName: 'متجر الاختبار' } });
    expect(res.status()).toBe(201);
    await use(await res.json());
  },
});
export { expect };

/** يفتح تطبيق التاجر بجلسة حقيقية (الجلسة تُحفظ JSON كما تفعل صفحة الهبوط). */
export async function openApp(page, app, merchant, hash = '') {
  await page.addInitScript((t) => localStorage.setItem('mashroui_v5_bearer_token', JSON.stringify(t)), merchant.token);
  const state = page.waitForResponse((r) => r.url().endsWith('/api/project/state'));
  await page.goto(`${app.url}/app${hash}`);
  expect((await state).status()).toBe(200);
}
