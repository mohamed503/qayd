// مخطط كل أمر (R2-03 §3). حقل مجهول = رفض. أمر بلا صف في command_types، أو بحقول تخالفه، يوقف الإقلاع.
import { keyed, normalizeEmail, sha256 } from '../auth/tokens.js';
import { codeHash, enrollmentCode, formatCode } from '../devices/keys.js';
import { hashPin, pinProblem, pinSalt } from '../devices/pins.js';
import { bad, UUID } from '../http/fields.js';
import { HttpError } from '../http/security.js';

const uuid = (v, f) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : bad(f));
const oneOf = (...list) => (v, f) => (list.includes(v) ? v : bad(f));
const match = (re) => (v, f) => (typeof v === 'string' && re.test(v) ? v : bad(f));
const text = (min, max) => (v, f) => {
  const s = typeof v === 'string' ? v.normalize('NFC').trim() : '';
  return [...s].length >= min && [...s].length <= max && !/[\p{Cc}\p{Cs}]/u.test(s) ? s : bad(f);
};
const optional = (check) => Object.assign((v, f) => (v === undefined || v === null ? undefined : check(v, f)), { optional: true });
const brandRef = (v, f) => (v === 'none' ? v : uuid(v, f)); // R6-2B: 'none' يزيل البراند
const list = (check, max) => (v, f) => (Array.isArray(v) && v.length <= max ? v.map((x) => check(x, f)) : bad(f));
export const object = (schema) => Object.assign((v, f) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad(f);
  for (const k of Object.keys(v)) if (!Object.hasOwn(schema, k)) bad(String(k).slice(0, 40));
  return Object.fromEntries(Object.entries(schema).map(([k, check]) => [k, check(v[k], k)]).filter(([, x]) => x !== undefined));
}, { keys: Object.keys(schema) });
const time = (v, f) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) || Number.isNaN(Date.parse(v))) bad(f);
  return new Date(v).toISOString();
};
const number = (v, f) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e14 ? v : bad(f));
const flag = (v, f) => (typeof v === 'boolean' ? v : bad(f));

const email = (v, f) => normalizeEmail(v) ?? bad(f);
const name = text(1, 120);
const reason = optional(text(3, 300));
const permission = match(/^[a-z_]+(\.[a-z_]+)+$/);
const permissions = list(permission, 200);
const limits = list(object({ limit_key: permission, value: number, currency: optional(match(/^[A-Z]{3}$/)) }), 200);
const scope = { branch: optional(uuid), warehouse: optional(uuid), register: optional(uuid), activity: optional(uuid) };
const place = (extra = {}) => object({ name, ...extra }); // R6-1: الرقم من العدّاد

// prepare: سرٌّ يحوّله الخادم قبل القاعدة (بصمة، لا نص)، ومفاتيحه في القاعدة dbKeys. reveal: ما يُعاد لصاحب الأمر وحده ولا يُخزَّن.
// maxBody: حد جسم أكبر لأمر بعينه (الاستيراد)؛ يُقرأ الجسم بعد التحقق من الجلسة. timeoutMs: مهلة استعلام أطول له وحده (الافتراضي 5 ثوانٍ للدور).
// operator: R6-5 أمر يُرسل أيضاً من جهاز البيع بسياق المشغّل (PIN)؛ القاعدة تفرضه بعمود operator_ok.
const company = (payload, { needsVersion = false, prepare, dbKeys, reveal, maxBody, timeoutMs, operator = false } = {}) => ({ scope: 'company', version: 1, payload: object(payload), needsVersion, prepare, dbKeys, reveal, maxBody, timeoutMs, operator });
const required = text(3, 300);
const pinText = (v, f) => (typeof v === 'string' && /^[0-9]{6}$/.test(v) ? v : bad(f));
const codeOf = (x) => enrollmentCode(x.config.hmacKey, x.companyId, x.operationId);
// مال بعملة الشركة: ≤ 3 منازل، وحد numeric(14,3).
const money = (v, f) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 99999999999.999 && Math.abs(Math.round(v * 1000) - v * 1000) < 1e-6 ? v : bad(f));
const positive = (v, f) => (money(v, f) > 0 ? v : bad(f));
// مبلغ بعملة المعاملة: ≤ 6 منازل، موجب، وحد numeric(18,6).
const amountTx = (v, f) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 999999999999.999999 && Math.abs(Math.round(v * 1e6) - v * 1e6) < 1e-3 ? v : bad(f));
// باركود وSKU: القاعدة تطبّع (أرقام عربية ← لاتينية) وترفض غير المقبول؛ هنا الشكل العام والطول.
const code = (v, f) => (typeof v === 'string' && /^[\sA-Za-z0-9٠-٩۰-۹./_-]{1,64}$/.test(v) && v.trim() ? v : bad(f));
const key = match(/^[a-z][a-z0-9_]{1,39}$/);
const variant = object({ values: list(uuid, 10), sku: optional(code), label: optional(text(1, 120)), price: optional(money), barcodes: optional(list(code, 20)) });
// دفتر المخزون (R4-02): كمية بثلاثة منازل؛ التسوية موقّعة غير صفرية.
const qty = positive;
const delta = (v, f) => (typeof v === 'number' && v !== 0 && money(Math.abs(v), f) ? v : bad(f));
// الزبائن والحجوزات (R4-03): القاعدة تطبّع الهاتف (أرقام عربية، 00، فواصل).
const phone = (v, f) => (typeof v === 'string' && /^[\s+0-9٠-٩۰-۹().-]{7,24}$/.test(v) ? v : bad(f));
const int = (min, max) => (v, f) => (Number.isInteger(v) && v >= min && v <= max ? v : bad(f));
// تاريخ تقويمي حقيقي: Date.parse يقبل 2031-02-30 (يرحّله إلى مارس)، والقاعدة ترفضه ⇒ نقارن الرحلة ذهاباً وإياباً.
const dateText = (v, f) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v ? v : bad(f));
// R6-3C: رصيد موقّع (قد يكون صفراً أو سالباً) وسطر كشف المصرف بمبلغ موقّع غير صفري
const signedMoney = (v, f) => (typeof v === 'number' && Number.isFinite(v) && money(Math.abs(v), f) !== undefined ? v : bad(f));
const bankLine = object({ date: dateText, description: optional(text(1, 200)), reference: optional(text(1, 60)), amount: (v, f) => delta(v, f) });
const lotItem = object({ lot: optional(uuid), lot_no: optional(code), expiry: optional(dateText), qty });
const serialIn = object({ sn: optional(code), imei1: optional(code), imei2: optional(code), unit_cost: optional(money), imei_override: optional(flag), reason });
const serialOut = (v, f) => (typeof v === 'string' && v.trim().length >= 1 && v.length <= 64 ? v : serialIn(v, f));
const gs1Text = (v, f) => (typeof v === 'string' && v.length >= 4 && v.length <= 160 ? v : bad(f));
// R6-2: وحدة أكبر تُضاف مع الصنف (لكل متغير، برمز داخلي).
const unitIn = object({ unit: text(1, 20), factor: positive, price: optional(money) });
// R6-2: سطر فاتورة أول المدة بوحدته؛ الدفعات والتسلسلات بالوحدة الأساسية.
const openingLine = object({ variant: uuid, unit: optional(uuid), qty, cost: optional(money),
  lots: optional(list(object({ lot_no: code, expiry: optional(dateText), qty }), 200)), serials: optional(list(code, 1000)) });
// R6-4: سطر فاتورة الشراء (كل حقل عدا الصنف اختياري في المسودة)، وسعر الصرف الفعلي، وعروض الأعمدة
const purchaseLine = object({ variant: uuid, unit: optional(uuid), qty: optional(qty), bonus: optional(money), price: optional(money), discount: optional(money),
  tax: optional(money), warehouse: optional(uuid), note: optional(text(1, 200)), lots: optional(list(object({ lot_no: code, expiry: optional(dateText), qty }), 200)),
  serials: optional(list(code, 1000)), receipt: optional(uuid), receipt_line: optional(int(1, 500)), override_reason: optional(text(3, 300)) });
