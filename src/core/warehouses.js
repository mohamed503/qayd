/**
 * محرك الفروع والمخازن المتعددة وربط WAC لكل مخزن والتحويلات المخزنية وتقييم أصول المتغيرات (STEP 84B — DEC-04 & DEC-09)
 * - WAC مستقل لكل مخزن (Per-Warehouse WAC) باستخدام computeNextWacLYD من src/core/wac.js
 * - قيد Exclusive-Arc الصارم: كل رصيد أو سطر تحويل يشير إما إلى inventoryItemId فقط أو variantId فقط
 * - التحويلات بنظام Maker-Checker + دعم الاستلام الكامل أو الجزئي + صفر أثر على قائمة الدخل (P&L)
 * - تقييم أصول المخزون للميزانية (DEC-09): يشمل inventoryItemsAssetValue + variantsAssetValue (شاملاً المتغيرات المعطّلة ذات الرصيد > 0) بلا ازدواج
 */

import { roundLYD, addLYD, toMilliemes, fromMilliemes, generateUUID, todayISO } from './money.js';
import { computeNextWacLYD } from './wac.js';
import { assertMakerChecker } from './rbac.js';
import { postBalancedJournalBatch } from './coa.js';

function createWhError(code, message, statusCode = 400) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function assertExclusiveArc({ inventoryItemId = null, variantId = null }) {
  const hasInv = Boolean(inventoryItemId && String(inventoryItemId).trim());
  const hasVar = Boolean(variantId && String(variantId).trim());
  if (hasInv === hasVar) {
    throw createWhError(
      'EXCLUSIVE_ARC_VIOLATION',
      'يجب تحديد inventoryItemId فقط أو variantId فقط (قيد Exclusive-Arc)',
      422
    );
  }
  return {
    inventoryItemId: hasInv ? String(inventoryItemId).trim() : null,
    variantId: hasVar ? String(variantId).trim() : null,
  };
}

/**
 * ضمان وجود فرع رئيسي ومخزن رئيسي افتراضي لأي مشروع
 */
