/**
 * محرك الجرد المخزني الاحترافي (STEP 94 — DEC-04, DEC-05, DEC-09)
 * - يدعم دورة حياة الجرد الكاملة: draft -> counting -> in_review -> approved (locked) | cancelled
 * - قرار المالك المعتمد DEC-05 (per_session_choice):
 *     * allow_with_delta: استمرار البيع/الحركات أثناء العد مع احتساب delta_since_snapshot
 *     * freeze_scope: تجميد البيع والصرف على المخزن/النطاق المشمول بالجرد حتى الإغلاق أو الإلغاء
 *     * لا توجد قيمة افتراضية صامتة: يجب تحديد السياسة صراحةً قبل بدء العد وتُقفل بعد البدء
 * - فصل اعتماد الكميات (approveAuditQuantities) عن التقييم والترحيل المالي (postAuditFinancialValuation)
 * - قيد Exclusive-Arc الصارم (inventoryItemId XOR variantId) ومنع الازدواج مع المنتج الأب (DEC-09)
 * - التقييم عبر WAC والبديل (أ) لفائض الجرد (DEC-04) والترحيل المتوازن إلى 1200 / 4210 / 5120
 * - حماية Maker-Checker + فحص التزامن المتفائل (stock_revision + review_version -> 409 STALE_AUDIT_SNAPSHOT)
 */

import { roundLYD, toMilliemes, fromMilliemes, generateUUID, todayISO } from './money.js';
import { resolveAuditSurplusUnitCostLYD } from './wac.js';
import {
  ensureDefaultBranchAndWarehouse,
  getWarehouseBalance,
  applyWarehouseStockDelta,
} from './warehouses.js';
import { recordStockMovement, recordVariantStockMovement, findProductVariant } from './inventory.js';
import { postBalancedJournalBatch, resolveAccountForOperation, seedDefaultChartOfAccounts } from './coa.js';

export const AUDIT_SESSION_STATUSES = Object.freeze([
  'draft',
  'counting',
  'in_review',
  'approved',
  'cancelled',
]);

export const AUDIT_SCOPE_TYPES = Object.freeze(['full', 'category', 'spot']);

export const AUDIT_MOVEMENT_POLICIES = Object.freeze(['allow_with_delta', 'freeze_scope']);

export const FINANCIAL_POSTING_STATUSES = Object.freeze([
  'pending_valuation',
  'posted',
  'not_applicable',
]);

function createAuditError(code, message, statusCode = 400, extra = {}) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  err.status = statusCode;
  Object.assign(err, extra);
  return err;
}

function ensureAuditState(state) {
  ensureDefaultBranchAndWarehouse(state);
  state.stockAuditSessions = Array.isArray(state.stockAuditSessions) ? state.stockAuditSessions : [];
  state.stockAuditLines = Array.isArray(state.stockAuditLines) ? state.stockAuditLines : [];
  state.inventory = Array.isArray(state.inventory) ? state.inventory : [];
  state.menuItems = Array.isArray(state.menuItems) ? state.menuItems : [];
  state.inventoryMovements = Array.isArray(state.inventoryMovements) ? state.inventoryMovements : [];
  state.variantMovements = Array.isArray(state.variantMovements) ? state.variantMovements : [];
  return state;
}

function generateSessionNo(state) {
  const datePart = todayISO().replace(/-/g, '');
  const prefix = `AUD-${datePart}-`;
  const existing = (state.stockAuditSessions || []).filter((s) => String(s.sessionNo || '').startsWith(prefix));
  const seq = String(existing.length + 1).padStart(3, '0');
  return `${prefix}${seq}`;
}

function getWarehouseOrThrow(state, warehouseId) {
  const wh = (state.warehouses || []).find((w) => w.id === warehouseId);
  if (!wh) {
    throw createAuditError('WAREHOUSE_NOT_FOUND', 'المخزن المحدد غير موجود', 404);
  }
  return wh;
}

function getSessionOrThrow(state, sessionId) {
  const session = (state.stockAuditSessions || []).find((s) => s.id === sessionId);
  if (!session) {
    throw createAuditError('AUDIT_SESSION_NOT_FOUND', 'جلسة الجرد غير موجودة', 404);
  }
  return session;
}

function getSessionLines(state, sessionId) {
  return (state.stockAuditLines || []).filter((l) => l.sessionId === sessionId);
}

function assertExclusiveArcIds({ inventoryItemId = null, variantId = null }) {
  const hasInv = Boolean(inventoryItemId && String(inventoryItemId).trim());
  const hasVar = Boolean(variantId && String(variantId).trim());
  if (hasInv === hasVar) {
    throw createAuditError(
      'EXCLUSIVE_ARC_VIOLATION',
      'يجب أن يرتبط سطر الجرد بصنف مخزني فقط أو بمتغير منتج فقط (Exclusive-Arc)',
      422
    );
  }
  return {
    inventoryItemId: hasInv ? String(inventoryItemId).trim() : null,
    variantId: hasVar ? String(variantId).trim() : null,
  };
}

/**
 * قراءة الرصيد الحالي وتكلفة الوحدة لصنف أو متغير داخل مخزن محدد (مع توافق عكسي للمخزن الافتراضي)
 */
function resolveCurrentStockAndCost(state, warehouse, { inventoryItemId = null, variantId = null }) {
  const arc = assertExclusiveArcIds({ inventoryItemId, variantId });
  const bal = getWarehouseBalance(state, {
    warehouseId: warehouse.id,
    inventoryItemId: arc.inventoryItemId,
    variantId: arc.variantId,
  });

  if (bal) {
    return {
      qty: roundLYD(Number(bal.qty || 0), 4),
      avgUnitCostLYD: roundLYD(Number(bal.avgUnitCostLYD || 0), 4),
      fromWarehouseBalance: true,
    };
  }

  // توافق عكسي: إذا كان المخزن افتراضياً ولم تُنشأ صفوف warehouseStockBalances بعد
  if (warehouse.isDefault) {
    if (arc.inventoryItemId) {
      const item = (state.inventory || []).find((i) => i.id === arc.inventoryItemId);
      if (item) {
        return {
          qty: roundLYD(Number(item.qty || 0), 4),
          avgUnitCostLYD: roundLYD(Number(item.unitCost || 0), 4),
          fromWarehouseBalance: false,
        };
      }
    }
    if (arc.variantId) {
      const found = findProductVariant(state, arc.variantId);
      if (found) {
        return {
          qty: roundLYD(Number(found.variant.stock ?? found.variant.stock_qty ?? 0), 4),
          avgUnitCostLYD: roundLYD(Number(found.variant.cost ?? found.variant.cost_lyd ?? found.product.unitCost ?? 0), 4),
          fromWarehouseBalance: false,
        };
      }
    }
  }

  return { qty: 0, avgUnitCostLYD: 0, fromWarehouseBalance: false };
}