const fxRate = (v, f) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e10 && Math.abs(Math.round(v * 1e10) - v * 1e10) < 1e-3 ? v : bad(f));
const poLine = object({ variant: uuid, unit: optional(uuid), qty: optional(qty), price: optional(money), discount: optional(money), note: optional(text(1, 200)) });
// R6-8: حقول الطلب القابلة للتعديل قبل التجهيز (العنوان والرسم والمندوب)، وسطر شحنة بكميته وتسلسلاته
const orderFields = { fulfillment: optional(oneOf('pickup', 'courier')), city: (v, f) => (v === null ? null : v === undefined ? undefined : int(1, 32767)(v, f)),
  area: optional(text(1, 120)), street: optional(text(1, 200)), landmark: optional(text(1, 200)), phone2: optional(phone), discount: optional(money), fee: optional(money),
  fee_payer: optional(oneOf('customer', 'store', 'split')), store_share: optional(money), courier: (v, f) => (v === null ? null : v === undefined ? undefined : uuid(v, f)),
  marketer: optional(uuid), allow_open: optional(flag), note: optional(text(1, 500)) };
const shipLine = object({ line: int(1, 500), qty, serials: optional(list(text(1, 64), 1000)) });
const grLine = object({ variant: uuid, unit: optional(uuid), qty: optional(qty), bonus: optional(money), price: optional(money), discount: optional(money),
  order_line: optional(int(1, 500)), warehouse: optional(uuid), note: optional(text(1, 200)),
  lots: optional(list(object({ lot_no: code, expiry: optional(dateText), qty }), 200)), serials: optional(list(code, 1000)) });
const lcManualItem = object({ invoice: uuid, line_no: int(1, 500), amount: money });
const lcLine = object({ cost_type: key, party: optional(uuid), settlement: optional(oneOf('credit', 'cash')), treasury: optional(uuid),
  currency: match(/^[A-Z]{3}$/), rate_basis: optional(oneOf('official', 'market', 'actual')), rate: optional(fxRate), amount: positive,
  method: optional(oneOf('value', 'qty', 'weight', 'volume', 'manual')), manual: optional(list(lcManualItem, 500)), note: optional(text(1, 200)) });
const prLine = object({ invoice_line_no: int(1, 500), qty, warehouse: optional(uuid),
  lots: optional(list(object({ lot: optional(uuid), lot_no: optional(code), expiry: optional(dateText), qty }), 200)),
  serials: optional(list(serialOut, 1000)), note: optional(text(1, 200)) });
const positiveMeasure = (v, f) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e8 ? v : bad(f));
const fieldValue = (v, f) => (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && [...v].length <= 200 && !/[\p{Cc}\p{Cs}]/u.test(v)) ? v : bad(f));
const colKey = match(/^[a-z][a-z0-9_]{0,29}$/);
// خلايا الاستيراد: نص أو رقم كما قُرئ من الملف؛ القاعدة تحكم عليها صفاً صفاً وتعيد الخطأ برقم الصف.
const cellMap = (max) => (v, f) => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > max) bad(f);
  for (const [k, x] of Object.entries(v)) if ([...k].length < 1 || [...k].length > 60 || /[\p{Cc}\p{Cs}]/u.test(k)) bad(f); else fieldValue(x, f);
  return v;
};
const importRow = object({ row: int(1, 1000000), name: optional(fieldValue), barcode: optional(fieldValue), sku: optional(fieldValue), unit: optional(fieldValue),
  price: optional(fieldValue), cost: optional(fieldValue), attrs: optional(cellMap(10)), fields: optional(cellMap(30)),
  packs: optional(list(object({ unit: fieldValue, contains: fieldValue, barcode: optional(fieldValue), price: optional(fieldValue) }), 5)) });
const importBody = {
  rows: list(importRow, 5000),
  new_fields: optional(list(object({ key: match(/^[a-z][a-z0-9_]{1,25}$/), name: text(1, 60), type: oneOf('text', 'number', 'list', 'date', 'bool'), options: optional(list(text(1, 60), 100)) }), 30)),
  kind: optional(oneOf('goods', 'material', 'service')), activity: optional(uuid), mapping: optional(cellMap(40)), fingerprint: optional(match(/^[0-9a-f]{32}$/)),
};
const widthsMap = (v, f) => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 40) bad(f);
  for (const [k, w] of Object.entries(v)) if (!/^[a-z][a-z0-9_]{0,29}$/.test(k) || !Number.isInteger(w) || w < 30 || w > 600) bad(f);
  return v;
};
const trackingObj = object({ track_lot: optional(flag), track_expiry: optional(flag), track_serial: optional(flag), valuation: optional(oneOf('wac', 'specific')), condition: optional(oneOf('new', 'used', 'refurbished')), min_shelf_days: optional(int(0, 3650)) });
const account = (payload) => ({ scope: 'account', version: 1, payload: object(payload), needsVersion: false });
// الدليل والقواعد (R5-01)
const controlKind = oneOf('inventory', 'receivable', 'payable', 'treasury', 'custody');
const ruleLine = object({ line: int(1, 500), group: int(1, 50), side: oneOf('debit', 'credit'), amount: key, role: key });
const ruleCondition = object({ group: int(1, 50), attribute: key, operator: oneOf('eq', 'ne', 'in'), values: list(text(1, 40), 20) });
// الأستاذ العام (R5-02): المبالغ نص عشري بثلاث منازل على الأكثر (لا float)
const amountText = (v, f) => (typeof v === 'string' && /^\d{1,15}(\.\d{1,3})?$/.test(v) && !/^0+(\.0+)?$/.test(v) ? v : bad(f));
// القبض والصرف (R5-04): أجزاء السند بخزائنها، والتخصيص لبنود الطرف
const paymentSplits = (v, f) => (Array.isArray(v) && v.length >= 1 && v.length <= 10 ? list(object({ treasury: uuid, amount: positive, channel: oneOf('cash', 'card', 'transfer', 'wallet'), reference: optional(text(1, 80)), value_date: optional(dateText) }), 10)(v, f) : bad(f));
const paymentAllocations = list(object({ item: uuid, amount: optional(positive) }), 50);
// R6-3B: سطر تسوية اختياري في السند (عمولة/خصم/تقريب) يُغلق الفاتورة كاملة
const paymentAdjustment = object({ kind: oneOf('fee', 'discount', 'rounding'), amount: positive });
// جسم مسودة مالية (R6-3B): كائن ناقص يُحفظ كما هو، ومفاتيحه تفحصها القاعدة من مفاتيح أمره، ويُفحص كاملاً عند الترحيل بمعالج الأمر نفسه.
const draftBody = (v, f) => (v && typeof v === 'object' && !Array.isArray(v) && JSON.stringify(v).length <= 16000 ? v : bad(f));
const dimsMap = (v, f) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad(f);
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(k) || typeof val !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$/.test(val)) bad(f);
    out[k] = val;
  }
  return out;
};
const journalLine = object({ account: uuid, debit: optional(amountText), credit: optional(amountText), branch: uuid, cost_center: optional(uuid), dimensions: optional(dimsMap), memo: optional(text(1, 200)) });
// R6-3: سطر مسودة القيد: كل حقل اختياري (المسودة تُحفظ ناقصة)، والفحص الكامل عند الترحيل.
const journalDraftLine = object({ account: optional(uuid), debit: optional(amountText), credit: optional(amountText), branch: optional(uuid), cost_center: optional(uuid), dimensions: optional(dimsMap), memo: optional(text(1, 200)) });
const openingDraftLine = object({ event: optional(key), amount: optional(amountTx), currency: optional(match(/^[A-Z]{3}$/)), treasury_id: optional(uuid), party: optional(uuid),
  employee: optional(uuid), due_date: optional(dateText), direction: optional(oneOf('debit', 'credit')), advance: optional(flag), description: optional(text(1, 300)) });
const journalLines = (v, f) => (Array.isArray(v) && v.length >= 2 && v.length <= 200 ? v.map((x) => journalLine(x, f)) : bad(f));

// R6-5 نقطة البيع: نسب ومال وفئات العدّ ورمز الموافقة (طلب + 6 أرقام) والسلة كما تبنيها الشاشة.
const pct = (v, f) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 && Math.abs(Math.round(v * 1000) - v * 1000) < 1e-6 ? v : bad(f));
const approval = optional(object({ request: uuid, code: match(/^[0-9]{6}$/) }));
const denominations = optional(list(object({ value: positive, quantity: int(0, 100000) }), 30));
const cartLine = object({ variant: uuid, unit: optional(text(1, 20)), qty: positive, price: optional(money), source: optional(match(/^[a-z_]{1,20}$/)), discount: optional(pct),
  serials: optional(list(text(1, 64), 200)) });
