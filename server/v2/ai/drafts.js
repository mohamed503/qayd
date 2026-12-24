// محرّك مقترحات المسودات في المساعد الذكي (AI-2):
// تحضير مقترح مسودة ← معاينة عربية واضحة ← تأكيد بشري ← تنفيذ الأمر المسموح فقط عبر app.run_command (UUIDv7).
import crypto from 'node:crypto';
import { COMPANY_READS, readSql } from '../authz/registry.js';
import { withCompanyContext } from '../db/context.js';
import { assertAllowedDraftCommand, assertDraftPrepTool } from './guardrails.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function newUuidV7() {
  const b = crypto.randomBytes(16);
  const t = BigInt(Date.now());
  for (let i = 5; i >= 0; i--) b[i] = Number((t >> BigInt((5 - i) * 8)) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function isUuidV7(id) {
  return typeof id === 'string' && UUID_V7_RE.test(id);
}

const TOOL_TO_COMMAND = {
  prepare_sales_draft: 'sales.save',
  prepare_purchase_draft: 'purchases.save',
  prepare_po_draft: 'po.save',
  prepare_journal_draft: 'journal.save_draft',
  prepare_finance_draft: 'finance.save_draft',
  prepare_party_draft: 'parties.create',
  prepare_product_draft: 'catalog.create_product',
  prepare_account_draft: 'accounts.create',
};

const DRAFT_META = {
  'sales.save': {
    title: 'معاينة مسودة فاتورة مبيعات',
    notice: 'سيُحفظ هذا الطلب كمسودة فاتورة مبيعات غير مرحَّلة، ولا تُحتسب الإجماليات النهائية ولا يُخصم المخزون إلا عبر النظام بعد المراجعة والترحيل.',
    targetHash: '#/sales/invoices',
    targetLabel: 'فتح فواتير المبيعات',
  },
  'purchases.save': {
    title: 'معاينة مسودة فاتورة شراء',
    notice: 'سيُحفظ هذا الطلب كمسودة فاتورة شراء غير مرحَّلة لتراجعه وترحّله من شاشة المشتريات.',
    targetHash: '#/purchases/invoices',
    targetLabel: 'فتح فواتير الشراء',
  },
  'po.save': {
    title: 'معاينة مسودة أمر شراء',
    notice: 'سيُحفظ هذا الطلب كمسودة أمر شراء غير معتمدة لتراجعه وتعتمدْه من شاشة أوامر الشراء.',
    targetHash: '#/purchases/orders',
    targetLabel: 'فتح أوامر الشراء',
  },
  'journal.save_draft': {
    title: 'معاينة مسودة قيد يومية',
    notice: 'سيُحفظ هذا الطلب كمسودة قيد يومية غير مرحَّلة، ويتحقق النظام من توازنه عند الترحيل من شاشة القيود.',
    targetHash: '#/accounting/journal',
    targetLabel: 'فتح قيود اليومية',
  },
  'finance.save_draft': {
    title: 'معاينة مسودة سند مالي',
    notice: 'سيُحفظ هذا الطلب كمسودة سند غير مرحَّلة دون أي حركة نقدية حتى تتم مراجعتها وترحيلها.',
    targetHash: '#/finance/vouchers',
    targetLabel: 'فتح السندات المالية',
  },
  'parties.create': {
    title: 'معاينة إضافة جهة جديدة',
    notice: 'ستُضاف هذه الجهة بعد تأكيدك دون أي حركة مالية أو مخزنية.',
    targetHash: '#/parties',
    targetLabel: 'فتح الجهات',
  },
  'catalog.create_product': {
    title: 'معاينة إضافة صنف جديد',
    notice: 'سيُضاف هذا الصنف إلى دليل الأصناف بعد تأكيدك دون أي حركة مخزون أو تكلفة.',
    targetHash: '#/catalog/products',
    targetLabel: 'فتح دليل الأصناف',
  },
  'accounts.create': {
    title: 'معاينة إضافة حساب فرعي جديد',
    notice: 'سيُضاف الحساب الفرعي تحت الحساب الأب المحدد بالترقيم الآلي للنظام بعد تأكيدك، دون إنشاء أي قيود أو أرصدة تلقائية.',
    targetHash: '#/accounting/accounts',
    targetLabel: 'فتح دليل الحسابات',
  },
};

const FINANCE_KIND_LABELS = {
  receipt: 'سند قبض من جهة',
  disbursement: 'سند صرف لجهة',
  expense: 'مسودة مصروف',
  account_receipt: 'سند قبض على حساب',
  account_disbursement: 'سند صرف على حساب',
};

const PARTY_KIND_LABELS = { person: 'فرد', organization: 'شركة / مؤسسة' };
const PARTY_ROLE_LABELS = { customer: 'زبون', supplier: 'مورد', employee: 'موظف', courier: 'مندوب توصيل' };
const PRODUCT_KIND_LABELS = { goods: 'بضاعة', material: 'مادة خام', service: 'خدمة' };

function invalid(field, msg = 'DRAFT_INVALID') {
  const err = new Error(`${msg}:${field}`);
  err.code = 'DRAFT_INVALID';
  err.field = field;
  throw err;
}

function reqUuid(v, f) {
  if (typeof v !== 'string' || !UUID_RE.test(v)) invalid(f);
  return v.toLowerCase();
}
function optUuid(v, f) {
  return v === undefined ? undefined : reqUuid(v, f);
}
function reqDate(v, f) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
    invalid(f);
  }
  return v;
}
function optDate(v, f) {
  return v === undefined ? undefined : reqDate(v, f);
}
function reqMoney(v, f) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 99999999999.999 || Math.abs(Math.round(v * 1000) - v * 1000) >= 1e-6) {
    invalid(f);
  }
  return v;
}
function reqPositive(v, f) {
  const n = reqMoney(v, f);
  if (n <= 0) invalid(f);
  return n;
}
function reqText(v, f, min = 1, max = 160) {
  if (typeof v !== 'string') invalid(f);
  const s = v.trim();
  if (s.length < min || s.length > max) invalid(f);
  return s;
}
function optText(v, f, max = 300) {
  return v === undefined ? undefined : reqText(v, f, 1, max);
}
function optPhone(v, f) {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !/^[\s+0-9٠-٩۰-۹().-]{7,24}$/.test(v)) invalid(f);
  return v.trim();
}
function reqOneOf(v, f, allowed) {
  if (!allowed.includes(v)) invalid(f);
  return v;
}

