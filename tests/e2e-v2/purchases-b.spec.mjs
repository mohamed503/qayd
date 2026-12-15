// R6-4 الجزء ب: اختبارات المتصفح لأوامر الشراء، أذونات الاستلام، «من استلام» والمطابقة الثلاثية،
// التكاليف الإضافية (بند نقدي بلا جهة B5)، مرتجع المشتريات، وقائمة الطباعة الموحدة (B13).
import { test, expect, open, S, dbQuery } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;
const mobile = (info) => info.project.name === 'mobile';
const addButton = (page, info, label) => (mobile(info) ? page.locator('.qd-coa-fab', { hasText: label }) : page.locator('.qd-pi-headadd', { hasText: label }));

let saved = [];
test.beforeEach(async ({ page }) => {
  saved = await dbQuery(`SELECT id, mfa_at, reauth_at FROM app.sessions
    WHERE revoked_at IS NULL AND NOT pending_mfa AND user_id = (SELECT user_id FROM app.user_identities WHERE subject = $1)`, [S().users.owner.email]);
  await dbQuery('UPDATE app.sessions SET mfa_at = now(), reauth_at = now() WHERE id = ANY($1::uuid[])', [saved.map((x) => x.id)]);
  await page.addInitScript(() => { window.print = () => { window.qdPrinted = (window.qdPrinted || 0) + 1; }; });
});
test.afterEach(async () => {
  for (const x of saved) await dbQuery('UPDATE app.sessions SET mfa_at = $2, reauth_at = $3 WHERE id = $1', [x.id, x.mfa_at, x.reauth_at]);
  saved = [];
});

async function cmd(page, type, payload) {
  const r = await page.request.post(`/api/v2/companies/${S().companyId}/commands/${type}`, {
    headers: { origin: ORIGIN, 'x-qayd-request': '1' },
    data: { operationId: newOperationId(), version: 1, payload },
  });
  expect(r.status(), `${type}: ${await r.text()}`).toBe(200);
  return (await r.json()).result?.id;
}

async function firstVariant() {
  const rows = await dbQuery(`SELECT v.id, p.name FROM app.product_variants v
    JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
    WHERE v.company_id = $1 AND p.kind = 'goods' AND p.status = 'active' AND NOT p.track_lot AND NOT p.track_serial
    ORDER BY p.code LIMIT 1`, [S().companyId]);
  expect(rows.length).toBeGreaterThan(0);
  return rows[0];
}

async function firstBranchWh() {
  const b = (await dbQuery('SELECT id FROM app.branches WHERE company_id = $1 LIMIT 1', [S().companyId]))[0].id;
  const w = (await dbQuery("SELECT id FROM app.warehouses WHERE company_id = $1 AND status = 'active' LIMIT 1", [S().companyId]))[0].id;
  const today = (await dbQuery("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date)::text AS d"))[0].d;
  return { b, w, today };
}