export const posCart = object({ lines: list(cartLine, 200), discount: optional(pct), customer: optional(uuid) });
const POS_ACTIONS = ['line_discount', 'invoice_discount', 'manual_price', 'below_cost', 'void_cart', 'open_drawer', 'reprint', 'close_difference', 'cash_move',
  'credit_over_limit', 'return_without_invoice', 'return_late', 'return_non_returnable', 'refund_card_as_cash'];
// R6-7: سطر المرتجع بفاتورة (رقم سطرها والكمية بوحدته والقطع) أو بلا فاتورة (متغير ووحدة وكمية)
const returnLine = (v, f) => (v && typeof v === 'object' && Object.hasOwn(v, 'line')
  ? object({ line: int(1, 500), qty: positive, serials: optional(list(text(1, 64), 200)) })(v, f)
  : object({ variant: uuid, unit: optional(text(1, 20)), qty: positive })(v, f));
const returnBody = { invoice: optional(uuid), customer: optional(uuid), lines: list(returnLine, 200), refund: optional(oneOf('cash', 'store_credit')) };
const RETURN_ACTIONS = ['return_without_invoice', 'return_late', 'return_non_returnable', 'refund_card_as_cash'];
/** رمز الموافقة: 6 أرقام حتمية من (المفتاح، الشركة، معرّف العملية)، فإعادة الأمر تعيد الرمز نفسه، ولا يُخزَّن إلا بصمته مع الطلب. */
export const approvalCode = (hmacKey, companyId, operationId) => String(keyed(hmacKey, 'pos-approval', `${companyId}:${operationId}`).readUInt32BE(0) % 1000000).padStart(6, '0');
export const approvalHash = (request, code) => sha256(Buffer.from(`pos-approval|${request}|${code}`, 'utf8')).toString('hex');
const posCode = (x) => approvalCode(x.config.hmacKey, x.companyId, x.operationId);
const priceItem = object({ product: optional(uuid), variant: optional(uuid), unit: text(1, 20), price: money });

