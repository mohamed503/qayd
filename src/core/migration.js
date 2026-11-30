/**
 * نظام ترحيل البيانات (Data Migration v4 → v5)، توحيد المعرّفات إلى UUID قياسي،
 * التحقق من البيانات التالفة، النسخ الاحتياطي الشامل، وعزل التخزين لكل مستخدم/مشروع.
 */

import { roundLYD, todayISO, sanitizeImageUrl, generateUUID, deterministicUUID, isValidUUID } from './money.js';
import { normalizeFeasibilityInput } from './feasibility.js';
import { normalizeAppointmentSettings, normalizeAppointment } from './appointments.js';
import { normalizeRepairTicket } from './repairs.js';
import { normalizeProductVariants } from './inventory.js';

export const CURRENT_SCHEMA_VERSION = 5;
const TENANT_UUID_NAMESPACE = 'mashroui-min-beiti-v5-tenant';
const TENANT_IDEM_NAMESPACE = 'mashroui-min-beiti-v5-idem';

function toEntityUUID(rawId, fallbackSeed, idMap, tenantScopeId = null) {
  const hasRaw = rawId !== null && rawId !== undefined && String(rawId).trim() !== '';
  const key = hasRaw ? String(rawId).trim() : '';
  const normalizedKey = hasRaw && isValidUUID(key) ? key.toLowerCase() : key;

  if (hasRaw && idMap.has(normalizedKey)) {
    return idMap.get(normalizedKey);
  }

  let mapped;
  if (tenantScopeId) {
    mapped = hasRaw
      ? deterministicUUID(`${tenantScopeId}:${normalizedKey}`, TENANT_UUID_NAMESPACE)
      : generateUUID();
  } else if (hasRaw && isValidUUID(key)) {
    mapped = key.toLowerCase();
  } else {
    mapped = hasRaw ? deterministicUUID(key) : generateUUID();
  }

  if (hasRaw) {
    idMap.set(String(rawId), mapped);
    idMap.set(key, mapped);
    idMap.set(normalizedKey, mapped);
  }
  return mapped;
}

function mapOptionalUUID(rawId, idMap, tenantScopeId = null) {
  if (!rawId) return null;
  const key = String(rawId).trim();
  if (!key) return null;
  const normalizedKey = isValidUUID(key) ? key.toLowerCase() : key;
  if (idMap.has(key)) return idMap.get(key);
  if (idMap.has(normalizedKey)) return idMap.get(normalizedKey);
  if (tenantScopeId) {
    return deterministicUUID(`${tenantScopeId}:${normalizedKey}`, TENANT_UUID_NAMESPACE);
  }
  if (isValidUUID(key)) return key.toLowerCase();
  return deterministicUUID(key);
}

function scopeIdempotencyKey(rawKey, prefix, tenantScopeId = null) {
  const clean = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!clean) return `${prefix}:${generateUUID()}`;
  if (!tenantScopeId) return clean;
  return `${prefix}:${deterministicUUID(`${tenantScopeId}:${clean}`, TENANT_IDEM_NAMESPACE)}`;
}

export function createEmptyProjectState({ tenantId = null, ownerId = null, projectName = 'مشروعي من بيتي', category = 'sweets', stage = null } = {}) {
  const validTenantId = tenantId && isValidUUID(tenantId)
    ? String(tenantId).toLowerCase()
    : (tenantId ? deterministicUUID(String(tenantId)) : generateUUID());
  const validOwnerId = ownerId && isValidUUID(ownerId)
    ? String(ownerId).toLowerCase()
    : (ownerId ? deterministicUUID(String(ownerId)) : null);

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    tenantId: validTenantId,
    ownerId: validOwnerId,
    selectedTrack: stage,
    selectedCategory: category,
    activeTab: 'command',
    mktSub: 'studio',
    opsSub: 'orders',
    finSub: 'reports',
    menuMode: 'storefront',
    darkMode: false,
    doctorCase: 'ghost',
    activeChallengeLevel: 1,
    demoUnlockAll: false,
    completedLevelTasks: {},
    savedProducts: [],
    tplFilter: 'all',
    tplBrand: projectName,
    tplProduct: 'المنتج الرئيسي',
    storeName: projectName,
    storeSlug: `store-${validTenantId.slice(0, 8)}`,
    storeDescription: 'منتجات منزلية بجودة عالية وتغليف أنيق في ليبيا',
    storePhone: '',
    storeDeliveryFee: 10,
    storeReturnPolicy: 'يمكن الاستبدال خلال 24 ساعة في حال وجود خطأ في الطلبية.',
    storePaymentMethods: ['cod', 'mobicash', 'sadad'],
    bookingFilter: 'all',
    cart: {},
    calc: {
      name: '',
      yieldQty: 1,
      waste: 5,
      packUnit: 0,
      batchOver: 0,
      hours: 0,
      hourlyRate: 0,
      fixedMonthly: 0,
      margin: 35,
      roundToQuarter: false,
      ingredients: [],
    },
    menuItems: [],
    bookings: [],
    invoices: [],
    payments: [],
    expenses: [],
    returns: [],
    ledger: [],
    balanceItems: [],
    inventory: [],
    categories: [],
    variantMovements: [],
    appointmentSettings: normalizeAppointmentSettings({}),
    appointments: [],
    repairTickets: [],
    advancedMode: false,
    onboardingCompleted: false,
    inventoryMovements: [],
    suppliers: [],
    purchases: [],
    campaigns: [],
    contentCalendar: [],
    crm: { notes: {}, done: {}, filter: 'all', open: null, loyaltyPoints: {}, referrals: [], optIn: {} },
    academy: { open: null, answers: {} },
    trainer: { active: null, round: 0, picks: [], best: {} },
    businessSector: 'food',
    fxRates: { USD: 5.5, EUR: 5.95, TRY: 0.16 },
    logisticsPartners: [],
    courierSettlements: [],
    purchaseInvoices: [],
    chartOfAccounts: [],
    journalBatches: [],
    accountingSettings: { lockDate: null, costCenters: [] },
    accountingVouchers: [],
    stockAdjustments: [],
    extendedPartners: [],
    supplierReturns: [],
    supplierAdvances: [],
    branches: [],
    warehouses: [],
    warehouseStockBalances: [],
    stockTransfers: [],
    stockAuditSessions: [],
    stockAuditLines: [],
    posShifts: [],
    posShiftCashEvents: [],
    posHeldCarts: [],
    employees: [],
    employeeAdvances: [],
    salaryPayments: [],
    coupons: [],
    feasibility: normalizeFeasibilityInput({}, projectName),
    marketingCoach: { recommendations: [], budgetOverrideLYD: null, lastAnalyzedAt: null },
    decisionCenter: { decisions: [], lastEvaluatedAt: null },
    auditLog: [],
  };
}