function todayTripoli() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function cleanUndef(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out;
}

/** تطبيع حمولة كل نوع مسودة ثم التحقق الصارم منها وفق قيود سجل الأوامر قبل حفظ أي مقترح. */
export function normalizeAndValidateDraft(toolName, rawArgs = {}) {
  if (!assertDraftPrepTool(toolName)) {
    const err = new Error('TOOL_NOT_ALLOWED');
    err.code = 'TOOL_NOT_ALLOWED';
    throw err;
  }
  const commandType = TOOL_TO_COMMAND[toolName];
  if (!assertAllowedDraftCommand(commandType)) {
    const err = new Error('COMMAND_NOT_ALLOWED');
    err.code = 'COMMAND_NOT_ALLOWED';
    throw err;
  }

  const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  let validated;

  if (commandType === 'sales.save') {
    if (!Array.isArray(a.lines) || a.lines.length < 1 || a.lines.length > 200) invalid('lines');
    const lines = a.lines.map((l, i) => cleanUndef({
      variant: reqUuid(l?.variant, `lines.${i}.variant`),
      unit: optText(l?.unit, `lines.${i}.unit`, 20),
      qty: reqPositive(Number(l?.qty), `lines.${i}.qty`),
      price: l?.price !== undefined && l?.price !== null ? reqMoney(Number(l.price), `lines.${i}.price`) : undefined,
      discount: l?.discount !== undefined && l?.discount !== null ? reqMoney(Number(l.discount), `lines.${i}.discount`) : undefined,
    }));
    validated = cleanUndef({
      branch: reqUuid(a.branch, 'branch'),
      warehouse: reqUuid(a.warehouse, 'warehouse'),
      customer: optUuid(a.customer, 'customer'),
      date: reqDate(a.date || todayTripoli(), 'date'),
      due_date: optDate(a.due_date, 'due_date'),
      discount: a.discount !== undefined && a.discount !== null ? reqMoney(Number(a.discount), 'discount') : undefined,
      note: optText(a.note, 'note', 500),
      lines,
    });
  } else if (commandType === 'purchases.save') {
    if (!Array.isArray(a.lines) || a.lines.length < 1 || a.lines.length > 500) invalid('lines');
    const lines = a.lines.map((l, i) => cleanUndef({
      variant: reqUuid(l?.variant, `lines.${i}.variant`),
      unit: optUuid(l?.unit, `lines.${i}.unit`),
      qty: l?.qty !== undefined ? reqPositive(Number(l.qty), `lines.${i}.qty`) : undefined,
      price: l?.price !== undefined && l?.price !== null ? reqMoney(Number(l.price), `lines.${i}.price`) : undefined,
      discount: l?.discount !== undefined && l?.discount !== null ? reqMoney(Number(l.discount), `lines.${i}.discount`) : undefined,
    }));
    validated = cleanUndef({
      branch: reqUuid(a.branch, 'branch'),
      warehouse: reqUuid(a.warehouse, 'warehouse'),
      supplier: optUuid(a.supplier, 'supplier'),
      date: reqDate(a.date || todayTripoli(), 'date'),
      due_date: optDate(a.due_date, 'due_date'),
      supplier_no: optText(a.supplier_no, 'supplier_no', 40),
      settlement: a.settlement !== undefined ? reqOneOf(a.settlement, 'settlement', ['credit', 'cash']) : undefined,
      treasury: optUuid(a.treasury, 'treasury'),
      note: optText(a.note, 'note', 300),
      lines,
    });
  } else if (commandType === 'po.save') {
    if (!Array.isArray(a.lines) || a.lines.length < 1 || a.lines.length > 500) invalid('lines');
    const lines = a.lines.map((l, i) => cleanUndef({
      variant: reqUuid(l?.variant, `lines.${i}.variant`),
      unit: optUuid(l?.unit, `lines.${i}.unit`),
      qty: l?.qty !== undefined ? reqPositive(Number(l.qty), `lines.${i}.qty`) : undefined,
      price: l?.price !== undefined && l?.price !== null ? reqMoney(Number(l.price), `lines.${i}.price`) : undefined,
      discount: l?.discount !== undefined && l?.discount !== null ? reqMoney(Number(l.discount), `lines.${i}.discount`) : undefined,
      note: optText(l?.note, `lines.${i}.note`, 200),
    }));
    validated = cleanUndef({
      branch: reqUuid(a.branch, 'branch'),
      warehouse: reqUuid(a.warehouse, 'warehouse'),
      supplier: optUuid(a.supplier, 'supplier'),
      date: reqDate(a.date || todayTripoli(), 'date'),
      expected_date: optDate(a.expected_date, 'expected_date'),
      note: optText(a.note, 'note', 500),
      lines,
    });
  } else if (commandType === 'journal.save_draft') {
    if (!Array.isArray(a.lines) || a.lines.length < 1 || a.lines.length > 200) invalid('lines');
    const lines = a.lines.map((l, i) => {
      const debit = l?.debit !== undefined && l?.debit !== null && l?.debit !== '' ? String(l.debit).trim() : undefined;
      const credit = l?.credit !== undefined && l?.credit !== null && l?.credit !== '' ? String(l.credit).trim() : undefined;
      if (debit !== undefined && !/^[0-9]{1,12}(\.[0-9]{1,3})?$/.test(debit)) invalid(`lines.${i}.debit`);
      if (credit !== undefined && !/^[0-9]{1,12}(\.[0-9]{1,3})?$/.test(credit)) invalid(`lines.${i}.credit`);
      return cleanUndef({
        account: optUuid(l?.account, `lines.${i}.account`),
        debit,
        credit,
        branch: optUuid(l?.branch, `lines.${i}.branch`),
        memo: optText(l?.memo, `lines.${i}.memo`, 200),
      });
    });
    validated = cleanUndef({
      branch: reqUuid(a.branch, 'branch'),
      date: reqDate(a.date || todayTripoli(), 'date'),
      description: optText(a.description, 'description', 300),
      reason: optText(a.reason, 'reason', 300),
      lines,
    });
  } else if (commandType === 'finance.save_draft') {
    const kind = reqOneOf(a.kind, 'kind', ['receipt', 'disbursement', 'account_receipt', 'account_disbursement', 'expense']);
    const rawBody = a.body && typeof a.body === 'object' && !Array.isArray(a.body) ? a.body : {};
    const ALLOWED_FINANCE_BODY_KEYS = new Set([
      'amount', 'net', 'treasury', 'party', 'account', 'expense_account',
      'description', 'reason', 'reference', 'currency', 'rate', 'tax',
      'discount', 'payment_method', 'settlement', 'role', 'splits', 'note', 'cheque_no', 'due_date', 'lines',
    ]);
    const body = {};
    for (const [k, v] of Object.entries(rawBody)) {
      if (!ALLOWED_FINANCE_BODY_KEYS.has(k)) invalid(`body.${k}`);
      if (v !== undefined && v !== null && v !== '') body[k] = v;
    }
    if (JSON.stringify(body).length > 16000) invalid('body');
    validated = cleanUndef({
      kind,
      branch: reqUuid(a.branch, 'branch'),
      date: reqDate(a.date || todayTripoli(), 'date'),
      body,
    });
  } else if (commandType === 'parties.create') {
    const rawRoles = Array.isArray(a.roles) ? [...new Set(a.roles.filter(Boolean))] : (a.role ? [a.role] : []);
    if (rawRoles.length < 1 || rawRoles.length > 4) invalid('roles');
    const roles = rawRoles.map((r, i) => reqOneOf(r, `roles.${i}`, ['customer', 'supplier', 'employee', 'courier']));
    validated = cleanUndef({
      kind: reqOneOf(a.kind || 'person', 'kind', ['person', 'organization']),
      name: reqText(a.name, 'name', 1, 120),
      roles,
      phone: optPhone(a.phone, 'phone'),
    });
  } else if (commandType === 'catalog.create_product') {
    const basePrice = a.price !== undefined && a.price !== null && a.price !== '' ? reqMoney(Number(a.price), 'price') : undefined;
    const rawVariants = Array.isArray(a.variants) && a.variants.length
      ? a.variants.map((v, i) => cleanUndef({
        values: Array.isArray(v?.values) ? v.values.map((id, j) => reqUuid(id, `variants.${i}.values.${j}`)) : [],
        label: optText(v?.label, `variants.${i}.label`, 120),
        price: v?.price !== undefined && v?.price !== null ? reqMoney(Number(v.price), `variants.${i}.price`) : undefined,
      }))
      : [cleanUndef({ values: [], label: optText(a.label, 'label', 120), price: basePrice })];
    validated = cleanUndef({
      kind: reqOneOf(a.kind || 'goods', 'kind', ['goods', 'material', 'service']),
      name: reqText(a.name, 'name', 1, 160),
      category: optUuid(a.category, 'category'),
      activity: optUuid(a.activity, 'activity'),
      unit: reqText(a.unit || 'قطعة', 'unit', 1, 20),
      price: basePrice,
      options: Array.isArray(a.options) ? a.options.map((id, i) => reqUuid(id, `options.${i}`)) : [],
      variants: rawVariants,
    });
  } else if (commandType === 'accounts.create') {
    const currency = a.currency ? String(a.currency).trim().toUpperCase() : undefined;
    if (currency !== undefined && !/^[A-Z]{3}$/.test(currency)) invalid('currency');
    const term = a.term !== undefined && a.term !== null && a.term !== ''
      ? reqOneOf(a.term, 'term', ['current', 'non_current'])
      : undefined;
    validated = cleanUndef({
      name: reqText(a.name, 'name', 1, 120),
      parent: reqUuid(a.parent, 'parent'),
      posting: a.posting === undefined ? true : Boolean(a.posting),
      currency,
      term,
    });
  }

  const preview = buildDraftPreview(commandType, validated, a._labels || {});
  return { commandType, payload: validated, preview };
}

