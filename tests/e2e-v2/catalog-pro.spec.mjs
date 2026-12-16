// R6-4 الكتالوج الاحترافي: اختبارات المتصفح لبطاقة الصنف بتبويباتها الخمسة (التعبئة بالسلسلة والباركود الداخلي،
// قفل الوحدة الأساسية الموحّد K2، تغيير الوحدة قبل القفل)، و«القاموس والحقول» (حقل مخصص بعمود في الفاتورة)،
// وقيمة الحقل في البطاقة ثم عموده في ⚙ فاتورة الشراء، و«استيراد الأصناف» من ملف xlsx حقيقي يُبنى هنا
// (المطابقة التلقائية، الأخطاء برقم الصف، استبعاد الخاطئ، الحفظ، ثم «موجود، سيُتجاهل» عند إعادة الملف).
// كل ما يُنشأ يحمل اسم المشروع والوقت، فيُعاد التشغيل على الحاسوب والجوال معاً بلا تعارض.
// لم يُشغَّل في السحابة (لا متصفح فيها)؛ محلياً: npx playwright test -c playwright.v2.config.mjs tests/e2e-v2/catalog-pro.spec.mjs
import zlib from 'node:zlib';
import { test, expect, open, S, dbQuery } from './fixtures.mjs';
import { ORIGIN } from './paths.mjs';
import { newOperationId } from '../../scripts/v2-stack.mjs';

test.use({ role: 'owner' });

const stamp = Date.now();
const tag = (info, what) => `${what} ${info.project.name} ${stamp}`;
const mobile = (info) => info.project.name === 'mobile';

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

const product = (page, name, extra = {}) => cmd(page, 'catalog.create_product', { kind: 'goods', name, unit: 'قطعة', price: 5, options: [], variants: [{ values: [] }], ...extra });

/** يفتح بطاقة الصنف من قائمة الأصناف بالبحث بالاسم. */
async function openCard(page, name) {
  await open(page, '#/inventory/products');
  await page.getByPlaceholder('ابحث بالاسم أو امسح الباركود...').fill(name);
  const row = page.locator('tbody tr', { hasText: name });
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}
const tab = (page, label) => page.getByRole('tab', { name: label });

test('CP-UI1 التعبئة: كرتونة 12 من البطاقة ⇒ سطران في «الوحدات والباركود» برمزين داخليين، والوحدة الأساسية تُقفل', async ({ page }, info) => {
  const name = tag(info, 'صنف تعبئة');
  await product(page, name);
  await openCard(page, name);
  await expect(tab(page, 'البيانات الأساسية')).toHaveAttribute('aria-selected', 'true');
  // قبل التعبئة: الوحدة الأساسية قابلة للتغيير
  await expect(page.getByRole('combobox', { name: 'الوحدة الأساسية' })).toBeEnabled();

  await tab(page, 'الوحدات والتعبئة').click();
  await page.getByRole('button', { name: '+ مستوى أعلى' }).click();
  await page.getByRole('combobox', { name: 'اسم المستوى 1' }).selectOption('كرتونة');
  await page.getByRole('textbox', { name: 'عدد المستوى 1' }).fill('12');
  await page.getByRole('textbox', { name: 'عدد المستوى 1' }).blur();
  await page.getByRole('textbox', { name: 'سعر المستوى 1' }).fill('55');
  await page.getByRole('textbox', { name: 'سعر المستوى 1' }).blur();
  await page.getByRole('button', { name: 'حفظ التعبئة' }).click();
  await expect(page.getByText('حُفظت التعبئة.')).toBeVisible();

  const units = page.locator('section', { has: page.getByRole('heading', { name: 'الوحدات والباركود' }) });
  await expect(units.locator('tbody tr')).toHaveCount(2);
  await expect(units.locator('tbody tr').nth(1)).toContainText('كرتونة');
  await expect(units.locator('tbody tr').nth(1)).toContainText('12 قطعة');
  await expect(units.getByText(/^200\d{10}$/)).toHaveCount(2);
  await expect(page.locator('.qd-kc-chain')).toContainText('كرتونة');

  // K2: للصنف وحدة تعبئة ⇒ الوحدة الأساسية مقفلة بسببها، في الواجهة كما في القاعدة
  await tab(page, 'البيانات الأساسية').click();
  await expect(page.getByRole('combobox', { name: 'الوحدة الأساسية' })).toBeDisabled();
  await expect(page.getByText('للصنف وحدات تعبئة مبنية عليها')).toBeVisible();
});

