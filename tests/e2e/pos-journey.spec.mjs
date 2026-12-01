// رحلة البيع كاملة كما يفعلها الكاشير. كل فحص مستقل (soft) حتى تظهر كل الأعطال دفعة واحدة.
import { test, expect, openApp } from './fixtures.mjs';

const go = (page, tab, sub) => page.evaluate(([t, u]) => {
  const el = document.createElement('button');
  el.dataset.tab = t;
  if (u) el.dataset.sub = u;
  document.body.append(el); el.click(); el.remove();
}, [tab, sub]);

async function start(page, app, merchant) {
  await page.addInitScript(() => {
    window.__toasts = [];
    document.addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
      const t = document.querySelector('[id*=oast]')?.textContent?.trim();
      if (t && window.__toasts.at(-1) !== t) window.__toasts.push(t);
    }).observe(document.body, { subtree: true, childList: true, characterData: true }));
  });
  for (const s of app.subs.subscriptions.values()) { s.plan = 'full'; s.status = 'active'; }
  await openApp(page, app, merchant);
  const wiz = page.locator('#onboardingWizardModal');
  await page.waitForTimeout(1200);
  if (await wiz.isVisible()) await wiz.getByRole('button', { name: 'إغلاق' }).click();
  return () => app.getOrCreateTenantState(merchant.user.tenantId);
}
async function seedShoe(app, merchant) {
  const st = await app.getOrCreateTenantState(merchant.user.tenantId);
  st.menuItems = [{
    id: '11111111-1111-4111-8111-111111111111', name: 'حذاء رياضي', price: 100, unitCost: 60, costPrice: 60, isActive: true, recipe: [], category: 'أحذية',
    variants: ['40', '41'].map((s, i) => ({
      id: `2222222${i}-2222-4222-8222-222222222222`, label: `أسود / ${s}`, sku: `SH-${s}`, barcode: `62000${s}`,
      attributes: { اللون: 'أسود', المقاس: s }, price: 100, cost: 60, costPrice: 60, stock: 5, minStock: 1, isActive: true,
    })),
  }];
  await app.storage.saveTenantState(merchant.user.tenantId, st);
}
async function openShift(page) {
  await go(page, 'pos');
  await page.locator('#posShiftStatusBtn').click();
  await page.locator('#posOpenCashInput').fill('50');
  await page.locator('#posShiftOpenSubmit').click();
  await expect(page.locator('#posShiftStatusText')).not.toContainText('مغلقة');
}
async function showCart(page) { const t = page.locator('#posMobileTabCart'); if (await t.isVisible()) await t.click(); }
async function showCatalog(page) { const t = page.locator('#posMobileTabCatalog'); if (await t.isVisible()) await t.click(); }
async function scan(page, code) {
  await showCatalog(page);
  await page.locator('#posScanInput').fill(code);
  await page.locator('#posScanInput').press('Enter');
  await page.waitForTimeout(400);
}
async function checkout(page) {
  await showCart(page);
  const done = page.waitForResponse((r) => r.url().endsWith('/api/pos/checkout'), { timeout: 8000 }).catch(() => null);
  await page.locator('#posCheckoutBtn').click({ timeout: 5000 }).catch(() => {});
  return done;
}
const closePreview = (page) => page.evaluate(() => {
  const m = document.getElementById('docPreviewModal');
  m?.classList.add('hidden'); m?.classList.remove('flex');
});
const v = (st, i = 0) => st.menuItems[0].variants[i];
const toasts = (page) => page.evaluate(() => JSON.stringify(window.__toasts.slice(-4)));

test('J1 إضافة منتج بمقاسات من الشاشة', async ({ page, app, problems, merchant }) => {
  const state = await start(page, app, merchant);
  await go(page, 'store', 'manage');
  if (!(await page.locator('#newProdName').isVisible())) await page.locator('[data-toggle-drawer="storeAddProdDrawer"]').first().click();
  await page.locator('#newProdName').fill('حذاء جري');
  await page.locator('#newProdPrice').fill('120');
  await page.locator('[data-var-preset="shoes"]').click();
  await page.locator('#generateVariantsBtn').click();
  await expect(page.locator('[data-vf="stock"]')).toHaveCount(10);
  await page.locator('[data-vf="stock"]').first().fill('5');
  await page.locator('[data-vf="barcode"]').first().fill('777001');
  await page.locator('[data-vf="sku"]').first().fill('RUN-38');
  await page.locator('#addMenuProductBtn').click();
  await expect.poll(async () => (await state()).menuItems.filter((m) => m.name === 'حذاء جري').length).toBe(1);
  const p = (await state()).menuItems.find((m) => m.name === 'حذاء جري');
  expect.soft(p.variants?.length).toBe(10);
  expect.soft(p.variants?.[0]).toMatchObject({ stock: 5, barcode: '777001', sku: 'RUN-38', price: 120 });
  expect.soft(problems.errors).toEqual([]);
});

