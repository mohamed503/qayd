// R6-4 الجزء ج: اختبارات المتصفح لصفحة «سعر الموازي (Dinarix)» (لقطة اليوم، المعدن للعرض، اعتماد المقترح المعلّق)،
// و«الهوامش وتكلفة الاستبدال» (البحث يُبقي المؤشر في الحقل، وتكلفة الاستبدال بعد فاتورة مرحّلة)، و«تقارير المشتريات»
// (المحور، حسب المورد، المجموع)، و«إعدادات الفواتير» (حد تنبيه الهامش)، و«الصلاحيات» (أمين المخزن: مسودة المرتجع لا ترحيله).
// على الجوال: الجداول table.stack تُكدَّس صفوفها، وكل خلية .line تحمل عنوانها في data-l.
import { test, expect, open, S, dbQuery } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;

let saved = [];
test.beforeEach(async () => {
  saved = await dbQuery(`SELECT id, mfa_at, reauth_at FROM app.sessions
    WHERE revoked_at IS NULL AND NOT pending_mfa AND user_id = (SELECT user_id FROM app.user_identities WHERE subject = $1)`, [S().users.owner.email]);
  await dbQuery('UPDATE app.sessions SET mfa_at = now(), reauth_at = now() WHERE id = ANY($1::uuid[])', [saved.map((x) => x.id)]);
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

/** مورد جديد وفاتورة شراء مرحّلة بالدينار آجلاً بقطعتين. */
async function postedInvoice(page, info, what) {
  const supName = tag(info, what);
  const sup = await cmd(page, 'parties.create', { kind: 'organization', name: supName, roles: ['supplier'] });
  const v = await firstVariant();
  const b = (await dbQuery('SELECT id FROM app.branches WHERE company_id = $1 LIMIT 1', [S().companyId]))[0].id;
  const w = (await dbQuery("SELECT id FROM app.warehouses WHERE company_id = $1 AND status = 'active' LIMIT 1", [S().companyId]))[0].id;
  const today = (await dbQuery("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date)::text AS d"))[0].d;
  const id = await cmd(page, 'purchases.save', { branch: b, warehouse: w, supplier: sup, date: today, currency: 'LYD', settlement: 'credit', lines: [{ variant: v.id, qty: 2, price: 4 }] });
  await cmd(page, 'purchases.post', { invoice: id, version: 1 });
  return { supName, v };
}

test('PC-UI1 سعر الموازي: لقطة اليوم، المعدن للعرض فقط، واعتماد المقترح المعلّق برمز التحقق', async ({ page }) => {
  const c = S().companyId;
  // سياسة USD إن لم تكن، ولقطة ناجحة لليوم (مشتركة بين المشروعين)، ومقترح معلّق جديد كما يكتبه العامل (بلا مُدخِل)
  if (!(await dbQuery("SELECT 1 FROM app.fx_rate_policies WHERE company_id = $1 AND currency = 'USD'", [c])).length) {
    await cmd(page, 'fx.set_policy', { currency: 'USD', rate_type: 'market', max_deviation_pct: 5, max_age_hours: 720 });
  }
  await dbQuery(`INSERT INTO app.fx_feed_snapshots (id, source, fetched_on, as_of, status, quotes)
    SELECT app_private.new_id(), 'dinarix', d, d, 'ok', 2 FROM (SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date AS d) x
    ON CONFLICT (source, as_of) WHERE status = 'ok' DO NOTHING`);
  const snap = (await dbQuery(`SELECT id FROM app.fx_feed_snapshots WHERE source = 'dinarix' AND status = 'ok'
    AND as_of = (now() AT TIME ZONE 'Africa/Tripoli')::date`))[0].id;
  await dbQuery(`INSERT INTO app.fx_feed_quotes (snapshot_id, code, kind, buy, sell) VALUES ($1, 'USD', 'currency', 7.15, 7.25), ($1, 'XAU', 'metal', 400, 410)
    ON CONFLICT DO NOTHING`, [snap]);
  await dbQuery(`UPDATE app.fx_rates SET status = 'rejected', reason = 'حلّ محله مقترح أحدث'
    WHERE company_id = $1 AND currency = 'USD' AND source = 'dinarix' AND status = 'pending'`, [c]);
  // المقترح مفتاحه (الشركة، العملة، اللقطة) فريد: كل تشغيل (الحاسوب ثم الجوال، أو إعادة التشغيل في اليوم نفسه) يأخذ لقطة
  // «لا جديد اليوم» خاصة به، كما لو جلب العامل مرة أخرى بالتاريخ نفسه، فلا يتصادم مع مقترح سابق اعتُمد
  const [{ id: ref }] = await dbQuery(`INSERT INTO app.fx_feed_snapshots (id, source, fetched_on, as_of, status)
    SELECT app_private.new_id(), 'dinarix', d, d, 'unchanged' FROM (SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date AS d) x RETURNING id`);
  await dbQuery(`INSERT INTO app.fx_rates (company_id, id, currency, rate_type, rate, effective_at, entered_by, second_required, source, source_ref)
    VALUES ($1, app_private.new_id(), 'USD', 'market', 7.25, now(), NULL, false, 'dinarix', jsonb_build_object('snapshot', $2::uuid, 'side', 'sell'))`, [c, ref]);

  await open(page, '#/accounting/fx-feed');
  await expect(page.getByRole('heading', { name: 'سعر الموازي (Dinarix)' })).toBeVisible();
  const usd = page.locator('.qd-fxf-table tbody tr[data-code="USD"]');
  await expect(usd.locator('td[data-l="سعر البيع"]')).toHaveText('7.25');
  await expect(usd.locator('td[data-l="المقترح المعلّق"]')).toContainText('مقترح Dinarix');
  await expect(page.getByRole('heading', { name: 'المعادن (للعرض فقط)' })).toBeVisible();
  await expect(page.locator('.qd-fxf-table tbody tr[data-code="XAU"]')).toHaveCount(0);

  await usd.getByRole('button', { name: 'اعتماد' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'اعتماد' }).click();
  await expect(page.getByText('اعتُمد سعر الموازي.')).toBeVisible();
  await expect(usd.locator('td[data-l="المقترح المعلّق"]')).toHaveText('—');
  await expect(usd.locator('td[data-l="الموازي المعتمد"]')).toContainText('7.25');
  const [row] = await dbQuery(`SELECT status, source FROM app.fx_rates WHERE company_id = $1 AND currency = 'USD' AND source = 'dinarix' ORDER BY created_at DESC LIMIT 1`, [c]);
  expect(row).toEqual({ status: 'approved', source: 'dinarix' });
});

test('PC-UI2 الهوامش: البحث يُبقي المؤشر في الحقل، وتكلفة الاستبدال تظهر بعد فاتورة مرحّلة', async ({ page }, info) => {
  const { v } = await postedInvoice(page, info, 'مورد هوامش ج');
  await open(page, '#/purchases/margins');
  await expect(page.getByRole('heading', { name: 'الهوامش وتكلفة الاستبدال' })).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'بحث في الأصناف' });
  await search.click();
  await search.pressSequentially(v.name.slice(0, 6));
  const row = page.locator('.qd-margins-table tbody tr').filter({ hasText: v.name }).first();
  await expect(row).toBeVisible();
  await expect(search).toBeFocused();
  await expect(row.locator('td[data-l="آخر شراء"]')).toContainText('LYD');
  await expect(row.locator('td[data-l="تكلفة الاستبدال"]')).not.toHaveText('—');
  await page.getByRole('button', { name: 'تحت حد التنبيه' }).click();
  await expect(page.getByRole('button', { name: 'تحت حد التنبيه' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('تعذّر التحميل.')).toHaveCount(0);
});

test('PC-UI3 تقارير المشتريات: المحور بستة تقارير، وحسب المورد يعرض المورد الجديد وصافيه', async ({ page }, info) => {
  const { supName } = await postedInvoice(page, info, 'مورد تقارير ج');
  await open(page, '#/purchases/reports');
  await expect(page.getByRole('heading', { name: 'تقارير المشتريات' })).toBeVisible();
  await expect(page.locator('.qd-rep-card')).toHaveCount(6);
  await page.locator('.qd-rep-card[data-report="by-supplier"]').click();
  await expect(page.getByRole('heading', { name: 'حسب المورد' })).toBeVisible();
  const row = page.locator('.qd-prep-table tbody tr').filter({ hasText: supName });
  await expect(row).toHaveCount(1);
  await expect(row.locator('td[data-l="الفواتير"]')).toHaveText('1');
  await expect(row.locator('td[data-l="الصافي"]')).toContainText('8');
  await expect(page.locator('[data-total="by-supplier"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'CSV' })).toBeVisible();
  await page.getByRole('button', { name: '‹ تقارير المشتريات' }).click();
  await page.locator('.qd-rep-card[data-report="grni"]').click();
  await expect(page.getByRole('heading', { name: 'مستلم لم يُفوتر' })).toBeVisible();
  await expect(page.getByText('تعذّر التحميل.')).toHaveCount(0);
});

test('PC-UI4 إعدادات الفواتير: حد تنبيه الهامش يُحفظ ويُقرأ، ثم يُعاد إلى 25', async ({ page }) => {
  await open(page, '#/admin/invoice-settings');
  await expect(page.getByRole('heading', { name: 'إعدادات الفواتير' })).toBeVisible();
  const field = page.getByRole('textbox', { name: 'حد تنبيه الهامش (%)' });
  for (const value of ['40', '25']) {
    await field.fill(value);
    await field.blur();
    await page.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(page.getByText('حُفظت الإعدادات.').last()).toBeVisible();
    await expect(field).toHaveValue(value);
    const [s] = await dbQuery("SELECT settings ->> 'margin_alert_pct' AS v FROM app.document_ui_settings WHERE company_id = $1 AND doc_kind = 'purchase_invoice'", [S().companyId]);
    expect(Number(s.v)).toBe(Number(value));
  }
});

test('PC-UI5 الصلاحيات: أمين المخزن يحضّر مسودة المرتجع ولا يرحّله، ومسؤول المشتريات يرحّله', async ({ page }) => {
  await open(page, '#/admin/permissions');
  await expect(page.getByRole('heading', { name: 'الصلاحيات' })).toBeVisible();
  const rowOf = (key) => page.locator('.qd-perm-table tbody tr').filter({ has: page.getByText(key, { exact: true }) });
  await expect(rowOf('procurement.return_draft').locator('td[data-l="أمين مخزن"]')).toHaveText('✓');
  await expect(rowOf('procurement.return').locator('td[data-l="أمين مخزن"]')).toHaveText('—');
  await expect(rowOf('procurement.return').locator('td[data-l="مسؤول مشتريات"]')).toHaveText('✓');
  await expect(rowOf('fx.feed_settings').locator('td[data-l="أمين مخزن"]')).toHaveText('—');
});