function getLastPurchaseUnitCost(state, { inventoryItemId = null, variantId = null }) {
  if (inventoryItemId) {
    const purchases = (state.purchases || []).filter((p) => p.inventoryItemId === inventoryItemId && Number(p.unitCost) > 0);
    if (purchases.length > 0) return roundLYD(Number(purchases[0].unitCost), 4);
    const item = (state.inventory || []).find((i) => i.id === inventoryItemId);
    if (item && Number(item.unitCost) > 0) return roundLYD(Number(item.unitCost), 4);
  }
  if (variantId) {
    const found = findProductVariant(state, variantId);
    if (found) {
      const c = Number(found.variant.cost ?? found.variant.cost_lyd ?? found.product.unitCost ?? 0);
      if (c > 0) return roundLYD(c, 4);
    }
  }
  return 0;
}

/**
 * فحص ما إذا كان المخزن أو الصنف/المتغير مجمّداً بسبب جلسة جرد نشطة بسياسة freeze_scope (DEC-05)
 */
export function isWarehouseFrozenByAudit(state, warehouseId, { inventoryItemId = null, variantId = null } = {}) {
  const sessions = (state?.stockAuditSessions || []).filter(
    (s) =>
      s.warehouseId === warehouseId &&
      s.movementPolicy === 'freeze_scope' &&
      (s.status === 'counting' || s.status === 'in_review')
  );
  if (sessions.length === 0) {
    return { frozen: false, sessionId: null, sessionNo: null, reason: null };
  }

  for (const session of sessions) {
    if (session.scopeType === 'full' || (!inventoryItemId && !variantId)) {
      return {
        frozen: true,
        sessionId: session.id,
        sessionNo: session.sessionNo,
        reason: `المخزن مجمّد حالياً ضمن جلسة الجرد ${session.sessionNo} (سياسة freeze_scope)`,
      };
    }
    const lines = getSessionLines(state, session.id);
    const matched = lines.some(
      (l) =>
        (inventoryItemId && l.inventoryItemId === inventoryItemId) ||
        (variantId && l.variantId === variantId)
    );
    if (matched) {
      return {
        frozen: true,
        sessionId: session.id,
        sessionNo: session.sessionNo,
        reason: `الصنف مجمّد حالياً ضمن جلسة الجرد ${session.sessionNo} (سياسة freeze_scope)`,
      };
    }
  }

  return { frozen: false, sessionId: null, sessionNo: null, reason: null };
}

export function assertNotFrozenByStockAudit(state, warehouseId, target = {}) {
  const res = isWarehouseFrozenByAudit(state, warehouseId, target);
  if (res.frozen) {
    throw createAuditError('WAREHOUSE_FROZEN_BY_AUDIT', res.reason, 409, {
      sessionId: res.sessionId,
      sessionNo: res.sessionNo,
    });
  }
  return true;
}

/**
 * 1) إنشاء مسودة جلسة جرد جديدة (draft)
 */
export function createAuditSession(state, {
  warehouseId = null,
  scopeType = 'full',
  categoryFilter = null,
  targetItemIds = [],
  targetVariantIds = [],
  blindCount = false,
  movementPolicy = null,
  note = '',
  actorUserId,
  projectId = null,
} = {}) {
  ensureAuditState(state);

  const actor = String(actorUserId || '').trim();
  if (!actor) {
    throw createAuditError('ACTOR_REQUIRED', 'معرّف المستخدم المنشئ مطلوب لإنشاء جلسة جرد', 400);
  }

  const targetWhId = warehouseId || (state.warehouses.find((w) => w.isDefault) || state.warehouses[0])?.id;
  const wh = getWarehouseOrThrow(state, targetWhId);

  if (!AUDIT_SCOPE_TYPES.includes(scopeType)) {
    throw createAuditError('INVALID_AUDIT_SCOPE', `نطاق الجرد غير صالح: ${scopeType}`, 400);
  }

  if (movementPolicy !== null && movementPolicy !== undefined && movementPolicy !== '') {
    if (!AUDIT_MOVEMENT_POLICIES.includes(movementPolicy)) {
      throw createAuditError('INVALID_MOVEMENT_POLICY', `سياسة الحركات أثناء الجرد غير صالحة: ${movementPolicy}`, 400);
    }
  }

  const now = new Date().toISOString();
  const session = {
    id: generateUUID(),
    projectId: projectId || state.projectId || null,
    warehouseId: wh.id,
    warehouseName: wh.name,
    sessionNo: generateSessionNo(state),
    scopeType,
    categoryFilter: categoryFilter ? String(categoryFilter).trim() : null,
    targetItemIds: Array.isArray(targetItemIds) ? [...new Set(targetItemIds.filter(Boolean))] : [],
    targetVariantIds: Array.isArray(targetVariantIds) ? [...new Set(targetVariantIds.filter(Boolean))] : [],
    blindCount: Boolean(blindCount),
    movementPolicy: movementPolicy ? String(movementPolicy) : null, // DEC-05: لا قيمة افتراضية صامتة
    status: 'draft',
    locked: false,
    financialPostingStatus: 'pending_valuation',
    snapshotStockRevision: null,
    reviewStockRevision: null,
    reviewVersion: 0,
    createdBy: actor,
    submittedBy: null,
    submittedAt: null,
    approvedBy: null,
    approvedAt: null,
    cancelledBy: null,
    cancelledAt: null,
    cancelReason: null,
    journalBatchId: null,
    totalLossLYD: 0,
    totalGainLYD: 0,
    note: String(note || '').trim().slice(0, 300),
    createdAt: now,
    updatedAt: now,
  };

  state.stockAuditSessions.unshift(session);
  return session;
}

/**
 * حارس تعديل البيانات الوصفية للجلسة (يفرض AUDIT_APPROVAL_MUST_USE_RPC و AUDIT_SESSION_KEYS_IMMUTABLE)
 */