test('J2 بيع مقاس بالباركود: السلة والمخزون والفاتورة والقيد', async ({ page, app, problems, merchant }) => {
  await seedShoe(app, merchant);
  const state = await start(page, app, merchant);
  await openShift(page);
  await scan(page, '6200040');
  await showCart(page);
  await expect.soft(page.locator('#posCartList'), 'السلة تعرض المقاس').toContainText('40');
  const res = await checkout(page);
  expect.soft(res?.status(), `البيع؛ رسائل=${await toasts(page)}`).toBe(200);
  expect.soft(res?.request().postDataJSON().items?.[0]?.variantId, 'الطلب يحمل المقاس').toBe(v(await state()).id);
  const st = await state();
  expect.soft(v(st).qty, 'رصيد الكاشير للمقاس ينقص').toBe(4);
  expect.soft(v(st, 1).stock, 'المقاس الآخر لا يتغير').toBe(5);
  expect.soft(st.invoices[0]?.total).toBe(100);
  const L = (st.ledger || []).filter((l) => l.journalBatchId);
  const sum = (k) => L.reduce((s, l) => s + Number(l[k] || 0), 0);
  expect.soft(sum('debitLYD'), 'مدين القيد').toBeGreaterThan(0);
  expect.soft(sum('debitLYD'), 'القيد متوازن').toBe(sum('creditLYD'));
  const cogs = L.filter((l) => String(l.accountCode).startsWith('51')).reduce((s, l) => s + Number(l.debitLYD || 0), 0);
  expect.soft(cogs, 'تكلفة المبيعات').toBe(60);
  expect.soft(problems.errors).toEqual([]);
});

test('J3 نقر بطاقة منتج له مقاسات: يفتح الاختيار ويبيع المقاس المختار وحده', async ({ page, app, problems, merchant }) => {
  await seedShoe(app, merchant);
  const st0 = await app.getOrCreateTenantState(merchant.user.tenantId);
  st0.menuItems[0].variants.push({ ...st0.menuItems[0].variants[0], id: '33333333-2222-4222-8222-222222222222', label: 'أسود / 42', sku: 'SH-42', barcode: '6200042', stock: 0 });
  st0.menuItems[0].variants.push({ ...st0.menuItems[0].variants[0], id: '44444444-2222-4222-8222-222222222222', label: 'أسود / 43', sku: 'SH-43', barcode: '6200043', stock: 9, isActive: false });
  await app.storage.saveTenantState(merchant.user.tenantId, st0);
  const state = await start(page, app, merchant);
  await openShift(page);
  await showCatalog(page);
  const card = page.locator('[data-pos-add]').first();
  await expect.soft(card, 'مجموع المقاسات النشطة').toContainText('مخزون: 10');
  await card.click();
  const opts = page.locator('[data-pos-variant]');
  await expect(opts).toHaveCount(3); // المعطّل لا يظهر
  await expect.soft(opts.nth(2), 'النافد معطّل').toBeDisabled();
  await opts.nth(1).click();
  await showCart(page);
  await expect.soft(page.locator('#posCartList')).toContainText('41');
  const res = await checkout(page);
  expect(res?.status()).toBe(200);
  expect.soft(res.request().postDataJSON().items).toHaveLength(1);
  const st = await state();
  expect.soft(v(st, 1).qty, 'المقاس 41').toBe(4);
  expect.soft(v(st, 0).qty ?? v(st, 0).stock, 'المقاس 40 لم يتغير').toBe(5);
  await closePreview(page);
  await showCatalog(page);
  await expect.soft(card, 'البطاقة تتحدث بعد البيع دون إعادة تحميل').toContainText('مخزون: 9');
  expect.soft(problems.errors).toEqual([]);
});

