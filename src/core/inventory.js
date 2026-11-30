/**
 * محرك المخزون والمشتريات ووصفات الإنتاج (BOM / Recipes)
 * يربط: المنتجات ← مكونات المنتجات ← المخزون ← الطلبات ← التكلفة (COGS)
 * يمنع تماماً الخصم العشوائي لجميع المواد، ويطبق Idempotency لمنع تكرار الخصم أو الاسترجاع.
 */

import { roundLYD, addLYD, subLYD, mulLYD, divLYD, sumLYD, clampNonNegative, generateId, generateUUID, sanitizeImageUrl, todayISO, daysBetweenISO } from './money.js';
import { analyzeSuppliersAndPriceTrends } from './procurement.js';

export const UNIT_CONVERSIONS = {
  'كجم->جم': 1000,
  'جم->كجم': 0.001,
  'لتر->مل': 1000,
  'مل->لتر': 0.001,
  'دزينة->قطعة': 12,
  'قطعة->دزينة': 1 / 12,
  'متر->سم': 100,
  'سم->متر': 0.01,
  'متر->ملم': 1000,
  'ملم->متر': 0.001,
};

export function convertUnitQty(qty, fromUnit, toUnit) {
  const q = Number(qty) || 0;
  if (!fromUnit || !toUnit || fromUnit === toUnit) return roundLYD(q, 4);
  const key = `${fromUnit}->${toUnit}`;
  const factor = UNIT_CONVERSIONS[key];
  if (!factor) return roundLYD(q, 4);
  return roundLYD(q * factor, 4);
}

/**
 * حساب تكلفة المنتج الدقيقة من وصفة المكونات + التغليف + الهدر + شغل اليد + المصاريف التشغيلية للدفعة
 * بدقة 3 خانات عشرية للدينار الليبي (بدون تقريب قسري يخفي الكسور)
 */
export function calculateProductPricing({
  yieldQty = 1,
  ingredients = [],
  recipe = [],
  inventory = [],
  packUnit = 0,
  wastePct = 0,
  hours = 0,
  hourlyRate = 0,
  batchOverhead = 0,
  fixedMonthly = 0,
  targetMarginPct = 35,
  roundToQuarter = false,
}) {
  const yq = Math.max(1, Number(yieldQty) || 1);
  const waste = Math.max(0, Math.min(50, Number(wastePct) || 0));
  const margin = Math.max(5, Math.min(85, Number(targetMarginPct) || 35));

  // تكلفة المواد من وصفة المخزون إن وُجدت، أو من قائمة المكوّنات المباشرة
  let rawBatch = 0;
  if (Array.isArray(recipe) && recipe.length > 0 && Array.isArray(inventory) && inventory.length > 0) {
    const recipeUnitRaw = sumLYD(
      recipe.map((r) => {
        const item = inventory.find((i) => i.id === r.inventoryItemId);
        if (!item) return 0;
        const qtyInStockUnit = convertUnitQty(r.qtyPerUnit, r.unit || item.unit, item.unit);
        return mulLYD(item.unitCost, qtyInStockUnit);
      })
    );
    rawBatch = mulLYD(recipeUnitRaw, yq);
  } else {
    rawBatch = sumLYD(
      (ingredients || []).map((ing) => {
        const packPrice = clampNonNegative(ing.packPrice);
        const packQty = Math.max(0.0001, Number(ing.packQty) || 1);
        const usedQty = clampNonNegative(ing.usedQty);
        return roundLYD((packPrice / packQty) * usedQty, 3);
      })
    );
  }

  const rawWithWaste = roundLYD(rawBatch * (1 + waste / 100), 3);
  const laborBatch = mulLYD(clampNonNegative(hourlyRate), clampNonNegative(hours));
  const packBatch = mulLYD(clampNonNegative(packUnit), yq);
  const overBatch = clampNonNegative(batchOverhead);

  const batchTotalCost = sumLYD([rawWithWaste, laborBatch, packBatch, overBatch]);
  const unitCost = divLYD(batchTotalCost, yq);
  const rawSellPrice = divLYD(unitCost, Math.max(0.1, 1 - margin / 100));

  // دعم الكسور العشرية الدقيقة (أو تقريب اختياري لأقرب ربع دينار 0.25 د.ل عند رغبة المستخدم)
  const sellPrice = roundToQuarter ? roundLYD(Math.ceil(rawSellPrice * 4) / 4, 2) : roundLYD(rawSellPrice, 2);
  const unitProfit = roundLYD(Math.max(0, sellPrice - unitCost), 3);
  const realMarginPct = sellPrice > 0 ? roundLYD((unitProfit / sellPrice) * 100, 2) : 0;
  const breakEvenUnits = unitProfit > 0 ? Math.ceil(clampNonNegative(fixedMonthly) / unitProfit) : 0;

  return {
    rawBatchCost: rawBatch,
    rawWithWasteCost: rawWithWaste,
    laborBatchCost: laborBatch,
    packBatchCost: packBatch,
    batchTotalCost,
    unitCost,
    sellPrice,
    unitProfit,
    realMarginPct,
    tenUnitsProfit: mulLYD(unitProfit, 10),
    breakEvenUnits,
  };
}

/**
 * إنشاء / تعديل / حذف منتج مع وصفة المكونات (BOM)
 */
export function upsertProduct(state, payload) {
  const name = String(payload.name || '').trim();
  const price = roundLYD(payload.price, 3);
  if (!name) throw new Error('اسم المنتج مطلوب');
  if (price < 0) throw new Error('سعر المنتج لا يمكن أن يكون سالباً');

  const recipe = Array.isArray(payload.recipe)
    ? payload.recipe
        .filter((r) => r.inventoryItemId && Number(r.qtyPerUnit) > 0)
        .map((r) => ({
          inventoryItemId: r.inventoryItemId,
          qtyPerUnit: roundLYD(r.qtyPerUnit, 4),
          unit: r.unit || '',
        }))
    : [];

  // حساب تكلفة الوحدة تلقائياً من الوصفة إذا لم تُمرر تكلفة أعلى شاملة شغل اليد
  const recipeCost = computeRecipeUnitCost(state.inventory || [], recipe);
  const unitCost = payload.unitCost != null && Number(payload.unitCost) > 0
    ? roundLYD(payload.unitCost, 3)
    : recipeCost;

  const existingIdx = payload.id ? (state.menuItems || []).findIndex((p) => p.id === payload.id) : -1;
  if (payload.id && existingIdx === -1) throw new Error('المنتج غير موجود');
  const existingProd = existingIdx >= 0 ? state.menuItems[existingIdx] : null;
  const targetProdId = existingProd ? existingProd.id : generateId('prod');

  // ربط التصنيف الهرمي (حتى 3 طبقات) مع مزامنة category النصي للتوافق العكسي (STEP 65)
  const categoryId = payload.categoryId !== undefined
    ? (payload.categoryId ? String(payload.categoryId).trim() : null)
    : (existingProd?.categoryId || null);
  const resolvedCategoryPath = categoryId ? getCategoryPath(state, categoryId) : '';
  const finalCategory = resolvedCategoryPath || payload.category || existingProd?.category || 'عام';

  // خصائص ومتغيرات المنتج Pro (STEP 65)
  const attributes = payload.attributes !== undefined
    ? normalizeProductAttributesPro(payload.attributes)
    : (Array.isArray(existingProd?.attributes) ? existingProd.attributes : []);
  const variants = payload.variants !== undefined
    ? normalizeProductVariants(payload.variants, { fallbackPrice: price, fallbackCost: unitCost, productId: targetProdId, state })
    : (Array.isArray(existingProd?.variants) ? existingProd.variants : []);

  if (existingProd) {
    const updated = {
      ...existingProd,
      name,
      price,
      unitCost,
      categoryId,
      category: finalCategory,
      desc: payload.desc ?? existingProd.desc ?? '',
      img: payload.img ?? existingProd.img ?? '',
      recipe,
      attributes,
      variants,
      updatedAt: new Date().toISOString(),
    };
    state.menuItems[existingIdx] = updated;
    return updated;
  }

  const product = {
    id: targetProdId,
    name,
    price,
    unitCost,
    categoryId,
    category: finalCategory,
    desc: payload.desc || '',
    img: payload.img || '',
    recipe,
    attributes,
    variants,
    isActive: true,
    createdAt: new Date().toISOString(),
  };
  state.menuItems = [product, ...(state.menuItems || [])];
  return product;
}

export function deleteProduct(state, productId) {
  const before = (state.menuItems || []).length;
  state.menuItems = (state.menuItems || []).filter((p) => p.id !== productId);
  if (state.cart) delete state.cart[productId];
  return state.menuItems.length < before;
}

export function computeRecipeUnitCost(inventory, recipe) {
  if (!Array.isArray(recipe) || !recipe.length) return 0;
  return sumLYD(
    recipe.map((r) => {
      const item = (inventory || []).find((i) => i.id === r.inventoryItemId);
      if (!item) return 0;
      const qtyInStockUnit = convertUnitQty(r.qtyPerUnit, r.unit || item.unit, item.unit);
      return mulLYD(item.unitCost, qtyInStockUnit);
    })
  );
}

/**
 * تسجيل حركة مخزون مع مفتاح منع التكرار (Idempotency Key)
 */
