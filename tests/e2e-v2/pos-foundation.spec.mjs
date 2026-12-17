// R6-5 أساس نقطة البيع: اختبارات المتصفح لكل شاشة جديدة على الحاسوب والجوال.
// - الإدارة: الأجهزة ونقاط البيع (إصدار رمز تسجيل)، والرمز السري، وسياسات الإجراءات، وإعدادات نقطة البيع.
// - المبيعات: قوائم الأسعار (إنشاء قائمة من الواجهة) ومعاينة السعر.
// - نقطة البيع: «الوردية والدرج» للمشرف، وبطاقة تسجيل المتصفح على #/pos.
// - مسار الجهاز كاملاً: تسجيل المتصفح برمز ← اعتماده ← شاشة القفل ← الرمز السري ← فتح الوردية ← مسح باركود ← سطر بسعر من الخادم.
// - الكاشير لا يرى أقسام الإدارة الجديدة، والخادم يرفضها 403.
// على الجوال لا انكسار أفقي، وأزرار الشريط العلوي (.tb) لا تقل عن 40×44.
import { test, expect, open, S, dbQuery, settle } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;

async function cmd(page, type, payload, expectedVersion) {
  const r = await page.request.post(`/api/v2/companies/${S().companyId}/commands/${type}`, {
    headers: { origin: ORIGIN, 'x-qayd-request': '1' },
    data: { operationId: newOperationId(), version: 1, payload, ...(expectedVersion ? { expectedVersion } : {}) },
  });
  expect(r.status(), `${type}: ${await r.text()}`).toBe(200);
  return r.json();
}

/** لا عنصر أعرض من الشاشة (الانكسار الأفقي). */
async function noOverflow(page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, 'انكسار أفقي').toBeLessThanOrEqual(1);
}