/** بناء بطاقة معاينة عربية يومية بسيطة (بدون اختصارات تقنية خام وبدون حساب ذهني للإجماليات). */
export function buildDraftPreview(commandType, payload, labels = {}) {
  const meta = DRAFT_META[commandType];
  const fields = [];
  let lines = [];

  if (commandType === 'sales.save' || commandType === 'purchases.save' || commandType === 'po.save') {
    if (labels.branch) fields.push({ label: 'الفرع', value: String(labels.branch) });
    if (labels.warehouse) fields.push({ label: 'المخزن', value: String(labels.warehouse) });
    if (commandType === 'sales.save' && (labels.customer || payload.customer)) {
      fields.push({ label: 'الزبون', value: String(labels.customer || 'زبون محدد') });
    }
    if ((commandType === 'purchases.save' || commandType === 'po.save') && (labels.supplier || payload.supplier)) {
      fields.push({ label: 'المورد', value: String(labels.supplier || 'مورد محدد') });
    }
    if (payload.date) fields.push({ label: 'التاريخ', value: payload.date });
    if (payload.expected_date) fields.push({ label: 'تاريخ التوريد المتوقع', value: payload.expected_date });
    if (payload.note) fields.push({ label: 'ملاحظة', value: payload.note });
    fields.push({ label: 'عدد السطور', value: String(payload.lines.length) });
    lines = payload.lines.slice(0, 20).map((l, idx) => ({
      item: labels.variants?.[l.variant] || `صنف رقم ${idx + 1}`,
      qty: l.qty !== undefined ? String(l.qty) : '—',
      price: l.price !== undefined ? String(l.price) : 'السعر الافتراضي من النظام',
    }));
  } else if (commandType === 'journal.save_draft') {
    if (labels.branch) fields.push({ label: 'الفرع', value: String(labels.branch) });
    if (payload.date) fields.push({ label: 'التاريخ', value: payload.date });
    if (payload.description) fields.push({ label: 'البيان', value: payload.description });
    fields.push({ label: 'عدد السطور', value: String(payload.lines.length) });
    lines = payload.lines.slice(0, 20).map((l, idx) => ({
      item: labels.accounts?.[l.account] || `حساب رقم ${idx + 1}`,
      debit: l.debit ? String(l.debit) : '0',
      credit: l.credit ? String(l.credit) : '0',
      memo: l.memo || '',
    }));
  } else if (commandType === 'finance.save_draft') {
    fields.push({ label: 'نوع السند', value: FINANCE_KIND_LABELS[payload.kind] || payload.kind });
    if (labels.branch) fields.push({ label: 'الفرع', value: String(labels.branch) });
    if (payload.date) fields.push({ label: 'التاريخ', value: payload.date });
    const b = payload.body || {};
    if (b.net !== undefined) fields.push({ label: 'المبلغ الصافي', value: String(b.net) });
    if (b.amount !== undefined) fields.push({ label: 'المبلغ', value: String(b.amount) });
    if (b.description || b.reason) fields.push({ label: 'البيان', value: String(b.description || b.reason) });
  } else if (commandType === 'parties.create') {
    fields.push({ label: 'الاسم', value: payload.name });
    fields.push({ label: 'النوع', value: PARTY_KIND_LABELS[payload.kind] || payload.kind });
    fields.push({ label: 'التصنيف', value: payload.roles.map((r) => PARTY_ROLE_LABELS[r] || r).join('، ') });
    if (payload.phone) fields.push({ label: 'الهاتف', value: payload.phone });
  } else if (commandType === 'catalog.create_product') {
    fields.push({ label: 'اسم الصنف', value: payload.name });
    fields.push({ label: 'النوع', value: PRODUCT_KIND_LABELS[payload.kind] || payload.kind });
    fields.push({ label: 'وحدة القياس', value: payload.unit });
    if (payload.price !== undefined) fields.push({ label: 'السعر المبدئي', value: String(payload.price) });
  } else if (commandType === 'accounts.create') {
    fields.push({ label: 'اسم الحساب الجديد', value: payload.name });
    fields.push({ label: 'الحساب الأب', value: String(labels.parent || 'حساب أب محدد') });
    fields.push({ label: 'نوع الحساب', value: payload.posting ? 'حساب تفصيلي للقيود' : 'حساب رئيسي تجميعي' });
    if (payload.currency) fields.push({ label: 'العملة', value: payload.currency });
    if (payload.term) fields.push({ label: 'التصنيف', value: payload.term === 'current' ? 'متداول' : 'غير متداول' });
  }

  return {
    title: meta.title,
    notice: meta.notice,
    targetHash: meta.targetHash,
    targetLabel: meta.targetLabel,
    fields,
    lines,
  };
}