function assertDefaultWarehouseNotFrozenByAudit(state, { inventoryItemId = null, variantId = null, referenceType = '' } = {}) {
  if (referenceType === 'audit') return;
  const sessions = Array.isArray(state?.stockAuditSessions) ? state.stockAuditSessions : [];
  if (sessions.length === 0) return;
  const warehouses = Array.isArray(state?.warehouses) ? state.warehouses : [];
  const defaultWh = warehouses.find((w) => w.isDefault) || warehouses[0];
  if (!defaultWh) return;
  for (const s of sessions) {
    if (s.warehouseId !== defaultWh.id || s.movementPolicy !== 'freeze_scope') continue;
    if (s.status !== 'counting' && s.status !== 'in_review') continue;
    if (s.scopeType === 'full') {
      const err = new Error(`المخزن مجمّد حالياً ضمن جلسة الجرد ${s.sessionNo || s.id} (سياسة freeze_scope)`);
      err.code = 'WAREHOUSE_FROZEN_BY_AUDIT';
      err.statusCode = 409;
      throw err;
    }
    const lines = (state.stockAuditLines || []).filter((l) => l.sessionId === s.id);
    if (lines.some((l) => (inventoryItemId && l.inventoryItemId === inventoryItemId) || (variantId && l.variantId === variantId))) {
      const err = new Error(`الصنف مجمّد حالياً ضمن جلسة الجرد ${s.sessionNo || s.id} (سياسة freeze_scope)`);
      err.code = 'WAREHOUSE_FROZEN_BY_AUDIT';
      err.statusCode = 409;
      throw err;
    }
  }
}

function syncDefaultWarehouseRevisionAfterMovement(state, { inventoryItemId = null, variantId = null, newQty = 0, referenceType = '' } = {}) {
  if (referenceType === 'audit' || referenceType === 'transfer') return;
  const warehouses = Array.isArray(state?.warehouses) ? state.warehouses : [];
  const defaultWh = warehouses.find((w) => w.isDefault) || warehouses[0];
  if (!defaultWh) return;
  defaultWh.stockRevision = (Number(defaultWh.stockRevision) || 1) + 1;
  const balances = Array.isArray(state?.warehouseStockBalances) ? state.warehouseStockBalances : [];
  const bal = balances.find(
    (b) =>
      b.warehouseId === defaultWh.id &&
      (inventoryItemId ? b.inventoryItemId === inventoryItemId && !b.variantId : b.variantId === variantId && !b.inventoryItemId)
  );
  if (bal) {
    bal.qty = roundLYD(Number(newQty) || 0, 4);
    bal.totalCostLYD = roundLYD(bal.qty * Number(bal.avgUnitCostLYD || 0), 3);
    bal.updatedAt = new Date().toISOString();
  }
}

export function recordStockMovement(state, { inventoryItemId, type, qtyDelta, unitCost = 0, referenceType = '', referenceId = '', idempotencyKey = '', note = '', strictStockPolicy = false } = {}) {
  state.inventoryMovements = state.inventoryMovements || [];
  if (idempotencyKey && state.inventoryMovements.some((m) => m.idempotencyKey === idempotencyKey)) {
    return { skipped: true, reason: 'duplicate_movement' };
  }

  const item = (state.inventory || []).find((i) => i.id === inventoryItemId);
  if (!item) throw new Error(`صنف المخزون غير موجود: ${inventoryItemId}`);
  assertDefaultWarehouseNotFrozenByAudit(state, { inventoryItemId, referenceType });

  const prevQty = Number(item.qty) || 0;
  const delta = roundLYD(qtyDelta, 4);
  const enforceStrict = Boolean(strictStockPolicy || state?.settings?.strictStockPolicy === true);
  if (enforceStrict && delta < 0 && roundLYD(prevQty + delta, 4) < 0) {
    const negErr = new Error(`NEGATIVE_STOCK: الكمية المطلوبة (${Math.abs(delta)} ${item.unit || ''}) تتجاوز الرصيد المتاح (${prevQty} ${item.unit || ''}) للصنف ${item.name}`);
    negErr.code = 'NEGATIVE_STOCK';
    negErr.statusCode = 422;
    throw negErr;
  }
  const newQty = roundLYD(Math.max(0, prevQty + delta), 4);
  const actualDelta = roundLYD(newQty - prevQty, 4);
  item.qty = newQty;
  if (type === 'purchase_in' && Number(unitCost) > 0) {
    item.unitCost = roundLYD(unitCost, 3);
  }

  const movement = {
    id: generateId('mov'),
    inventoryItemId,
    itemName: item.name,
    type, // purchase_in | order_out | return_in | cancel_restore | adjustment
    qtyDelta: actualDelta,
    balanceAfter: newQty,
    unit: item.unit,
    unitCost: roundLYD(unitCost || item.unitCost, 3),
    referenceType,
    referenceId,
    idempotencyKey: idempotencyKey || generateId('ik'),
    note,
    date: todayISO(),
    createdAt: new Date().toISOString(),
  };
  state.inventoryMovements.unshift(movement);
  syncDefaultWarehouseRevisionAfterMovement(state, { inventoryItemId, newQty, referenceType });
  return { skipped: false, movement, item };
}

/**
 * خصم المخزون المرتبط فعلياً بالمنتجات والكميات في الطلبية عبر وصفات الإنتاج (BOM)
 * يمنع تكرار الخصم لنفس الطلبية.
 */
export function deductInventoryForOrder(state, order) {
  if (!order || !order.id) throw new Error('الطلبية غير صالحة');
  if (order.stockDeducted) {
    return { skipped: true, deductedItems: [], lowStockAlerts: [], totalCogs: order.cogs || 0 };
  }

  const requiredByItem = new Map();
  const requiredByVariant = new Map();
  let totalCogs = 0;

  for (const line of order.lineItems || []) {
    const product = (state.menuItems || []).find((p) => p.id === line.productId || p.name === line.name);
    const qty = Number(line.qty) || 0;
    if (qty <= 0) continue;

    if (line.variantId && product && Array.isArray(product.variants)) {
      const variant = product.variants.find((v) => v.id === line.variantId);
      if (!variant) {
        const err = new Error(`المتغير المطلوب غير موجود للمنتج (${product.name})`);
        err.statusCode = 400;
        throw err;
      }
      const prevNeed = requiredByVariant.get(variant.id)?.qty || 0;
      const nextNeed = roundLYD(prevNeed + qty, 3);
      if (Number(variant.stock || 0) < nextNeed) {
        const err = new Error(`الرصيد غير كافٍ للتركيبة (${product.name} — ${variant.label}): المتاح ${variant.stock} والمطلوب ${nextNeed}`);
        err.code = 'INSUFFICIENT_VARIANT_STOCK';
        err.statusCode = 409;
        throw err;
      }
      const vCost = Number(variant.cost) > 0 ? Number(variant.cost) : (Number(product.unitCost) > 0 ? Number(product.unitCost) : Number(line.unitCost) || 0);
      requiredByVariant.set(variant.id, { productId: product.id, variantId: variant.id, qty: nextNeed, unitCost: vCost, label: `${product.name} (${variant.label})` });
      totalCogs = addLYD(totalCogs, mulLYD(vCost, qty));
      continue;
    }

    if (product && Array.isArray(product.recipe) && product.recipe.length > 0) {
      for (const r of product.recipe) {
        const invItem = (state.inventory || []).find((i) => i.id === r.inventoryItemId);
        if (!invItem) continue;
        const unitConsumed = convertUnitQty(r.qtyPerUnit, r.unit || invItem.unit, invItem.unit);
        const totalNeed = roundLYD(unitConsumed * qty, 4);
        requiredByItem.set(invItem.id, roundLYD((requiredByItem.get(invItem.id) || 0) + totalNeed, 4));
        totalCogs = addLYD(totalCogs, mulLYD(invItem.unitCost, totalNeed));
      }
    } else if (product && Number(product.unitCost) > 0) {
      totalCogs = addLYD(totalCogs, mulLYD(product.unitCost, qty));
    } else if (Number(line.unitCost) > 0) {
      totalCogs = addLYD(totalCogs, mulLYD(line.unitCost, qty));
    }
  }

  const deductedItems = [];
  const lowStockAlerts = [];

  for (const [inventoryItemId, qtyNeeded] of requiredByItem.entries()) {
    const res = recordStockMovement(state, {
      inventoryItemId,
      type: 'order_out',
      qtyDelta: -qtyNeeded,
      referenceType: 'order',
      referenceId: order.id,
      idempotencyKey: `order_out:${order.id}:${inventoryItemId}`,
      note: `خصم تلقائي للطلبية ${order.orderNo || order.id}`,
    });
    if (!res.skipped) {
      deductedItems.push({ inventoryItemId, name: res.item.name, qtyDeducted: qtyNeeded, balanceAfter: res.item.qty });
      if (res.item.qty <= (Number(res.item.min) || 0)) {
        lowStockAlerts.push({ id: res.item.id, name: res.item.name, qty: res.item.qty, min: res.item.min, unit: res.item.unit });
      }
    }
  }

  for (const reqV of requiredByVariant.values()) {
    const vRes = recordVariantStockMovement(state, {
      productId: reqV.productId,
      variantId: reqV.variantId,
      type: 'order_out',
      qtyDelta: -reqV.qty,
      unitCost: reqV.unitCost,
      referenceType: 'order',
      referenceId: order.id,
      idempotencyKey: `variant_out:${order.id}:${reqV.variantId}`,
      note: `خصم متغير للطلبية ${order.orderNo || order.id} (${reqV.label})`,
    });
    if (!vRes.skipped) {
      deductedItems.push({ variantId: reqV.variantId, name: reqV.label, qtyDeducted: reqV.qty, balanceAfter: vRes.variant.stock });
      if (vRes.lowStockAlert) lowStockAlerts.push(vRes.lowStockAlert);
    }
  }

  order.stockDeducted = true;
  order.cogs = roundLYD(totalCogs, 3);
  return { skipped: false, deductedItems, lowStockAlerts, totalCogs: order.cogs };
}