export function updateAuditSessionMeta(state, sessionId, patch = {}) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);

  if (patch.status === 'approved') {
    throw createAuditError(
      'AUDIT_APPROVAL_MUST_USE_RPC',
      'لا يجوز تغيير حالة الجلسة إلى approved مباشرةً؛ يجب استخدام دالة الاعتماد الذرية',
      403
    );
  }

  if (session.locked || session.status === 'approved' || session.status === 'cancelled') {
    throw createAuditError('ERR_LOCKED_SESSION', 'جلسة الجرد مقفلة ولا يمكن تعديلها', 409);
  }

  if (session.status !== 'draft') {
    const immutableKeys = ['projectId', 'warehouseId', 'movementPolicy', 'scopeType'];
    for (const k of immutableKeys) {
      if (k in patch && patch[k] !== session[k]) {
        throw createAuditError(
          'AUDIT_SESSION_KEYS_IMMUTABLE',
          `لا يمكن تعديل المفتاح ${k} بعد بدء العدّ في جلسة الجرد`,
          409
        );
      }
    }
  } else {
    if ('movementPolicy' in patch && patch.movementPolicy !== null && patch.movementPolicy !== '') {
      if (!AUDIT_MOVEMENT_POLICIES.includes(patch.movementPolicy)) {
        throw createAuditError('INVALID_MOVEMENT_POLICY', `سياسة الحركات غير صالحة: ${patch.movementPolicy}`, 400);
      }
      session.movementPolicy = patch.movementPolicy;
    }
  }

  if ('note' in patch) session.note = String(patch.note || '').trim().slice(0, 300);
  if ('blindCount' in patch && session.status === 'draft') session.blindCount = Boolean(patch.blindCount);
  session.updatedAt = new Date().toISOString();
  return session;
}

/**
 * تجميع أصناف ومتغيرات النطاق المطلوب للجرد دون أي ازدواجية (DEC-09 + Exclusive-Arc)
 */
function collectScopedTargets(state, session, warehouse) {
  const targets = [];
  const seenInv = new Set();
  const seenVar = new Set();

  const matchesCategory = (cat) => {
    if (session.scopeType !== 'category' || !session.categoryFilter) return true;
    return String(cat || '').trim().toLowerCase() === String(session.categoryFilter).trim().toLowerCase();
  };

  const matchesSpotInv = (id) => session.scopeType !== 'spot' || session.targetItemIds.includes(id);
  const matchesSpotVar = (id) => session.scopeType !== 'spot' || session.targetVariantIds.includes(id);

  // 1) الأصناف المخزنية (inventory_items)
  for (const item of state.inventory || []) {
    if (!item || !item.id || seenInv.has(item.id)) continue;
    if (!matchesCategory(item.category)) continue;
    if (!matchesSpotInv(item.id)) continue;

    const stockInfo = resolveCurrentStockAndCost(state, warehouse, { inventoryItemId: item.id });
    // إذا كان المخزن غير افتراضي، شمل الصنف إذا كان لديه سجل في warehouseStockBalances أو تم اختياره في spot
    if (!warehouse.isDefault && !stockInfo.fromWarehouseBalance && session.scopeType !== 'spot') {
      continue;
    }
    seenInv.add(item.id);
    targets.push({
      inventoryItemId: item.id,
      variantId: null,
      itemName: item.name || item.id,
      sku: item.sku || item.code || '',
      barcode: item.barcode || item.sku || '',
      category: item.category || '',
      unit: item.unit || 'قطعة',
      systemQtySnapshot: stockInfo.qty,
      unitCostSnapshot: stockInfo.avgUnitCostLYD,
    });
  }

  // 2) متغيرات المنتجات (product_variants) — تشمل المعطّلة ذات الرصيد > 0 (DEC-09) بلا ازدواج مع الأب
  for (const prod of state.menuItems || []) {
    if (!prod || !Array.isArray(prod.variants) || prod.variants.length === 0) continue;
    for (const v of prod.variants) {
      if (!v || !v.id || seenVar.has(v.id)) continue;
      if (!matchesCategory(prod.category)) continue;
      if (!matchesSpotVar(v.id)) continue;

      const stockInfo = resolveCurrentStockAndCost(state, warehouse, { variantId: v.id });
      const isInactiveZero = v.isActive === false && stockInfo.qty <= 0;
      if (isInactiveZero && session.scopeType !== 'spot') continue;
      if (!warehouse.isDefault && !stockInfo.fromWarehouseBalance && session.scopeType !== 'spot') {
        continue;
      }

      seenVar.add(v.id);
      targets.push({
        inventoryItemId: null,
        variantId: v.id,
        itemName: `${prod.name} (${v.label || v.sku || v.id})`,
        sku: v.sku || '',
        barcode: v.barcode || v.sku || '',
        category: prod.category || '',
        unit: 'قطعة',
        systemQtySnapshot: stockInfo.qty,
        unitCostSnapshot: stockInfo.avgUnitCostLYD,
      });
    }
  }

  // 3) أي أرصدة موجودة مباشرة في warehouseStockBalances لهذا المخزن ولم ترد أعلاه
  for (const b of state.warehouseStockBalances || []) {
    if (b.warehouseId !== warehouse.id) continue;
    if (b.inventoryItemId && !b.variantId && !seenInv.has(b.inventoryItemId)) {
      if (!matchesSpotInv(b.inventoryItemId)) continue;
      seenInv.add(b.inventoryItemId);
      targets.push({
        inventoryItemId: b.inventoryItemId,
        variantId: null,
        itemName: b.itemName || b.inventoryItemId,
        sku: b.sku || '',
        barcode: b.barcode || '',
        category: b.category || '',
        unit: 'قطعة',
        systemQtySnapshot: roundLYD(Number(b.qty || 0), 4),
        unitCostSnapshot: roundLYD(Number(b.avgUnitCostLYD || 0), 4),
      });
    } else if (b.variantId && !b.inventoryItemId && !seenVar.has(b.variantId)) {
      if (!matchesSpotVar(b.variantId)) continue;
      seenVar.add(b.variantId);
      targets.push({
        inventoryItemId: null,
        variantId: b.variantId,
        itemName: b.itemName || b.variantId,
        sku: b.sku || '',
        barcode: b.barcode || '',
        category: b.category || '',
        unit: 'قطعة',
        systemQtySnapshot: roundLYD(Number(b.qty || 0), 4),
        unitCostSnapshot: roundLYD(Number(b.avgUnitCostLYD || 0), 4),
      });
    }
  }

  return targets;
}