/**
 * ترحيل آمن من النسخة القديمة v4 (أو ملف نسخ احتياطي قديم بمعرّفات غير UUID) إلى v5 بدون فقدان أي بيانات
 * ويحول جميع المعرّفات والمفاتيح الأجنبية حتمياً إلى UUID قياسي متوافق مع PostgreSQL.
 */
export function migrateAndValidateState(rawInput, { legacyCrm = null, legacyAcad = null, legacyTrainer = null, tenantId = null, ownerId = null, scopeToTenant = false, report = null } = {}) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new Error('ملف البيانات تالف أو بصيغة غير صالحة (يجب أن يكون كائن JSON)');
  }

  const idMap = new Map();
  const resolvedTenantId = tenantId
    ? (isValidUUID(tenantId) ? tenantId.toLowerCase() : deterministicUUID(tenantId))
    : (typeof rawInput.tenantId === 'string' && rawInput.tenantId.trim()
      ? (isValidUUID(rawInput.tenantId) ? rawInput.tenantId.toLowerCase() : deterministicUUID(rawInput.tenantId))
      : generateUUID());
  const tenantScopeId = scopeToTenant ? resolvedTenantId : null;

  const base = createEmptyProjectState({
    tenantId: resolvedTenantId,
    ownerId: ownerId || rawInput.ownerId || null,
    projectName: typeof rawInput.storeName === 'string' && rawInput.storeName.trim() ? rawInput.storeName.trim() : 'مشروعي من بيتي',
    category: typeof rawInput.selectedCategory === 'string' ? rawInput.selectedCategory : 'sweets',
    stage: ['start', 'revive', 'scale'].includes(rawInput.selectedTrack) ? rawInput.selectedTrack : null,
  });

  const safeArray = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const safeObj = (v, fb = {}) => (v && typeof v === 'object' && !Array.isArray(v) ? v : fb);

  // 1. الموردون أولاً
  base.suppliers = safeArray(rawInput.suppliers).map((s, idx) => ({
    id: toEntityUUID(s.id, `sup_${idx}`, idMap, tenantScopeId),
    name: String(s.name || 'مورد').trim(),
    phone: String(s.phone || ''),
    city: String(s.city || ''),
    notes: String(s.notes || ''),
    balance: roundLYD(Number(s.balance) || 0, 3),
  }));

  // 2. المخزون (قبل الوصفات والمشتريات والحركات لضمان تطابق inventoryItemId)
  base.inventory = safeArray(rawInput.inventory).map((s, idx) => ({
    id: toEntityUUID(s.id, `stk_${idx}`, idMap, tenantScopeId),
    supplierId: mapOptionalUUID(s.supplierId, idMap, tenantScopeId),
    name: String(s.name || 'صنف').trim(),
    unit: String(s.unit || 'قطعة'),
    qty: roundLYD(Math.max(0, Number(s.qty) || 0), 4),
    min: roundLYD(Math.max(0, Number(s.min) || 5), 4),
    unitCost: roundLYD(Math.max(0, Number(s.unitCost) || 0), 3),
  }));

  // 3. المنتجات والوصفات (مع تعقيم XSS في روابط الصور وتوحيد UUID للوصفات)
  const seenCodes = { sku: new Set(), barcode: new Set() };
  base.menuItems = safeArray(rawInput.menuItems).map((m, idx) => ({
    id: toEntityUUID(m.id, `prod_${idx}`, idMap, tenantScopeId),
    name: String(m.name || 'منتج').trim(),
    price: roundLYD(Math.max(0, Number(m.price) || 0), 3),
    unitCost: roundLYD(Math.max(0, Number(m.unitCost) || 0), 3),
    category: String(m.category || 'عام'),
    desc: String(m.desc || ''),
    img: sanitizeImageUrl(m.img, ''),
    recipe: Array.isArray(m.recipe)
      ? m.recipe
          .filter((r) => r && r.inventoryItemId && Number(r.qtyPerUnit) > 0)
          .map((r) => ({
            inventoryItemId: mapOptionalUUID(r.inventoryItemId, idMap, tenantScopeId),
            qtyPerUnit: roundLYD(Number(r.qtyPerUnit) || 1, 4),
            unit: String(r.unit || 'قطعة'),
          }))
      : [],
    ...(Array.isArray(m.variants) && m.variants.length > 0 ? {
      variants: normalizeProductVariants(m.variants, {
        fallbackPrice: roundLYD(Math.max(0, Number(m.price) || 0), 3),
        fallbackCost: roundLYD(Math.max(0, Number(m.unitCost) || 0), 3),
        productId: m.id ?? null, seen: seenCodes, preserve: true, report,
      }),
    } : {}),
    isActive: m.isActive !== false,
  }));

  // 4. الطلبات وبنودها
  base.bookings = safeArray(rawInput.bookings).map((b, idx) => ({
    id: toEntityUUID(b.id, `ord_${idx}`, idMap, tenantScopeId),
    orderNo: String(b.orderNo || `ORD-${idx + 101}`),
    customer: String(b.customer || 'زبونة').trim(),
    phone: String(b.phone || ''),
    items: String(b.items || ''),
    lineItems: Array.isArray(b.lineItems)
      ? b.lineItems.map((li) => ({
          productId: mapOptionalUUID(li.productId, idMap, tenantScopeId),
          name: String(li.name || 'منتج').trim(),
          qty: roundLYD(Math.max(0.001, Number(li.qty) || 1), 3),
          unitPrice: roundLYD(Math.max(0, Number(li.unitPrice) || 0), 3),
          unitCost: roundLYD(Math.max(0, Number(li.unitCost) || 0), 3),
          lineTotal: roundLYD(Math.max(0, Number(li.lineTotal) || 0), 3),
        }))
      : [],
    address: String(b.address || ''),
    date: String(b.date || todayISO()).slice(0, 10),
    time: String(b.time || '16:00'),
    total: roundLYD(Math.max(0, Number(b.total) || 0), 3),
    deposit: roundLYD(Math.max(0, Number(b.deposit) || 0), 3),
    paid: roundLYD(Math.max(0, Number(b.paid ?? b.deposit) || 0), 3),
    deliveryFee: roundLYD(Math.max(0, Number(b.deliveryFee) || 0), 3),
    cogs: roundLYD(Math.max(0, Number(b.cogs) || 0), 3),
    courier: String(b.courier || ''),
    payMethod: String(b.payMethod || 'cod'),
    shippingPayer: b.shippingPayer === 'merchant' ? 'merchant' : 'customer',
    status: String(b.status || 'preparing'),
    stockDeducted: Boolean(b.stockDeducted || b.status === 'delivered'),
    stockRestored: Boolean(b.stockRestored),
    invoiced: Boolean(b.invoiced || b.status === 'delivered'),
    notes: String(b.notes || ''),
    ...(b.variantLabel ? { variantLabel: String(b.variantLabel).trim().slice(0, 80) } : {}),
    ...(b.customNote ? { customNote: String(b.customNote).trim().slice(0, 240) } : {}),
    ...(b.preOrder && typeof b.preOrder === 'object' ? { preOrder: b.preOrder } : {}),
  }));

  // 5. الفواتير (UUID للـ id مع الحفاظ على invoiceNo البشري مثل INV-1001)
  base.invoices = safeArray(rawInput.invoices).map((i, idx) => {
    const total = roundLYD(Math.max(0, Number(i.total ?? i.amount) || 0), 3);
    const paid = roundLYD(Math.max(0, Number(i.paid ?? total) || 0), 3);
    const invoiceNo = String(i.invoiceNo || (typeof i.id === 'string' && /^INV-/i.test(i.id) ? i.id : `INV-${1001 + idx}`));
    const uuid = toEntityUUID(i.id || invoiceNo, `inv_${idx}`, idMap, tenantScopeId);
    idMap.set(invoiceNo, uuid);
    return {
      id: uuid,
      invoiceNo,
      orderId: mapOptionalUUID(i.orderId, idMap, tenantScopeId),
      customer: String(i.customer || 'زبونة').trim(),
      phone: String(i.phone || ''),
      item: String(i.item || ''),
      subtotal: roundLYD(Math.max(0, Number(i.subtotal ?? total) || 0), 3),
      deliveryFee: roundLYD(Math.max(0, Number(i.deliveryFee) || 0), 3),
      amount: total,
      total,
      paid,
      remaining: roundLYD(Math.max(0, total - paid), 3),
      cogs: roundLYD(Math.max(0, Number(i.cogs) || 0), 3),
      payMethod: i.payMethod === 'transfer' ? 'transfer' : (i.payMethod || 'cod'),
      status: String(i.status || (paid >= total ? 'paid' : paid > 0 ? 'partial' : 'unpaid')),
      date: String(i.date || todayISO()).slice(0, 10),
    };
  });

  // 6. المدفوعات والمرتجعات والمصاريف والذمم
  base.payments = safeArray(rawInput.payments).map((p, idx) => ({
    id: toEntityUUID(p.id, `pay_${idx}`, idMap, tenantScopeId),
    orderId: mapOptionalUUID(p.orderId, idMap, tenantScopeId),
    invoiceId: mapOptionalUUID(p.invoiceId, idMap, tenantScopeId),
    type: String(p.type || 'partial'),
    method: String(p.method || 'cod'),
    amount: roundLYD(Math.max(0, Number(p.amount) || 0), 3),
    date: String(p.date || todayISO()).slice(0, 10),
    note: String(p.note || ''),
  }));

  base.returns = safeArray(rawInput.returns).map((r, idx) => ({
    id: toEntityUUID(r.id, `ret_${idx}`, idMap, tenantScopeId),
    orderId: mapOptionalUUID(r.orderId, idMap, tenantScopeId),
    invoiceId: mapOptionalUUID(r.invoiceId, idMap, tenantScopeId),
    amount: roundLYD(Math.max(0, Number(r.amount) || 0), 3),
    cogsReversed: roundLYD(Math.max(0, Number(r.cogsReversed) || 0), 3),
    reason: String(r.reason || ''),
    date: String(r.date || todayISO()).slice(0, 10),
  }));

  // اشتقاق returnedAmount لكل فاتورة لضمان منع التحصيل الزائد بعد الاستيراد (STEP 31)
  const returnsByInv = new Map();
  for (const r of base.returns) {
    if (r.invoiceId) returnsByInv.set(r.invoiceId, roundLYD((returnsByInv.get(r.invoiceId) || 0) + r.amount, 3));
  }
  for (const inv of base.invoices) {
    const retAmt = returnsByInv.get(inv.id) || 0;
    inv.returnedAmount = retAmt;
    inv.remaining = inv.status === 'void' || inv.status === 'refunded'
      ? 0
      : roundLYD(Math.max(0, inv.total - inv.paid - retAmt), 3);
  }

  base.expenses = safeArray(rawInput.expenses).map((e, idx) => ({
    id: toEntityUUID(e.id, `exp_${idx}`, idMap, tenantScopeId),
    title: String(e.title || 'مصروف').trim(),
    amount: roundLYD(Math.max(0, Number(e.amount) || 0), 3),
    cat: String(e.cat || e.category || 'أخرى'),
    isInventoryPurchase: Boolean(e.isInventoryPurchase),
    date: String(e.date || todayISO()).slice(0, 10),
  }));

  base.balanceItems = safeArray(rawInput.balanceItems).map((b, idx) => ({
    id: toEntityUUID(b.id, `bal_${idx}`, idMap, tenantScopeId),
    kind: String(b.kind || 'receivable_debt'),
    party: String(b.party || 'طرف').trim(),
    amount: roundLYD(Math.max(0, Number(b.amount) || 0), 3),
    paid: roundLYD(Math.max(0, Number(b.paid) || 0), 3),
    dueDate: String(b.dueDate || ''),
    note: String(b.note || ''),
    status: String(b.status || 'open'),
  }));

  base.purchases = safeArray(rawInput.purchases).map((p, idx) => ({
    id: toEntityUUID(p.id, `po_${idx}`, idMap, tenantScopeId),
    supplierId: mapOptionalUUID(p.supplierId, idMap, tenantScopeId),
    supplierName: String(p.supplierName || 'مورد عام'),
    inventoryItemId: mapOptionalUUID(p.inventoryItemId, idMap, tenantScopeId),
    itemName: String(p.itemName || ''),
    qty: roundLYD(Math.max(0, Number(p.qty) || 0), 4),
    unit: String(p.unit || 'قطعة'),
    unitCost: roundLYD(Math.max(0, Number(p.unitCost) || 0), 3),
    totalCost: roundLYD(Math.max(0, Number(p.totalCost) || 0), 3),
    date: String(p.date || todayISO()).slice(0, 10),
    note: String(p.note || ''),
  }));

  base.inventoryMovements = safeArray(rawInput.inventoryMovements).map((m, idx) => ({
    id: toEntityUUID(m.id, `mov_${idx}`, idMap, tenantScopeId),
    inventoryItemId: mapOptionalUUID(m.inventoryItemId, idMap, tenantScopeId),
    itemName: String(m.itemName || ''),
    type: String(m.type || 'adjustment'),
    qtyDelta: roundLYD(Number(m.qtyDelta) || 0, 4),
    balanceAfter: roundLYD(Number(m.balanceAfter) || 0, 4),
    unit: String(m.unit || 'قطعة'),
    unitCost: roundLYD(Math.max(0, Number(m.unitCost) || 0), 3),
    referenceType: String(m.referenceType || ''),
    referenceId: mapOptionalUUID(m.referenceId, idMap, tenantScopeId),
    idempotencyKey: scopeIdempotencyKey(m.idempotencyKey, 'ik', tenantScopeId),
    note: String(m.note || ''),
    date: String(m.date || todayISO()).slice(0, 10),
  }));

  base.ledger = safeArray(rawInput.ledger).map((l, idx) => ({
    id: toEntityUUID(l.id, `ldg_${idx}`, idMap, tenantScopeId),
    entryType: String(l.entryType || 'opex'),
    category: String(l.category || 'عام'),
    title: String(l.title || 'قيد مالي'),
    amount: roundLYD(Math.max(0, Number(l.amount) || 0), 3),
    direction: ['credit', 'debit', 'in', 'out'].includes(l.direction) ? l.direction : 'debit',
    referenceType: String(l.referenceType || ''),
    referenceId: mapOptionalUUID(l.referenceId, idMap, tenantScopeId),
    idempotencyKey: scopeIdempotencyKey(l.idempotencyKey, 'lik', tenantScopeId),
    ...(l.method ? { method: String(l.method).trim().slice(0, 40) } : {}),
    ...(l.accountId ? { accountId: String(l.accountId).trim().slice(0, 40) } : {}),
    ...(l.journalBatchId ? { journalBatchId: String(l.journalBatchId) } : {}),
    ...(l.accountCode ? { accountCode: String(l.accountCode) } : {}),
    ...(l.accountNameAr ? { accountNameAr: String(l.accountNameAr) } : {}),
    ...(l.accountType ? { accountType: String(l.accountType) } : {}),
    ...(l.debitLYD !== undefined ? { debitLYD: roundLYD(Number(l.debitLYD) || 0, 3) } : {}),
    ...(l.creditLYD !== undefined ? { creditLYD: roundLYD(Number(l.creditLYD) || 0, 3) } : {}),
    ...(l.currency ? { currency: String(l.currency) } : {}),
    ...(l.exchangeRate !== undefined ? { exchangeRate: roundLYD(Number(l.exchangeRate) || 1, 4) } : {}),
    ...(l.costCenterId ? { costCenterId: String(l.costCenterId) } : {}),
    ...(l.foreignDebit !== undefined ? { foreignDebit: roundLYD(Number(l.foreignDebit) || 0, 3) } : {}),
    ...(l.foreignCredit !== undefined ? { foreignCredit: roundLYD(Number(l.foreignCredit) || 0, 3) } : {}),
    date: String(l.date || todayISO()).slice(0, 10),
  }));

  base.campaigns = safeArray(rawInput.campaigns).map((c, idx) => ({
    id: toEntityUUID(c.id, `cmp_${idx}`, idMap, tenantScopeId),
    name: String(c.name || 'حملة'),
    channel: String(c.channel || 'فيسبوك'),
    spend: roundLYD(Math.max(0, Number(c.spend) || 0), 3),
    leads: Math.max(0, parseInt(c.leads, 10) || 0),
    orders: Math.max(0, parseInt(c.orders, 10) || 0),
    revenue: roundLYD(Math.max(0, Number(c.revenue) || 0), 3),
    cac: c.cac != null && Number(c.spend) > 0 && parseInt(c.orders, 10) > 0 ? roundLYD(Number(c.cac), 3) : null,
    roas: c.roas != null && Number(c.spend) > 0 ? roundLYD(Number(c.roas), 2) : null,
    date: String(c.date || todayISO()).slice(0, 10),
    ...(c.productId ? { productId: mapOptionalUUID(c.productId, idMap, tenantScopeId) } : {}),
    ...(c.cogsLYD != null && Number.isFinite(Number(c.cogsLYD)) ? { cogsLYD: roundLYD(Math.max(0, Number(c.cogsLYD)), 3) } : {}),
    ...(c.contributionMarginPct != null && Number.isFinite(Number(c.contributionMarginPct)) ? { contributionMarginPct: roundLYD(Number(c.contributionMarginPct), 2) } : {}),
    ...(c.expectedRevenue != null && Number.isFinite(Number(c.expectedRevenue)) ? { expectedRevenue: roundLYD(Math.max(0, Number(c.expectedRevenue)), 3) } : {}),
    ...(c.expectedOrders != null && Number.isFinite(Number(c.expectedOrders)) ? { expectedOrders: Math.max(0, parseInt(c.expectedOrders, 10) || 0) } : {}),
    ...(c.expectedRoas != null && Number.isFinite(Number(c.expectedRoas)) ? { expectedRoas: roundLYD(Math.max(0, Number(c.expectedRoas)), 2) } : {}),
    ...(c.notes ? { notes: String(c.notes).trim().slice(0, 240) } : {}),
  }));

  base.contentCalendar = safeArray(rawInput.contentCalendar);
  base.savedProducts = safeArray(rawInput.savedProducts).map((sp) => (
    sp && typeof sp === 'object'
      ? { ...sp, img: sanitizeImageUrl(sp.img || sp.imageUrl || '') }
      : sp
  ));
  base.auditLog = safeArray(rawInput.auditLog).map((a, idx) => {
    const rawEntityId = a.entityId != null ? String(a.entityId).trim() : '';
    const mappedEntityId = rawEntityId && idMap.has(rawEntityId)
      ? idMap.get(rawEntityId)
      : (rawEntityId && isValidUUID(rawEntityId) && idMap.has(rawEntityId.toLowerCase())
        ? idMap.get(rawEntityId.toLowerCase())
        : rawEntityId);
    return {
      id: toEntityUUID(a.id, `aud_${idx}`, idMap, tenantScopeId),
      action: String(a.action || 'ACTION'),
      entityType: String(a.entityType || 'project'),
      entityId: mappedEntityId,
      details: String(a.details || ''),
      actor: String(a.actor || 'owner'),
      createdAt: a.createdAt || new Date().toISOString(),
    };
  });

  base.crm = Object.assign(base.crm, safeObj(rawInput.crm), safeObj(legacyCrm));
  base.academy = Object.assign(base.academy, safeObj(rawInput.academy), safeObj(legacyAcad));
  base.trainer = Object.assign(base.trainer, safeObj(rawInput.trainer), safeObj(legacyTrainer));

  if (rawInput.calc && typeof rawInput.calc === 'object') {
    base.calc = Object.assign(base.calc, rawInput.calc, {
      ingredients: safeArray(rawInput.calc.ingredients),
    });
  }

  base.completedLevelTasks = safeObj(rawInput.completedLevelTasks);
  base.storePhone = String(rawInput.storePhone || '');
  base.storeDescription = String(rawInput.storeDescription || base.storeDescription);
  const rawSlug = typeof rawInput.storeSlug === 'string' ? rawInput.storeSlug.trim() : '';
  if (scopeToTenant) {
    const rawInputTenant = typeof rawInput.tenantId === 'string' && rawInput.tenantId.trim()
      ? (isValidUUID(rawInput.tenantId) ? rawInput.tenantId.trim().toLowerCase() : deterministicUUID(rawInput.tenantId.trim()))
      : null;
    const sameTenantExport = Boolean(rawInputTenant && rawInputTenant === resolvedTenantId);
    base.storeSlug = (sameTenantExport && rawSlug) ? rawSlug : `store-${resolvedTenantId.slice(0, 8)}`;
  } else {
    base.storeSlug = rawSlug || base.storeSlug;
  }
  base.storeDeliveryFee = roundLYD(Math.max(0, Number(rawInput.storeDeliveryFee ?? base.storeDeliveryFee) || 0), 3);
  base.tplBrand = String(rawInput.tplBrand || base.storeName);
  base.tplProduct = String(rawInput.tplProduct || base.tplProduct);
  base.darkMode = Boolean(rawInput.darkMode);
  base.doctorCase = String(rawInput.doctorCase || base.doctorCase);
  base.activeChallengeLevel = Number(rawInput.activeChallengeLevel) || 1;
  base.demoUnlockAll = Boolean(rawInput.demoUnlockAll);

  const validSectors = ['food', 'fashion', 'preorder', 'gifts', 'services', 'repairs', 'custom'];
  base.businessSector = validSectors.includes(rawInput.businessSector) ? rawInput.businessSector : base.businessSector;
  const rawFx = safeObj(rawInput.fxRates, {});
  base.fxRates = {
    USD: roundLYD(Math.max(0.001, Number(rawFx.USD) || 5.5), 3),
    EUR: roundLYD(Math.max(0.001, Number(rawFx.EUR) || 5.95), 3),
    TRY: roundLYD(Math.max(0.001, Number(rawFx.TRY) || 0.16), 3),
  };
  base.logisticsPartners = safeArray(rawInput.logisticsPartners).map((lp, idx) => ({
    id: toEntityUUID(lp.id, `log_${idx}`, idMap, tenantScopeId),
    name: String(lp.name || 'شركة توصيل').trim().slice(0, 100),
    type: lp.type === 'fulfillment' ? 'fulfillment' : 'courier',
    phone: String(lp.phone || '').trim().slice(0, 40),
    defaultShipFee: roundLYD(Math.max(0, Number(lp.defaultShipFee) || 0), 3),
    returnFee: roundLYD(Math.max(0, Number(lp.returnFee) || 0), 3),
    storageFeePerOrder: roundLYD(Math.max(0, Number(lp.storageFeePerOrder) || 0), 3),
    warehouseNotes: String(lp.warehouseNotes || '').trim().slice(0, 200),
    createdAt: lp.createdAt || new Date().toISOString(),
  }));
  base.courierSettlements = safeArray(rawInput.courierSettlements).map((cs, idx) => ({
    id: toEntityUUID(cs.id, `cset_${idx}`, idMap, tenantScopeId),
    courierName: String(cs.courierName || 'مندوب').trim().slice(0, 100),
    amount: roundLYD(Math.max(0, Number(cs.amount) || 0), 3),
    targetAccount: String(cs.targetAccount || 'cash'),
    storageFees: roundLYD(Math.max(0, Number(cs.storageFees) || 0), 3),
    returnFees: roundLYD(Math.max(0, Number(cs.returnFees) || 0), 3),
    note: String(cs.note || '').trim().slice(0, 160),
    date: String(cs.date || todayISO()).slice(0, 10),
    createdAt: cs.createdAt || new Date().toISOString(),
  }));

    base.purchaseInvoices = safeArray(rawInput.purchaseInvoices).map((pi, idx) => ({
    id: toEntityUUID(pi.id, `pinv_${idx}`, idMap, tenantScopeId),
    invoiceNo: String(pi.invoiceNo || `PUR-${101 + idx}`),
    supplierId: mapOptionalUUID(pi.supplierId, idMap, tenantScopeId),
    supplierName: String(pi.supplierName || 'مورد').trim().slice(0, 120),
    items: Array.isArray(pi.items) ? pi.items : [],
    totalAmount: roundLYD(Math.max(0, Number(pi.totalAmount) || 0), 3),
    paidAmount: roundLYD(Math.max(0, Number(pi.paidAmount) || 0), 3),
    remainingAmount: roundLYD(Math.max(0, Number(pi.remainingAmount) || 0), 3),
    status: String(pi.status || 'credit'),
    paymentSplits: Array.isArray(pi.paymentSplits) ? pi.paymentSplits : [],
    date: String(pi.date || todayISO()).slice(0, 10),
    note: String(pi.note || '').trim().slice(0, 200),
    createdAt: pi.createdAt || new Date().toISOString(),
  }));
  base.employees = safeArray(rawInput.employees).map((em, idx) => ({
    id: toEntityUUID(em.id, `emp_${idx}`, idMap, tenantScopeId),
    name: String(em.name || 'موظف').trim().slice(0, 100),
    role: String(em.role || 'موظف').trim().slice(0, 60),
    phone: String(em.phone || '').trim().slice(0, 40),
    baseSalary: roundLYD(Math.max(0, Number(em.baseSalary) || 0), 3),
    active: em.active !== false,
    createdAt: em.createdAt || new Date().toISOString(),
  }));
  base.employeeAdvances = safeArray(rawInput.employeeAdvances).map((ea, idx) => ({
    id: toEntityUUID(ea.id, `eadv_${idx}`, idMap, tenantScopeId),
    employeeId: mapOptionalUUID(ea.employeeId, idMap, tenantScopeId),
    employeeName: String(ea.employeeName || '').trim().slice(0, 100),
    amount: roundLYD(Math.max(0, Number(ea.amount) || 0), 3),
    settledAmount: roundLYD(Math.max(0, Number(ea.settledAmount) || 0), 3),
    paymentSplits: Array.isArray(ea.paymentSplits) ? ea.paymentSplits : [],
    date: String(ea.date || todayISO()).slice(0, 10),
    note: String(ea.note || '').trim().slice(0, 160),
    createdAt: ea.createdAt || new Date().toISOString(),
  }));
  base.salaryPayments = safeArray(rawInput.salaryPayments).map((sp, idx) => ({
    id: toEntityUUID(sp.id, `sal_${idx}`, idMap, tenantScopeId),
    employeeId: mapOptionalUUID(sp.employeeId, idMap, tenantScopeId),
    employeeName: String(sp.employeeName || '').trim().slice(0, 100),
    month: String(sp.month || todayISO().slice(0, 7)).slice(0, 7),
    grossSalary: roundLYD(Math.max(0, Number(sp.grossSalary) || 0), 3),
    deductedAdvance: roundLYD(Math.max(0, Number(sp.deductedAdvance) || 0), 3),
    netPaid: roundLYD(Math.max(0, Number(sp.netPaid) || 0), 3),
    paymentSplits: Array.isArray(sp.paymentSplits) ? sp.paymentSplits : [],
    date: String(sp.date || todayISO()).slice(0, 10),
    note: String(sp.note || '').trim().slice(0, 160),
    createdAt: sp.createdAt || new Date().toISOString(),
  }));

    base.coupons = safeArray(rawInput.coupons).map((c, idx) => ({
    id: toEntityUUID(c.id, `cpn_${idx}`, idMap, tenantScopeId),
    code: String(c.code || '').trim().toUpperCase().slice(0, 24),
    type: c.type === 'fixed' ? 'fixed' : 'percent',
    value: roundLYD(Math.max(0, Number(c.value) || 0), 3),
    minOrder: roundLYD(Math.max(0, Number(c.minOrder) || 0), 3),
    maxUses: Math.max(1, parseInt(c.maxUses, 10) || 100),
    usedCount: Math.max(0, parseInt(c.usedCount, 10) || 0),
    active: c.active !== false,
    createdAt: c.createdAt || new Date().toISOString(),
  })).filter((c) => c.code);

  base.feasibility = normalizeFeasibilityInput(rawInput.feasibility, base.storeName);
  const rawCoach = safeObj(rawInput.marketingCoach, {});
  const seenRecKeys = new Set();
  base.marketingCoach = {
    budgetOverrideLYD: rawCoach.budgetOverrideLYD != null && Number(rawCoach.budgetOverrideLYD) > 0 ? roundLYD(Number(rawCoach.budgetOverrideLYD), 3) : null,
    lastAnalyzedAt: rawCoach.lastAnalyzedAt ? String(rawCoach.lastAnalyzedAt).slice(0, 40) : null,
    recommendations: safeArray(rawCoach.recommendations)
      .filter((r) => r.dedupeKey && !seenRecKeys.has(String(r.dedupeKey)) && (seenRecKeys.add(String(r.dedupeKey)), true))
      .map((r, idx) => ({
        id: toEntityUUID(r.id, `mrec_${idx}`, idMap, tenantScopeId),
        dedupeKey: String(r.dedupeKey).slice(0, 120),
        category: String(r.category || 'growth_opportunity').slice(0, 40),
        priority: Number(r.priority) || 50,
        title: String(r.title || '').slice(0, 200),
        summary: String(r.summary || '').slice(0, 400),
        actionText: String(r.actionText || '').slice(0, 300),
        evidence: Array.isArray(r.evidence) ? r.evidence.slice(0, 8) : [],
        status: ['pending', 'accepted', 'rejected', 'snoozed'].includes(r.status) ? r.status : 'pending',
        snoozeUntil: r.snoozeUntil ? String(r.snoozeUntil).slice(0, 10) : null,
        decisionAt: r.decisionAt ? String(r.decisionAt).slice(0, 40) : null,
        decisionNote: String(r.decisionNote || '').slice(0, 240),
        outcome: r.outcome && typeof r.outcome === 'object' ? r.outcome : null,
        requiresUserApproval: true,
        createdAt: r.createdAt || new Date().toISOString(),
        updatedAt: r.updatedAt || new Date().toISOString(),
      })),
  };

  const rawDec = safeObj(rawInput.decisionCenter, {});
  const seenDecKeys = new Set();
  base.decisionCenter = {
    lastEvaluatedAt: rawDec.lastEvaluatedAt ? String(rawDec.lastEvaluatedAt).slice(0, 40) : null,
    decisions: safeArray(rawDec.decisions)
      .filter((d) => d.dedupeKey && !seenDecKeys.has(String(d.dedupeKey)) && (seenDecKeys.add(String(d.dedupeKey)), true))
      .slice(0, 50)
      .map((d, idx) => ({
        ...d,
        id: toEntityUUID(d.id, `dec_${idx}`, idMap, tenantScopeId),
        tenantId: resolvedTenantId,
        dedupeKey: String(d.dedupeKey).slice(0, 120),
        status: ['pending', 'accepted', 'rejected', 'snoozed', 'resolved'].includes(d.status) ? d.status : 'pending',
      })),
  };

  // عدم استيراد المشتركين أو بيانات الإدارة داخل بيانات مشروع مستخدم عادي (فصل أمني)
  base.appointmentSettings = normalizeAppointmentSettings(rawInput?.appointmentSettings || base.appointmentSettings || {});
  base.appointments = Array.isArray(rawInput?.appointments) ? rawInput.appointments.map((a) => normalizeAppointment(a)) : (Array.isArray(base.appointments) ? base.appointments : []);

  base.repairTickets = Array.isArray(rawInput?.repairTickets) ? rawInput.repairTickets.map((t) => normalizeRepairTicket(t, base)) : (Array.isArray(base.repairTickets) ? base.repairTickets : []);
  base.chartOfAccounts = Array.isArray(rawInput?.chartOfAccounts) ? rawInput.chartOfAccounts : (Array.isArray(base.chartOfAccounts) ? base.chartOfAccounts : []);
  base.journalBatches = Array.isArray(rawInput?.journalBatches) ? rawInput.journalBatches : (Array.isArray(base.journalBatches) ? base.journalBatches : []);
  base.accountingSettings = rawInput?.accountingSettings && typeof rawInput.accountingSettings === 'object' ? rawInput.accountingSettings : (base.accountingSettings || { lockDate: null, costCenters: [] });
  base.accountingVouchers = Array.isArray(rawInput?.accountingVouchers) ? rawInput.accountingVouchers : (Array.isArray(base.accountingVouchers) ? base.accountingVouchers : []);
  base.stockAdjustments = Array.isArray(rawInput?.stockAdjustments) ? rawInput.stockAdjustments : (Array.isArray(base.stockAdjustments) ? base.stockAdjustments : []);
  base.extendedPartners = Array.isArray(rawInput?.extendedPartners) ? rawInput.extendedPartners : (Array.isArray(base.extendedPartners) ? base.extendedPartners : []);
  base.supplierReturns = Array.isArray(rawInput?.supplierReturns) ? rawInput.supplierReturns : (Array.isArray(base.supplierReturns) ? base.supplierReturns : []);
  base.supplierAdvances = Array.isArray(rawInput?.supplierAdvances) ? rawInput.supplierAdvances : (Array.isArray(base.supplierAdvances) ? base.supplierAdvances : []);
  base.branches = Array.isArray(rawInput?.branches) ? rawInput.branches : (Array.isArray(base.branches) ? base.branches : []);
  base.warehouses = Array.isArray(rawInput?.warehouses) ? rawInput.warehouses : (Array.isArray(base.warehouses) ? base.warehouses : []);
  base.warehouseStockBalances = Array.isArray(rawInput?.warehouseStockBalances) ? rawInput.warehouseStockBalances : (Array.isArray(base.warehouseStockBalances) ? base.warehouseStockBalances : []);
  base.stockTransfers = Array.isArray(rawInput?.stockTransfers) ? rawInput.stockTransfers : (Array.isArray(base.stockTransfers) ? base.stockTransfers : []);
  base.stockAuditSessions = Array.isArray(rawInput?.stockAuditSessions) ? rawInput.stockAuditSessions : (Array.isArray(base.stockAuditSessions) ? base.stockAuditSessions : []);
  base.stockAuditLines = Array.isArray(rawInput?.stockAuditLines) ? rawInput.stockAuditLines : (Array.isArray(base.stockAuditLines) ? base.stockAuditLines : []);
  base.posShifts = Array.isArray(rawInput?.posShifts) ? rawInput.posShifts : (Array.isArray(base.posShifts) ? base.posShifts : []);
  base.posShiftCashEvents = Array.isArray(rawInput?.posShiftCashEvents) ? rawInput.posShiftCashEvents : (Array.isArray(base.posShiftCashEvents) ? base.posShiftCashEvents : []);
  base.posHeldCarts = Array.isArray(rawInput?.posHeldCarts) ? rawInput.posHeldCarts : (Array.isArray(base.posHeldCarts) ? base.posHeldCarts : []);

  base.advancedMode = Boolean(rawInput?.advancedMode ?? base.advancedMode ?? false);
  base.onboardingCompleted = Boolean(rawInput?.onboardingCompleted ?? base.onboardingCompleted ?? false);

  delete base.subscribers;

  return base;
}

export function exportFullBackup(state) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      app: 'mashroui-min-beiti',
      schemaVersion: CURRENT_SCHEMA_VERSION,
      data: state,
    },
    null,
    2
  );
}

export function importFullBackup(jsonString, tenantId = null, ownerId = null, { report = null } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(String(jsonString || ''));
  } catch (e) {
    throw new Error('تعذر قراءة ملف النسخة الاحتياطية: صيغة JSON تالفة');
  }
  const payload = parsed && parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  return migrateAndValidateState(payload, { tenantId, ownerId, scopeToTenant: true, report });
}