export const COMMANDS = {
  'members.invite': company({ email, grants: list(object({ role: uuid, ...scope, reason }), 50) }),
  'members.revoke_invitation': company({ invitation: uuid }),
  'members.set_status': company({ membership: uuid, status: oneOf('active', 'suspended', 'ended'), reason }, { needsVersion: true }),
  'roles.create': company({ key: match(/^[a-z][a-z0-9_]{1,39}$/), name, permissions, limits }),
  'roles.update': company({ role: uuid, name, status: oneOf('active', 'inactive'), permissions, limits, reason }, { needsVersion: true }),
  'roles.grant': company({ membership: uuid, role: uuid, ...scope, expires: optional(time), reason }),
  'roles.revoke': company({ grant: uuid, reason }, { needsVersion: true }),
  'roles.set_exception': company({ membership: uuid, permission, effect: oneOf('allow', 'deny'), ...scope, expires: optional(time), reason }),
  'roles.revoke_exception': company({ exception: uuid, reason }, { needsVersion: true }),
  'org.offer_ownership': company({ membership: uuid }),
  'org.cancel_ownership': company({ offer: uuid }),
  'org.accept_ownership': company({ offer: uuid }),
  'org.set_sod_mode': company({ mode: oneOf('self_approval_logged', 'enforced') }),
  'org.grant_reports': company({ groupMembership: uuid }),
  'org.revoke_reports': company({ grant: uuid }),
  'org.request_transfer': company({ toGroup: uuid }),
  'org.cancel_transfer': company({ transfer: uuid }),
  'org.create_branch': company({ name, prefix: optional(match(/^[A-Z][A-Z0-9]{1,4}$/)) }),
  'org.create_warehouse': company({ branch: uuid, name, kind: oneOf('sales', 'central', 'transit', 'quarantine', 'damaged') }),
  'org.create_register': company({ branch: uuid, warehouse: uuid, name }),
  'devices.issue_code': company({ label: text(1, 80) }, { dbKeys: ['label', 'codeHash'],
    prepare: (p, x) => ({ ...p, codeHash: codeHash(codeOf(x)).toString('hex') }), reveal: (x) => ({ code: formatCode(codeOf(x)) }) }),
  'devices.approve': company({ device: uuid, register: optional(uuid) }, { needsVersion: true }),
  'devices.assign': company({ device: uuid, register: uuid, reason }, { needsVersion: true }),
  'devices.unassign': company({ device: uuid, reason }, { needsVersion: true }),
  'devices.set_status': company({ device: uuid, status: oneOf('active', 'suspended', 'revoked'), reason: required }, { needsVersion: true }),
  'pins.set': company({ pin: pinText }, { dbKeys: ['pinHash'], prepare: async (p, x) => {
    const problem = pinProblem(p.pin);
    if (problem) throw Object.assign(new HttpError(422, problem), { field: 'pin' });
    return { pinHash: await hashPin(x.hasher, p.pin, pinSalt(x.config.hmacKey, x.companyId, x.operationId)) };
  } }),
  'pins.clear': company({ membership: uuid, reason: required }),
  'catalog.define_attribute': company({ key, name: text(1, 60), values: list(text(1, 60), 200) }),
  'catalog.add_attribute_values': company({ definition: uuid, values: list(text(1, 60), 200) }),
  'catalog.create_category': company({ name, parent: optional(uuid) }),
  'catalog.create_brand': company({ name: text(1, 60) }), // R6-2B
  'catalog.update_brand': company({ brand: uuid, name: text(1, 60), status: oneOf('active', 'inactive') }, { needsVersion: true }),
  'catalog.create_product': company({ kind: oneOf('goods', 'material', 'service'), name: text(1, 160), category: optional(uuid), activity: optional(uuid), unit: text(1, 20),
    price: optional(money), options: list(uuid, 10), variants: list(variant, 200), tracking: optional(trackingObj), units: optional(list(unitIn, 10)), brand: optional(uuid) }),
  'catalog.set_product_image': company({ product: uuid, image_url: optional(text(1, 200)) }),
  'catalog.update_product': company({ product: uuid, name: text(1, 160), category: optional(uuid), price: optional(money), status: oneOf('active', 'inactive'), reason, brand: optional(brandRef) }, { needsVersion: true }),
  'catalog.add_variants': company({ product: uuid, variants: list(variant, 200) }),
  'catalog.update_variant': company({ variant: uuid, sku: optional(code), label: optional(text(1, 120)), price: optional(money), status: oneOf('active', 'inactive'), reason }, { needsVersion: true }),
  'catalog.add_barcode': company({ variant: uuid, barcode: code, unit: optional(uuid) }),
  'catalog.remove_barcode': company({ barcode: code }),
  'catalog.add_unit': company({ variant: uuid, unit: text(1, 20), factor: positive, price: optional(money) }),
  'catalog.set_reference_cost': company({ variant: uuid, cost: money, source: text(3, 120) }),
  'catalog.set_recipe': company({ variant: uuid, components: list(object({ variant: uuid, qty: positive, wastePct: optional((v, f) => (money(v, f) < 100 ? v : bad(f))) }), 200) }),
  'templates.apply': company({ template: key, activity: uuid }),
  // R6-2: فاتورة أول المدة مسودة بلا رقم، والرقم عند الترحيل.
  'opening_stock.save': company({ draft: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), warehouse: uuid, date: dateText, note: optional(text(1, 300)), lines: list(openingLine, 500) }),
  'opening_stock.delete': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  'opening_stock.post': company({ draft: uuid, version: int(1, 2 ** 31 - 1), reason }),
  'stock.open': company({ warehouse: uuid, lines: list(object({ variant: uuid, qty, cost: money, lots: optional(list(lotItem, 200)), serials: optional(list(serialIn, 200)), gs1: optional(gs1Text) }), 500), reason }, { maxBody: 512 * 1024 }),
  'stock.adjust': company({ warehouse: uuid, lines: list(object({ variant: uuid, qty: delta, cost: optional(money), lots: optional(list(lotItem, 200)), serials: optional(list(serialOut, 200)), gs1: optional(gs1Text) }), 500), reason: required }, { maxBody: 512 * 1024 }),
  'stock.dispose': company({ warehouse: uuid, kind: oneOf('damage', 'loss'), lines: list(object({ variant: uuid, qty, lots: optional(list(lotItem, 200)), serials: optional(list(serialOut, 200)) }), 500), reason: required }),
  'stock.reverse': company({ document: uuid, reason: required }),
  // التخفيض إلى صافي القيمة القابلة للتحقق وعكسه (R5-03)
  'stock.writedown': company({ warehouse: uuid, variant: uuid, amount: positive, reason: required }),
  'stock.writedown_reverse': company({ warehouse: uuid, variant: uuid, amount: positive, reason: required }),
  // الأطراف والخزائن والقبض والصرف (R5-04)
  'parties.create': company({ kind: oneOf('person', 'organization'), name, roles: list(oneOf('customer', 'supplier', 'employee', 'courier'), 4), phone: optional(phone) }),
  'parties.add_role': company({ party: uuid, role: oneOf('customer', 'supplier', 'employee', 'courier') }),
  'treasuries.create': company({ kind: oneOf('drawer', 'safe', 'bank', 'wallet', 'terminal'), name, branch: uuid, register: optional(uuid), account: optional(uuid), currency: optional(match(/^[A-Z]{3}$/)) }),
  'payments.receive': company({ party: uuid, branch: uuid, date: dateText, splits: paymentSplits, allocations: optional(paymentAllocations), recovery: optional(flag), adjustment: optional(paymentAdjustment) }),
  'payments.disburse': company({ party: uuid, branch: uuid, date: dateText, splits: paymentSplits, allocations: optional(paymentAllocations), reason, adjustment: optional(paymentAdjustment) }),
  // R6-3B: سند على حساب عام، وعكس أي سند مرحّل (بسبب ورمز)
  'payments.account_voucher': company({ direction: oneOf('receive', 'disburse'), branch: uuid, date: dateText, treasury: uuid, account: uuid, amount: positive,
    channel: optional(oneOf('cash', 'card', 'transfer', 'wallet')), reference: optional(text(1, 80)), value_date: optional(dateText), cost_center: optional(uuid),
    dimensions: optional(dimsMap), description: text(1, 300) }),
  'payments.reverse': company({ document: uuid, reason: required, date: optional(dateText) }),
  'payments.allocate': company({ debit_item: uuid, credit_item: uuid, amount: positive }),
  'treasury.transfer': company({ from: uuid, to: uuid, amount: positive, reference: optional(text(1, 80)), value_date: optional(dateText) }),
  'treasury.cancel_transfer': company({ transfer: uuid, reason: required }),
  'treasury.reject_transfer': company({ transfer: uuid, reason: required }),
  'treasury.exchange': company({ from: uuid, to: uuid, amount_from: positive, amount_to: positive, date: optional(dateText),
    reference: optional(text(1, 80)), value_date: optional(dateText) }),
  'treasury.receive_transfer': company({ transfer: uuid, counted: money }),
  'treasury.count': company({ treasury: uuid, counted: money, reason }),
  'credit.set_limit': company({ party: uuid, limit: optional(money) }),
  'receivables.set_allowance': company({ target: money, reason: required }),
  'receivables.write_off': company({ open_item: uuid, amount: positive, reason: required }),
  // العملات (R5-05)
  'fx.set_policy': company({ currency: match(/^[A-Z]{3}$/), rate_type: oneOf('official', 'market'), max_age_hours: optional(int(1, 720)), max_deviation_pct: number }),
  'fx.enter': company({ currency: match(/^[A-Z]{3}$/), rate_type: oneOf('official', 'market'), rate: match(/^[0-9]{1,10}(\.[0-9]{1,10})?$/), effective_at: time }),
  'fx.approve': company({ rate: uuid, decision: oneOf('approve', 'reject'), reason }),
  'fx.revalue': company({ as_of: dateText }),
  'fx.feed_settings': company({ enabled: flag, currencies: optional(list(match(/^[A-Z]{3}$/), 60)), version: optional(int(1, 2 ** 31 - 1)) }),
  // الموافقات والمصروفات والرواتب (R5-06)
  'approvals.set_policy': company({ operation: oneOf('journal.post', 'journal.reverse', 'receivables.write_off', 'periods.reopen', 'payroll.approve', 'expenses.create',
    'payments.disburse', 'treasury.exchange'),
    branch: optional(uuid), min_amount: optional(money), steps: list(object({ permission, approvers: int(1, 3) }), 5) }),
  'approvals.decide': company({ request: uuid, decision: oneOf('approve', 'reject'), reason }),
  'approvals.cancel': company({ request: uuid }),
  'expenses.create': company({ branch: uuid, date: dateText, role: optional(key), net: positive, tax: optional(money), settlement: oneOf('cash', 'credit'),
    treasury: optional(uuid), party: optional(uuid), description: text(1, 300), account: optional(uuid), cost_center: optional(uuid), dimensions: optional(dimsMap) }),
  'expenses.update': company({ expense: uuid, date: optional(dateText), role: optional(key), net: optional(positive), tax: optional(money),
    settlement: optional(oneOf('cash', 'credit')), treasury: optional(uuid), party: optional(uuid), description: optional(text(1, 300)),
    account: optional(uuid), cost_center: optional(uuid), dimensions: optional(dimsMap) }),
  'expenses.reverse': company({ expense: uuid, reason: required, date: optional(dateText) }),
  'advances.grant': company({ employee: uuid, amount: positive, treasury: uuid, date: dateText }),
  'advances.repay': company({ employee: uuid, amount: positive, treasury: uuid, date: dateText, reference: optional(text(1, 80)) }),
  'payroll.prepare': company({ branch: uuid, month: dateText, lines: (v, f) => (Array.isArray(v) && v.length >= 1 && v.length <= 500
    ? list(object({ employee: uuid, base: money, allowances: optional(money), deductions: optional(money), advance_deduction: optional(money) }), 500)(v, f) : bad(f)) }),
  'payroll.approve': company({ run: uuid, reason }),
  'payroll.pay': company({ run: uuid, treasury: uuid, date: dateText }),
  'payroll.unapprove': company({ run: uuid, reason: required }),
  'payroll.cancel': company({ run: uuid, reason: required }),
  // الإقفال (R5-07)
  'periods.soft_close': company({ period: uuid }),
  'periods.check': company({ period: uuid }),
  'periods.close': company({ period: uuid }),
  'periods.reopen': company({ period: uuid, reason: required }),
  'periods.close_year': company({ year: uuid }),
  // الأرصدة الافتتاحية (R5-08): بند واحد من ورقة معتمدة؛ المبلغ بعملته حتى 6 منازل
  'opening.post': company({ event: key, branch: uuid, date: dateText, amount: amountTx, currency: optional(match(/^[A-Z]{3}$/)), treasury_id: optional(uuid), party: optional(uuid),
    employee: optional(uuid), due_date: optional(dateText), direction: optional(oneOf('debit', 'credit')), advance: optional(flag), description: optional(text(1, 300)) }),
  // R6-3 الجزء أ: مستند الافتتاح بمسودة؛ السطر كبند opening.post بلا فرع ولا تاريخ (من الرأس)، وكل حقل اختياري في المسودة
  'opening.save_draft': company({ draft: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, date: dateText, note: optional(text(1, 300)), lines: list(openingDraftLine, 300) }),
  'opening.delete_draft': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  'opening.post_draft': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  // R6-4 الجزء أ: فاتورة الشراء بمسودة؛ سطر المسودة ناقص مسموح، والترحيل يطلب الكمية والسعر. السعر الفعلي حتى 10 منازل.
  'suppliers.set_profile': company({ party: uuid, version: optional(int(1, 2 ** 31 - 1)), payment_terms_days: optional(int(0, 365)), currency: optional(match(/^[A-Z]{3}$/)),
    rate_basis: optional(oneOf('official', 'market', 'actual')), renumbers_yearly: optional(flag), note: optional(text(1, 300)) }),
  'purchases.save': company({ invoice: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, warehouse: uuid, supplier: optional(uuid), date: dateText,
    due_date: optional(dateText), currency: optional(match(/^[A-Z]{3}$/)), rate_basis: optional(oneOf('official', 'market', 'actual')), rate: optional(fxRate),
    rate_reference: optional(text(1, 120)), supplier_no: optional(text(1, 40)), settlement: optional(oneOf('credit', 'cash')), treasury: optional(uuid),
    advances: optional(list(object({ item: uuid, amount: amountTx }), 10)), note: optional(text(1, 300)), lines: list(purchaseLine, 500) }),
  'purchases.delete': company({ invoice: uuid, version: int(1, 2 ** 31 - 1) }),
  'purchases.post': company({ invoice: uuid, version: int(1, 2 ** 31 - 1), reason }),
  'purchases.reverse': company({ invoice: uuid, version: int(1, 2 ** 31 - 1), reason: required, date: optional(dateText) }),
  'ui.set_prefs': company({ screen: match(/^[a-z][a-z0-9_.]{2,39}$/), prefs: object({ columns: optional(list(colKey, 40)), widths: optional(widthsMap), density: optional(oneOf('compact', 'normal')) }) }),
  'invoice_settings.set': company({ kind: oneOf('purchase_invoice', 'purchase_order', 'purchase_receipt', 'landed_cost', 'purchase_return'),
    version: optional(int(1, 2 ** 31 - 1)), settings: object({ required_columns: optional(list(colKey, 40)),
    hidden_columns: optional(list(colKey, 40)), require_supplier_no: optional(flag), default_settlement: optional(oneOf('credit', 'cash')),
    default_rate_basis: optional(oneOf('official', 'market', 'actual')), print_format: optional(oneOf('a4', 'receipt80')), show_last_price: optional(flag),
    match_tolerance_pct: optional(money), default_lc_method: optional(oneOf('value', 'qty', 'weight', 'volume', 'manual')), margin_alert_pct: optional(money) }) }),
  // R6-4 الجزء ب: أبعاد المتغير (وزن/حجم)، أوامر الشراء، أذونات الاستلام، التكاليف الإضافية، ومرتجع المشتريات
  'catalog.set_variant_measures': company({ variant: uuid, weight_kg: optional(positiveMeasure), volume_m3: optional(positiveMeasure) }),
  // الكتالوج الاحترافي (K2، K6–K9): السلسلة على الصنف كله، والأب رقم مستوى سابق في القائمة نفسها
  'catalog.set_packaging': company({ product: uuid, levels: list(object({ unit: text(1, 20), contains: positive, parent: optional(int(0, 9)), price: optional(money),
    buy_default: optional(flag), sell_default: optional(flag), can_buy: optional(flag), can_sell: optional(flag) }), 10) }),
  'catalog.change_base_unit': company({ product: uuid, unit: text(1, 20) }, { needsVersion: true }),
  'catalog.add_unit_name': company({ name: text(1, 20), kind: oneOf('count', 'weight', 'length', 'volume') }),
  'catalog.set_unit_name_status': company({ unit_name: uuid, status: oneOf('active', 'inactive') }, { needsVersion: true }),
  'catalog.set_value_extras': company({ product: uuid, extras: list(object({ value: uuid, extra: money }), 200) }),
  // الحقول المخصصة (K10–K12): النوع ثابت، والقيمة نص أو رقم أو منطقي أو null (حذف)، والقاعدة تفحصها بنوع الحقل.
  'catalog.define_field': company({ key: match(/^[a-z][a-z0-9_]{1,25}$/), name: text(1, 60), type: oneOf('text', 'number', 'list', 'date', 'bool'),
    options: optional(list(text(1, 60), 100)), invoice_column: optional(flag), print: optional(flag) }),
  'catalog.update_field': company({ field: uuid, name: optional(text(1, 60)), options: optional(list(text(1, 60), 100)), invoice_column: optional(flag), print: optional(flag),
    position: optional(int(0, 1000)), status: optional(oneOf('active', 'inactive')) }, { needsVersion: true }),
  'catalog.set_field_values': company({ product: uuid, values: list(object({ field: uuid, value: fieldValue }), 30) }),
  'catalog.import_preview': company(importBody, { maxBody: 3 * 1024 * 1024, timeoutMs: 30000 }),
  'catalog.import': company(importBody, { maxBody: 3 * 1024 * 1024, timeoutMs: 60000 }),
  'po.save': company({ order: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, warehouse: uuid, supplier: optional(uuid),
    date: dateText, expected_date: optional(dateText), currency: optional(match(/^[A-Z]{3}$/)), rate_basis: optional(oneOf('official', 'market', 'actual')),
    rate: optional(fxRate), rate_reference: optional(text(1, 120)), note: optional(text(1, 500)), lines: list(poLine, 500) }),
  'po.delete': company({ order: uuid, version: int(1, 2 ** 31 - 1) }),
  'po.approve': company({ order: uuid, version: int(1, 2 ** 31 - 1) }),
  'po.close': company({ order: uuid, version: int(1, 2 ** 31 - 1), reason: required }),
  'gr.save': company({ receipt: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, warehouse: uuid, supplier: optional(uuid),
    order: optional(uuid), date: dateText, currency: optional(match(/^[A-Z]{3}$/)), rate_basis: optional(oneOf('official', 'market', 'actual')),
    rate: optional(fxRate), rate_reference: optional(text(1, 120)), note: optional(text(1, 500)), lines: list(grLine, 500) }),
  'gr.delete': company({ receipt: uuid, version: int(1, 2 ** 31 - 1) }),
  'gr.post': company({ receipt: uuid, version: int(1, 2 ** 31 - 1) }),
  'gr.reverse': company({ receipt: uuid, version: int(1, 2 ** 31 - 1), reason: required, date: optional(dateText) }),
  'lc.save': company({ landed_cost: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, date: dateText,
    note: optional(text(1, 500)), invoices: optional(list(uuid, 50)), lines: optional(list(lcLine, 100)) }),
  'lc.delete': company({ landed_cost: uuid, version: int(1, 2 ** 31 - 1) }),
  'lc.post': company({ landed_cost: uuid, version: int(1, 2 ** 31 - 1), reason }),
  'lc.reverse': company({ landed_cost: uuid, version: int(1, 2 ** 31 - 1), reason: required, date: optional(dateText) }),
  'purchase_returns.save': company({ return: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), invoice: uuid, warehouse: optional(uuid),
    date: dateText, reason: optional(text(1, 300)), note: optional(text(1, 500)), lines: list(prLine, 500) }),
  'purchase_returns.delete': company({ return: uuid, version: int(1, 2 ** 31 - 1) }),
  'purchase_returns.post': company({ return: uuid, version: int(1, 2 ** 31 - 1), reason }),
  'purchase_returns.reverse': company({ return: uuid, version: int(1, 2 ** 31 - 1), reason: required, date: optional(dateText) }),
  'customers.create': company({ name, phone, branch: uuid }),
  'customers.update': company({ customer: uuid, name, phone, verified: flag, reason }, { needsVersion: true }),
  'reservations.reserve': company({ branch: uuid, warehouse: uuid, customer: uuid, source: oneOf('phone', 'whatsapp', 'facebook', 'walk_in', 'storefront', 'other'),
    lines: list(object({ variant: uuid, qty }), 200), waitlist: optional(flag) }),
  'reservations.confirm': company({ reservation: uuid }),
  'reservations.extend': company({ reservation: uuid, until: time, reason }),
  'reservations.release': company({ reservation: uuid, reason: required }),
  'reservations.reallocate': company({ reservation: uuid, warehouse: uuid, reason }),
  'reservations.set_policy': company({ holdHours: int(1, 720), autoRelease: flag, unverifiedOpenMax: int(0, 50), cartMinutes: int(1, 1440) }),
  'transfers.create': company({ from: uuid, to: uuid, transit: optional(uuid), lines: list(object({ variant: uuid, qty, units: optional(list(code, 1000)) }), 500), note: optional(text(1, 300)) }, { maxBody: 512 * 1024 }),
  'transfers.approve': company({ transfer: uuid, reason }),
  'transfers.dispatch': company({ transfer: uuid }),
  'transfers.receive': company({ transfer: uuid, lines: list(object({ line: int(1, 500), qty: money, units: optional(list(code, 1000)) }), 500), final: optional(flag), reason }),
  // R6-2 ب: قطع السيريال على تحويل لم يُرسل، ومسودات فاتورة المناقلة (الرقم عند الإرسال للاعتماد).
  'transfers.pick': company({ transfer: uuid, line: int(1, 500), units: list(code, 500) }),
  'transfer_drafts.save': company({ draft: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), from: uuid, to: uuid, date: dateText, note: optional(text(1, 300)),
    lines: list(object({ variant: uuid, unit: optional(uuid), qty, serials: optional(list(code, 1000)) }), 500) }),
  'transfer_drafts.delete': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  'transfer_drafts.submit': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  'request_drafts.save': company({ draft: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, supplier_branch: uuid, kind: oneOf('pickup_there', 'ship_here'),
    customer: optional(uuid), date: dateText, note: optional(text(1, 300)), lines: list(object({ variant: uuid, unit: optional(uuid), qty }), 200) }),
  'request_drafts.delete': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  'request_drafts.submit': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  'transfers.cancel': company({ transfer: uuid, reason: required }),
  'counts.start': company({ warehouse: uuid, policy: oneOf('freeze', 'live'), scope: oneOf('warehouse', 'lines'), variants: optional(list(uuid, 500)) }),
  'counts.record': company({ session: uuid, lines: list(object({ variant: uuid, qty: optional(money),
    lots: optional(list(object({ lot: optional(uuid), lot_no: optional(code), expiry: optional(dateText), qty: money }), 200)), units: optional(list(code, 1000)) }), 500) }),
  'counts.approve': company({ session: uuid, release: optional(list(uuid, 200)), uncounted: optional(oneOf('skip')), costs: optional(list(object({ variant: uuid, unit_cost: money }), 500)), reason }),
  'counts.cancel': company({ session: uuid, reason: required }),
  'lots.block': company({ lot: uuid, reason: required }),
  'lots.recall': company({ lot: uuid, reason: required }),
  'lots.correct_expiry': company({ lot: uuid, expiry: dateText, reason: required }),
  'reservations.swap_lot': company({ reservation: uuid, line: int(1, 500), lot: uuid }),
  'catalog.enable_tracking': company({ product: uuid, track_lot: optional(flag), track_expiry: optional(flag), track_serial: optional(flag), valuation: optional(oneOf('wac', 'specific')), min_shelf_days: optional(int(0, 3650)),
    warehouses: optional(list(object({ warehouse: uuid, lines: list(object({ variant: uuid, lots: optional(list(object({ lot_no: code, expiry: optional(dateText), qty }), 500)), serials: optional(list(serialIn, 500)) }), 500) }), 100)) }),
  'substitutions.create_group': company({ name }),
  'substitutions.add': company({ group: uuid, product: uuid }),
  'substitutions.remove': company({ group: uuid, product: uuid }),
  // R6-2 ب: حتى 200 بند، والطالب نقطة بيع أو فرع (من شاشة المخزون)؛ واحد منهما فقط (يفحصه المعالج).
  'stock_requests.create': company({ register: optional(uuid), branch: optional(uuid), supplier_branch: uuid, kind: oneOf('pickup_there', 'ship_here'), lines: list(object({ variant: uuid, qty }), 200), customer: optional(uuid), note: optional(text(1, 300)) }),
  'stock_requests.accept': company({ request: uuid, lines: optional(list(object({ line: int(1, 200), qty: money }), 200)), reason }),
  'stock_requests.reject': company({ request: uuid, reason_code: oneOf('sold', 'damaged', 'reserved', 'other'), note: optional(text(1, 300)), suggested_variant: optional(uuid) }),
  'stock_requests.cancel': company({ request: uuid, reason: required }),
  'stock_requests.release': company({ request: uuid, reason: required }),
  'stock_requests.ship': company({ request: uuid, transit: optional(uuid) }),
  'stock_requests.set_settings': company({ branch: uuid, shares: optional(flag), low_max: optional(int(0, 20)), answer_minutes: optional(int(5, 1440)), hold_pickup_hours: optional(int(1, 720)), hold_ship_hours: optional(int(1, 720)) }),
  // محرك القيود (R5-01): المصدر والدور والصفة من قوائم المنصة، والقاعدة تفحصها.
  // R6-1: لا رقم ولا نوع: النوع من الأب والرقم التالي تحته، والمدة لابن جذر الأصول والالتزامات وحده
  'accounts.create': company({ name, parent: uuid, posting: flag, control: optional(controlKind), currency: optional(match(/^[A-Z]{3}$/)), term: optional(oneOf('current', 'non_current')) }),
  'accounts.update': company({ account: uuid, name, reason }, { needsVersion: true }),
  'accounts.set_status': company({ account: uuid, status: oneOf('active', 'inactive'), reason }, { needsVersion: true }),
  'cost_centers.create': company({ name, parent: optional(uuid) }),
  'dimensions.define': company({ key: optional(key), name: text(1, 60), values: optional(list(object({ name }), 200)) }),
  'dimensions.add_value': company({ dimension: uuid, name }),
  'accounting.set_profile': company({ fiscal_start_month: optional(int(1, 12)), rounding_cap: optional(positive), tax_regime: optional(key), reason }, { needsVersion: true }),
  'accounting.map_role': company({ role: key, account: optional(uuid), branch: optional(uuid), activity: optional(uuid), category: optional(uuid),
    warehouse_kind: optional(oneOf('sales', 'central', 'transit', 'quarantine', 'damaged')), valid_from: dateText }),
  'rules.draft': company({ event: key, valid_from: dateText, lines: list(ruleLine, 100), conditions: optional(list(ruleCondition, 50)) }),
  'rules.validate': company({ rule_set: uuid }),
  'rules.activate': company({ rule_set: uuid, reason: required }),
  'accounting.apply_template': company({ template: key }),
  // الأستاذ العام (R5-02)
  'journal.post': company({ branch: uuid, date: dateText, lines: journalLines, description: optional(text(1, 300)), reason: required }),
  'journal.reverse': company({ entry: uuid, date: optional(dateText), reason: required }),
  'periods.open_year': company({}),
  'periods.lock_branch': company({ branch: uuid, through: dateText }),
  'accounts.require_dimension': company({ account: uuid, dimension: key }),
  'accounts.release_dimension': company({ account: uuid, dimension: key, reason: required }), // R6-3: إلغاء البُعد الإلزامي بسبب
  // R6-3 الجزء أ: القيد اليدوي مسودةً (الترحيل بالرمز عبر journal.post)
  'journal.save_draft': company({ draft: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, date: dateText, description: optional(text(1, 300)), reason: optional(text(1, 300)), lines: list(journalDraftLine, 200) }),
  'journal.delete_draft': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  'journal.post_draft': company({ draft: uuid, version: int(1, 2 ** 31 - 1), reason }),
  // R6-3 الجزء ج: تسوية المصرف (الإنهاء وإعادة الفتح بالرمز)
  'bank.start': company({ treasury: uuid, statement_from: dateText, statement_to: dateText, opening_balance: optional(signedMoney), closing_balance: optional(signedMoney) }),
  'bank.update': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1), statement_to: optional(dateText), opening_balance: optional(signedMoney), closing_balance: optional(signedMoney) }),
  'bank.add_lines': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1), source: optional(oneOf('import', 'manual')),
    lines: (v, f) => (Array.isArray(v) && v.length >= 1 && v.length <= 500 ? v.map((x) => bankLine(x, f)) : bad(f)) }),
  'bank.set_line': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1), line: uuid, included: flag }),
  'bank.delete_line': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1), line: uuid }),
  'bank.match': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1), statement_lines: (v, f) => (Array.isArray(v) && v.length >= 1 ? list(uuid, 200)(v, f) : bad(f)),
    book_lines: (v, f) => (Array.isArray(v) && v.length >= 1 ? list(uuid, 200)(v, f) : bad(f)) }),
  'bank.unmatch': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1), match: uuid }),
  'bank.auto_match': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1) }),
  'bank.finish': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1) }),
  'bank.reopen': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1), reason: required }),
  'bank.delete': company({ reconciliation: uuid, version: int(1, 2 ** 31 - 1) }),
  'finance.save_draft': company({ draft: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), kind: oneOf('receipt', 'disbursement', 'account_receipt', 'account_disbursement', 'expense'), branch: uuid, date: dateText, body: optional(draftBody) }),
  'finance.delete_draft': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  'finance.post_draft': company({ draft: uuid, version: int(1, 2 ** 31 - 1) }),
  // R6-5: الإعدادات والميزان والمجموعات السريعة والسياسات والموافقات والوردية والدرج وقوائم الأسعار
  'pos.set_settings': company({ discount_max_pct: optional(pct), cash_difference_max: optional(money), approve_cash_difference_max: optional(money),
    approve_discount_max_pct: optional(pct), rounding_step: (v, f) => (v === null ? null : v === undefined ? undefined : oneOf(0.05, 0.1, 0.25, 0.5, 1)(v, f)),
    rounding_mode: optional(oneOf('nearest', 'customer')), scale_enabled: optional(flag), scale_weight_prefix: optional(match(/^2[0-9]$/)),
    scale_price_prefix: optional(match(/^2[0-9]$/)), scale_plu_digits: optional(int(4, 6)), scale_divisor: optional(oneOf(1, 10, 100, 1000)),
    product_view: optional(oneOf('compact', 'images')), scan_sound: optional(flag), default_payment_terms_days: optional(int(0, 365)),
    receipt_footer: (v, f) => (v === null ? null : v === undefined ? undefined : text(1, 200)(v, f)), print_on_checkout: optional(flag) }),
  'pos.set_scale_plu': company({ variant: uuid, plu: optional(match(/^[0-9]{4,6}$/)) }),
  'pos.set_quick_groups': company({ groups: list(object({ id: optional(uuid), name: text(1, 40), color: optional(oneOf('emerald', 'sky', 'amber', 'rose', 'violet', 'slate')),
    products: optional(list(uuid, 60)) }), 12) }),
  'pos.set_policy': company({ role: uuid, action: oneOf(...POS_ACTIONS), mode: oneOf('allow', 'deny', 'cap', 'approval'), cap: optional(money) }),
  'pos.issue_approval': company({ request: uuid }, { dbKeys: ['request', 'codeHash'],
    prepare: (p, x) => ({ ...p, codeHash: approvalHash(p.request, posCode(x)) }), reveal: (x) => ({ code: posCode(x) }) }),
  'pos.open_shift': company({ register: optional(uuid), openingCount: money, denominations, approval }, { operator: true }),
  'pos.close_shift': company({ shift: uuid, count: money, denominations, approval }, { operator: true }),
  'pos.review_opening_difference': company({ shift: uuid }),
  'pos.cash_drop': company({ shift: uuid, amount: positive, to: optional(uuid), reason, approval }, { operator: true }),
  'pos.receive_float': company({ shift: uuid, transfer: uuid, approval }, { operator: true }),
  'pos.request_approval': company({ action: oneOf(...POS_ACTIONS, 'opening_difference'), register: optional(uuid), shift: optional(uuid), value: optional(money),
    count: optional(money), kind: optional(oneOf('drop', 'float')), amount: optional(positive), transfer: optional(uuid), cart: optional(posCart), invoice: optional(uuid) }, { operator: true }),
  // R6-6: البيع من الكاشير وأحداث الدرج والزبون السريع، وفاتورة المكتب وتسليم الحجز والمندوب ومدة السداد
  'pos.checkout': company({ shift: uuid, cart: posCart, fingerprint: match(/^[0-9a-f]{64}$/),
    pay: object({ cash: optional(money), card: optional(money), credit: optional(money), store_credit: optional(money) }),
    approvals: optional(list(object({ request: uuid, code: match(/^[0-9]{6}$/) }), 5)), marketer: optional(uuid) }, { operator: true }),
  'pos.open_drawer': company({ shift: uuid, reason: required, approval }, { operator: true }),
  'pos.reprint': company({ shift: uuid, invoice: uuid, approval }, { operator: true }),
  'pos.quick_customer': company({ register: optional(uuid), name, phone: optional(phone) }, { operator: true }),
  'org.set_register_terminal': company({ register: uuid, treasury: optional(uuid) }),
  'sales.save': company({ invoice: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, warehouse: uuid, customer: optional(uuid), date: dateText,
    due_date: optional(dateText), rep: optional(uuid), marketer: optional(uuid), discount: optional(pct), note: optional(text(1, 500)),
    lines: list(object({ variant: uuid, unit: optional(text(1, 20)), qty: positive, price: optional(money), discount: optional(pct), serials: optional(list(text(1, 64), 200)) }), 200),
    pay: optional(object({ cash: optional(money), card: optional(money), store_credit: optional(money), cash_treasury: optional(uuid), card_treasury: optional(uuid) })) }),
  'sales.delete': company({ invoice: uuid, version: int(1, 2 ** 31 - 1) }),
  'sales.post': company({ invoice: uuid, version: int(1, 2 ** 31 - 1), override: optional(flag), reason }),
  'sales.pickup': company({ reservation: uuid, pay: optional(object({ cash: optional(money), card: optional(money), cash_treasury: optional(uuid), card_treasury: optional(uuid) })),
    serials: optional(list(object({ line: int(1, 500), serials: list(text(1, 64), 200) }), 200)), override: optional(flag), reason }),
  // R6-7: المرتجع والاستبدال من الكاشير، وطلب موافقته ببصمته، ومرتجع المكتب، والفحص، والسياسة، وقابلية الإرجاع
  'pos.return': company({ shift: uuid, ...returnBody, approvals: optional(list(object({ request: uuid, code: match(/^[0-9]{6}$/) }), 5)), note: optional(text(1, 500)) }, { operator: true }),
  'pos.exchange': company({ shift: uuid, return: object(returnBody), refund: optional(oneOf('cash', 'store_credit')), cart: posCart, fingerprint: match(/^[0-9a-f]{64}$/),
    pay: object({ cash: optional(money), card: optional(money), credit: optional(money), store_credit: optional(money) }),
    approvals: optional(list(object({ request: uuid, code: match(/^[0-9]{6}$/) }), 5)), marketer: optional(uuid) }, { operator: true }),
  'pos.request_return_approval': company({ shift: uuid, action: oneOf(...RETURN_ACTIONS), return: object(returnBody), refund: optional(oneOf('cash', 'store_credit')),
    cart: optional(posCart) }, { operator: true }),
  'sales.return_save': company({ return: optional(uuid), version: optional(int(1, 2 ** 31 - 1)), branch: uuid, warehouse: uuid, invoice: optional(uuid),
    customer: optional(uuid), date: dateText, lines: list(returnLine, 200), refund: optional(oneOf('cash', 'store_credit')), cash_treasury: optional(uuid),
    note: optional(text(1, 500)) }),
  'sales.return_delete': company({ return: uuid, version: int(1, 2 ** 31 - 1) }),
  'sales.return_post': company({ return: uuid, version: int(1, 2 ** 31 - 1), reason }),
  'returns.inspect': company({ return: uuid, line: int(1, 500), qty: positive, decision: oneOf('sound', 'discounted', 'scrap'), amount: optional(positive),
    warehouse: optional(uuid), reason }),
  'returns.set_policy': company({ return_days: int(0, 365), exchange_days: (v, f) => (v === null ? null : v === undefined ? undefined : int(0, 365)(v, f)) }),
  'returns.set_returnable': company({ category: optional(uuid), product: optional(uuid), returnable: (v, f) => (v === null ? null : flag(v, f)) }),
  'parties.assign_rep': company({ customer: uuid, rep: uuid, from: dateText }),
  // R6-8: الطلبات والعربون والتوصيل (المندوب الذاتي؛ 3PL في R6-8B)
  'orders.create': company({ branch: uuid, warehouse: optional(uuid), customer: optional(uuid), phone: optional(phone), name: optional(name),
    source: optional(oneOf('phone', 'whatsapp', 'facebook', 'walk_in', 'storefront', 'other')), lines: list(object({ variant: uuid, qty }), 200), waitlist: optional(flag),
    ...orderFields }),
  'orders.update': company({ reservation: uuid, ...orderFields }, { needsVersion: true }),
  'orders.take_deposit': company({ reservation: uuid, amount: positive, method: oneOf('cash', 'card'), treasury: uuid }),
  'pos.take_deposit': company({ shift: uuid, reservation: uuid, amount: positive, method: oneOf('cash', 'card') }, { operator: true }),
  'orders.refund_deposit': company({ reservation: uuid, amount: positive, method: oneOf('cash', 'card'), treasury: uuid, reason: required }),
  'orders.forfeit_deposit': company({ reservation: uuid, amount: positive, method: optional(oneOf('cash', 'card')), treasury: optional(uuid), reason: required }),
  'orders.close': company({ reservation: uuid, deposit: optional(oneOf('refund', 'credit')), method: optional(oneOf('cash', 'card')), treasury: optional(uuid), reason: required }),
  'orders.set_policy': company({ return_days: int(1, 60), attempts: int(1, 10) }),
  'courier.set_profile': company({ party: optional(uuid), name: optional(name), phone: optional(phone), kind: optional(oneOf('company', 'private')),
    principal: optional(oneOf('courier', 'store')), mode: optional(oneOf('self', '3pl')), serials_allowed: optional(flag), fee: optional(money), refusal_fee: optional(money), liable: optional(flag),
    branch: optional(uuid), status: optional(oneOf('active', 'inactive')) }),
  'customers.merge': company({ from: uuid, into: uuid }),
  'shipments.create': company({ reservation: uuid, courier: uuid, lines: optional(list(object({ line: int(1, 500), qty }), 200)), declared: optional(money),
    external_ref: optional(text(1, 80)), waybill: optional(text(1, 80)), carrier_data: optional((v, f) => (v && typeof v === 'object' && !Array.isArray(v) && JSON.stringify(v).length <= 4000 ? v : bad(f))) }),
  'shipments.cancel': company({ shipment: uuid }),
  'shipments.pack': company({ shipment: uuid, scans: list(code, 500) }),
  'shipments.unpack': company({ shipment: uuid }),
  'shipments.handover': company({ courier: uuid, shipments: list(uuid, 200) }),
  'shipments.dispatch_tpl': company({ shipment: uuid, waybill: optional(text(1, 80)), external_ref: optional(text(1, 80)),
    carrier_data: optional((v, f) => (v && typeof v === 'object' && !Array.isArray(v) && JSON.stringify(v).length <= 4000 ? v : bad(f))),
    lines: optional(list(object({ line: int(1, 500), serials: list(uuid, 500) }), 200)) }),
  'shipments.record_attempt': company({ shipment: uuid, result: oneOf('no_answer', 'postponed', 'refused', 'wrong_address'), note: optional(text(1, 300)) }),
  'shipments.deliver': company({ shipment: uuid, lines: optional(list(shipLine, 200)), store_credit: optional(money), note: optional(text(1, 300)) }),
  'shipments.mark_returning': company({ shipment: uuid, reason: required, refusal_fee: optional(flag) }),
  'shipments.receive_return': company({ shipment: uuid, scans: optional(list(code, 500)), lines: optional(list(shipLine, 200)) }),
  'shipments.report_loss': company({ shipment: uuid, lines: optional(list(object({ line: int(1, 500), qty }), 200)), reason: required, acknowledged: optional(flag) }),
  'shipments.inspect': company({ shipment: uuid, line: int(1, 500), qty: positive, decision: oneOf('sound', 'discounted', 'scrap'), amount: optional(positive),
    warehouse: optional(uuid), reason }),
  // R6-9: التوريد وتسوية شركات التوصيل والاستثناءات والأحداث وتحصيل المطالبات
  'courier.record_event': company({ courier: uuid, event_id: text(1, 120), shipment: optional(uuid), waybill: optional(text(1, 80)),
    event_type: oneOf('dispatched', 'in_transit', 'attempt', 'delivered', 'partial', 'returning', 'returned', 'lost', 'remitted'),
    occurred_at: optional(time), payload: optional((v, f) => (v && typeof v === 'object' && !Array.isArray(v) && JSON.stringify(v).length <= 4000 ? v : bad(f))) }),
  'courier.record_remittance': company({ courier: uuid, treasury: uuid, date: optional(dateText), source: optional(oneOf('manual', 'import')),
    external_ref: optional(text(1, 120)), commission: optional(money), fees: optional(money), claim_offset: optional(money), note: optional(text(1, 500)),
    lines: list(object({ shipment: optional(uuid), waybill: optional(text(1, 80)), reported_amount: money, commission: optional(money), fees: optional(money), note: optional(text(1, 300)) }), 500) }),
  'courier.settle_remittance': company({ remittance: uuid, version: optional(int(1, 2 ** 31 - 1)) }),
  'courier.cancel_remittance': company({ remittance: uuid, reason: optional(text(1, 500)) }),
  'courier.resolve_exception': company({ exception: uuid, action: oneOf('match', 'close', 'refund', 'income'), shipment: optional(uuid), treasury: optional(uuid), reason: required }),
  'courier.write_off_short': company({ exception: uuid, reason: required }),
  'ai.save_settings': company({ provider: oneOf('gemini', 'openai', 'anthropic', 'openai_compat'), plan_tier: oneOf('free', 'paid'), model: text(1, 120), base_url: optional(text(8, 300)), api_key_enc: optional(text(20, 4000)), clear_key: optional(flag), daily_token_limit: int(1000, 10000000), enabled: flag, routing_mode: optional(oneOf('single', 'fallback', 'smart')), voice_enabled: optional(flag), fallback_provider: optional(oneOf('gemini', 'openai', 'anthropic', 'openai_compat')), fallback_plan_tier: optional(oneOf('free', 'paid')), fallback_model: optional(text(1, 120)), fallback_base_url: optional(text(8, 300)), fallback_api_key_enc: optional(text(20, 4000)), clear_fallback_key: optional(flag) }),
  'ai.record_audit': company({ id: optional(uuid), provider: optional(text(1, 60)), model: optional(text(1, 120)), question_masked: optional(text(0, 1000)), tools_used: optional(list(text(1, 80), 40)), status: oneOf('ok', 'blocked', 'denied', 'limit_reached', 'not_configured', 'error', 'draft_prepared', 'draft_confirmed', 'draft_cancelled'), guardrail_ms: optional(int(0, 600000)), tool_ms: optional(int(0, 600000)), llm_ms: optional(int(0, 600000)), tokens_in: optional(int(0, 10000000)), tokens_out: optional(int(0, 10000000)), error_code: optional(text(1, 80)), input_mode: optional(oneOf('text', 'voice', 'image')), routed_via: optional(oneOf('primary', 'fallback')) }),
  'ai.create_draft_proposal': company({ id: optional(uuid), command_type: oneOf('sales.save', 'purchases.save', 'po.save', 'journal.save_draft', 'finance.save_draft', 'parties.create', 'catalog.create_product', 'accounts.create'), payload: (v, f) => (v && typeof v === 'object' && !Array.isArray(v) ? v : bad(f)), preview: (v, f) => (v && typeof v === 'object' && !Array.isArray(v) ? v : bad(f)), expires_minutes: optional(int(1, 120)) }),
  'ai.claim_draft_proposal': company({ proposal: uuid }),
  'ai.finish_draft_proposal': company({ proposal: uuid, status: oneOf('confirmed', 'failed'), operation_id: optional(uuid), entity_type: optional(text(1, 80)), entity_id: optional(uuid), entity_version: optional(int(1, 1000000)), error_code: optional(text(1, 80)) }),
  'ai.cancel_draft_proposal': company({ proposal: uuid }),
  'courier.collect_claim': company({ courier: uuid, treasury: uuid, amount: positive, date: optional(dateText), note: optional(text(1, 300)) }),
  'credit.set_terms': company({ party: uuid, days: (v, f) => (v === null ? null : v === undefined ? undefined : int(0, 365)(v, f)) }),
  'prices.create_list': company({ name: text(1, 80) }),
  'prices.update_list': company({ list: uuid, name: optional(text(1, 80)), status: optional(oneOf('active', 'inactive')) }, { needsVersion: true }),
  'prices.set_items': company({ list: uuid, items: list(priceItem, 2000) }),
  'prices.assign': company({ list: uuid, scope: oneOf('company', 'branch', 'customer'), branch: optional(uuid), customer: optional(uuid),
    startsOn: optional(dateText), endsOn: optional(dateText) }),
  'prices.unassign': company({ assignment: uuid }),
  'org.create_company': account({ group: optional(uuid), name, currency: match(/^[A-Z]{3}$/), timezone: match(/^[A-Za-z0-9_+/-]{3,60}$/),
    activity: place({ sector: match(/^[a-z][a-z0-9_]{1,39}$/) }), branch: place(), warehouse: place() }),
  'org.group_add_member': account({ group: uuid, user: uuid }),
  'org.group_set_status': account({ membership: uuid, status: oneOf('active', 'suspended', 'ended') }),
  'org.group_set_permission': account({ membership: uuid, permission: oneOf('group.companies.create', 'group.members.manage'), on: flag }),
  'org.accept_transfer': account({ transfer: uuid }),
};