/**
 * استرجاع المخزون عند الإلغاء أو المرتجع — فقط إذا كان قد خُصم فعلاً ولم يُسترجع سابقاً!
 */
export function restoreInventoryForOrder(state, order, reason = 'cancel_restore') {
  if (!order || !order.id) throw new Error('الطلبية غير صالحة');
  if (!order.stockDeducted || order.stockRestored) {
    return { skipped: true, restoredItems: [] };
  }

  const outMovements = (state.inventoryMovements || []).filter(
    (m) => m.referenceType === 'order' && m.referenceId === order.id && m.type === 'order_out'
  );

  const restoredItems = [];
  for (const mov of outMovements) {
    const qtyToRestore = Math.abs(Number(mov.qtyDelta) || 0);
    if (qtyToRestore <= 0) continue;
    const res = recordStockMovement(state, {
      inventoryItemId: mov.inventoryItemId,
      type: reason === 'return_in' ? 'return_in' : 'cancel_restore',
      qtyDelta: qtyToRestore,
      unitCost: mov.unitCost,
      referenceType: 'order',
      referenceId: order.id,
      idempotencyKey: `restore:${order.id}:${mov.inventoryItemId}`,
      note: `استرجاع مخزون للطلبية ${order.orderNo || order.id} (${reason === 'return_in' ? 'مرتجع' : 'إلغاء'})`,
    });
    if (!res.skipped) {
      restoredItems.push({ inventoryItemId: mov.inventoryItemId, name: res.item.name, qtyRestored: qtyToRestore, balanceAfter: res.item.qty });
    }
  }

  const variantOutMovs = (state.variantMovements || []).filter(
    (m) => m.referenceType === 'order' && m.referenceId === order.id && m.type === 'order_out'
  );
  for (const vmov of variantOutMovs) {
    const qtyToRestore = Math.abs(Number(vmov.qtyDelta) || 0);
    if (qtyToRestore <= 0) continue;
    const vRes = recordVariantStockMovement(state, {
      productId: vmov.productId,
      variantId: vmov.variantId,
      type: reason === 'return_in' ? 'return_in' : 'cancel_restore',
      qtyDelta: qtyToRestore,
      unitCost: vmov.unitCost,
      referenceType: 'order',
      referenceId: order.id,
      idempotencyKey: `variant_restore:${order.id}:${vmov.variantId}`,
      note: `استرجاع مخزون متغير للطلبية ${order.orderNo || order.id} (${reason === 'return_in' ? 'مرتجع' : 'إلغاء'})`,
    });
    if (!vRes.skipped) {
      restoredItems.push({ variantId: vmov.variantId, name: vRes.variant.label, qtyRestored: qtyToRestore, balanceAfter: vRes.variant.stock });
    }
  }

  order.stockRestored = true;
  return { skipped: false, restoredItems };
}

/**
 * تسجيل عملية شراء من مورد وتحديث المخزون
 */
export function recordPurchase(state, { supplierId = '', supplierName = '', inventoryItemId, qty, unitCost, date = todayISO(), note = '' }) {
  const q = clampNonNegative(qty);
  const cost = clampNonNegative(unitCost);
  if (q <= 0) throw new Error('كمية الشراء يجب أن تكون أكبر من صفر');
  const totalCost = mulLYD(cost, q);

  const movRes = recordStockMovement(state, {
    inventoryItemId,
    type: 'purchase_in',
    qtyDelta: q,
    unitCost: cost,
    referenceType: 'purchase',
    referenceId: generateId('po'),
    note: note || `شراء من ${supplierName || 'مورد'}`,
  });

  state.purchases = state.purchases || [];
  const po = {
    id: movRes.movement.referenceId,
    supplierId,
    supplierName: supplierName || 'مورد عام',
    inventoryItemId,
    itemName: movRes.item.name,
    qty: q,
    unit: movRes.item.unit,
    unitCost: cost,
    totalCost,
    date,
  };
  state.purchases.unshift(po);
  return po;
}

/**
 * جرد المخزون وتسوية الفروقات
 */
export function performStockAudit(state, inventoryItemId, countedQty, note = 'جرد مخزون') {
  const item = (state.inventory || []).find((i) => i.id === inventoryItemId);
  if (!item) throw new Error('الصنف غير موجود');
  const actual = clampNonNegative(countedQty);
  const diff = roundLYD(actual - (Number(item.qty) || 0), 4);
  if (diff === 0) return { adjusted: false, diff: 0, item };
  const res = recordStockMovement(state, {
    inventoryItemId,
    type: 'adjustment',
    qtyDelta: diff,
    unitCost: item.unitCost,
    referenceType: 'audit',
    referenceId: generateUUID(),
    note: `${note} (الفرق: ${diff > 0 ? '+' : ''}${diff})`,
  });
  return { adjusted: true, diff, movement: res.movement, item: res.item };
}

/**
 * تقييم المخزون وتوقع الاحتياجات المستقبلية وأكثر المواد استهلاكاً
 */
export function getInventoryAnalytics(state) {
  const items = state.inventory || [];
  const movements = state.inventoryMovements || [];

  const totalValue = sumLYD(items.map((i) => mulLYD(i.unitCost, i.qty)));
  const lowStockItems = items.filter((i) => (Number(i.qty) || 0) <= (Number(i.min) || 0));

  // حساب معدل الاستهلاك لكل مادة من حركات order_out خلال آخر 30 يوماً فقط
  const usageMap = new Map();
  const refToday = todayISO();
  for (const m of movements) {
    if (m.type === 'order_out') {
      const movDate = m.date || (m.createdAt ? String(m.createdAt).slice(0, 10) : refToday);
      const ageDays = daysBetweenISO(movDate, refToday);
      if (ageDays >= 0 && ageDays < 30) {
        usageMap.set(m.inventoryItemId, roundLYD((usageMap.get(m.inventoryItemId) || 0) + Math.abs(m.qtyDelta), 4));
      }
    }
  }

  const forecast = items.map((item) => {
    const consumed30d = usageMap.get(item.id) || 0;
    const dailyRate = consumed30d / 30;
    const daysRemaining = dailyRate > 0 ? Math.floor((Number(item.qty) || 0) / dailyRate) : null;
    const suggestedReorderQty = item.qty <= (Number(item.min) || 0)
      ? roundLYD(Math.max((Number(item.min) || 5) * 2 - (Number(item.qty) || 0), consumed30d), 2)
      : 0;
    return {
      id: item.id,
      name: item.name,
      qty: roundLYD(item.qty, 3),
      min: roundLYD(item.min, 3),
      unit: item.unit,
      unitCost: roundLYD(item.unitCost, 3),
      value: mulLYD(item.unitCost, item.qty),
      consumed30d,
      daysRemaining,
      suggestedReorderQty,
    };
  });

  const topConsumed = [...forecast].filter((f) => f.consumed30d > 0).sort((a, b) => b.consumed30d - a.consumed30d).slice(0, 5);

  return {
    totalItems: items.length,
    lowStockCount: lowStockItems.length,
    lowStockItems,
    totalValue,
    forecast,
    topConsumed,
  };
}

/**
 * تسجيل الهدر الفعلي بشكل منفصل عن الهدر المتوقع (STEP 55 — PHASE OPERATIONS)
 */
export function recordActualWaste(state, { inventoryItemId, qty, reason = 'هدر إنتاجي فعلي', date = todayISO(), strictStockPolicy = true } = {}) {
  const q = roundLYD(clampNonNegative(qty), 4);
  if (q <= 0) throw new Error('كمية الهدر يجب أن تكون أكبر من صفر');
  const res = recordStockMovement(state, {
    inventoryItemId,
    type: 'waste_out',
    qtyDelta: -q,
    referenceType: 'waste',
    referenceId: generateUUID(),
    note: String(reason || 'هدر فعلي').trim().slice(0, 160),
    strictStockPolicy,
  });
  if (res.movement && date) res.movement.date = String(date).slice(0, 10);
  return res;
}

/**
 * 1 & 2. حساب احتياجات المواد الخام للطلبيات المؤكدة والكمية المتاحة بعد الحجز
 * - الطلبات الملغاة والمرتجعة والمسلمة لا تحجز مواد
 * - عدم وجود وصفة لا يؤدي إلى اختراع استهلاك مواد
 */