async function lookupEntityNames(client, path, targetIds, filterPrefix = [], formatRow = (r) => r.name || r.label || r.code) {
  const wanted = new Set([...targetIds].filter(Boolean).map((id) => String(id).toLowerCase()));
  const found = new Map();
  if (!wanted.size) return { found, complete: true };
  const r = COMPANY_READS[path];
  if (!r) return { found, complete: false };

  let after = null;
  let complete = false;
  for (let page = 0; page < 20; page++) {
    const params = [...filterPrefix, after];
    const { rows } = await client.query(readSql(r), params);
    const hasMore = rows.length > (r.page || 100);
    const slice = hasMore ? rows.slice(0, r.page || 100) : rows;
    for (const row of slice) {
      const id = row?.id ? String(row.id).toLowerCase() : null;
      if (id && wanted.has(id)) {
        const display = formatRow(row);
        if (display) found.set(id, String(display));
      }
    }
    if (found.size >= wanted.size) { complete = true; break; }
    if (!hasMore || !slice.length) { complete = true; break; }
    after = slice[slice.length - 1].id;
  }
  return { found, complete };
}

/** جلب الأسماء المرجعية من قاعدة البيانات مباشرةً بناءً على الـ UUIDs المعتمدة (منع تضليل _labels من النموذج). */
export async function resolveAuthoritativeLabels({ pool, token, companyId, commandType, payload }) {
  const labels = { variants: {}, accounts: {} };
  const needBranch = Boolean(payload.branch);
  const needWarehouse = Boolean(payload.warehouse);
  const needParties = [payload.customer, payload.supplier].filter(Boolean);
  const needAccounts = [
    ...(payload.parent ? [payload.parent] : []),
    ...((commandType === 'journal.save_draft' ? payload.lines : []) || []).map((l) => l.account).filter(Boolean),
  ];
  const needVariants = (commandType === 'sales.save' || commandType === 'purchases.save' || commandType === 'po.save')
    ? (payload.lines || []).map((l) => l.variant).filter(Boolean)
    : [];

  if (!needBranch && !needWarehouse && !needParties.length && !needAccounts.length && !needVariants.length) {
    return labels;
  }

  return withCompanyContext(pool, { token, companyId, readOnly: true }, async (client) => {
    const safeLookup = async (path, ids, prefix, fmt) => {
      await client.query('SAVEPOINT ai_label_lookup');
      try {
        const res = await lookupEntityNames(client, path, ids, prefix, fmt);
        await client.query('RELEASE SAVEPOINT ai_label_lookup');
        return res;
      } catch (e) {
        await client.query('ROLLBACK TO SAVEPOINT ai_label_lookup');
        if (e?.code === '42501') return { found: new Map(), complete: false };
        throw e;
      }
    };

    const failMissing = (field) => {
      const err = new Error(`ENTITY_NOT_FOUND:${field}`);
      err.code = 'ENTITY_NOT_FOUND';
      err.field = field;
      throw err;
    };

    if (needBranch) {
      const res = await safeLookup('/api/v2/companies/{id}/branches', [payload.branch]);
      const name = res.found.get(payload.branch.toLowerCase());
      if (name) labels.branch = name;
      else if (res.complete) failMissing('branch');
    }
    if (needWarehouse) {
      const res = await safeLookup('/api/v2/companies/{id}/warehouses', [payload.warehouse]);
      const name = res.found.get(payload.warehouse.toLowerCase());
      if (name) labels.warehouse = name;
      else if (res.complete) failMissing('warehouse');
    }
    if (needParties.length) {
      const res = await safeLookup('/api/v2/companies/{id}/parties', needParties, [null]);
      if (payload.customer) {
        const name = res.found.get(payload.customer.toLowerCase());
        if (name) labels.customer = name;
        else if (res.complete) failMissing('customer');
      }
      if (payload.supplier) {
        const name = res.found.get(payload.supplier.toLowerCase());
        if (name) labels.supplier = name;
        else if (res.complete) failMissing('supplier');
      }
    }
    if (needAccounts.length) {
      const res = await safeLookup('/api/v2/companies/{id}/accounts', needAccounts);
      if (payload.parent) {
        const name = res.found.get(payload.parent.toLowerCase());
        if (name) labels.parent = name;
        else if (res.complete) failMissing('parent');
      }
      for (const l of (payload.lines || [])) {
        if (!l.account) continue;
        const name = res.found.get(l.account.toLowerCase());
        if (name) labels.accounts[l.account] = name;
        else if (res.complete) failMissing('account');
      }
    }
    if (needVariants.length) {
      const res = await safeLookup(
        '/api/v2/companies/{id}/stock-balances',
        needVariants,
        [null, null],
        (row) => (row.label && row.label !== row.name ? `${row.name} (${row.label})` : (row.name || row.label || row.code)),
      );
      // الأصناف الجديدة بلا رصيد مخزني لا تظهر في stock-balances بعد؛ نُبقي التسمية المحايدة ولا نثق في _labels من النموذج.
      for (const l of (payload.lines || [])) {
        const name = res.found.get(l.variant.toLowerCase());
        if (name) labels.variants[l.variant] = name;
      }
    }
    return labels;
  });
}