/**
 * 2) التقاط اللقطة الأولية وبدء العدّ (draft -> counting) مع فرض DEC-05
 */
export function createAuditSnapshot(state, sessionId, { movementPolicy = null, actorUserId = null } = {}) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);

  if (session.locked || session.status === 'approved' || session.status === 'cancelled') {
    throw createAuditError('ERR_LOCKED_SESSION', 'جلسة الجرد مقفلة أو ملغاة ولا يمكن بدء العد فيها', 409);
  }
  if (session.status !== 'draft') {
    throw createAuditError('AUDIT_NOT_IN_DRAFT', 'لا يمكن التقاط اللقطة إلا لجلسة في حالة مسودة (draft)', 409);
  }

  const chosenPolicy = movementPolicy || session.movementPolicy;
  if (!chosenPolicy || !AUDIT_MOVEMENT_POLICIES.includes(chosenPolicy)) {
    throw createAuditError(
      'MOVEMENT_POLICY_REQUIRED',
      'يجب على المدير اختيار سياسة الحركات أثناء الجرد صراحةً (allow_with_delta أو freeze_scope) قبل بدء العدّ (DEC-05)',
      400
    );
  }

  const activeConflict = state.stockAuditSessions.find(
    (s) =>
      s.id !== session.id &&
      s.warehouseId === session.warehouseId &&
      (s.status === 'counting' || s.status === 'in_review')
  );
  if (activeConflict) {
    throw createAuditError(
      'ACTIVE_AUDIT_SESSION_EXISTS',
      `توجد جلسة جرد نشطة بالفعل (${activeConflict.sessionNo}) على هذا المخزن`,
      409
    );
  }

  const wh = getWarehouseOrThrow(state, session.warehouseId);
  const targets = collectScopedTargets(state, session, wh);

  const now = new Date().toISOString();
  const createdLines = targets.map((t) => {
    const arc = assertExclusiveArcIds({
      inventoryItemId: t.inventoryItemId,
      variantId: t.variantId,
    });
    return {
      id: generateUUID(),
      projectId: session.projectId,
      sessionId: session.id,
      warehouseId: wh.id,
      inventoryItemId: arc.inventoryItemId,
      variantId: arc.variantId,
      itemName: t.itemName,
      sku: t.sku,
      barcode: t.barcode,
      category: t.category,
      unit: t.unit,
      systemQtySnapshot: t.systemQtySnapshot,
      deltaSinceSnapshot: 0,
      countedQty: null,
      varianceQty: null,
      unitCostSnapshot: t.unitCostSnapshot,
      needsRecount: false,
      recountReason: null,
      scanCount: 0,
      countedBy: null,
      countedAt: null,
      note: '',
      createdAt: now,
      updatedAt: now,
    };
  });

  // إزالة أي أسطر قديمة لنفس الجلسة (احتياطياً) ثم إدراج الأسطر الجديدة
  state.stockAuditLines = state.stockAuditLines.filter((l) => l.sessionId !== session.id);
  state.stockAuditLines.push(...createdLines);

  session.movementPolicy = chosenPolicy;
  session.snapshotStockRevision = Number(wh.stockRevision || 1);
  session.reviewStockRevision = null;
  session.status = 'counting';
  if (actorUserId) session.startedBy = String(actorUserId).trim();
  session.startedAt = now;
  session.updatedAt = now;

  return {
    session,
    lines: createdLines,
    snapshotStockRevision: session.snapshotStockRevision,
  };
}

export const startAuditCounting = createAuditSnapshot;

/**
 * 3) تسجيل كمية العد الفعلي لسطر (يدوي أو عبر باركود مكرر بوضع increment)
 */
export function recordCountLine(state, sessionId, {
  lineId = null,
  inventoryItemId = null,
  variantId = null,
  barcode = null,
  sku = null,
  countedQty,
  mode = 'set', // 'set' | 'increment'
  note = '',
  actorUserId,
} = {}) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);

  if (session.locked || session.status === 'approved' || session.status === 'cancelled') {
    throw createAuditError('ERR_LOCKED_SESSION', 'لا يمكن تسجيل عدّ على جلسة جرد مقفلة أو ملغاة', 409);
  }
  if (session.status !== 'counting' && session.status !== 'in_review') {
    throw createAuditError('AUDIT_NOT_IN_COUNTING', 'يجب بدء جلسة الجرد قبل تسجيل الكميات المعدودة', 409);
  }

  const actor = String(actorUserId || '').trim();
  if (!actor) {
    throw createAuditError('ACTOR_REQUIRED', 'معرّف المستخدم القائم بالعدّ مطلوب', 400);
  }

  const qtyNum = Number(countedQty);
  if (!Number.isFinite(qtyNum) || qtyNum < 0) {
    throw createAuditError('ERR_NEGATIVE_COUNT', 'الكمية المعدودة يجب أن تكون رقماً غير سالب', 422);
  }

  const lines = getSessionLines(state, session.id);
  let line = null;
  if (lineId) {
    line = lines.find((l) => l.id === lineId);
  } else if (inventoryItemId) {
    line = lines.find((l) => l.inventoryItemId === inventoryItemId);
  } else if (variantId) {
    line = lines.find((l) => l.variantId === variantId);
  } else if (barcode || sku) {
    const needle = String(barcode || sku).trim().toLowerCase();
    line = lines.find(
      (l) =>
        (l.barcode && String(l.barcode).trim().toLowerCase() === needle) ||
        (l.sku && String(l.sku).trim().toLowerCase() === needle)
    );
  }

  if (!line) {
    throw createAuditError('AUDIT_LINE_NOT_FOUND', 'سطر الجرد المطلوب غير موجود ضمن هذه الجلسة', 404);
  }

  // أثناء المراجعة (in_review) يُسمح فقط بإعادة عدّ الأسطر الموسومة بـ needsRecount
  if (session.status === 'in_review' && !line.needsRecount) {
    throw createAuditError(
      'AUDIT_IN_REVIEW_RECOUNT_ONLY',
      'الجلسة في مرحلة المراجعة؛ يمكن تعديل الأسطر المطلوب إعادة عدّها فقط',
      409
    );
  }

  let nextCounted;
  if (mode === 'increment') {
    const prev = line.countedQty === null || line.countedQty === undefined ? 0 : Number(line.countedQty);
    nextCounted = roundLYD(prev + qtyNum, 4);
    line.scanCount = (Number(line.scanCount) || 0) + 1;
  } else {
    nextCounted = roundLYD(qtyNum, 4);
    line.scanCount = Math.max(1, (Number(line.scanCount) || 0) + 1);
  }

  const effectiveSystemQty = roundLYD(
    Number(line.systemQtySnapshot || 0) + Number(line.deltaSinceSnapshot || 0),
    4
  );

  line.countedQty = nextCounted;
  line.varianceQty = roundLYD(nextCounted - effectiveSystemQty, 4);
  line.needsRecount = false;
  line.recountReason = null;
  line.countedBy = actor;
  line.countedAt = new Date().toISOString();
  if (note) line.note = String(note).trim().slice(0, 200);
  line.updatedAt = line.countedAt;
  session.updatedAt = line.countedAt;

  return line;
}