export function computeMaterialReservations(state) {
  const activeStatuses = new Set(['pending', 'confirmed', 'preparing', 'ready']);
  const activeOrders = (state.bookings || []).filter((b) => activeStatuses.has(b.status) && !b.stockDeducted);
  const items = state.inventory || [];
  const invMap = new Map(items.map((i) => [i.id, i]));

  const reservedByItem = new Map();
  const orderMaterialNeeds = [];
  const unlinkedLineItems = [];

  for (const ord of activeOrders) {
    const needsForOrder = new Map();
    let hasMissingRecipe = false;

    for (const line of ord.lineItems || []) {
      const product = (state.menuItems || []).find((p) => (line.productId && p.id === line.productId) || p.name === line.name);
      const qty = Number(line.qty) || 0;
      if (qty <= 0) continue;

      if (!product || !Array.isArray(product.recipe) || product.recipe.length === 0) {
        hasMissingRecipe = true;
        unlinkedLineItems.push({ orderId: ord.id, orderNo: ord.orderNo, productName: line.name, qty });
        continue;
      }

      for (const r of product.recipe) {
        const invId = r.inventoryItemId || r.invId;
        const invItem = invMap.get(invId);
        if (!invItem) continue;
        const perUnit = Number(r.qtyPerUnit ?? r.qty) || 0;
        const convertedPerUnit = convertUnitQty(perUnit, r.unit || invItem.unit, invItem.unit);
        const totalNeed = roundLYD(convertedPerUnit * qty, 4);
        if (totalNeed <= 0) continue;
        needsForOrder.set(invId, roundLYD((needsForOrder.get(invId) || 0) + totalNeed, 4));
        reservedByItem.set(invId, roundLYD((reservedByItem.get(invId) || 0) + totalNeed, 4));
      }
    }

    orderMaterialNeeds.push({
      orderId: ord.id,
      orderNo: ord.orderNo || ord.id,
      customer: ord.customer,
      date: ord.date,
      time: ord.time || '16:00',
      status: ord.status,
      totalUnits: roundLYD((ord.lineItems || []).reduce((acc, l) => acc + (Number(l.qty) || 0), 0) || 1, 3),
      hasMissingRecipe,
      materials: [...needsForOrder.entries()].map(([inventoryItemId, qtyNeeded]) => ({
        inventoryItemId,
        name: invMap.get(inventoryItemId)?.name || inventoryItemId,
        unit: invMap.get(inventoryItemId)?.unit || '',
        qtyNeeded,
      })),
    });
  }

  const materials = items.map((it) => {
    const onHandQty = roundLYD(Number(it.qty) || 0, 4);
    const reservedQty = roundLYD(reservedByItem.get(it.id) || 0, 4);
    const availableAfterReservation = roundLYD(Math.max(0, subLYD(onHandQty, reservedQty)), 4);
    const shortageQty = roundLYD(Math.max(0, subLYD(reservedQty, onHandQty)), 4);
    return {
      inventoryItemId: it.id,
      name: it.name,
      unit: it.unit,
      unitCostLYD: roundLYD(Number(it.unitCost) || 0, 3),
      onHandQty,
      reservedQty,
      availableAfterReservation,
      shortageQty,
      hasShortage: shortageQty > 0,
    };
  });

  return {
    activeOrdersCount: activeOrders.length,
    materials,
    shortages: materials.filter((m) => m.hasShortage),
    orderMaterialNeeds,
    unlinkedLineItems,
  };
}

/**
 * 5. تحليل الهدر الفعلي منفصلاً عن الهدر المتوقع
 */
export function computeWasteAnalysis(state, refDate = todayISO()) {
  const movements = state.inventoryMovements || [];
  const invMap = new Map((state.inventory || []).map((i) => [i.id, i]));

  const actualWasteMovements = movements.filter((m) => m.type === 'waste_out');
  const actualWasteQtyTotal = roundLYD(actualWasteMovements.reduce((s, m) => s + Math.abs(Number(m.qtyDelta) || 0), 0), 4);
  const actualWasteCostLYD = sumLYD(actualWasteMovements.map((m) => mulLYD(m.unitCost || invMap.get(m.inventoryItemId)?.unitCost || 0, Math.abs(Number(m.qtyDelta) || 0))));

  // الهدر المتوقع يُحتسب من نسبة الهدر المصرّح بها على المنتجات المسلّمة فقط
  let expectedWasteCostLYD = 0;
  const deliveredOrders = (state.bookings || []).filter((b) => b.status === 'delivered');
  for (const ord of deliveredOrders) {
    for (const line of ord.lineItems || []) {
      const prod = (state.menuItems || []).find((p) => (line.productId && p.id === line.productId) || p.name === line.name);
      const wastePct = prod ? Math.max(0, Math.min(50, Number(prod.wastePct) || 0)) : 0;
      if (wastePct <= 0) continue;
      const baseUnitCost = prod ? (computeRecipeUnitCost(state.inventory || [], prod.recipe || []) || Number(prod.unitCost) || 0) : 0;
      expectedWasteCostLYD = addLYD(expectedWasteCostLYD, mulLYD(mulLYD(baseUnitCost, Number(line.qty) || 0), wastePct / 100));
    }
  }

  return {
    asOfDate: refDate,
    separated: true,
    expectedWasteCostLYD: roundLYD(expectedWasteCostLYD, 3),
    actualWasteQtyTotal,
    actualWasteCostLYD: roundLYD(actualWasteCostLYD, 3),
    actualWasteEventsCount: actualWasteMovements.length,
    varianceCostLYD: subLYD(actualWasteCostLYD, expectedWasteCostLYD),
    recentWasteEvents: actualWasteMovements.slice(0, 20),
  };
}

/**
 * 6. اقتراح جدول إنتاج بحسب موعد التسليم والطاقة الإنتاجية وجاهزية المواد
 */
export function buildProductionSchedule(state, { dailyCapacityUnits = null } = {}) {
  const cap = Math.max(1, Number(dailyCapacityUnits ?? state?.settings?.dailyProductionCapacity ?? 20) || 20);
  const reservations = computeMaterialReservations(state);
  const shortageIds = new Set(reservations.shortages.map((s) => s.inventoryItemId));

  const sortedOrders = [...reservations.orderMaterialNeeds].sort((a, b) => {
    const cmpDate = String(a.date || '').localeCompare(String(b.date || ''));
    if (cmpDate !== 0) return cmpDate;
    return String(a.time || '').localeCompare(String(b.time || ''));
  });

  const byDay = new Map();
  for (const ord of sortedOrders) {
    const dayKey = String(ord.date || todayISO()).slice(0, 10);
    if (!byDay.has(dayKey)) byDay.set(dayKey, { date: dayKey, totalUnits: 0, capacityUnits: cap, overCapacity: false, orders: [] });
    const bucket = byDay.get(dayKey);
    const blockedMaterials = ord.materials.filter((m) => shortageIds.has(m.inventoryItemId));
    bucket.totalUnits = roundLYD(bucket.totalUnits + ord.totalUnits, 3);
    bucket.overCapacity = bucket.totalUnits > cap;
    bucket.orders.push({
      orderId: ord.orderId,
      orderNo: ord.orderNo,
      customer: ord.customer,
      time: ord.time,
      status: ord.status,
      units: ord.totalUnits,
      materialReady: blockedMaterials.length === 0,
      hasMissingRecipe: ord.hasMissingRecipe,
      blockedMaterials: blockedMaterials.map((m) => m.name),
    });
  }

  return {
    dailyCapacityUnits: cap,
    days: [...byDay.values()],
    overloadedDaysCount: [...byDay.values()].filter((d) => d.overCapacity).length,
  };
}

/**
 * المحرك الشامل لذكاء الإنتاج والمخزون والمشتريات (STEP 55 — PHASE OPERATIONS)
 */
export function buildOperationsIntelligence(state, { dailyCapacityUnits = null, defaultLeadTimeDays = 3 } = {}) {
  const analytics = getInventoryAnalytics(state);
  const reservations = computeMaterialReservations(state);
  const wasteAnalysis = computeWasteAnalysis(state);
  const productionSchedule = buildProductionSchedule(state, { dailyCapacityUnits });
  const supplierIntel = analyzeSuppliersAndPriceTrends(state);

  const resMap = new Map(reservations.materials.map((m) => [m.inventoryItemId, m]));
  const trendMap = new Map(supplierIntel.priceTrends.map((t) => [t.inventoryItemId, t]));
  const suppliersList = state.suppliers || [];

  const reorderPlan = (state.inventory || []).map((item) => {
    const fc = analytics.forecast.find((f) => f.id === item.id) || { consumed30d: 0, daysRemaining: null };
    const res = resMap.get(item.id) || { onHandQty: Number(item.qty) || 0, reservedQty: 0, availableAfterReservation: Number(item.qty) || 0, shortageQty: 0 };
    const trend = trendMap.get(item.id) || null;
    const preferredSupName = item.preferredSupplier || trend?.cheapestSupplier?.supplierName || '';
    const linkedSup = suppliersList.find((s) => s.id === item.supplierId || (preferredSupName && s.name === preferredSupName)) || null;
    const leadTimeDays = Math.max(0, Number(item.leadTimeDays ?? linkedSup?.leadTimeDays ?? defaultLeadTimeDays) || 0);

    const dailyRate = roundLYD((fc.consumed30d || 0) / 30, 4);
    const safetyStock = roundLYD(Number(item.min) || 0, 3);
    const leadTimeDemand = roundLYD(dailyRate * leadTimeDays, 3);
    const reorderPoint = roundLYD(safetyStock + leadTimeDemand, 3);
    const needsReorder = res.availableAfterReservation <= reorderPoint || res.shortageQty > 0;
    const targetStock = roundLYD(Math.max(reorderPoint * 1.5, safetyStock * 2, fc.consumed30d || 0) + res.reservedQty, 3);
    const suggestedQty = needsReorder ? roundLYD(Math.max(res.shortageQty, targetStock - res.onHandQty, safetyStock || 1), 2) : 0;
    const estUnitCost = roundLYD(trend?.cheapestSupplier?.latestUnitCostLYD || item.unitCost || 0, 3);

    return {
      inventoryItemId: item.id,
      name: item.name,
      unit: item.unit,
      onHandQty: res.onHandQty,
      reservedQty: res.reservedQty,
      availableAfterReservation: res.availableAfterReservation,
      shortageQty: res.shortageQty,
      safetyStock,
      dailyConsumptionRate: dailyRate,
      leadTimeDays,
      reorderPoint,
      needsReorder,
      suggestedOrderQty: suggestedQty,
      estimatedUnitCostLYD: estUnitCost,
      estimatedTotalCostLYD: mulLYD(estUnitCost, suggestedQty),
      preferredSupplier: preferredSupName || linkedSup?.name || 'غير محدد',
    };
  });

  // 9. تجهيز أوامر شراء مقترحة (لا تُنفَّذ تلقائياً — تتطلب موافقة المستخدم)
  const suggestedPurchaseOrders = reorderPlan
    .filter((r) => r.needsReorder && r.suggestedOrderQty > 0)
    .map((r) => ({
      draftId: `po_draft:${r.inventoryItemId}`,
      inventoryItemId: r.inventoryItemId,
      itemName: r.name,
      unit: r.unit,
      suggestedQty: r.suggestedOrderQty,
      estimatedUnitCostLYD: r.estimatedUnitCostLYD,
      estimatedTotalCostLYD: r.estimatedTotalCostLYD,
      supplierName: r.preferredSupplier,
      leadTimeDays: r.leadTimeDays,
      reason: r.shortageQty > 0
        ? `عجز مباشر قدره ${r.shortageQty} ${r.unit} لتغطية الطلبيات المؤكدة`
        : `الرصيد المتاح (${r.availableAfterReservation}) وصل أو نزل عن نقطة إعادة الطلب (${r.reorderPoint}) مع زمن توريد ${r.leadTimeDays} يوم`,
      requiresUserApproval: true,
      autoExecuted: false,
    }));

  return {
    tenantId: state.tenantId || null,
    asOfDate: todayISO(),
    reservations,
    reorderPlan,
    reorderAlertsCount: suggestedPurchaseOrders.length,
    suggestedPurchaseOrders,
    wasteAnalysis,
    productionSchedule,
    supplierPerformance: supplierIntel.supplierPerformance,
    priceTrends: supplierIntel.priceTrends,
    unitConversionsSupported: Object.keys(UNIT_CONVERSIONS),
  };
}