export async function createDraftProposal({ pool, token, companyId, toolName, args = {} }) {
  let prepared;
  try {
    prepared = normalizeAndValidateDraft(toolName, args);
  } catch (e) {
    if (e?.code === 'TOOL_NOT_ALLOWED' || e?.code === 'COMMAND_NOT_ALLOWED') throw e;
    return {
      tool: toolName,
      ok: false,
      error: 'DRAFT_VALIDATION_FAILED',
      field: e?.field || null,
      message: 'بعض البيانات المطلوبة لتحضير المسودة ناقصة أو غير صالحة.',
    };
  }

  // استبدال أي _labels قادمة من النموذج بالأسماء الرسمية من قاعدة البيانات والتحقق من وجود المعرّفات
  try {
    const authoritativeLabels = await resolveAuthoritativeLabels({
      pool,
      token,
      companyId,
      commandType: prepared.commandType,
      payload: prepared.payload,
    });
    prepared.preview = buildDraftPreview(prepared.commandType, prepared.payload, authoritativeLabels);
  } catch (e) {
    if (e?.code === 'ENTITY_NOT_FOUND') {
      return {
        tool: toolName,
        ok: false,
        error: 'ENTITY_NOT_FOUND',
        field: e.field || null,
        message: 'أحد العناصر المختارة غير موجود في بيانات الشركة.',
      };
    }
    if (e?.code === '42501' || /denied|forbidden/i.test(String(e?.message || ''))) {
      return { tool: toolName, ok: false, denied: true, status: 403, error: 'PERMISSION_DENIED' };
    }
    throw e;
  }

  const proposalId = newUuidV7();
  try {
    const [{ runCommand }, { COMMANDS }] = await Promise.all([import('../commands/run.js'), import('../commands/registry.js')]);
    const cmdRes = await runCommand(
      { pool, log: () => {} },
      {
        type: 'ai.create_draft_proposal',
        command: COMMANDS['ai.create_draft_proposal'],
        token,
        companyId,
        body: {
          operationId: newUuidV7(),
          version: 1,
          payload: {
            id: proposalId,
            command_type: prepared.commandType,
            payload: prepared.payload,
            preview: prepared.preview,
            expires_minutes: 30,
          },
        },
        requestId: crypto.randomUUID(),
      },
    );
    const row = cmdRes.result;
    return {
      tool: toolName,
      ok: true,
      draftProposal: {
        id: row.id,
        commandType: row.command_type,
        status: row.status,
        expiresAt: row.expires_at,
        preview: prepared.preview,
      },
    };
  } catch (e) {
    if (e?.code === '42501' || /denied|forbidden/i.test(String(e?.message || ''))) {
      return { tool: toolName, ok: false, denied: true, status: 403, error: 'PERMISSION_DENIED' };
    }
    throw e;
  }
}