export function ensureDefaultBranchAndWarehouse(state) {
  state.branches = Array.isArray(state.branches) ? state.branches : [];
  state.warehouses = Array.isArray(state.warehouses) ? state.warehouses : [];
  state.warehouseStockBalances = Array.isArray(state.warehouseStockBalances) ? state.warehouseStockBalances : [];
  state.stockTransfers = Array.isArray(state.stockTransfers) ? state.stockTransfers : [];

  let defaultBranch = state.branches.find((b) => b.isDefault) || state.branches[0];
  if (!defaultBranch) {
    defaultBranch = {
      id: generateUUID(),
      code: 'MAIN',
      name: 'الفرع الرئيسي',
      city: '',
      address: '',
      phone: '',
      isDefault: true,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    state.branches.push(defaultBranch);
  }

  let defaultWarehouse = state.warehouses.find((w) => w.isDefault) || state.warehouses[0];
  if (!defaultWarehouse) {
    defaultWarehouse = {
      id: generateUUID(),
      branchId: defaultBranch.id,
      code: 'WH-MAIN',
      name: 'المخزن الرئيسي',
      isDefault: true,
      isActive: true,
      stockRevision: 1,
      createdAt: new Date().toISOString(),
    };
    state.warehouses.push(defaultWarehouse);
  }

  return { defaultBranch, defaultWarehouse };
}

export function upsertBranch(state, { id = null, code, name, city = '', address = '', phone = '', isDefault = false } = {}) {
  ensureDefaultBranchAndWarehouse(state);
  const cleanName = String(name || '').trim();
  if (!cleanName) throw createWhError('INVALID_BRANCH_NAME', 'اسم الفرع مطلوب', 400);
  const cleanCode = String(code || '').trim().toUpperCase() || `BR-${state.branches.length + 1}`;

  const dup = state.branches.find((b) => b.code.toUpperCase() === cleanCode && b.id !== id);
  if (dup) throw createWhError('DUPLICATE_BRANCH_CODE', `كود الفرع ${cleanCode} مستخدم مسبقاً`, 409);

  if (isDefault) {
    for (const b of state.branches) b.isDefault = false;
  }

  const existing = id ? state.branches.find((b) => b.id === id) : null;
  if (existing) {
    existing.code = cleanCode;
    existing.name = cleanName;
    existing.city = String(city || '').trim();
    existing.address = String(address || '').trim();
    existing.phone = String(phone || '').trim();
    if (isDefault) existing.isDefault = true;
    return existing;
  }

  const branch = {
    id: generateUUID(),
    code: cleanCode,
    name: cleanName,
    city: String(city || '').trim(),
    address: String(address || '').trim(),
    phone: String(phone || '').trim(),
    isDefault: Boolean(isDefault),
    isActive: true,
    createdAt: new Date().toISOString(),
  };
  state.branches.push(branch);
  return branch;
}

export function upsertWarehouse(state, { id = null, branchId = null, code, name, isDefault = false } = {}) {
  const { defaultBranch } = ensureDefaultBranchAndWarehouse(state);
  const resolvedBranchId = branchId || defaultBranch.id;
  if (!state.branches.some((b) => b.id === resolvedBranchId)) {
    throw createWhError('BRANCH_NOT_FOUND', 'الفرع المحدد غير موجود', 404);
  }
  const cleanName = String(name || '').trim();
  if (!cleanName) throw createWhError('INVALID_WAREHOUSE_NAME', 'اسم المخزن مطلوب', 400);
  const cleanCode = String(code || '').trim().toUpperCase() || `WH-${state.warehouses.length + 1}`;

  const dup = state.warehouses.find((w) => w.code.toUpperCase() === cleanCode && w.id !== id);
  if (dup) throw createWhError('DUPLICATE_WAREHOUSE_CODE', `كود المخزن ${cleanCode} مستخدم مسبقاً`, 409);

  if (isDefault) {
    for (const w of state.warehouses) w.isDefault = false;
  }

  const existing = id ? state.warehouses.find((w) => w.id === id) : null;
  if (existing) {
    existing.branchId = resolvedBranchId;
    existing.code = cleanCode;
    existing.name = cleanName;
    if (isDefault) existing.isDefault = true;
    return existing;
  }

  const wh = {
    id: generateUUID(),
    branchId: resolvedBranchId,
    code: cleanCode,
    name: cleanName,
    isDefault: Boolean(isDefault),
    isActive: true,
    stockRevision: 1,
    createdAt: new Date().toISOString(),
  };
  state.warehouses.push(wh);
  return wh;
}

export function getWarehouseBalance(state, { warehouseId, inventoryItemId = null, variantId = null }) {
  ensureDefaultBranchAndWarehouse(state);
  const arc = assertExclusiveArc({ inventoryItemId, variantId });
  return state.warehouseStockBalances.find((b) => (
    b.warehouseId === warehouseId
    && b.inventoryItemId === arc.inventoryItemId
    && b.variantId === arc.variantId
  )) || null;
}

/**
 * تعديل رصيد مخزن محدد مع إعادة حساب WAC مستقل لهذا المخزن وزيادة stockRevision بشكل رتيب
 */
export function applyWarehouseStockDelta(state, {
  warehouseId,
  inventoryItemId = null,
  variantId = null,
  qtyDelta,
  unitCostLYD = 0,
} = {}) {
  ensureDefaultBranchAndWarehouse(state);
  const wh = state.warehouses.find((w) => w.id === warehouseId);
  if (!wh) throw createWhError('WAREHOUSE_NOT_FOUND', 'المخزن غير موجود', 404);
  const arc = assertExclusiveArc({ inventoryItemId, variantId });

  const delta = roundLYD(Number(qtyDelta), 4);
  if (!Number.isFinite(delta) || delta === 0) {
    throw createWhError('INVALID_QTY_DELTA', 'قيمة تغيّر الكمية يجب أن تكون رقماً غير صفري', 400);
  }

  let bal = getWarehouseBalance(state, { warehouseId, ...arc });
  if (!bal) {
    bal = {
      id: generateUUID(),
      warehouseId,
      inventoryItemId: arc.inventoryItemId,
      variantId: arc.variantId,
      qty: 0,
      avgUnitCostLYD: 0,
      totalCostLYD: 0,
      updatedAt: new Date().toISOString(),
    };
    state.warehouseStockBalances.push(bal);
  }

  const prevTotalCostM = Number.isFinite(Number(bal.totalCostLYD)) && Number(bal.totalCostLYD) > 0
    ? toMilliemes(roundLYD(Number(bal.totalCostLYD), 3))
    : toMilliemes(roundLYD(bal.qty * bal.avgUnitCostLYD, 3));

  if (delta > 0) {
    const inCost = Number(unitCostLYD) >= 0 ? Number(unitCostLYD) : bal.avgUnitCostLYD;
    const inValM = toMilliemes(roundLYD(delta * inCost, 3));
    const nextTotalM = prevTotalCostM + inValM;
    const nextQty = roundLYD(bal.qty + delta, 4);
    const wac = computeNextWacLYD({
      oldQty: bal.qty,
      oldAvgCost: bal.qty > 0 ? fromMilliemes(prevTotalCostM) / bal.qty : 0,
      inQty: delta,
      inUnitCost: inCost,
    });
    bal.qty = nextQty;
    bal.totalCostLYD = fromMilliemes(nextTotalM);
    bal.avgUnitCostLYD = nextQty > 0 ? roundLYD(fromMilliemes(nextTotalM) / nextQty, 4) : wac.newAvgCost;
  } else {
    const nextQty = roundLYD(bal.qty + delta, 4);
    if (nextQty < 0) {
      throw createWhError(
        'INSUFFICIENT_STOCK',
        `الرصيد غير كافٍ في المخزن ${wh.name}: المتاح ${bal.qty} والمطلوب ${Math.abs(delta)}`,
        422
      );
    }
    const outValM = nextQty === 0
      ? prevTotalCostM
      : toMilliemes(roundLYD(Math.abs(delta) * bal.avgUnitCostLYD, 3));
    bal.qty = nextQty;
    bal.totalCostLYD = fromMilliemes(Math.max(0, prevTotalCostM - outValM));
  }

  bal.updatedAt = new Date().toISOString();
  wh.stockRevision = (Number(wh.stockRevision) || 1) + 1;
  return { balance: bal, warehouse: wh };
}

/**
 * إنشاء مسودة تحويل مخزني بين مخزنين مختلفين
 */
export function createStockTransfer(state, {
  fromWarehouseId,
  toWarehouseId,
  items = [],
  note = '',
  createdBy = null,
  idempotencyKey = null,
} = {}) {
  ensureDefaultBranchAndWarehouse(state);
  if (!fromWarehouseId || !toWarehouseId) {
    throw createWhError('WAREHOUSE_REQUIRED', 'يجب تحديد المخزن المرسِل والمخزن المستقبِل', 400);
  }
  if (fromWarehouseId === toWarehouseId) {
    throw createWhError('SAME_WAREHOUSE', 'لا يمكن التحويل من وإلى نفس المخزن', 400);
  }
  if (!state.warehouses.some((w) => w.id === fromWarehouseId) || !state.warehouses.some((w) => w.id === toWarehouseId)) {
    throw createWhError('WAREHOUSE_NOT_FOUND', 'أحد المخزنين المحددين غير موجود', 404);
  }
  const cleanIdem = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (cleanIdem && state.stockTransfers.some((t) => t.idempotencyKey === cleanIdem)) {
    throw createWhError('DUPLICATE_IDEMPOTENCY_KEY', 'مسودة التحويل مسجلة مسبقاً بنفس مفتاح منع التكرار', 409);
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw createWhError('EMPTY_TRANSFER_ITEMS', 'يجب إضافة بند واحد على الأقل للتحويل', 400);
  }

  const normalizedItems = items.map((it, idx) => {
    const arc = assertExclusiveArc({
      inventoryItemId: it?.inventoryItemId || it?.invId || null,
      variantId: it?.variantId || null,
    });
    const qty = roundLYD(Number(it?.qty), 4);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw createWhError('INVALID_TRANSFER_QTY', `كمية غير صالحة في السطر ${idx + 1}`, 422);
    }
    return {
      id: generateUUID(),
      ...arc,
      qtyRequested: qty,
      qtyReceived: 0,
      unitCostLYD: null,
    };
  });

  const transfer = {
    id: generateUUID(),
    transferNo: `TRF-${1000 + state.stockTransfers.length + 1}`,
    fromWarehouseId,
    toWarehouseId,
    status: 'draft', // draft | partial | completed
    items: normalizedItems,
    note: String(note || '').trim().slice(0, 200),
    createdBy: createdBy || null,
    approvedBy: null,
    idempotencyKey: cleanIdem,
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  state.stockTransfers.unshift(transfer);
  return transfer;
}

/**
 * اعتماد واستلام تحويل مخزني (كامل أو جزئي) مع قاعدة Maker-Checker وصفر أثر على P&L
 */
export function approveStockTransfer(state, {
  transferId,
  actorUserId,
  receivedQuantities = null, // خريطة اختيارية { [lineId]: qty } لدعم الاستلام الجزئي (مثلاً 3 ثم 2)
} = {}) {
  ensureDefaultBranchAndWarehouse(state);
  const transfer = state.stockTransfers.find((t) => t.id === transferId);
  if (!transfer) throw createWhError('TRANSFER_NOT_FOUND', 'التحويل المخزني غير موجود', 404);
  if (transfer.status === 'completed') {
    throw createWhError('TRANSFER_ALREADY_COMPLETED', 'تم اعتماد واستلام هذا التحويل بالكامل مسبقاً', 409);
  }

  // فرض Maker-Checker: لا يجوز لمنشئ التحويل اعتماده
  if (transfer.createdBy) {
    assertMakerChecker(actorUserId, transfer.createdBy, 'التحويل المخزني');
  }

  // 1. التحقق الاستباقي الكامل من الكميات والرصيد المتاح قبل أي تعديل (All-or-Nothing)
  const planLines = [];
  for (const line of transfer.items) {
    const remaining = roundLYD(line.qtyRequested - line.qtyReceived, 4);
    if (remaining <= 0) continue;
    const reqNow = receivedQuantities && Object.prototype.hasOwnProperty.call(receivedQuantities, line.id)
      ? roundLYD(Number(receivedQuantities[line.id]), 4)
      : remaining;
    if (!Number.isFinite(reqNow) || reqNow < 0 || reqNow > remaining) {
      throw createWhError('INVALID_RECEIVE_QTY', `كمية الاستلام (${reqNow}) تتجاوز المتبقي (${remaining})`, 422);
    }
    if (reqNow === 0) continue;

    const srcBal = getWarehouseBalance(state, {
      warehouseId: transfer.fromWarehouseId,
      inventoryItemId: line.inventoryItemId,
      variantId: line.variantId,
    });
    const available = Number(srcBal?.qty || 0);
    if (available < reqNow) {
      throw createWhError('INSUFFICIENT_STOCK', `الرصيد في المخزن المرسِل (${available}) أقل من الكمية المطلوبة (${reqNow})`, 422);
    }
    planLines.push({
      line,
      qtyNow: reqNow,
      transferUnitCost: Number(srcBal?.avgUnitCostLYD || 0),
    });
  }

  if (planLines.length === 0) {
    throw createWhError('NOTHING_TO_RECEIVE', 'لا توجد كميات متبقية للاستلام في هذا التحويل', 400);
  }

  // 2. التنفيذ الذري: خروج من المرسِل ودخول للمستقبِل بنفس WAC_source وإعادة حساب WAC المستقبِل
  let totalTransferValueMilliemes = 0;
  let lastFromBalance = null;
  let lastToBalance = null;

  for (const p of planLines) {
    const outRes = applyWarehouseStockDelta(state, {
      warehouseId: transfer.fromWarehouseId,
      inventoryItemId: p.line.inventoryItemId,
      variantId: p.line.variantId,
      qtyDelta: -p.qtyNow,
    });
    const inRes = applyWarehouseStockDelta(state, {
      warehouseId: transfer.toWarehouseId,
      inventoryItemId: p.line.inventoryItemId,
      variantId: p.line.variantId,
      qtyDelta: p.qtyNow,
      unitCostLYD: p.transferUnitCost,
    });
    p.line.qtyReceived = roundLYD(p.line.qtyReceived + p.qtyNow, 4);
    p.line.unitCostLYD = p.transferUnitCost;
    lastFromBalance = outRes.balance;
    lastToBalance = inRes.balance;
    totalTransferValueMilliemes += toMilliemes(roundLYD(p.qtyNow * p.transferUnitCost, 3));
  }

  const allCompleted = transfer.items.every((l) => roundLYD(l.qtyRequested - l.qtyReceived, 4) <= 0);
  transfer.status = allCompleted ? 'completed' : 'partial';
  transfer.approvedBy = actorUserId || null;
  if (allCompleted) transfer.completedAt = new Date().toISOString();

  // قيد متوازن داخل أصل المخزون (1200 -> 1200): صفر أثر على قائمة الدخل (P&L)
  const totalTransferValueLYD = fromMilliemes(totalTransferValueMilliemes);
  if (totalTransferValueLYD > 0) {
    postBalancedJournalBatch(state, {
      entryDate: todayISO(),
      sourceType: 'transfer',
      sourceId: transfer.id,
      description: `تحويل مخزني ${transfer.transferNo} (${transfer.status})`,
      idempotencyKey: `jb:trf:${transfer.id}:${transfer.items.map((l) => l.qtyReceived).join('-')}`,
      createdBy: actorUserId,
      lines: [
        { accountCode: '1200', debitLYD: totalTransferValueLYD, title: `دخول تحويل مخزني ${transfer.transferNo}` },
        { accountCode: '1200', creditLYD: totalTransferValueLYD, title: `خروج تحويل مخزني ${transfer.transferNo}` },
      ],
    });
  }

  return {
    transfer,
    fromBalance: lastFromBalance,
    toBalance: lastToBalance,
    transferredValueLYD: totalTransferValueLYD,
  };
}

/**
 * تقييم أصول المخزون للميزانية العمومية وفق DEC-04 (WAC) و DEC-09 (شمول variantsAssetValue بلا ازدواج)
 * - يشمل المتغيرات المعطّلة (isActive === false) طالما رصيدها > 0
 * - لا يحسب أي منتج أب ومتغيراته معاً (صفر ازدواج)
 */
export function computeBalanceSheetInventoryValuation(state = {}) {
  const balances = Array.isArray(state?.warehouseStockBalances) ? state.warehouseStockBalances : [];
  let invAssetMilliemes = 0;
  let varAssetMilliemes = 0;

  if (balances.length > 0) {
    for (const b of balances) {
      const qty = Number(b?.qty || 0);
      const cost = Number(b?.avgUnitCostLYD || 0);
      if (qty <= 0 || cost <= 0) continue;
      const valM = Number.isFinite(Number(b?.totalCostLYD)) && Number(b.totalCostLYD) > 0
        ? toMilliemes(roundLYD(Number(b.totalCostLYD), 3))
        : toMilliemes(roundLYD(qty * cost, 3));
      if (b.inventoryItemId && !b.variantId) invAssetMilliemes += valM;
      else if (b.variantId && !b.inventoryItemId) varAssetMilliemes += valM;
    }
  } else {
    // توافق عكسي للمشاريع قبل تعبئة warehouseStockBalances
    for (const item of state?.inventory || []) {
      const qty = Number(item?.qty || 0);
      const cost = Number(item?.unitCost || 0);
      if (qty > 0 && cost > 0) {
        invAssetMilliemes += toMilliemes(roundLYD(qty * cost, 3));
      }
    }
    const seenVariants = new Set();
    for (const prod of state?.menuItems || []) {
      for (const v of prod?.variants || []) {
        if (!v || !v.id || seenVariants.has(v.id)) continue;
        seenVariants.add(v.id);
        const qty = Number(v.stock ?? v.stock_qty ?? 0);
        const cost = Number(v.cost ?? v.cost_lyd ?? prod?.unitCost ?? 0);
        // يشمل المتغيرات المعطّلة (isActive === false) ما دام رصيدها > 0
        if (qty > 0 && cost > 0) {
          varAssetMilliemes += toMilliemes(roundLYD(qty * cost, 3));
        }
      }
    }
  }

  const inventoryItemsAssetValue = fromMilliemes(invAssetMilliemes);
  const variantsAssetValue = fromMilliemes(varAssetMilliemes);
  const totalInventoryAssetValue = fromMilliemes(invAssetMilliemes + varAssetMilliemes);

  return {
    inventoryItemsAssetValue,
    variantsAssetValue,
    totalInventoryAssetValue,
    valuationMethod: 'WAC',
    includesVariantsAssetValue: true,
  };
}