// =============================================================================
// محرك التصنيفات الهرمية (حتى 3 طبقات) + محرك المتغيرات الاحترافي Pro (STEP 65)
// =============================================================================

export const MAX_CATEGORY_DEPTH = 3;

export function getCategoryPath(state, categoryId) {
  if (!categoryId) return '';
  const cats = state.categories || [];
  const byId = new Map(cats.map((c) => [c.id, c]));
  const parts = [];
  let cur = byId.get(categoryId);
  const visited = new Set();
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    parts.unshift(cur.name);
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return parts.join(' / ');
}

export function upsertCategory(state, payload = {}) {
  const name = String(payload.name || '').trim().slice(0, 80);
  if (!name) {
    const err = new Error('اسم التصنيف مطلوب');
    err.statusCode = 400;
    throw err;
  }
  if (!Array.isArray(state.categories)) state.categories = [];
  const parentId = payload.parentId ? String(payload.parentId).trim() : null;
  let depth = 1;
  if (parentId) {
    if (payload.id && parentId === payload.id) {
      const err = new Error('لا يمكن ربط التصنيف بنفسه كتصنيف أب');
      err.statusCode = 400;
      throw err;
    }
    const parent = state.categories.find((c) => c.id === parentId);
    if (!parent) {
      const err = new Error('التصنيف الأب غير موجود');
      err.statusCode = 404;
      throw err;
    }
    depth = (Number(parent.depth) || 1) + 1;
    if (depth > MAX_CATEGORY_DEPTH) {
      const err = new Error(`الحد الأقصى لعمق التصنيفات الهرمية هو ${MAX_CATEGORY_DEPTH} طبقات فقط`);
      err.code = 'MAX_CATEGORY_DEPTH_EXCEEDED';
      err.statusCode = 400;
      throw err;
    }
  }
  const slug = String(payload.slug || name).trim().toLowerCase().replace(/[^a-z0-9\u0600-\u06ff-_\s]/g, '').replace(/\s+/g, '-').slice(0, 64);
  const sortOrder = Math.max(0, Math.floor(Number(payload.sortOrder) || 0));
  const isActive = payload.isActive !== false;

  if (payload.id) {
    const idx = state.categories.findIndex((c) => c.id === payload.id);
    if (idx === -1) {
      const err = new Error('التصنيف غير موجود');
      err.statusCode = 404;
      throw err;
    }
    const updated = { ...state.categories[idx], name, parentId, slug, depth, sortOrder, isActive, updatedAt: new Date().toISOString() };
    state.categories[idx] = updated;
    // مزامنة أسماء التصنيفات في المنتجات المرتبطة
    for (const p of state.menuItems || []) {
      if (p.categoryId) p.category = getCategoryPath(state, p.categoryId) || p.category;
    }
    return { ...updated, path: getCategoryPath(state, updated.id) };
  }

  const created = {
    id: generateUUID(),
    parentId,
    name,
    slug,
    depth,
    sortOrder,
    isActive,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  state.categories.push(created);
  return { ...created, path: getCategoryPath(state, created.id) };
}

export function deleteCategory(state, categoryId) {
  const cats = state.categories || [];
  const target = cats.find((c) => c.id === categoryId);
  if (!target) {
    const err = new Error('التصنيف غير موجود');
    err.statusCode = 404;
    throw err;
  }
  const hasChildren = cats.some((c) => c.parentId === categoryId);
  if (hasChildren) {
    const err = new Error('لا يمكن حذف تصنيف يحتوي على تصنيفات فرعية، يرجى حذف أو نقل الفرعية أولاً');
    err.code = 'CATEGORY_HAS_CHILDREN';
    err.statusCode = 409;
    throw err;
  }
  state.categories = cats.filter((c) => c.id !== categoryId);
  for (const p of state.menuItems || []) {
    if (p.categoryId === categoryId) p.categoryId = null;
  }
  return { deleted: true, id: categoryId };
}

export function listCategoriesTree(state) {
  const flat = (state.categories || [])
    .slice()
    .sort((a, b) => (a.depth - b.depth) || (a.sortOrder - b.sortOrder) || String(a.name).localeCompare(String(b.name), 'ar'))
    .map((c) => ({ ...c, path: getCategoryPath(state, c.id), children: [] }));
  const byId = new Map(flat.map((c) => [c.id, c]));
  const roots = [];
  for (const node of flat) {
    if (node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId).children.push(node);
    } else {
      roots.push(node);
    }
  }
  return { flat: flat.map(({ children, ...rest }) => rest), tree: roots };
}

export function normalizeProductAttributesPro(rawAttrs) {
  if (!Array.isArray(rawAttrs)) return [];
  return rawAttrs
    .slice(0, 3)
    .map((a, idx) => {
      const name = String(a?.name || '').trim().slice(0, 40);
      if (!name) return null;
      const rawVals = Array.isArray(a.values)
        ? a.values
        : String(a.values || '').split(/[,،\n]+/);
      const values = [...new Set(rawVals.map((v) => String(v || '').trim().slice(0, 40)).filter(Boolean))].slice(0, 30);
      if (!values.length) return null;
      return {
        id: a.id || generateUUID(),
        name,
        values,
        sortOrder: Number.isFinite(Number(a.sortOrder)) ? Number(a.sortOrder) : idx,
      };
    })
    .filter(Boolean);
}