export const recordAuditCount = recordCountLine;

/**
 * وسم سطر لإعادة العدّ (recount_required / needs_recount)
 */
export function flagLineForRecount(state, sessionId, lineId, { reason = '', actorUserId = null } = {}) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);

  if (session.locked || session.status === 'approved' || session.status === 'cancelled') {
    throw createAuditError('ERR_LOCKED_SESSION', 'لا يمكن طلب إعادة العدّ على جلسة مقفلة أو ملغاة', 409);
  }
  if (session.status !== 'counting' && session.status !== 'in_review') {
    throw createAuditError('AUDIT_NOT_ACTIVE', 'الجلسة ليست نشطة حالياً', 409);
  }

  const line = getSessionLines(state, session.id).find((l) => l.id === lineId);
  if (!line) {
    throw createAuditError('AUDIT_LINE_NOT_FOUND', 'سطر الجرد غير موجود', 404);
  }

  line.needsRecount = true;
  line.recountReason = String(reason || 'مطلوب إعادة عدّ للتحقق').trim().slice(0, 200);
  line.recountRequestedBy = actorUserId ? String(actorUserId).trim() : null;
  line.updatedAt = new Date().toISOString();
  session.updatedAt = line.updatedAt;
  return line;
}

/**
 * 4) مطابقة الفروقات الطارئة منذ اللقطة (delta_since_snapshot) وتحديث reviewStockRevision
 */
export function reconcileDeltasSinceSnapshot(state, sessionId, { actorUserId = null } = {}) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);

  if (session.locked || session.status === 'approved' || session.status === 'cancelled') {
    throw createAuditError('ERR_LOCKED_SESSION', 'لا يمكن تحديث اللقطة لجلسة مقفلة أو ملغاة', 409);
  }
  if (session.status !== 'counting' && session.status !== 'in_review') {
    throw createAuditError('AUDIT_NOT_ACTIVE', 'الجلسة لم تبدأ بعد', 409);
  }

  const wh = getWarehouseOrThrow(state, session.warehouseId);
  const lines = getSessionLines(state, session.id);
  let totalDeltaCount = 0;

  for (const line of lines) {
    if (session.movementPolicy === 'freeze_scope') {
      line.deltaSinceSnapshot = 0;
    } else {
      const current = resolveCurrentStockAndCost(state, wh, {
        inventoryItemId: line.inventoryItemId,
        variantId: line.variantId,
      });
      const delta = roundLYD(current.qty - Number(line.systemQtySnapshot || 0), 4);
      line.deltaSinceSnapshot = delta;
      if (delta !== 0) totalDeltaCount += 1;
      if (current.avgUnitCostLYD > 0) {
        line.unitCostSnapshot = current.avgUnitCostLYD;
      }
    }

    if (line.countedQty !== null && line.countedQty !== undefined) {
      const effectiveSystemQty = roundLYD(
        Number(line.systemQtySnapshot || 0) + Number(line.deltaSinceSnapshot || 0),
        4
      );
      line.varianceQty = roundLYD(Number(line.countedQty) - effectiveSystemQty, 4);
    }
    line.updatedAt = new Date().toISOString();
  }

  session.reviewStockRevision = Number(wh.stockRevision || 1);
  if (session.status === 'in_review') {
    session.reviewVersion = (Number(session.reviewVersion) || 0) + 1;
  }
  if (actorUserId) session.lastRefreshedBy = String(actorUserId).trim();
  session.updatedAt = new Date().toISOString();

  return {
    sessionId: session.id,
    lines,
    totalDeltaCount,
    reviewStockRevision: session.reviewStockRevision,
    reviewVersion: session.reviewVersion,
  };
}

/**
 * 5) إعداد ملخص المراجعة والتقييم (WAC + DEC-04 البديل أ) دون تعديل الأرصدة
 */