test('J4 بيع أكثر من الرصيد يُرفض', async ({ page, app, problems, merchant }) => {
  await seedShoe(app, merchant);
  const state = await start(page, app, merchant);
  await openShift(page);
  for (let i = 0; i < 6; i += 1) await scan(page, '6200040');
  const res = await checkout(page);
  expect.soft(res ? res.request().postDataJSON().items.reduce((s, i) => s + i.qty, 0) : 0, 'الكمية المطلوبة').toBe(6);
  expect.soft(res?.status(), `رفض؛ رسائل=${await toasts(page)}`).toBe(409);
  const st = await state();
  expect.soft(v(st).stock).toBe(5);
  expect.soft(st.invoices.length, 'لا فاتورة').toBe(0);
  expect.soft(problems.errors).toEqual([]);
});

test('J5 انقطاع الشبكة بعد وصول البيع: لا فاتورة مكررة', async ({ page, app, problems, merchant }) => {
  await seedShoe(app, merchant);
  const state = await start(page, app, merchant);
  await openShift(page);
  await scan(page, '6200040');
  let cut = 0;
  await page.route('**/api/pos/checkout', async (route) => {
    if (cut < 3) { cut += 1; await route.fetch(); return route.abort('connectionreset'); }
    return route.fallback();
  });
  await showCart(page);
  await page.locator('#posCheckoutBtn').click();
  await page.waitForTimeout(2500);
  const btn = page.locator('#posCheckoutBtn');
  if (await btn.isVisible() && await btn.isEnabled()) { await btn.click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(1500); }
  const st = await state();
  expect.soft(cut, 'حدث الانقطاع').toBeGreaterThan(0);
  expect.soft(st.invoices.length, `فواتير؛ رسائل=${await toasts(page)}`).toBe(1);
  expect.soft(problems.errors).toEqual([]);
});

test('J6 مرتجع من الشاشة يعيد المقاس والنقد ولا يتكرر', async ({ page, app, problems, merchant }) => {
  await seedShoe(app, merchant);
  const state = await start(page, app, merchant);
  await openShift(page);
  await scan(page, '6200040');
  const sold = await checkout(page);
  expect.soft(sold?.status()).toBe(200);
  await closePreview(page);
  await page.locator('#posBtnReturn').click();
  await page.locator('[data-pick-ret-inv]').first().click({ timeout: 5000 }).catch(() => expect.soft('مخفية', 'فاتورة الوردية تظهر').toBe('ظاهرة'));
  await page.locator('[data-ret-inc="0"]').click({ timeout: 5000 }).catch(() => expect.soft('مخفية', 'بنود الفاتورة تظهر').toBe('ظاهرة'));
  const back = page.waitForResponse((r) => r.url().endsWith('/api/pos/return'), { timeout: 6000 }).catch(() => null);
  await page.locator('#posRetSubmit').click({ timeout: 4000 }).catch(() => {});
  const r = await back;
  expect.soft(r?.status(), `المرتجع؛ رسائل=${await toasts(page)}`).toBe(200);
  const st = await state();
  expect.soft(v(st).stock, 'الرصيد').toBe(5);
  expect.soft(v(st).qty ?? v(st).stock, 'qty يطابق stock').toBe(v(st).stock);
  const inv = st.invoices[0];
  const again = await page.request.post(`${app.url}/api/pos/return`, {
    headers: { Authorization: `Bearer ${merchant.token}`, 'Idempotency-Key': 'again-1' },
    data: { originalInvoiceId: inv?.id, shiftId: inv?.shiftId, items: [{ productId: inv?.items?.[0]?.productId, variantId: inv?.items?.[0]?.variantId, qty: 1 }], refundMethod: 'cash' },
  });
  expect.soft(again.status(), 'مرتجع ثانٍ لنفس القطعة يُرفض').toBeGreaterThanOrEqual(400);
  expect.soft(problems.errors).toEqual([]);
});

test('J7 الفاتورة تظهر للطباعة بعد البيع بمحتواها', async ({ page, app, problems, merchant }) => {
  await seedShoe(app, merchant);
  const state = await start(page, app, merchant);
  await openShift(page);
  await scan(page, '6200040');
  await checkout(page);
  await page.waitForTimeout(1500);
  const modal = page.locator('#docPreviewModal');
  await expect.soft(modal).toBeVisible();
  const text = (await modal.innerText().catch(() => '')) + (await page.frameLocator('#docPreviewModal iframe').locator('body').innerText({ timeout: 1500 }).catch(() => ''));
  const st = await state();
  expect.soft(text, 'رقم الفاتورة').toContain(String(st.invoices[0]?.invoiceNo));
  expect.soft(text, 'اسم الصنف').toContain('حذاء رياضي');
  expect.soft(text, 'الإجمالي').toContain('100');
  await page.screenshot({ path: `tests/e2e/results/invoice-${test.info().project.name}.png` });
  expect.soft(problems.errors).toEqual([]);
});