/** جسم الأمر: مخطط الغلاف وحمولته معاً. */
export const commandBody = (c) => object({
  operationId: uuid,
  version: oneOf(c.version),
  payload: c.payload,
  ...(c.scope === 'company' ? { occurredAt: optional(time) } : {}),
  ...(c.needsVersion ? { expectedVersion: (v, f) => (Number.isInteger(v) && v > 0 && v < 2 ** 31 ? v : bad(f)) } : {}),
});

export const commandPath = (type, c) => (c.scope === 'company' ? `/api/v2/companies/{id}/commands/${type}` : `/api/v2/account/commands/${type}`);

/** يُستدعى قبل الاستماع. */
export async function assertCommands(pool, commands = COMMANDS) {
  const { rows } = await pool.query('SELECT * FROM app.command_catalog()');
  const seen = new Set();
  for (const r of rows) {
    const c = Object.hasOwn(commands, r.type) ? commands[r.type] : null;
    const same = c && c.version === r.version && c.scope === r.scope && c.needsVersion === r.needs_version
      && [...(c.dbKeys ?? c.payload.keys)].sort().join() === [...r.payload_keys].sort().join();
    if (!same) throw new Error(`COMMAND_MISMATCH: ${r.type}`);
    seen.add(r.type);
  }
  for (const type of Object.keys(commands)) if (!seen.has(type)) throw new Error(`COMMAND_UNDECLARED: ${type}`);
}