async function recordDraftAudit(pool, token, companyId, { status, tool, errorCode = null }) {
  try {
    const [{ runCommand }, { COMMANDS }] = await Promise.all([import('../commands/run.js'), import('../commands/registry.js')]);
    await runCommand(
      { pool, log: () => {} },
      {
        type: 'ai.record_audit',
        command: COMMANDS['ai.record_audit'],
        token,
        companyId,
        body: {
          operationId: newUuidV7(),
          version: 1,
          payload: {
            id: crypto.randomUUID(),
            provider: null,
            model: null,
            question_masked: `[مسودة] ${tool}`,
            tools_used: [tool],
            status,
            guardrail_ms: 0,
            tool_ms: 0,
            llm_ms: 0,
            tokens_in: 0,
            tokens_out: 0,
            error_code: errorCode,
          },
        },
        requestId: crypto.randomUUID(),
      },
    );
  } catch {
    // لا نُسقط العملية إن تعذّر سجل التدقيق الإضافي
  }
}

export async function confirmDraftProposal({ pool, log = () => {}, token, companyId, proposalId, operationId, requestId = crypto.randomUUID() }) {
  if (operationId !== undefined && !isUuidV7(operationId)) {
    return {
      status: 422,
      body: { ok: false, error: 'INVALID_OPERATION_ID', message: 'معرّف العملية غير صالح.' },
    };
  }
  const opId = operationId || newUuidV7();

  const [{ runCommand }, { COMMANDS }, { classify, ERRORS }] = await Promise.all([
    import('../commands/run.js'),
    import('../commands/registry.js'),
    import('../errors.js'),
  ]);
  // 1) قفل المقترح ذرياً والتحقق من ملكية الشركة والمستخدم وصلاحية المهلة
  let claimed;
  try {
    const claimRes = await runCommand(
      { pool, log },
      {
        type: 'ai.claim_draft_proposal',
        command: COMMANDS['ai.claim_draft_proposal'],
        token,
        companyId,
        body: { operationId: newUuidV7(), version: 1, payload: { proposal: proposalId } },
        requestId,
      },
    );
    claimed = claimRes.result;
  } catch (e) {
    const errInfo = classify(e, { command: false });
    if (e?.code === 'P0002') {
      return { status: 404, body: { ok: false, error: 'PROPOSAL_NOT_FOUND', message: 'المقترح غير موجود أو لا يخص حسابك.' } };
    }
    if (e?.code === '42501') {
      return { status: 403, body: { ok: false, error: 'PERMISSION_DENIED', message: 'صلاحية حسابك لا تسمح بتأكيد المسودات.' } };
    }
    if (e?.code === 'QDSTA') {
      const expired = e?.detail === 'EXPIRED';
      return {
        status: 409,
        body: {
          ok: false,
          error: expired ? 'PROPOSAL_EXPIRED' : 'PROPOSAL_ALREADY_DECIDED',
          message: expired ? 'انتهت مهلة هذه المعاينة. اطلب من المساعد تحضير مسودة جديدة.' : 'تم تنفيذ أو إلغاء هذا المقترح مسبقاً.',
        },
      };
    }
    return { status: errInfo.status || 422, body: { ok: false, error: errInfo.code || 'DRAFT_CLAIM_FAILED', message: 'تعذّر قفل المقترح للتأكيد.' } };
  }

  // 2) تحقق مزدوج من القائمة البيضاء للأوامر المسموحة (لا ترحيل أبداً)
  const commandType = claimed.command_type;
  if (!assertAllowedDraftCommand(commandType) || !COMMANDS[commandType]) {
    await runCommand(
      { pool, log },
      {
        type: 'ai.finish_draft_proposal',
        command: COMMANDS['ai.finish_draft_proposal'],
        token,
        companyId,
        body: {
          operationId: newUuidV7(),
          version: 1,
          payload: { proposal: proposalId, status: 'failed', operation_id: opId, entity_type: null, entity_id: null, entity_version: null, error_code: 'COMMAND_NOT_ALLOWED' },
        },
        requestId,
      },
    );
    return { status: 403, body: { ok: false, error: 'COMMAND_NOT_ALLOWED', message: 'هذا الأمر غير مسموح بتنفيذه عبر المساعد.' } };
  }

  // 3) تنفيذ الأمر عبر app.run_command بجلسة وصلاحيات المستخدم نفسه
  try {
    const cmdRes = await runCommand(
      { pool, log },
      {
        type: commandType,
        command: COMMANDS[commandType],
        token,
        companyId,
        body: { operationId: opId, version: 1, payload: claimed.payload },
        requestId,
      },
    );
    const entityType = cmdRes.result?.type || cmdRes.result?.entity || commandType;
    const entityId = cmdRes.result?.id || null;
    const entityVersion = Number.isInteger(cmdRes.result?.version) ? cmdRes.result.version : 1;

    await runCommand(
      { pool, log },
      {
        type: 'ai.finish_draft_proposal',
        command: COMMANDS['ai.finish_draft_proposal'],
        token,
        companyId,
        body: {
          operationId: newUuidV7(),
          version: 1,
          payload: {
            proposal: proposalId,
            status: 'confirmed',
            operation_id: opId,
            entity_type: entityType,
            entity_id: entityId,
            entity_version: entityVersion,
            error_code: null,
          },
        },
        requestId,
      },
    );
    await recordDraftAudit(pool, token, companyId, { status: 'draft_confirmed', tool: commandType });

    return {
      status: 200,
      body: {
        ok: true,
        status: 'confirmed',
        proposalId,
        commandType,
        operationId: opId,
        result: cmdRes.result,
        preview: claimed.preview,
        message: 'تم الحفظ بنجاح كمسودة غير مرحَّلة. يمكنك مراجعتها من شاشتها.',
      },
    };
  } catch (e) {
    const info = classify(e, { command: true });
    const errCode = info.code || 'DRAFT_SAVE_FAILED';
    const httpStatus = (errCode === 'FORBIDDEN' || e?.code === '42501') ? 403 : (ERRORS[errCode]?.status || 422);
    await runCommand(
      { pool, log },
      {
        type: 'ai.finish_draft_proposal',
        command: COMMANDS['ai.finish_draft_proposal'],
        token,
        companyId,
        body: {
          operationId: newUuidV7(),
          version: 1,
          payload: {
            proposal: proposalId,
            status: 'failed',
            operation_id: opId,
            entity_type: null,
            entity_id: null,
            entity_version: null,
            error_code: errCode,
          },
        },
        requestId,
      },
    ).catch(() => {});
    await recordDraftAudit(pool, token, companyId, {
      status: httpStatus === 403 ? 'denied' : 'error',
      tool: commandType,
      errorCode: errCode,
    });
    return {
      status: httpStatus,
      body: {
        ok: false,
        error: errCode,
        message: httpStatus === 403
          ? 'صلاحية حسابك لا تسمح بحفظ هذا النوع من المسودات.'
          : 'تعذّر حفظ المسودة — راجع البيانات المطلوبة أو جرّب التحضير من جديد.',
      },
    };
  }
}