test('CP-UI2 الوحدة الأساسية تتغير من القاموس ما دام الصنف بلا حركة ولا مستند ولا تعبئة', async ({ page }, info) => {
  const name = tag(info, 'صنف وحدة');
  await product(page, name);
  await openCard(page, name);
  await page.getByRole('combobox', { name: 'الوحدة الأساسية' }).selectOption('علبة');
  await page.getByRole('button', { name: 'تغيير الوحدة' }).click();
  await expect(page.getByText('تغيّرت الوحدة الأساسية.')).toBeVisible();
  await expect(page.locator('.qd-inv-meta')).toContainText('الأساسية علبة');
  const row = (await dbQuery('SELECT base_unit FROM app.products WHERE company_id = $1 AND name = $2', [S().companyId, name]))[0];
  expect(row.base_unit).toBe('علبة');
});

test('CP-UI3 حقل مخصص بعمود في الفاتورة: يُعرَّف في «القاموس والحقول»، يُملأ في البطاقة، ويظهر في ⚙ فاتورة الشراء', async ({ page }, info) => {
  // اسم ثابت لكل مشروع (الحقول حتى 30 للشركة): يُنشأ من الواجهة أول مرة، ويُعاد استعماله في كل تشغيل بعدها.
  const fname = `بلد المنشأ ${info.project.name}`;
  await open(page, '#/inventory/catalog-settings');
  await expect(page.getByRole('heading', { name: 'القاموس والحقول' })).toBeVisible();
  const exists = (await dbQuery('SELECT 1 FROM app.item_field_definitions WHERE company_id = $1 AND name = $2', [S().companyId, fname])).length > 0;
  if (!exists) {
    await page.getByRole('textbox', { name: 'اسم الحقل' }).fill(fname);
    await page.getByRole('checkbox', { name: 'عمود في الفاتورة للحقل الجديد' }).check();
    await page.getByRole('checkbox', { name: 'يظهر في الطباعة للحقل الجديد' }).check();
    await page.getByRole('button', { name: 'أضف حقلاً' }).click();
    await expect(page.getByText('أُضيف الحقل.')).toBeVisible();
  }
  await expect(page.getByRole('checkbox', { name: `عمود في الفاتورة: ${fname}` })).toBeChecked();

  const name = tag(info, 'صنف حقل');
  await product(page, name);
  await openCard(page, name);
  await tab(page, 'الحقول المخصصة').click();
  await page.getByRole('textbox', { name: fname, exact: true }).fill('تركيا');
  await page.getByRole('button', { name: 'حفظ القيم' }).click();
  await expect(page.getByText('حُفظت قيم الحقول.')).toBeVisible();
  await expect(page.locator('.qd-kc-pv')).toContainText(`${fname}: تركيا`);

  // فاتورة شراء: الصنف بالإدخال السريع، ثم ⚙ يضيف عمود الحقل وقيمته من البطاقة
  const sName = tag(info, 'مورد الحقل');
  await cmd(page, 'parties.create', { kind: 'organization', name: sName, roles: ['supplier'] });
  await open(page, '#/purchases/invoices');
  await (mobile(info) ? page.locator('.qd-coa-fab', { hasText: '+ فاتورة شراء' }) : page.locator('.qd-pi-headadd', { hasText: '+ فاتورة شراء' })).click();
  await page.getByRole('combobox', { name: 'المورد', exact: true }).selectOption({ label: sName });
  const entry = page.locator('#enName');
  await entry.fill(name);
  await expect(page.locator('.qd-inv-aci').first()).toBeVisible();
  await entry.press('Enter');
  await expect(page.getByRole('textbox', { name: 'السعر', exact: true }).first()).toBeFocused();
  await page.getByRole('button', { name: 'تخصيص الأعمدة' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('checkbox', { name: fname }).check();
  await dlg.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByText('حُفظت الأعمدة.')).toBeVisible();
  const key = (await dbQuery('SELECT key FROM app.item_field_definitions WHERE company_id = $1 AND name = $2', [S().companyId, fname]))[0].key;
  await expect(page.locator(`td.qd-pi-c-cf_${key}`).first()).toHaveText('تركيا');
});

// ——— ملف xlsx حقيقي (zip بضغط deflate) يُبنى هنا بلا مكتبة ———
function zip(files) {
  const parts = [];
  const dir = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const data = zlib.deflateRawSync(raw);
    const n = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(n.length, 28); cen.writeUInt32LE(off, 42);
    parts.push(local, n, data);
    dir.push(cen, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
function xlsx(rows) {
  const strings = [];
  const si = (v) => { let i = strings.indexOf(v); if (i < 0) { strings.push(v); i = strings.length - 1; } return i; };
  const col = (i) => String.fromCharCode(65 + i);
  const sheet = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (v === '' ? '' : typeof v === 'number'
    ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${si(v)}</v></c>`)).join('')}</row>`).join('');
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  return zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?><workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="الأصناف" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?><worksheet ${ns}><sheetData>${sheet}</sheetData></worksheet>`,
    'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8"?><sst ${ns}>${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`,
  });
}

test('CP-UI4 الاستيراد من xlsx: مطابقة تلقائية، خطأ برقم الصف، استبعاده ثم الحفظ، وإعادة الملف ⇒ «موجود، سيُتجاهل»', async ({ page }, info) => {
  const t = `${info.project.name} ${stamp}`;
  const bc = (n) => `7${String(stamp).slice(-9)}${mobile(info) ? 2 : 1}${n}`;
  const file = xlsx([
    ['اسم الصنف', 'Barcode', 'اللون', 'سعر البيع', 'Cost', 'الوحدة', 'عدد بالكرتونة'],
    [`قميص ${t}`, bc(1), 'أحمر', 45, 22, 'قطعة', 12],
    [`قميص ${t}`, bc(2), 'أزرق', 45, 22, 'قطعة', 12],
    [`عصير ${t}`, bc(3), '', 3, 1.5, 'علبة', ''],
    [`وشاح ${t}`, bc(4), '', -15, 7, 'قطعة', ''],
  ]);
  const upload = async (again = false) => {
    if (again) await page.getByRole('button', { name: 'ملف آخر' }).click(); // الرابط نفسه لا يعيد بناء الصفحة
    else await open(page, '#/inventory/import');
    await expect(page.getByRole('heading', { name: 'استيراد الأصناف' })).toBeVisible();
    await page.getByLabel('ملف الأصناف').setInputFiles({ name: `أصناف ${t}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file });
    await expect(page.getByRole('heading', { name: /مطابقة الأعمدة/ })).toBeVisible();
  };
  await upload();
  // المطابقة التلقائية بالمرادفات، و«عدد بالكرتونة» وحدة تعبئة كرتونة، واللون سمة
  await expect(page.getByRole('combobox', { name: 'هدف العمود اسم الصنف' })).toHaveValue('name');
  await expect(page.getByRole('combobox', { name: 'هدف العمود Barcode' })).toHaveValue('barcode');
  await expect(page.getByRole('combobox', { name: 'هدف العمود Cost' })).toHaveValue('cost');
  await expect(page.getByRole('combobox', { name: 'هدف العمود عدد بالكرتونة' })).toHaveValue('pack:كرتونة');
  await page.getByRole('combobox', { name: 'هدف العمود اللون' }).selectOption('attr:اللون');
  await page.getByRole('button', { name: 'معاينة' }).click();

  // الصف 5 بسعر سالب: يمنع الحفظ، ويُستبعد بزر واحد
  const errs = page.locator('section', { has: page.getByRole('heading', { name: /^أخطاء/ }) });
  await expect(errs.locator('tbody tr')).toHaveCount(1);
  await expect(errs.locator('tbody tr').first()).toContainText('5');
  await expect(errs.locator('tbody tr').first()).toContainText('سعر غير صالح');
  await expect(page.getByRole('button', { name: /صنفاً|لا جديد/ })).toBeDisabled();
  await page.getByRole('button', { name: /استبعد 1 صفوف خاطئة/ }).click();
  await expect(page.getByText('استُبعد 1 صفاً من الملف.')).toBeVisible();
  await page.getByRole('button', { name: 'احفظ 2 صنفاً' }).click();
  await expect(page.getByRole('heading', { name: 'تم الاستيراد' })).toBeVisible();
  await expect(page.getByText('أُضيف 2 صنفاً و3 متغيراً و1 وحدة تعبئة.')).toBeVisible();

  const shirt = await dbQuery(`SELECT p.base_unit, count(v.id)::int AS n FROM app.products p JOIN app.product_variants v ON v.company_id = p.company_id AND v.product_id = p.id
    WHERE p.company_id = $1 AND p.name = $2 GROUP BY p.base_unit`, [S().companyId, `قميص ${t}`]);
  expect(shirt).toEqual([{ base_unit: 'قطعة', n: 2 }]);
  expect((await dbQuery('SELECT base_unit FROM app.products WHERE company_id = $1 AND name = $2', [S().companyId, `عصير ${t}`]))[0].base_unit).toBe('علبة');

  // الملف نفسه مرة ثانية: الموجود يُتجاهل ويُعرض، ولا جديد للحفظ (والمطابقة المحفوظة تتذكر اللون)
  await upload(true);
  await expect(page.getByRole('combobox', { name: 'هدف العمود اللون' })).toHaveValue('attr:اللون');
  await page.getByRole('button', { name: 'معاينة' }).click();
  await expect(page.getByRole('heading', { name: 'موجود، سيُتجاهل (3)' })).toBeVisible();
});