export function prepareReviewSummary(state, sessionId) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);
  const wh = getWarehouseOrThrow(state, session.warehouseId);
  const rawLines = getSessionLines(state, session.id);

  let uncountedCount = 0;
  let recountCount = 0;
  let adjustedLinesCount = 0;
  let totalLossMilliemes = 0;
  let totalGainMilliemes = 0;

  const lines = rawLines.map((line) => {
    const isUncounted = line.countedQty === null || line.countedQty === undefined;
    if (isUncounted) uncountedCount += 1;
    if (line.needsRecount) recountCount += 1;

    const effectiveSystemQty = roundLYD(
      Number(line.systemQtySnapshot || 0) + Number(line.deltaSinceSnapshot || 0),
      4
    );
    const physicalVariance = isUncounted ? null : roundLYD(Number(line.countedQty) - effectiveSystemQty, 4);

    let referenceUnitCostLYD = roundLYD(Number(line.unitCostSnapshot || 0), 4);
    let varianceValueLYD = 0;

    if (physicalVariance !== null && physicalVariance !== 0) {
      adjustedLinesCount += 1;
      if (physicalVariance > 0) {
        const lastPurchase = getLastPurchaseUnitCost(state, {
          inventoryItemId: line.inventoryItemId,
          variantId: line.variantId,
        });
        const resolved = resolveAuditSurplusUnitCostLYD({
          currentAvgCostLYD: referenceUnitCostLYD,
          lastPurchaseCostLYD: lastPurchase,
        });
        referenceUnitCostLYD = resolved.unitCostLYD;
        varianceValueLYD = roundLYD(physicalVariance * referenceUnitCostLYD, 3);
        totalGainMilliemes += toMilliemes(varianceValueLYD);
      } else {
        varianceValueLYD = roundLYD(Math.abs(physicalVariance) * referenceUnitCostLYD, 3);
        totalLossMilliemes += toMilliemes(varianceValueLYD);
      }
    }

    return {
      ...line,
      effectiveSystemQty,
      physicalVariance,
      referenceUnitCostLYD,
      varianceValueLYD,
      recountRequired: Boolean(line.needsRecount),
    };
  });

  const currentWarehouseStockRevision = Number(wh.stockRevision || 1);
  const isStale =
    session.status === 'in_review' &&
    session.reviewStockRevision !== null &&
    Number(session.reviewStockRevision) !== currentWarehouseStockRevision;

  const totalLossLYD = fromMilliemes(totalLossMilliemes);
  const totalGainLYD = fromMilliemes(totalGainMilliemes);

  return {
    sessionId: session.id,
    sessionNo: session.sessionNo,
    status: session.status,
    movementPolicy: session.movementPolicy,
    blindCount: session.blindCount,
    lines,
    uncountedCount,
    recountCount,
    adjustedLinesCount,
    totalLossLYD,
    totalGainLYD,
    netVarianceLYD: fromMilliemes(totalGainMilliemes - totalLossMilliemes),
    snapshotStockRevision: session.snapshotStockRevision,
    reviewStockRevision: session.reviewStockRevision,
    currentWarehouseStockRevision,
    reviewVersion: session.reviewVersion,
    isStale,
  };
}

/**
 * عرض جلسة الجرد مع إخفاء الكميات الدفترية أثناء العد الأعمى (blindCount)
 */
export function getAuditSessionView(state, sessionId, { canViewSystemQty = false } = {}) {
  const summary = prepareReviewSummary(state, sessionId);
  const hideSystem = Boolean(summary.blindCount && summary.status === 'counting' && !canViewSystemQty);
  if (!hideSystem) return summary;

  return {
    ...summary,
    totalLossLYD: null,
    totalGainLYD: null,
    netVarianceLYD: null,
    lines: summary.lines.map((l) => ({
      ...l,
      systemQtySnapshot: null,
      deltaSinceSnapshot: null,
      effectiveSystemQty: null,
      varianceQty: null,
      physicalVariance: null,
      varianceValueLYD: null,
    })),
  };
}

/**
 * 6) إرسال جلسة الجرد للمراجعة (counting -> in_review)
 */
export function finalizeAuditReview(state, sessionId, { actorUserId } = {}) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);

  if (session.locked || session.status === 'approved' || session.status === 'cancelled') {
    throw createAuditError('ERR_LOCKED_SESSION', 'جلسة الجرد مقفلة أو ملغاة', 409);
  }
  if (session.status !== 'counting') {
    throw createAuditError('AUDIT_NOT_IN_COUNTING', 'يجب أن تكون الجلسة في حالة counting قبل الإرسال للمراجعة', 409);
  }

  const actor = String(actorUserId || '').trim();
  if (!actor) {
    throw createAuditError('ACTOR_REQUIRED', 'معرّف المستخدم المرسل للمراجعة مطلوب', 400);
  }

  const lines = getSessionLines(state, session.id);
  const uncounted = lines.filter((l) => l.countedQty === null || l.countedQty === undefined);
  if (uncounted.length > 0) {
    throw createAuditError(
      'AUDIT_INCOMPLETE_UNCOUNTED_LINES',
      `يوجد ${uncounted.length} سطر غير معدود؛ لا يمكن إرسال الجلسة للمراجعة قبل إكمال العدّ`,
      422,
      { uncountedCount: uncounted.length }
    );
  }

  const pendingRecount = lines.filter((l) => l.needsRecount);
  if (pendingRecount.length > 0) {
    throw createAuditError(
      'AUDIT_PENDING_RECOUNT',
      `يوجد ${pendingRecount.length} سطر بانتظار إعادة العدّ`,
      409,
      { recountCount: pendingRecount.length }
    );
  }

  reconcileDeltasSinceSnapshot(state, session.id, { actorUserId: actor });

  session.status = 'in_review';
  session.reviewVersion = (Number(session.reviewVersion) || 0) + 1;
  session.submittedBy = actor;
  session.submittedAt = new Date().toISOString();
  session.updatedAt = session.submittedAt;

  return prepareReviewSummary(state, session.id);
}

/**
 * 7) المرحلة 1 من الاعتماد: اعتماد فروقات الكميات ذرياً فقط (بلا قيد مالي — journalBatchId: null)
 */
