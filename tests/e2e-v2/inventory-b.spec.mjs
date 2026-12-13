// R6-2 الجزء ب: اختبارات المتصفح لصفحات الجزء ب حسب النموذج المعتمد (المناقلة، الطلب من فرع، الجرد، الاختيار الموحّد، الدفعات والسيريال، التخفيض، البراند).
// المشروعان (حاسوب وجوال) يتشاركان القاعدة نفسها؛ لذا كل ما يُنشأ يحمل اسماً فريداً بالوقت واسم المشروع.
// البيانات المسبقة (مخازن، فرع، رصيد) تُنشأ بأوامر API نفسها التي تستعملها الواجهة.
// لم يُشغَّل في بيئة السحابة (لا متصفح فيها)؛ يُشغَّل محلياً بـ npx playwright test tests/e2e-v2/inventory-b.spec.mjs.
import { test, expect, open, S, dbQuery } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;

/** أمر عبر API بجلسة المالك نفسها؛ يرجع معرّف الناتج. */
async function cmd(page, type, payload) {
  const r = await page.request.post(`/api/v2/companies/${S().companyId}/commands/${type}`, {
    headers: { origin: ORIGIN, 'x-qayd-request': '1' },
    data: { operationId: newOperationId(), version: 1, payload },
  });
  expect(r.status(), `${type}: ${await r.text()}`).toBe(200);
  return (await r.json()).result?.id;
}

const mainBranch = async () => (await dbQuery("SELECT id FROM app.branches WHERE company_id = $1 AND name = 'طرابلس'", [S().companyId]))[0].id;
const variantOf = async (name) => (await dbQuery(
  'SELECT v.id FROM app.product_variants v JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id WHERE p.company_id = $1 AND p.name = $2',
  [S().companyId, name]))[0].id;
const demo = (i) => `صنف تجريبي ${String(i).padStart(3, '0')}`;

/** مخزن جديد في الفرع الرئيسي، برصيد اختياري (أول مدة) لأصناف تجريبية. */
async function warehouse(page, name, stockOf = []) {
  const id = await cmd(page, 'org.create_warehouse', { branch: await mainBranch(), name, kind: 'central' });
  if (stockOf.length) {
    const lines = [];
    for (const i of stockOf) lines.push({ variant: await variantOf(demo(i)), qty: 5, cost: 2 });
    await cmd(page, 'stock.open', { warehouse: id, lines });
  }
  return id;
}

/** نافذة الاختيار الموحّد: بحث، ثم «تحديد الكل الظاهر» معطّل أثناء الكتابة والتحميل، ثم يحدد الظاهر فقط. */
async function pickVisible(page, search, expected) {
  const dlg = page.getByRole('dialog');
  const all = dlg.getByRole('button', { name: 'تحديد الكل الظاهر' });
  await dlg.getByLabel('بحث').fill(search);
  await expect(all).toBeDisabled();
  await expect(dlg.locator('.qd-pick-row')).toHaveCount(expected);
  await expect(all).toBeEnabled();
  await all.click();
  await expect(dlg.getByText(`${expected} مختار`)).toBeVisible();
  await dlg.getByRole('button', { name: 'إدراج المختار' }).click();
  await expect(dlg).toBeHidden();
}