export async function cancelDraftProposal({ pool, token, companyId, proposalId }) {
  try {
    const [{ runCommand }, { COMMANDS }] = await Promise.all([import('../commands/run.js'), import('../commands/registry.js')]);
    const cancelRes = await runCommand(
      { pool, log: () => {} },
      {
        type: 'ai.cancel_draft_proposal',
        command: COMMANDS['ai.cancel_draft_proposal'],
        token,
        companyId,
        body: { operationId: newUuidV7(), version: 1, payload: { proposal: proposalId } },
        requestId: crypto.randomUUID(),
      },
    );
    await recordDraftAudit(pool, token, companyId, { status: 'draft_cancelled', tool: 'draft.cancel' });
    return {
      status: 200,
      body: { ok: true, status: 'cancelled', proposalId: cancelRes.result.id, message: 'تم إلغاء المقترح ولم يُحفظ شيء.' },
    };
  } catch (e) {
    if (e?.code === 'P0002') {
      return { status: 404, body: { ok: false, error: 'PROPOSAL_NOT_FOUND', message: 'المقترح غير موجود أو لا يخص حسابك.' } };
    }
    if (e?.code === '42501') {
      return { status: 403, body: { ok: false, error: 'PERMISSION_DENIED', message: 'صلاحية حسابك لا تسمح بهذه العملية.' } };
    }
    if (e?.code === 'QDSTA') {
      return { status: 409, body: { ok: false, error: 'PROPOSAL_ALREADY_DECIDED', message: 'تم البت في هذا المقترح مسبقاً.' } };
    }
    return { status: 422, body: { ok: false, error: 'DRAFT_CANCEL_FAILED', message: 'تعذّر إلغاء المقترح.' } };
  }
}