export function approveAuditQuantities(state, sessionId, {
  expectedReviewVersion,
  approverUserId,
  approverPermissions = null,
  approverRole = null,
} = {}) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);

  // 1) فحص صلاحية audit.approve (أو حظر admin دون صلاحية صريحة)
  if (Array.isArray(approverPermissions)) {
    if (!approverPermissions.includes('audit.approve')) {
      throw createAuditError('FORBIDDEN_AUDIT_APPROVE', 'تفتقر إلى صلاحية اعتماد الجرد (audit.approve)', 403);
    }
  } else if (approverRole && String(approverRole).toLowerCase() === 'admin') {
    throw createAuditError('FORBIDDEN_AUDIT_APPROVE', 'دور admin لا يملك صلاحية اعتماد الجرد (audit.approve)', 403);
  }

  // 2) فحص القفل وحالة الجلسة
  if (session.locked || session.status === 'approved') {
    throw createAuditError('ERR_LOCKED_SESSION', 'تم اعتماد وإقفال جلسة الجرد مسبقاً ولا يمكن اعتمادها مرتين', 409);
  }
  if (session.status !== 'in_review') {
    throw createAuditError('AUDIT_NOT_IN_REVIEW', 'يجب أن تكون الجلسة في حالة in_review قبل الاعتماد', 409);
  }

  // 3) فحص Maker-Checker الصارم (المعتمد != المنشئ != المرسل != أي قائم بالعدّ)
  const approver = String(approverUserId || '').trim();
  const lines = getSessionLines(state, session.id);
  const involvedActors = new Set(
    [session.createdBy, session.submittedBy, ...lines.map((l) => l.countedBy)].filter(Boolean).map((x) => String(x).trim())
  );
  if (!approver || involvedActors.has(approver)) {
    throw createAuditError(
      'MAKER_CHECKER_VIOLATION',
      'لا يمكن لنفس المستخدم الذي أنشأ الجلسة أو قام بالعدّ أو الإرسال للمراجعة أن يعتمدها (Maker-Checker)',
      403
    );
  }

  // 4) فحص اكتمال العدّ وإعادة العدّ
  const uncounted = lines.filter((l) => l.countedQty === null || l.countedQty === undefined);
  if (uncounted.length > 0) {
    throw createAuditError('AUDIT_INCOMPLETE_UNCOUNTED_LINES', 'لا يمكن اعتماد جلسة تحتوي على أسطر غير معدودة', 422);
  }
  const pendingRecount = lines.filter((l) => l.needsRecount);
  if (pendingRecount.length > 0) {
    throw createAuditError('AUDIT_PENDING_RECOUNT', 'لا يمكن اعتماد جلسة تحتوي على أسطر بانتظار إعادة العدّ', 409);
  }

  // 5) فحص التزامن المتفائل (stock_revision + expectedReviewVersion -> 409 STALE_AUDIT_SNAPSHOT)
  const wh = getWarehouseOrThrow(state, session.warehouseId);
  const currentRev = Number(wh.stockRevision || 1);
  if (
    session.reviewStockRevision === null ||
    currentRev !== Number(session.reviewStockRevision) ||
    Number(expectedReviewVersion) !== Number(session.reviewVersion)
  ) {
    throw createAuditError(
      'STALE_AUDIT_SNAPSHOT',
      'تغيّرت أرصدة المخزن بعد إعداد المراجعة؛ يجب تحديث لقطة المراجعة قبل الاعتماد',
      409,
      {
        aliasCode: 'ERR_STALE_SNAPSHOT',
        reviewStockRevision: session.reviewStockRevision,
        currentStockRevision: currentRev,
        expectedReviewVersion,
        actualReviewVersion: session.reviewVersion,
      }
    );
  }

  // 6) فحص مسبق للرصيد السالب (الكل أو لا شيء — ذرية تامة)
  const summary = prepareReviewSummary(state, session.id);
  const adjustmentsToApply = [];
  for (const sLine of summary.lines) {
    const diff = Number(sLine.physicalVariance || 0);
    if (diff === 0) continue;

    const current = resolveCurrentStockAndCost(state, wh, {
      inventoryItemId: sLine.inventoryItemId,
      variantId: sLine.variantId,
    });
    const nextQty = roundLYD(current.qty + diff, 4);
    if (nextQty < 0) {
      throw createAuditError(
        'NEGATIVE_STOCK_ON_AUDIT',
        `تسوية السطر "${sLine.itemName}" تؤدي إلى رصيد سالب (${nextQty})`,
        422,
        { lineId: sLine.id, nextQty }
      );
    }

    adjustmentsToApply.push({
      line: lines.find((l) => l.id === sLine.id),
      sLine,
      diff,
      current,
      unitCostLYD: sLine.referenceUnitCostLYD,
      idempotencyKey: `audit_adj:${session.id}:${sLine.id}`,
    });
  }

  // 7) تطبيق التسويات المخزنية (مع منع التكرار عبر idempotencyKey)
  let adjustedLines = 0;
  for (const adj of adjustmentsToApply) {
    // التأكد من وجود سجل مبدئي في warehouseStockBalances إذا كان الرصيد من التوافق العكسي
    if (!adj.current.fromWarehouseBalance && adj.current.qty > 0) {
      const existingBal = getWarehouseBalance(state, {
        warehouseId: wh.id,
        inventoryItemId: adj.line.inventoryItemId,
        variantId: adj.line.variantId,
      });
      if (!existingBal) {
        state.warehouseStockBalances.push({
          id: generateUUID(),
          warehouseId: wh.id,
          inventoryItemId: adj.line.inventoryItemId,
          variantId: adj.line.variantId,
          qty: adj.current.qty,
          avgUnitCostLYD: adj.current.avgUnitCostLYD,
          totalCostLYD: roundLYD(adj.current.qty * adj.current.avgUnitCostLYD, 3),
          updatedAt: new Date().toISOString(),
        });
      }
    }

    // تحديث warehouseStockBalances وزيادة stockRevision
    applyWarehouseStockDelta(state, {
      warehouseId: wh.id,
      inventoryItemId: adj.line.inventoryItemId,
      variantId: adj.line.variantId,
      qtyDelta: adj.diff,
      unitCostLYD: adj.unitCostLYD,
    });

    // مزامنة سجل الحركات والرصيد الكلي للصنف أو المتغير (Exclusive-Arc بلا ازدواج)
    if (adj.line.inventoryItemId && !adj.line.variantId) {
      const alreadyApplied = state.inventoryMovements.some((m) => m.idempotencyKey === adj.idempotencyKey);
      if (!alreadyApplied) {
        const itemExists = state.inventory.some((i) => i.id === adj.line.inventoryItemId);
        if (itemExists) {
          recordStockMovement(state, {
            inventoryItemId: adj.line.inventoryItemId,
            type: 'adjustment',
            qtyDelta: adj.diff,
            unitCost: adj.unitCostLYD,
            referenceType: 'audit',
            referenceId: session.id,
            idempotencyKey: adj.idempotencyKey,
            note: `تسوية جرد مخزني ${session.sessionNo} (الفرق: ${adj.diff > 0 ? '+' : ''}${adj.diff})`,
          });
        }
      }
    } else if (adj.line.variantId && !adj.line.inventoryItemId) {
      const alreadyApplied = state.variantMovements.some((m) => m.idempotencyKey === adj.idempotencyKey);
      if (!alreadyApplied) {
        const found = findProductVariant(state, adj.line.variantId);
        if (found) {
          recordVariantStockMovement(state, {
            productId: found.product.id,
            variantId: found.variant.id,
            type: 'adjustment',
            qtyDelta: adj.diff,
            unitCost: adj.unitCostLYD,
            referenceType: 'audit',
            referenceId: session.id,
            idempotencyKey: adj.idempotencyKey,
            note: `تسوية جرد متغير ${session.sessionNo} (الفرق: ${adj.diff > 0 ? '+' : ''}${adj.diff})`,
          });
        }
      }
    }

    adj.line.varianceQty = adj.diff;
    adj.line.unitCostSnapshot = adj.unitCostLYD;
    adj.line.updatedAt = new Date().toISOString();
    adjustedLines += 1;
  }

  const now = new Date().toISOString();
  session.status = 'approved';
  session.locked = true;
  session.approvedBy = approver;
  session.approvedAt = now;
  session.journalBatchId = null;
  session.financialPostingStatus = adjustedLines > 0 ? 'pending_valuation' : 'not_applicable';
  session.updatedAt = now;

  return {
    ok: true,
    sessionId: session.id,
    adjustedLines,
    journalBatchId: null,
    financialPostingStatus: session.financialPostingStatus,
  };
}