/** يرصد أخطاء الكونسول وردود الخادم الفاشلة (4xx/5xx) في الصفحة. */
function watchNet(page) {
  const bad = [];
  // الأيقونة (favicon) يطلبها المتصفح نفسه ولا تخص الصفحة
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) bad.push(`console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400 && !/favicon/i.test(r.url())) bad.push(`${r.status()} ${r.url()}`); });
  return bad;
}

test('IB1 الاختيار الموحّد في المناقلة: البحث والفلاتر وتحديد الكل الظاهر، ثم مسودة تُحفظ وتُرسل للاعتماد', async ({ page }, info) => {
  const from = tag(info, 'مخزن مصدر');
  const to = tag(info, 'مخزن وجهة');
  await warehouse(page, from, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  await warehouse(page, to);
  await open(page, '#/inventory/transfers');
  await page.getByRole('button', { name: '+ فاتورة مناقلة' }).click();
  const send = page.getByRole('button', { name: 'إرسال للاعتماد' });
  // بلا سطور: الإرسال معطّل (الوجهة تُملأ تلقائياً حين يوجد مخزن ثانٍ، فلا خيار فارغ هنا)
  await page.getByLabel('من مخزن *').selectOption({ label: from });
  await expect(send).toBeDisabled();
  // فلاتر الاختيار ظاهرة (الفئة، البراند، التتبع)، والرصيد لأن مخزن الفاتورة معروف
  await page.getByRole('button', { name: 'اختيار من القائمة' }).click();
  const dlg = page.getByRole('dialog');
  for (const f of ['الفئة', 'البراند', 'الرصيد', 'التتبع']) await expect(dlg.getByRole('combobox', { name: f, exact: true })).toBeVisible();
  await pickVisible(page, 'تجريبي 01', 10);
  await expect(page.locator('tbody tr', { hasText: 'صنف تجريبي 01' })).toHaveCount(10);
  // المخزنان متساويان: معطّل؛ ثم وجهة صحيحة: مفعّل
  await page.getByLabel('إلى مخزن *').selectOption({ label: from });
  await expect(send).toBeDisabled();
  await page.getByLabel('إلى مخزن *').selectOption({ label: to });
  await expect(send).toBeEnabled();
  await page.getByRole('button', { name: 'حفظ كمسودة' }).click();
  await expect(page.getByText('حُفظت المسودة.', { exact: false })).toBeVisible();
  await send.click();
  await page.getByRole('dialog').getByRole('button', { name: 'إرسال' }).click();
  await expect(page.getByText('أُرسلت الفاتورة للاعتماد.')).toBeVisible();
  await expect(page.getByLabel('رقم الفاتورة')).not.toHaveValue('يُعطى عند الإرسال للاعتماد');
});

test('IB2 الطلب من فرع: سبب واضح حين لا يشارك الفرع المورّد أو لا مخزن بيع له، ثم يُرسل بعد ضبطه', async ({ page }, info) => {
  const supplier = tag(info, 'فرع مورّد');
  const sup = await cmd(page, 'org.create_branch', { name: supplier });
  await open(page, '#/inventory/requests');
  await page.getByRole('button', { name: '+ طلب من فرع' }).click();
  const send = page.getByRole('button', { name: 'إرسال الطلب' });
  await page.getByLabel('لفرع *').selectOption({ label: 'طرابلس' });
  await expect(send).toBeDisabled();
  await page.getByLabel('من فرع *').selectOption({ label: supplier });
  await page.getByRole('button', { name: 'اختيار من القائمة' }).click();
  await pickVisible(page, 'تجريبي 02', 10);
  await expect(send).toBeEnabled();
  await send.click();
  await page.getByRole('dialog').getByRole('button', { name: 'إرسال' }).click();
  await expect(page.getByRole('alert')).toHaveText(/الفرع المورّد (لم يفعّل مشاركة التوفر|ليس له مخزن بيع نشط)/);
  await expect(page.getByText('غير موجود')).toHaveCount(0);
  // الفرع المورّد يُضبط: مخزن بيع ومشاركة التوفر، ثم الإرسال ينجح
  await cmd(page, 'org.create_warehouse', { branch: sup, name: tag(info, 'مخزن بيع'), kind: 'sales' });
  await cmd(page, 'stock_requests.set_settings', { branch: sup, shares: true });
  await send.click();
  await page.getByRole('dialog').getByRole('button', { name: 'إرسال' }).click();
  await expect(page.getByText('أُرسل الطلب.')).toBeVisible();
});

test('IB3 جرد مخزن فارغ: لا «غير موجود»، بل ملاحظة واضحة، وصنف وجدته يُضاف ويُحفظ عدّه', async ({ page }, info) => {
  const name = tag(info, 'مخزن فارغ');
  await warehouse(page, name);
  await open(page, '#/inventory/counts');
  await page.getByRole('button', { name: '+ جرد جديد' }).click();
  await page.getByRole('dialog').getByRole('combobox', { name: 'المخزن', exact: true }).selectOption({ label: name });
  await page.getByRole('dialog').getByRole('button', { name: 'بدء الجرد' }).click();
  await expect(page.getByText(/لا أصناف برصيد في هذا المخزن الآن/)).toBeVisible();
  await expect(page.getByText('غير موجود')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: '+ صنف وجدته' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('بحث').fill(demo(31));
  await expect(dlg.locator('.qd-pick-row')).toHaveCount(1);
  await dlg.getByLabel(`اختيار ${demo(31)}`).check();
  await dlg.getByRole('button', { name: 'إدراج المختار' }).click();
  await page.getByLabel(`المعدود من ${demo(31)}`).fill('2');
  await page.getByRole('button', { name: /^حفظ العدّ/ }).click();
  await expect(page.getByText('حُفظ العدّ.')).toBeVisible();
  await expect(page.getByLabel(`المعدود من ${demo(31)}`)).toHaveValue('2');
});

test('IB4 جرد مخزن فيه رصيد: السطور تظهر ويُدخل المعدود ويُحفظ', async ({ page }, info) => {
  const name = tag(info, 'مخزن برصيد');
  await warehouse(page, name, [41]);
  await open(page, '#/inventory/counts');
  await page.getByRole('button', { name: '+ جرد جديد' }).click();
  await page.getByRole('dialog').getByRole('combobox', { name: 'المخزن', exact: true }).selectOption({ label: name });
  await page.getByRole('dialog').getByRole('button', { name: 'بدء الجرد' }).click();
  const qty = page.getByLabel(`المعدود من ${demo(41)}`);
  await expect(qty).toBeVisible();
  await qty.fill('4');
  await page.getByRole('button', { name: /^حفظ العدّ/ }).click();
  await expect(page.getByText('حُفظ العدّ.')).toBeVisible();
  await expect(page.getByLabel(`المعدود من ${demo(41)}`)).toHaveValue('4');
});

test('IB5 الدفعات والسيريال، والتخفيض، وفلتر البراند في الأصناف: تفتح بلا أخطاء كونسول أو شبكة', async ({ page }, info) => {
  const brand = tag(info, 'براند');
  await cmd(page, 'catalog.create_brand', { name: brand });
  const bad = watchNet(page);
  await open(page, '#/inventory/tracking');
  await expect(page.getByRole('heading', { name: 'الدفعات والسيريال' })).toBeVisible();
  await open(page, '#/inventory/writedown');
  await expect(page.getByRole('heading', { name: 'تخفيض قيمة المخزون' })).toBeVisible();
  await open(page, '#/inventory/products');
  await expect(page.getByRole('heading', { name: 'الأصناف' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'البراند', exact: true }).locator('option', { hasText: brand })).toHaveCount(1);
  await expect(page.getByRole('combobox', { name: 'المخزن', exact: true })).toBeVisible();
  expect(bad, 'أخطاء كونسول أو ردود فاشلة').toEqual([]);
});