test('J8 إغلاق الوردية: النقد المتوقع صحيح ولا بيع بعدها', async ({ page, app, problems, merchant }) => {
  await seedShoe(app, merchant);
  const state = await start(page, app, merchant);
  await openShift(page);
  await scan(page, '6200040');
  await checkout(page);
  await closePreview(page);
  const sh = (await state()).posShifts.find((s) => s.status === 'open');
  const res = await page.request.post(`${app.url}/api/pos/shifts/${sh.id}/close`, {
    headers: { Authorization: `Bearer ${merchant.token}`, 'Idempotency-Key': 'close-1' }, data: { countedCashLYD: 150 },
  });
  expect.soft(res.status()).toBe(200);
  const closed = (await state()).posShifts.find((s) => s.id === sh.id);
  expect.soft(closed.status).toBe('closed');
  expect.soft(Number(closed.expectedCashLYD ?? closed.expectedCash), 'المتوقع 50 + 100').toBe(150);
  await scan(page, '6200041');
  const after = await checkout(page);
  expect.soft(after?.ok() ?? false, 'لا بيع على وردية مغلقة').toBe(false);
  expect.soft(problems.errors).toEqual([]);
});

test('J9 باركود مجهول يعطي رسالة ولا يضيف شيئاً، ومسحان لمقاسين سطران', async ({ page, app, problems, merchant }) => {
  await seedShoe(app, merchant);
  await start(page, app, merchant);
  await openShift(page);
  await scan(page, '0000000');
  expect.soft(await toasts(page)).toContain('لا يوجد صنف بهذا الباركود');
  await scan(page, '6200040');
  await scan(page, 'sh-41');
  await scan(page, '6200040');
  await showCart(page);
  await expect.soft(page.locator('[data-pos-rm]')).toHaveCount(2);
  await expect.soft(page.locator('#posCartList')).toContainText('أسود / 40');
  await expect.soft(page.locator('#posCartList')).toContainText('أسود / 41');
  expect.soft(problems.errors).toEqual([]);
});

// عيوب معروفة: test.fail ⇒ ينجح التشغيل ما دام العيب قائماً، ويفشل حين يُصلح ليُحدَّث السجل.
test('F15 بيع الكاشير ينقص stock المقاس', async ({ page, app, merchant }) => {
  test.fail();
  await seedShoe(app, merchant);
  const state = await start(page, app, merchant);
  await openShift(page);
  await scan(page, '6200040');
  expect((await checkout(page))?.status()).toBe(200);
  expect(v(await state()).stock).toBe(4);
});

test('F31 نموذج المقاسات فيه خانة تكلفة', async ({ page, app, merchant }) => {
  test.fail();
  await start(page, app, merchant);
  await go(page, 'store', 'manage');
  if (!(await page.locator('#newProdName').isVisible())) await page.locator('[data-toggle-drawer="storeAddProdDrawer"]').first().click();
  await page.locator('#newProdPrice').fill('120');
  await page.locator('[data-var-preset="shoes"]').click();
  await page.locator('#generateVariantsBtn').click();
  await expect(page.locator('[data-vf="stock"]')).toHaveCount(10);
  expect(await page.locator('[data-vf="cost"]').count()).toBeGreaterThan(0);
});

test('F33 تكلفة المبيعات تُحسب من حقل cost الذي يحفظه النظام', async ({ page, app, merchant }) => {
  test.fail();
  await seedShoe(app, merchant);
  const st0 = await app.getOrCreateTenantState(merchant.user.tenantId);
  delete st0.menuItems[0].costPrice;
  st0.menuItems[0].variants.forEach((x) => { delete x.costPrice; }); // كما يحفظها upsertProduct فعلاً
  await app.storage.saveTenantState(merchant.user.tenantId, st0);
  const state = await start(page, app, merchant);
  await openShift(page);
  await scan(page, '6200040');
  expect((await checkout(page))?.status()).toBe(200);
  expect((await state()).invoices[0].cogs).toBe(60);
});
