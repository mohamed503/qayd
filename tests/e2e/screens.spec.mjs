import { test, expect, openApp } from './fixtures.mjs';

const VIEW = { command: 'viewCommand', pos: 'viewPos', ops: 'viewOps', finance: 'viewFinance', store: 'viewStore', growth: 'viewGrowth', feasibility: 'viewFeasibility' };

test('كل شاشة وكل قسم فرعي يفتح بلا أي خطأ', async ({ page, app, problems, merchant }) => {
  test.setTimeout(180_000);
  await openApp(page, app, merchant);
  await expect(page.locator('#viewCommand')).toBeVisible();
  const subs = await page.evaluate(() => {
    const out = new Set(['command', 'pos', 'feasibility']);
    for (const [attr, tab] of [['opsSub', 'ops'], ['finSub', 'finance'], ['storeSub', 'store'], ['growthSub', 'growth']]) {
      document.querySelectorAll(`[data-${attr.replace('Sub', '-sub')}]`).forEach((el) => out.add(`${tab}/${el.dataset[attr]}`));
    }
    document.querySelectorAll('[data-tab]').forEach((el) => out.add(el.dataset.sub ? `${el.dataset.tab}/${el.dataset.sub}` : el.dataset.tab));
    return [...out];
  });
  expect(subs.length).toBeGreaterThan(15);
  const failures = {};
  for (const s of subs) {
    problems.errors.length = 0;
    const [tab, sub] = s.split('/');
    await page.evaluate(([t, u]) => {
      const el = document.createElement('button');
      el.dataset.tab = t; if (u) el.dataset.sub = u;
      document.body.append(el); el.click(); el.remove();
    }, [tab, sub]);
    await page.waitForTimeout(250);
    const visible = await page.locator(`#${VIEW[tab] || 'viewCommand'}`).isVisible();
    if (!visible || problems.errors.length) failures[s] = { visible, errors: [...new Set(problems.errors)] };
  }
  test.info().annotations.push({ type: 'screens', description: String(subs.length) });
  expect(failures).toEqual({});
});

test('النوافذ المنبثقة تفتح من أزرارها الظاهرة بلا أخطاء', async ({ page, app, problems, merchant }) => {
  test.setTimeout(240_000);
  await openApp(page, app, merchant);
  await expect(page.locator('#viewCommand')).toBeVisible();
  page.on('dialog', (d) => d.dismiss());
  await page.addInitScript(() => { window.print = () => {}; });
  const failures = {};
  const SKIP = /logout|delete|reset|import|print|export|google|whats/i;
  for (const hash of ['command', 'pos', 'ops/orders', 'ops/inventory', 'finance', 'store', 'growth', 'feasibility']) {
    const [tab, sub] = hash.split('/');
    const ids = await page.evaluate(([t, u]) => {
      const el = document.createElement('button'); el.dataset.tab = t; if (u) el.dataset.sub = u;
      document.body.append(el); el.click(); el.remove();
      return new Promise((r) => setTimeout(() => r([...document.querySelectorAll('main button[id], #appSidebar button[id], header button[id]')].filter((b) => b.offsetParent && !b.disabled).map((b) => b.id)), 300));
    }, [tab, sub]);
    for (const id of ids.filter((x) => !SKIP.test(x))) {
      problems.errors.length = 0;
      await page.evaluate((i) => document.getElementById(i)?.click(), id);
      await page.waitForTimeout(120);
      if (problems.errors.length) failures[`${hash}#${id}`] = [...new Set(problems.errors)];
    }
  }
  expect(failures).toEqual({});
});