test('PB-UI1 أمر شراء ← اعتماد ← أذن استلام ← ترحيل، وقائمة الطباعة الموحدة وزر QR المعطّل', async ({ page }, info) => {
  const supName = tag(info, 'مورد أوامر ب');
  const supId = await cmd(page, 'parties.create', { kind: 'organization', name: supName, roles: ['supplier'] });
  const v = await firstVariant();
  const { b, w, today } = await firstBranchWh();

  // إنشاء أمر شراء مسودة عبر API ثم فتحه من قائمة أوامر الشراء واعتماده من الواجهة
  const poId = await cmd(page, 'po.save', { branch: b, warehouse: w, supplier: supId, date: today, lines: [{ variant: v.id, qty: 5, price: 20 }] });
  await open(page, `#/purchases/orders?open=${poId}`);
  await expect(page.getByText('أمر شراء', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'اعتماد الأمر' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'اعتماد' }).click();
  await expect(page.getByText('اعتُمد أمر الشراء.')).toBeVisible();
  await expect(page.locator('.qd-code').first()).toContainText('-PO-');

  // فتح قائمة الطباعة الموحدة والتحقق من زر QR المعطّل والطباعة بلا أسعار
  await page.getByRole('button', { name: 'طباعة' }).click();
  await expect(page.getByRole('menuitem', { name: /رمز QR/ })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'إذن استلام بدون أسعار' }).click();
  expect(await page.evaluate(() => window.qdPrinted)).toBe(1);

  // التحويل إلى أذن استلام من الأمر وترحيله
  await page.getByRole('button', { name: 'استلام بضاعة' }).click();
  await expect(page.getByText('أذن استلام بضاعة')).toBeVisible();
  await page.getByRole('button', { name: 'ترحيل الاستلام' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل' }).click();
  await expect(page.getByText('رُحّل أذن الاستلام.')).toBeVisible();
  await expect(page.locator('.qd-code').first()).toContainText('-GR-');
});

test('PB-UI2 فاتورة شراء «من استلام» (المطابقة الثلاثية) + التحقق من إصلاح النقدي بدون خزينة', async ({ page }, info) => {
  const supName = tag(info, 'مورد مطابقة ب');
  const supId = await cmd(page, 'parties.create', { kind: 'organization', name: supName, roles: ['supplier'] });
  const v = await firstVariant();
  const { b, w, today } = await firstBranchWh();

  // تجهيز أذن استلام مُرحَّل لهذا المورد
  const grId = await cmd(page, 'gr.save', { branch: b, warehouse: w, supplier: supId, date: today, lines: [{ variant: v.id, qty: 4, price: 25 }] });
  await cmd(page, 'gr.post', { receipt: grId, version: 1 });

  await open(page, '#/purchases/invoices');
  await addButton(page, info, '+ فاتورة شراء').click();
  await page.getByRole('combobox', { name: 'المورد', exact: true }).selectOption({ label: supName });

  // فتح «من استلام» (على الحاسوب مباشرة، وعلى الجوال داخل قائمة المزيد)
  if (mobile(info)) {
    await page.getByRole('button', { name: 'المزيد ▾' }).click();
    await page.getByRole('menuitem', { name: 'من استلام' }).click();
  } else {
    await page.getByRole('button', { name: 'من استلام' }).click();
  }
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByText('إدراج أصناف من أذن استلام')).toBeVisible();
  await dlg.locator('input[type="checkbox"]').first().check();
  await dlg.getByRole('button', { name: 'إدراج المختار' }).click();
  await expect(page.getByText('أُدرج 1 سطر من الاستلام.')).toBeVisible();

  // فحص إصلاح الجزء أ: اختيار دفع نقداً بلا خزينة يعطّل زر الترحيل ويظهر تنبيهاً
  await page.getByRole('combobox', { name: 'الدفع', exact: true }).selectOption('cash');
  await expect(page.locator('[data-post]')).toBeDisabled();
  await expect(page.getByText('اختر الخزينة من تبويب «السداد» للفاتورة النقدية.')).toBeVisible();
  await page.getByRole('combobox', { name: 'الدفع', exact: true }).selectOption('credit');
  await expect(page.locator('[data-post]')).toBeEnabled();

  // ترحيل الفاتورة المطابقة للاستلام
  await page.locator('[data-post]').click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل' }).click();
  await expect(page.getByText('رُحّلت الفاتورة.')).toBeVisible();
  if (!mobile(info)) {
    await expect(page.getByRole('button', { name: 'الاستلام (1)' })).toBeVisible();
  }
});

test('PB-UI3 التكاليف الإضافية (بند آجل بمورد) ومرتجع المشتريات من فاتورة مُرحَّلة', async ({ page }, info) => {
  const supName = tag(info, 'مورد تكاليف ومرتجع');
  const supId = await cmd(page, 'parties.create', { kind: 'organization', name: supName, roles: ['supplier'] });
  const v = await firstVariant();
  const { b, w, today } = await firstBranchWh();

  // فاتورة شراء مُرحَّلة بـ 5 قطع بسعر 40
  const invId = await cmd(page, 'purchases.save', { branch: b, warehouse: w, supplier: supId, date: today, lines: [{ variant: v.id, qty: 5, price: 40 }] });
  await cmd(page, 'purchases.post', { invoice: invId, version: 1 });

  // 1) سند تكاليف إضافية مرتبط بالفاتورة
  await open(page, `#/purchases/landed-costs?invoice=${invId}`);
  await expect(page.getByText('سند تكاليف إضافية')).toBeVisible();
  await page.getByRole('combobox', { name: 'الجهة', exact: true }).selectOption({ label: supName });
  await page.getByRole('textbox', { name: 'المبلغ', exact: true }).fill('50');
  await page.getByRole('textbox', { name: 'المبلغ', exact: true }).blur();
  await page.getByRole('button', { name: 'ترحيل التكاليف' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل' }).click();
  await expect(page.getByText('رُحّل سند التكاليف.')).toBeVisible();
  await expect(page.locator('.qd-code').first()).toContainText('-LC-');
  await expect(page.getByText('التوزيع المُرحَّل')).toBeVisible();

  // 2) مرتجع مشتريات من نفس الفاتورة (قطعة واحدة)
  await open(page, `#/purchases/returns?invoice=${invId}`);
  await expect(page.getByText('مرتجع مشتريات')).toBeVisible();
  await page.getByRole('textbox', { name: 'سبب الإرجاع', exact: true }).fill('تلف في التغليف');
  const qIn = page.getByRole('textbox', { name: 'الكمية المرتجعة', exact: true }).first();
  await qIn.fill('1');
  await qIn.blur();
  await expect(page.getByText('معاينة القيد المحاسبي')).toBeVisible();
  await page.getByRole('button', { name: 'ترحيل المرتجع' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'ترحيل' }).click();
  await expect(page.getByText('رُحّل المرتجع.')).toBeVisible();
  await expect(page.locator('.qd-code').first()).toContainText('-PR-');
});