/**
 * 8) المرحلة 2: تقييم فروقات الجرد وترحيل القيد المزدوج المتوازن (1200 مقابل 4210 / 5120)
 */
export function postAuditFinancialValuation(state, sessionId, { actorUserId = null, entryDate = todayISO() } = {}) {
  ensureAuditState(state);
  seedDefaultChartOfAccounts(state);
  const session = getSessionOrThrow(state, sessionId);

  if (session.status !== 'approved') {
    throw createAuditError('AUDIT_NOT_APPROVED', 'لا يمكن الترحيل المالي لجلسة جرد قبل اعتماد الكميات', 409);
  }

  if (session.financialPostingStatus === 'posted' && session.journalBatchId) {
    return {
      ok: true,
      posted: false,
      alreadyPosted: true,
      sessionId: session.id,
      journalBatchId: session.journalBatchId,
      totalGainLYD: session.totalGainLYD,
      totalLossLYD: session.totalLossLYD,
    };
  }

  const summary = prepareReviewSummary(state, session.id);
  const totalGainLYD = summary.totalGainLYD;
  const totalLossLYD = summary.totalLossLYD;

  if (totalGainLYD === 0 && totalLossLYD === 0) {
    session.financialPostingStatus = 'not_applicable';
    session.totalGainLYD = 0;
    session.totalLossLYD = 0;
    session.updatedAt = new Date().toISOString();
    return {
      ok: true,
      posted: false,
      sessionId: session.id,
      journalBatchId: null,
      totalGainLYD: 0,
      totalLossLYD: 0,
    };
  }

  const invAssetCode = resolveAccountForOperation(state, 'inventory_asset', '1200');
  const overageCode = resolveAccountForOperation(state, 'inventory_overage', '4210');
  const shrinkageCode = resolveAccountForOperation(state, 'inventory_shrinkage', '5120');

  const journalLines = [];
  if (totalGainLYD > 0) {
    journalLines.push({
      accountCode: invAssetCode,
      debitLYD: totalGainLYD,
      creditLYD: 0,
      title: `فائض جرد مخزني — ${session.sessionNo}`,
      entryType: 'stock_audit',
      category: 'جرد مخزني',
    });
    journalLines.push({
      accountCode: overageCode,
      debitLYD: 0,
      creditLYD: totalGainLYD,
      title: `إيراد فائض الجرد المخزني — ${session.sessionNo}`,
      entryType: 'stock_audit',
      category: 'جرد مخزني',
    });
  }
  if (totalLossLYD > 0) {
    journalLines.push({
      accountCode: shrinkageCode,
      debitLYD: totalLossLYD,
      creditLYD: 0,
      title: `مصروف عجز وتلف الجرد — ${session.sessionNo}`,
      entryType: 'stock_audit',
      category: 'جرد مخزني',
    });
    journalLines.push({
      accountCode: invAssetCode,
      debitLYD: 0,
      creditLYD: totalLossLYD,
      title: `تخفيض أصل المخزون بعجز الجرد — ${session.sessionNo}`,
      entryType: 'stock_audit',
      category: 'جرد مخزني',
    });
  }

  const posted = postBalancedJournalBatch(state, {
    entryDate,
    sourceType: 'stock_audit',
    sourceId: session.id,
    description: `ترحيل فروقات الجرد المخزني للجلسة ${session.sessionNo}`,
    lines: journalLines,
    idempotencyKey: `audit_val:${session.id}`,
    createdBy: actorUserId || session.approvedBy || null,
  });

  session.journalBatchId = posted.batch.id;
  session.financialPostingStatus = 'posted';
  session.totalGainLYD = totalGainLYD;
  session.totalLossLYD = totalLossLYD;
  session.updatedAt = new Date().toISOString();

  return {
    ok: true,
    posted: true,
    sessionId: session.id,
    journalBatchId: posted.batch.id,
    totalGainLYD,
    totalLossLYD,
    batch: posted.batch,
  };
}

/**
 * منسّق الاعتماد الكامل (المرحلة 1 كميات + المرحلة 2 ترحيل مالي اختياري حسب quantitiesOnly)
 */
export function approveAuditSession(state, sessionId, options = {}) {
  const qtyRes = approveAuditQuantities(state, sessionId, options);
  if (options.quantitiesOnly) {
    return qtyRes;
  }
  const finRes = postAuditFinancialValuation(state, sessionId, {
    actorUserId: options.approverUserId,
    entryDate: options.entryDate || todayISO(),
  });
  return {
    ...qtyRes,
    journalBatchId: finRes.journalBatchId,
    financialPostingStatus: getSessionOrThrow(state, sessionId).financialPostingStatus,
    totalGainLYD: finRes.totalGainLYD,
    totalLossLYD: finRes.totalLossLYD,
    batch: finRes.batch || null,
  };
}

/**
 * 9) الإلغاء الآمن قبل الاعتماد (draft / counting / in_review -> cancelled) بلا أثر مخزني أو مالي
 */
export function cancelAuditSession(state, sessionId, { reason = '', actorUserId = null } = {}) {
  ensureAuditState(state);
  const session = getSessionOrThrow(state, sessionId);

  if (session.locked || session.status === 'approved') {
    throw createAuditError('ERR_LOCKED_SESSION', 'لا يمكن إلغاء جلسة جرد معتمدة ومقفلة', 409);
  }
  if (session.status === 'cancelled') {
    return session;
  }

  const now = new Date().toISOString();
  session.status = 'cancelled';
  session.locked = true;
  session.financialPostingStatus = 'not_applicable';
  session.cancelledBy = actorUserId ? String(actorUserId).trim() : null;
  session.cancelledAt = now;
  session.cancelReason = String(reason || '').trim().slice(0, 200);
  session.updatedAt = now;
  return session;
}