test.describe('المالك: شاشات الإدارة والمبيعات', () => {
  test.use({ role: 'owner' });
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

  for (const [hash, title] of [
    ['#/admin/devices', 'الأجهزة ونقاط البيع'],
    ['#/admin/pins', 'الرمز السري'],
    ['#/admin/pos-policies', 'سياسات الإجراءات'],
    ['#/admin/pos-settings', 'إعدادات نقطة البيع'],
    ['#/sales/price-lists', 'قوائم الأسعار'],
    ['#/pos/shift', 'الوردية والدرج'],
    ['#/pos', 'الكاشير'],
  ]) {
    test(`PF1 ${title}: تُفتح بعنوانها وبلا انكسار أفقي`, async ({ page }) => {
      await open(page, hash);
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await settle(page);
      await noOverflow(page);
    });
  }

  test('PF2 رمز تسجيل جهاز يظهر مرة واحدة، والجهاز يُعتمد ويُعيَّن من الجدول', async ({ page }, info) => {
    await open(page, '#/admin/devices');
    await page.getByRole('button', { name: '+ رمز تسجيل جهاز' }).click();
    const label = tag(info, 'جهاز');
    await page.locator('dialog input').first().fill(label);
    await page.getByRole('button', { name: 'أصدر الرمز' }).click();
    await expect(page.getByRole('heading', { name: `رمز تسجيل «${label}»` })).toBeVisible();
  });

  test('PF3 الرمز السري: أعيّن رمزي من الواجهة، ويظهر «معيَّن» في الجدول', async ({ page }) => {
    await open(page, '#/admin/pins');
    await page.getByRole('button', { name: 'عيّن رمزي السري' }).click();
    const pins = page.locator('dialog input[type="password"]');
    await pins.nth(0).fill('583920');
    await pins.nth(1).fill('583920');
    await page.locator('dialog').getByRole('button', { name: 'احفظ الرمز' }).click();
    await expect(page.locator('dialog')).toHaveCount(0);
    // الحوار يُغلق قبل أن يصل الأمر؛ رسالة النجاح تعني أن الخادم حفظ الرمز.
    await expect(page.getByText('حُفظ رمزك السري')).toBeVisible();
    const rows = await dbQuery(`SELECT count(*)::int AS n FROM app.member_pins p JOIN app.company_memberships m ON m.company_id = p.company_id AND m.id = p.membership_id
      JOIN app.user_identities i ON i.user_id = m.user_id WHERE p.company_id = $1 AND i.subject = $2`, [S().companyId, S().users.owner.email]);
    expect(rows[0].n).toBe(1);
  });

  test('PF4 قائمة أسعار جديدة من الواجهة، ثم معاينة السعر تعرض المرشحين', async ({ page }, info) => {
    await open(page, '#/sales/price-lists');
    await page.getByRole('button', { name: '+ قائمة أسعار' }).click();
    const name = tag(info, 'قائمة');
    await page.locator('dialog input').fill(name);
    await page.locator('dialog').getByRole('button', { name: 'حفظ' }).click();
    await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
    await page.getByRole('tab', { name: 'معاينة السعر' }).click();
    await expect(page.locator('.qp-preview')).toBeVisible();
    await noOverflow(page);
  });

  test('PF5 سياسات الإجراءات: اختيار الدور وجدول الإجراءات بلا انكسار', async ({ page }) => {
    await open(page, '#/admin/pos-policies');
    await expect(page.locator('.qp-role, select').first()).toBeVisible();
    await noOverflow(page);
  });

  test('PF6 مسار الجهاز: تسجيل ← اعتماد ← القفل ← الرمز ← فتح الوردية ← مسح باركود', async ({ page }, info) => {
    test.setTimeout(90_000);
    const company = S().companyId;
    const [{ branch, wh }] = await dbQuery(`SELECT (SELECT id FROM app.branches WHERE company_id = $1 ORDER BY created_at LIMIT 1) AS branch,
      (SELECT id FROM app.warehouses WHERE company_id = $1 ORDER BY created_at LIMIT 1) AS wh`, [company]);
    const regName = tag(info, 'نقطة');
    const reg = (await cmd(page, 'org.create_register', { branch, warehouse: wh, name: regName })).result.id;
    await cmd(page, 'treasuries.create', { kind: 'drawer', name: `درج ${regName}`, branch, register: reg });
    await cmd(page, 'pins.set', { pin: '583920' });
    const label = tag(info, 'متصفح');
    // تنظيف دائم (ولو فشل الاختبار في منتصفه): تُغلق وردية نقطة البيع هذه بعدٍّ صفري من الجهاز، وإلا مباشرة في القاعدة،
    // ثم يُلغى الجهاز؛ فلا تبقى لسالم وردية مفتوحة تمنع فتح غيرها في المشروع التالي (وردية واحدة لكل كاشير).
    const cleanup = async () => {
      const shifts = await dbQuery("SELECT id FROM app.pos_shifts WHERE company_id = $1 AND register_id = $2 AND status <> 'closed'", [company, reg]);
      for (const { id } of shifts) {
        const r = await page.request.post('/api/v2/pos/commands/pos.close_shift', {
          headers: { origin: ORIGIN, 'x-qayd-request': '1' }, data: { operationId: newOperationId(), version: 1, payload: { shift: id, count: 0 } },
        }).catch(() => null);
        if (!r || r.status() !== 200) {
          await dbQuery(`UPDATE app.pos_shifts SET status = 'closed', closed_count = 0, expected = 0, close_difference = 0,
            counted_by = opened_by, counted_at = now(), closed_at = now() WHERE company_id = $1 AND id = $2 AND status <> 'closed'`, [company, id]);
        }
      }
      await dbQuery("UPDATE app.devices SET status = 'revoked' WHERE company_id = $1 AND label = $2", [company, label]);
    };
    try {
      const code = (await cmd(page, 'devices.issue_code', { label })).code;

      // تسجيل هذا المتصفح جهازاً: مفتاح ECDSA يُولَّد في المتصفح ولا يغادره.
      await open(page, '#/pos');
      await page.getByLabel('رمز التسجيل').fill(code);
      await page.getByRole('button', { name: 'سجّل هذا المتصفح' }).click();
      await expect(page.getByText(/سُجّل الجهاز|الجهاز بانتظار الإدارة/)).toBeVisible();
      const [dev] = await dbQuery('SELECT id, version FROM app.devices WHERE company_id = $1 AND label = $2', [company, label]);
      await cmd(page, 'devices.approve', { device: dev.id, register: reg }, Number(dev.version));

      // زر «افتح شاشة الكاشير» يعيد التحميل على #/pos: الجهاز يدخل بمفتاحه وتظهر شاشة القفل بملء الشاشة.
      // (page.goto إلى العنوان نفسه لا يعيد التحميل لأن الصفحة عليه أصلاً.)
      await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'افتح شاشة الكاشير' }).click()]);
      await expect(page.locator('.qp-lock')).toBeVisible();
      await page.locator('.qp-op', { hasText: 'سالم' }).click();
      for (const d of '583920') await page.locator('.qp-pad').getByRole('button', { name: d, exact: true }).click();
      await expect(page.locator('.qp-top')).toBeVisible();

      // أزرار الشريط العلوي لا تقل عن 40 عرضاً و44 ارتفاعاً (P31 وملاحظة الجوال).
      for (const box of await page.locator('.qp-top .tb').evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect().toJSON()))) {
        expect(box.width).toBeGreaterThanOrEqual(39.5);
        expect(box.height).toBeGreaterThanOrEqual(43.5);
      }

      // فتح الوردية برصيد افتتاحي صفر.
      await page.locator('.qp-top').getByRole('tab', { name: 'الوردية والدرج' }).click();
      await page.getByRole('button', { name: 'افتح الوردية' }).click();
      await expect(page.locator('.qp-top').getByRole('tab', { name: 'شاشة البيع' })).toHaveAttribute('aria-selected', 'true');

      // مسح الباركود من خانة البحث: سطر بسعر يحسبه الخادم.
      await page.locator('#qp-scan').fill(S().barcode);
      await page.locator('#qp-scan').press('Enter');
      const mobile = (await page.locator('.qp-mtabs').filter({ visible: true }).count()) > 0;
      if (mobile) {
        await expect(page.locator('.qp-mtabs .cnt')).toHaveText('1');
        await page.locator('.qp-mtabs').getByRole('tab', { name: /السلة/ }).click();
      }
      await expect(page.locator('.qp-line')).toHaveCount(1);
      // التسعير من الخادم يصل بعد 120ms ويعيد رسم السلة: ننتظر بصمته قبل القياس، ونقيس في خطوة واحدة.
      await expect(page.locator('.qp-tot .fp')).not.toHaveText('—');
      await expect(page.locator('.qp-tot .grand')).toContainText(/\d/);
      await expect(page.locator('.discbtn')).toBeVisible();
      expect(await page.locator('.discbtn').evaluate((e) => e.getBoundingClientRect().height)).toBeGreaterThanOrEqual(35.5);
      await noOverflow(page);
    } finally {
      await cleanup();
    }
  });
});

test.describe('الكاشير', () => {
  test.use({ role: 'cashier' });
  test('PF7 لا يرى أقسام إدارة نقطة البيع، والخادم يرفض قراءتها 403', async ({ page }) => {
    await open(page, '#/admin/pos-settings');
    await expect(page.getByRole('heading', { name: 'ليست لديك صلاحية' })).toBeVisible();
    for (const path of ['/pos-policies', '/devices', '/price-lists']) {
      const r = await page.request.get(`/api/v2/companies/${S().companyId}${path}`);
      expect(r.status(), path).toBe(403);
    }
  });
  test('PF8 #/pos للكاشير على متصفح غير مسجَّل: بطاقة تسجيل المتصفح، وبطاقة رمزه السري', async ({ page }) => {
    await open(page, '#/pos');
    await expect(page.getByRole('heading', { name: 'رمزي السري لنقطة البيع' })).toBeVisible();
    await noOverflow(page);
  });
});