export function generateVariantCombinations(rawAttrs, { basePrice = 0, baseCost = 0, existingVariants = [] } = {}) {
  const attrs = normalizeProductAttributesPro(rawAttrs);
  if (!attrs.length) return [];
  let combos = [{}];
  for (const attr of attrs) {
    const next = [];
    for (const c of combos) {
      for (const val of attr.values) {
        next.push({ ...c, [attr.name]: val });
        if (next.length >= 100) break;
      }
      if (next.length >= 100) break;
    }
    combos = next;
  }
  const existingBySig = new Map();
  for (const ev of existingVariants || []) {
    const sig = Object.entries(ev.attributes || {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('|');
    if (sig) existingBySig.set(sig, ev);
  }
  return combos.map((attrMap) => {
    const sig = Object.entries(attrMap).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('|');
    const prev = existingBySig.get(sig);
    const label = Object.values(attrMap).join(' / ').slice(0, 80);
    if (prev) return { ...prev, label, attributes: attrMap };
    return {
      id: generateUUID(),
      sku: '',
      barcode: '',
      label,
      attributes: attrMap,
      price: roundLYD(clampNonNegative(basePrice), 3),
      cost: roundLYD(clampNonNegative(baseCost), 3),
      stock: 0,
      minStock: 0,
      img: '',
      isActive: true,
    };
  });
}

const VARIANT_OPTIONAL_FIELDS = ['name', 'size', 'color', 'costPrice', 'qty', 'image', 'createdAt', 'updatedAt'];
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function duplicateError(code, message) {
  return Object.assign(new Error(message), { code, statusCode: 409 });
}

/**
 * المصدر الوحيد لشكل متغير المنتج في النظام (التحرير + استيراد النسخ).
 * - preserve=true (استيراد): لا قصّ ولا إسقاط بصمت؛ كل حقل مجهول أو قيمة تغيّرت يُكتب في report،
 *   واختلاف qty عن stock يُحفظ ويُبلَّغ دون اختيار أحدهما (F15 يُحل في R4).
 * - seen: مجموعات SKU/Barcode مشتركة عبر منتجات المتجر الواحد.
 */
export function normalizeProductVariants(rawVariants, {
  fallbackPrice = 0, fallbackCost = 0, productId = null, state = null, seen = null, preserve = false, report = null,
} = {}) {
  let list = rawVariants;
  if (typeof list === 'string') list = list.split(/[,،\n]+/).map((x) => x.trim()).filter(Boolean);
  if (!Array.isArray(list)) return [];
  const seenSku = seen?.sku || new Set();
  const seenBarcode = seen?.barcode || new Set();

  // جمع SKU و Barcode من بقية منتجات نفس المشروع فقط (عزل كامل بين المشاريع)
  if (state && Array.isArray(state.menuItems)) {
    for (const prod of state.menuItems) {
      if (productId && prod.id === productId) continue;
      for (const v of prod.variants || []) {
        const s = String(v.sku || '').trim().toLowerCase();
        const b = String(v.barcode || '').trim().toLowerCase();
        if (s) seenSku.add(s);
        if (b) seenBarcode.add(b);
      }
    }
  }
  const text = (val, max) => (preserve ? String(val).trim() : String(val).trim().slice(0, max));

  return (preserve ? list : list.slice(0, 100))
    .map((raw, index) => {
      const v = typeof raw === 'string' ? { label: raw } : raw;
      const invalid = () => {
        if (!preserve) return null;
        throw Object.assign(new Error(`متغير غير صالح في المنتج (ترتيب ${index + 1}): بلا اسم أو خصائص`), { code: 'INVALID_VARIANT', statusCode: 400 });
      };
      if (!v || typeof v !== 'object' || Array.isArray(v)) return invalid();
      const attrs = (v.attributes && typeof v.attributes === 'object' && !Array.isArray(v.attributes))
        ? Object.fromEntries(Object.entries(v.attributes)
          .map(([k, val]) => [text(k, 40), text(val, 40)])
          .filter(([k, val]) => k && val && !UNSAFE_KEYS.has(k)))
        : {};
      if (!Object.keys(attrs).length) {
        if (v.size) attrs['المقاس'] = text(v.size, 40);
        if (v.color) attrs['اللون'] = text(v.color, 40);
      }
      const label = text(v.label || Object.values(attrs).join(' / '), 80);
      if (!label) return invalid();
      const sku = text(v.sku || '', 64);
      const barcode = text(v.barcode || '', 64);
      if (sku) {
        if (seenSku.has(sku.toLowerCase())) throw duplicateError('DUPLICATE_SKU', `رمز SKU مكرر داخل المشروع: ${sku}`);
        seenSku.add(sku.toLowerCase());
      }
      if (barcode) {
        if (seenBarcode.has(barcode.toLowerCase())) throw duplicateError('DUPLICATE_BARCODE', `الباركود مكرر داخل المشروع: ${barcode}`);
        seenBarcode.add(barcode.toLowerCase());
      }
      const out = {
        id: v.id || generateUUID(),
        sku,
        barcode,
        label,
        attributes: attrs,
        price: roundLYD(clampNonNegative(v.price != null ? v.price : fallbackPrice), 3),
        cost: roundLYD(clampNonNegative(v.cost != null ? v.cost : fallbackCost), 3),
        stock: roundLYD(clampNonNegative(v.stock != null ? v.stock : 0), 3),
        minStock: roundLYD(clampNonNegative(v.minStock != null ? v.minStock : 0), 3),
        img: preserve ? sanitizeImageUrl(v.img, '') : String(v.img || '').trim(),
        isActive: v.isActive !== false,
      };
      if (!preserve) return out;

      for (const f of VARIANT_OPTIONAL_FIELDS) if (Object.hasOwn(v, f)) out[f] = v[f];
      if (Object.hasOwn(v, 'image')) out.image = sanitizeImageUrl(v.image, '');
      const note = (entry) => report?.push({ productId, variantId: out.id, ...entry });
      for (const [field, value] of Object.entries(v)) {
        if (UNSAFE_KEYS.has(field)) {
          note({ kind: 'UNSAFE_FIELD_REJECTED', field });
        } else if (!Object.hasOwn(out, field)) {
          out[field] = value;
          note({ kind: 'UNKNOWN_FIELD', field });
        } else if (JSON.stringify(out[field]) !== JSON.stringify(value)) {
          note({ kind: 'VALUE_CHANGED', field, from: value, to: out[field] });
        }
      }
      if (v.qty != null && Number(v.qty) !== Number(v.stock ?? 0)) note({ kind: 'STOCK_MISMATCH', stock: out.stock, qty: v.qty });
      return out;
    })
    .filter(Boolean);
}

export function findProductVariant(state, variantId, productId = null) {
  for (const p of state.menuItems || []) {
    if (productId && p.id !== productId) continue;
    const v = (p.variants || []).find((x) => x.id === variantId);
    if (v) return { product: p, variant: v };
  }
  return null;
}

export function recordVariantStockMovement(state, { productId = null, variantId, type = 'adjustment', qtyDelta = 0, unitCost = 0, referenceType = '', referenceId = null, idempotencyKey = '', note = '' }) {
  if (!Array.isArray(state.variantMovements)) state.variantMovements = [];
  if (idempotencyKey) {
    const existing = state.variantMovements.find((m) => m.idempotencyKey === idempotencyKey);
    if (existing) {
      const found = findProductVariant(state, variantId, productId);
      return { skipped: true, movement: existing, variant: found?.variant || null, lowStockAlert: null };
    }
  }
  const found = findProductVariant(state, variantId, productId);
  if (!found) {
    const err = new Error('المتغير غير موجود');
    err.statusCode = 404;
    throw err;
  }
  assertDefaultWarehouseNotFrozenByAudit(state, { variantId: found.variant.id, referenceType });
  const { product, variant } = found;
  const delta = roundLYD(Number(qtyDelta) || 0, 3);
  const nextStock = roundLYD(Math.max(0, (Number(variant.stock) || 0) + delta), 3);
  variant.stock = nextStock;

  const movement = {
    id: generateUUID(),
    productId: product.id,
    variantId: variant.id,
    type,
    qtyDelta: delta,
    balanceAfter: nextStock,
    unitCost: roundLYD(clampNonNegative(unitCost || variant.cost || product.unitCost), 3),
    referenceType: String(referenceType || ''),
    referenceId: referenceId || null,
    idempotencyKey: idempotencyKey || null,
    note: String(note || '').trim().slice(0, 200),
    createdAt: new Date().toISOString(),
  };
  state.variantMovements.unshift(movement);
  syncDefaultWarehouseRevisionAfterMovement(state, { variantId: variant.id, newQty: nextStock, referenceType });
  const lowStockAlert = nextStock <= (Number(variant.minStock) || 0)
    ? { productId: product.id, variantId: variant.id, name: `${product.name} (${variant.label})`, stock: nextStock, minStock: variant.minStock }
    : null;
  return { skipped: false, movement, variant, lowStockAlert };
}

export function adjustVariantStock(state, { productId = null, variantId, newQty, note = 'جرد وتعديل رصيد متغير' }) {
  const found = findProductVariant(state, variantId, productId);
  if (!found) {
    const err = new Error('المتغير غير موجود');
    err.statusCode = 404;
    throw err;
  }
  const targetQty = roundLYD(clampNonNegative(newQty), 3);
  const delta = roundLYD(targetQty - (Number(found.variant.stock) || 0), 3);
  return recordVariantStockMovement(state, {
    productId: found.product.id,
    variantId: found.variant.id,
    type: 'adjustment',
    qtyDelta: delta,
    unitCost: found.variant.cost,
    referenceType: 'audit',
    note,
  });
}

export function restoreVariantLineItem(state, order, { variantId, qty, reason = 'return_in', returnKey = '' }) {
  if (!order || !order.id) throw new Error('الطلبية غير صالحة');
  const qtyNum = roundLYD(Math.max(0, Number(qty) || 0), 3);
  if (qtyNum <= 0) throw new Error('كمية المرتجع يجب أن تكون أكبر من صفر');
  const line = (order.lineItems || []).find((li) => li.variantId === variantId);
  if (!line) throw new Error('المتغير غير مرتبط بهذه الطلبية');
  if (qtyNum > Number(line.qty || 0)) throw new Error('كمية المرتجع تتجاوز الكمية المباعة لهذا المتغير');
  return recordVariantStockMovement(state, {
    productId: line.productId,
    variantId,
    type: reason === 'return_in' ? 'return_in' : 'cancel_restore',
    qtyDelta: qtyNum,
    unitCost: line.unitCost,
    referenceType: 'order',
    referenceId: order.id,
    idempotencyKey: returnKey || `variant_partial_return:${order.id}:${variantId}:${qtyNum}`,
    note: `مرتجع جزئي لمتغير (${line.variantLabel || variantId}) من الطلبية ${order.orderNo || order.id}`,
  });
}

/**
 * حساب فروقات المصالحة التاريخية للمخزون دون تعديل الأرصدة القائمة (STEP 81A)
 * يثبت لكل صنف أن: currentQty === SUM(inventoryMovements.qtyDelta) + openingReconciliationDelta
 */
export function computeHistoricalReconciliationDelta(state = {}) {
  const items = Array.isArray(state?.inventory) ? state.inventory : [];
  const movements = Array.isArray(state?.inventoryMovements) ? state.inventoryMovements : [];
  const sumByItem = new Map();
  for (const m of movements) {
    if (!m || !m.inventoryItemId) continue;
    const prev = sumByItem.get(m.inventoryItemId) || 0;
    sumByItem.set(m.inventoryItemId, roundLYD(prev + (Number(m.qtyDelta) || 0), 4));
  }

  let itemsWithHistoricalDelta = 0;
  let maxDiscrepancy = 0;
  const rows = items.map((item) => {
    const currentQty = roundLYD(Number(item.qty) || 0, 4);
    const movementsSum = roundLYD(sumByItem.get(item.id) || 0, 4);
    const openingReconciliationDelta = roundLYD(currentQty - movementsSum, 4);
    const reconstructedQty = roundLYD(movementsSum + openingReconciliationDelta, 4);
    const discrepancy = roundLYD(Math.abs(currentQty - reconstructedQty), 4);
    if (openingReconciliationDelta !== 0) itemsWithHistoricalDelta += 1;
    if (discrepancy > maxDiscrepancy) maxDiscrepancy = discrepancy;
    return {
      inventoryItemId: item.id,
      name: item.name || '',
      currentQty,
      movementsSum,
      openingReconciliationDelta,
      reconstructedQty,
      discrepancy,
    };
  });

  return {
    items: rows,
    totalItems: rows.length,
    itemsWithHistoricalDelta,
    maxDiscrepancy,
    balanced: maxDiscrepancy === 0,
  };
}

// ======================== STEP 97A: بطاقة المتغير ودورة الحجز الـ 6 والراكد/المقاسات اليتيمة ========================

function createVariantLifecycleError(code, message, statusCode = 400, extra = {}) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  err.status = statusCode;
  Object.assign(err, extra);
  return err;
}

/**
 * حساب حجوزات المتغيرات وملخص الرصيد (sellableOnHand / inactiveOnHand / totalOnHand)
 * يضمن دائماً: totalOnHand === sellableOnHand + inactiveOnHand (100%)
 */
export function computeVariantReservations(state, { variantId = null, productId = null } = {}) {
  const reservations = Array.isArray(state?.variantReservations) ? state.variantReservations : [];
  const orders = Array.isArray(state?.orders) ? state.orders : [];
  const byVariant = {};
  const activeReservations = [];

  // 1) الحجوزات الصريحة النشطة في state.variantReservations
  const explicitOrderVariantKeys = new Set();
  for (const r of reservations) {
    if (!r || r.status !== 'active') continue;
    if (variantId && r.variantId !== variantId) continue;
    if (productId && r.productId !== productId) continue;
    const qty = roundLYD(Math.max(0, Number(r.qty) || 0), 4);
    if (qty <= 0) continue;
    if (r.orderId) explicitOrderVariantKeys.add(`${r.orderId}:${r.variantId}`);
    activeReservations.push(r);
    byVariant[r.variantId] = roundLYD((byVariant[r.variantId] || 0) + qty, 4);
  }

  // 2) الحجوزات الضمنية من الطلبيات المفتوحة غير المسلّمة (دون ازدواج مع الحجوزات الصريحة)
  const openStatuses = new Set(['new', 'pending', 'confirmed', 'preparing', 'ready', 'shipped']);
  for (const ord of orders) {
    if (!ord || ord.stockDeducted || !openStatuses.has(String(ord.status || '').toLowerCase())) continue;
    for (const li of ord.lineItems || []) {
      if (!li || !li.variantId) continue;
      if (variantId && li.variantId !== variantId) continue;
      if (productId && li.productId !== productId) continue;
      if (explicitOrderVariantKeys.has(`${ord.id}:${li.variantId}`)) continue;
      const qty = roundLYD(Math.max(0, Number(li.qty) || 0), 4);
      if (qty <= 0) continue;
      byVariant[li.variantId] = roundLYD((byVariant[li.variantId] || 0) + qty, 4);
    }
  }

  // 3) حساب sellableOnHand / inactiveOnHand / totalOnHand بدقة 100%
  let sellableOnHand = 0;
  let inactiveOnHand = 0;
  const variantBreakdown = [];

  for (const prod of state?.menuItems || []) {
    if (productId && prod.id !== productId) continue;
    for (const v of prod?.variants || []) {
      if (!v || !v.id) continue;
      if (variantId && v.id !== variantId) continue;
      const onHand = roundLYD(Math.max(0, Number(v.stock ?? v.stock_qty ?? 0)), 4);
      const reserved = roundLYD(byVariant[v.id] || 0, 4);
      const isActive = v.isActive !== false;
      if (isActive) sellableOnHand = roundLYD(sellableOnHand + onHand, 4);
      else inactiveOnHand = roundLYD(inactiveOnHand + onHand, 4);

      variantBreakdown.push({
        productId: prod.id,
        productName: prod.name,
        variantId: v.id,
        label: v.label || v.sku || v.id,
        sku: v.sku || '',
        barcode: v.barcode || '',
        isActive,
        qtyOnHand: onHand,
        qtyReserved: reserved,
        availableToSell: isActive ? roundLYD(Math.max(0, onHand - reserved), 4) : 0,
      });
    }
  }

  const totalOnHand = roundLYD(sellableOnHand + inactiveOnHand, 4);
  const totalReserved = roundLYD(Object.values(byVariant).reduce((s, q) => s + q, 0), 4);

  return {
    byVariant,
    activeReservations,
    variantBreakdown,
    sellableOnHand,
    inactiveOnHand,
    totalOnHand,
    totalReserved,
  };
}

/**
 * حجز كمية من متغير منتج مع منع الحجز المكرر (409 DUPLICATE_RESERVATION_KEY) ومنع بيع القطعة الأخيرة (409 OUT_OF_STOCK_LAST_UNIT)
 */
export function reserveVariantStock(state, {
  variantId,
  productId = null,
  qty = 1,
  orderId = null,
  idempotencyKey = '',
  note = '',
} = {}) {
  state.variantReservations = Array.isArray(state.variantReservations) ? state.variantReservations : [];
  const cleanIdem = String(idempotencyKey || '').trim();
  if (cleanIdem && state.variantReservations.some((r) => r.idempotencyKey === cleanIdem)) {
    throw createVariantLifecycleError(
      'DUPLICATE_RESERVATION_KEY',
      'مفتاح منع التكرار للحجز مستخدم مسبقاً',
      409
    );
  }

  const found = findProductVariant(state, variantId, productId);
  if (!found) {
    throw createVariantLifecycleError('VARIANT_NOT_FOUND', 'المتغير غير موجود', 404);
  }
  const { product, variant } = found;
  if (variant.isActive === false) {
    throw createVariantLifecycleError('VARIANT_INACTIVE', 'لا يمكن الحجز من متغير معطّل', 409);
  }

  const reqQty = roundLYD(Number(qty), 4);
  if (!Number.isFinite(reqQty) || reqQty <= 0) {
    throw createVariantLifecycleError('INVALID_RESERVATION_QTY', 'كمية الحجز يجب أن تكون أكبر من صفر', 400);
  }

  const summary = computeVariantReservations(state, { variantId: variant.id });
  const row = summary.variantBreakdown[0] || { qtyOnHand: 0, qtyReserved: 0, availableToSell: 0 };
  if (reqQty > row.availableToSell) {
    throw createVariantLifecycleError(
      'OUT_OF_STOCK_LAST_UNIT',
      `الكمية المتاحة للبيع (${row.availableToSell}) غير كافية لحجز ${reqQty} من المتغير ${variant.label || variant.id}`,
      409,
      { availableToSell: row.availableToSell, qtyOnHand: row.qtyOnHand, qtyReserved: row.qtyReserved }
    );
  }

  const now = new Date().toISOString();
  const reservation = {
    id: generateUUID(),
    productId: product.id,
    variantId: variant.id,
    orderId: orderId ? String(orderId).trim() : null,
    qty: reqQty,
    status: 'active',
    idempotencyKey: cleanIdem || null,
    note: String(note || '').trim().slice(0, 200),
    createdAt: now,
    updatedAt: now,
  };
  state.variantReservations.unshift(reservation);

  return {
    reservation,
    summary: computeVariantReservations(state, { variantId: variant.id }),
  };
}

/**
 * تحرير أو استهلاك حجز متغير قائم (بمنع التحرير/الخصم المكرر)
 */
export function releaseVariantReservation(state, {
  reservationId = null,
  variantId = null,
  orderId = null,
  consume = false,
  idempotencyKey = '',
  note = '',
} = {}) {
  state.variantReservations = Array.isArray(state.variantReservations) ? state.variantReservations : [];
  let res = null;
  if (reservationId) {
    res = state.variantReservations.find((r) => r.id === reservationId);
  } else if (variantId && orderId) {
    res = state.variantReservations.find((r) => r.variantId === variantId && r.orderId === orderId && r.status === 'active');
  } else if (variantId) {
    res = state.variantReservations.find((r) => r.variantId === variantId && r.status === 'active');
  }

  if (!res) {
    throw createVariantLifecycleError('RESERVATION_NOT_FOUND', 'سجل الحجز غير موجود', 404);
  }

  if (res.status !== 'active') {
    return {
      skipped: true,
      reservation: res,
      summary: computeVariantReservations(state, { variantId: res.variantId }),
    };
  }

  const now = new Date().toISOString();
  if (consume) {
    const movIdem = String(idempotencyKey || '').trim() || `var_consume:${res.id}`;
    recordVariantStockMovement(state, {
      productId: res.productId,
      variantId: res.variantId,
      type: 'order_out',
      qtyDelta: -res.qty,
      referenceType: 'reservation_consume',
      referenceId: res.orderId || res.id,
      idempotencyKey: movIdem,
      note: note || `تسليم واستهلاك حجز متغير (${res.id})`,
    });
    res.status = 'consumed';
  } else {
    res.status = 'released';
  }
  res.updatedAt = now;
  if (note) res.note = String(note).trim().slice(0, 200);

  return {
    skipped: false,
    reservation: res,
    summary: computeVariantReservations(state, { variantId: res.variantId }),
  };
}

/**
 * تفعيل أو تعطيل متغير مع رفض التعطيل بـ 409 VARIANT_HAS_ACTIVE_STOCK إذا كان لديه رصيد > 0 أو حجز نشط > 0
 */
export function setVariantStatus(state, { variantId, productId = null, isActive } = {}) {
  const found = findProductVariant(state, variantId, productId);
  if (!found) {
    throw createVariantLifecycleError('VARIANT_NOT_FOUND', 'المتغير غير موجود', 404);
  }
  const { product, variant } = found;
  const targetActive = Boolean(isActive);

  if (!targetActive) {
    const summary = computeVariantReservations(state, { variantId: variant.id });
    const row = summary.variantBreakdown[0] || { qtyOnHand: 0, qtyReserved: 0 };
    if (row.qtyOnHand > 0 || row.qtyReserved > 0) {
      throw createVariantLifecycleError(
        'VARIANT_HAS_ACTIVE_STOCK',
        `لا يمكن تعطيل المتغير "${variant.label || variant.id}" لوجود رصيد فعلي (${row.qtyOnHand}) أو حجز نشط (${row.qtyReserved})`,
        409,
        { qtyOnHand: row.qtyOnHand, qtyReserved: row.qtyReserved }
      );
    }
  }

  variant.isActive = targetActive;
  variant.updatedAt = new Date().toISOString();

  return {
    product: { id: product.id, name: product.name },
    variant,
    stockSummary: computeVariantReservations(state, { productId: product.id }),
  };
}

/**
 * بطاقة حركة ورصيد صنف أو متغير (Item / Variant Movement Card)
 */
export function getItemMovementCard(state, {
  inventoryItemId = null,
  variantId = null,
  productId = null,
  warehouseId = null,
  limit = 50,
  offset = 0,
} = {}) {
  const lim = Math.min(200, Math.max(1, Number(limit) || 50));
  const off = Math.max(0, Number(offset) || 0);

  if (variantId) {
    const found = findProductVariant(state, variantId, productId);
    if (!found) throw createVariantLifecycleError('VARIANT_NOT_FOUND', 'المتغير غير موجود', 404);
    const { product, variant } = found;
    const resSummary = computeVariantReservations(state, { variantId: variant.id });
    const row = resSummary.variantBreakdown[0] || { qtyOnHand: 0, qtyReserved: 0, availableToSell: 0 };
    const whBalances = (state.warehouseStockBalances || [])
      .filter((b) => b.variantId === variant.id && (!warehouseId || b.warehouseId === warehouseId));
    const allMovs = (state.variantMovements || []).filter((m) => m.variantId === variant.id);
    const unitCost = roundLYD(Number(variant.cost ?? variant.cost_lyd ?? product.unitCost ?? 0), 3);

    return {
      entityType: 'variant',
      product: { id: product.id, name: product.name, category: product.category || '' },
      variant: {
        id: variant.id,
        label: variant.label || '',
        sku: variant.sku || '',
        barcode: variant.barcode || '',
        price: roundLYD(Number(variant.price ?? product.price ?? 0), 3),
        cost: unitCost,
        isActive: variant.isActive !== false,
        attributes: variant.attributes || {},
        image: variant.image || product.image || null,
      },
      stock: {
        qtyOnHand: row.qtyOnHand,
        qtyReserved: row.qtyReserved,
        availableToSell: row.availableToSell,
        sellableOnHand: resSummary.sellableOnHand,
        inactiveOnHand: resSummary.inactiveOnHand,
        totalOnHand: resSummary.totalOnHand,
        assetValueLYD: roundLYD(row.qtyOnHand * unitCost, 3),
        warehouseBalances: whBalances,
      },
      movements: allMovs.slice(off, off + lim),
      pagination: { total: allMovs.length, limit: lim, offset: off },
    };
  }

  if (inventoryItemId) {
    const item = (state.inventory || []).find((i) => i.id === inventoryItemId);
    if (!item) throw createVariantLifecycleError('INVENTORY_ITEM_NOT_FOUND', 'الصنف المخزني غير موجود', 404);
    const whBalances = (state.warehouseStockBalances || [])
      .filter((b) => b.inventoryItemId === item.id && (!warehouseId || b.warehouseId === warehouseId));
    const allMovs = (state.inventoryMovements || []).filter((m) => m.inventoryItemId === item.id);
    const qtyOnHand = roundLYD(Number(item.qty || 0), 4);
    const unitCost = roundLYD(Number(item.unitCost || 0), 3);

    return {
      entityType: 'inventory_item',
      item: {
        id: item.id,
        name: item.name,
        sku: item.sku || '',
        barcode: item.barcode || '',
        unit: item.unit || 'قطعة',
        category: item.category || '',
        unitCost,
        min: roundLYD(Number(item.min || 0), 3),
      },
      stock: {
        qtyOnHand,
        qtyReserved: 0,
        availableToSell: qtyOnHand,
        sellableOnHand: qtyOnHand,
        inactiveOnHand: 0,
        totalOnHand: qtyOnHand,
        assetValueLYD: roundLYD(qtyOnHand * unitCost, 3),
        warehouseBalances: whBalances,
      },
      movements: allMovs.slice(off, off + lim),
      pagination: { total: allMovs.length, limit: lim, offset: off },
    };
  }

  throw createVariantLifecycleError('CARD_TARGET_REQUIRED', 'يجب تحديد inventoryItemId أو variantId لعرض بطاقة الصنف', 400);
}

/**
 * كشف الأصناف والمتغيرات الراكدة والمقاسات اليتيمة (Stagnant & Orphan Sizes Health)
 */
export function getStagnantItems(state, { stagnantDays = 45, orphanThresholdQty = 2, nowDate = todayISO() } = {}) {
  const days = Math.max(1, Number(stagnantDays) || 45);
  const orphanMax = Math.max(1, Number(orphanThresholdQty) || 2);
  const nowMs = new Date(`${String(nowDate).slice(0, 10)}T23:59:59Z`).getTime();
  const cutoffMs = nowMs - days * 86400000;

  const invMovs = Array.isArray(state?.inventoryMovements) ? state.inventoryMovements : [];
  const varMovs = Array.isArray(state?.variantMovements) ? state.variantMovements : [];

  const lastInvOut = new Map();
  for (const m of invMovs) {
    if (m.type !== 'order_out' && Number(m.qtyDelta) >= 0) continue;
    const t = new Date(m.createdAt || m.date || 0).getTime();
    if (Number.isFinite(t) && t > (lastInvOut.get(m.inventoryItemId) || 0)) {
      lastInvOut.set(m.inventoryItemId, t);
    }
  }

  const lastVarOut = new Map();
  for (const m of varMovs) {
    if (m.type !== 'order_out' && Number(m.qtyDelta) >= 0) continue;
    const t = new Date(m.createdAt || m.date || 0).getTime();
    if (Number.isFinite(t) && t > (lastVarOut.get(m.variantId) || 0)) {
      lastVarOut.set(m.variantId, t);
    }
  }

  const stagnantItems = [];
  let frozenCapitalLYD = 0;

  for (const item of state?.inventory || []) {
    const qty = roundLYD(Number(item.qty || 0), 4);
    if (qty <= 0) continue;
    const lastOut = lastInvOut.get(item.id) || 0;
    if (lastOut === 0 || lastOut < cutoffMs) {
      const valueLYD = roundLYD(qty * Number(item.unitCost || 0), 3);
      frozenCapitalLYD = roundLYD(frozenCapitalLYD + valueLYD, 3);
      stagnantItems.push({
        inventoryItemId: item.id,
        name: item.name,
        qty,
        unit: item.unit || 'قطعة',
        valueLYD,
        lastMovementAt: lastOut > 0 ? new Date(lastOut).toISOString() : null,
      });
    }
  }

  const stagnantVariants = [];
  const orphanSizeProducts = [];

  for (const prod of state?.menuItems || []) {
    const variants = Array.isArray(prod?.variants) ? prod.variants : [];
    if (!variants.length) continue;

    let outOfStockCount = 0;
    const lowOrphanVariants = [];

    for (const v of variants) {
      const qty = roundLYD(Number(v.stock ?? v.stock_qty ?? 0), 4);
      const cost = Number(v.cost ?? v.cost_lyd ?? prod.unitCost ?? 0);
      if (qty <= 0) {
        outOfStockCount += 1;
        continue;
      }
      if (qty <= orphanMax) {
        lowOrphanVariants.push({ variantId: v.id, label: v.label || v.sku || v.id, sku: v.sku || '', qty });
      }
      const lastOut = lastVarOut.get(v.id) || 0;
      if (lastOut === 0 || lastOut < cutoffMs) {
        const valueLYD = roundLYD(qty * cost, 3);
        frozenCapitalLYD = roundLYD(frozenCapitalLYD + valueLYD, 3);
        stagnantVariants.push({
          productId: prod.id,
          productName: prod.name,
          variantId: v.id,
          label: v.label || v.sku || v.id,
          sku: v.sku || '',
          isActive: v.isActive !== false,
          qty,
          valueLYD,
          lastMovementAt: lastOut > 0 ? new Date(lastOut).toISOString() : null,
        });
      }
    }

    // مقاسات يتيمة: منتج بمتغيرين فأكثر، نصفها على الأقل نافد وبقيت قطع قليلة من مقاسات متفرقة
    if (variants.length >= 2 && outOfStockCount >= Math.ceil(variants.length / 2) && lowOrphanVariants.length > 0) {
      orphanSizeProducts.push({
        productId: prod.id,
        productName: prod.name,
        totalVariants: variants.length,
        outOfStockVariants: outOfStockCount,
        remainingOrphanVariants: lowOrphanVariants,
      });
    }
  }

  const stockSummary = computeVariantReservations(state);

  return {
    stagnantDays: days,
    orphanThresholdQty: orphanMax,
    sellableOnHand: stockSummary.sellableOnHand,
    inactiveOnHand: stockSummary.inactiveOnHand,
    totalOnHand: stockSummary.totalOnHand,
    totalReserved: stockSummary.totalReserved,
    stagnantItems,
    stagnantVariants,
    orphanSizeProducts,
    stagnantCount: stagnantItems.length + stagnantVariants.length,
    orphanProductCount: orphanSizeProducts.length,
    frozenCapitalLYD,
  };
}
