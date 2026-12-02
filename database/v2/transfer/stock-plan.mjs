// مخطّط ترحيل الكتالوج والمخزون والحجوزات من v1 إلى v2 (R2-02 §10، R4-07). دالة نقية بلا قاعدة.

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

export function normDigits(s) {
  return String(s ?? '').replace(/[٠-٩۰-۹]/g, (ch) => AR_DIGITS[ch] ?? ch);
}

export function normCode(s) {
  const v = normDigits(s).trim().toUpperCase();
  return v || null;
}

export function normPhone(s) {
  const v = normDigits(s).trim().replace(/[\s().-]/g, '').replace(/^00/, '+');
  return /^\+?[0-9]{7,15}$/.test(v) ? v : null;
}

/** تخطيط ترحيل مشروع v1 واحد: إما {status:'stopped', reasons} أو {status:'ready', catalog, opening, customers, reservations, report}. */
export function planStock(v1Project) {
  const reasons = [];
  const report = [];
  const skuSeen = new Map();
  const bcSeen = new Map();
  const invById = new Map((v1Project.inventory_items ?? []).map((x) => [x.id, x]));
  const balByVar = new Map((v1Project.warehouse_stock_balances ?? []).map((x) => [x.variant_id, x]));
  const prodById = new Map((v1Project.products ?? []).map((x) => [x.id, x]));

  // 1) فحص S1 (SKU مكرر بعد التطبيع) وS2 (باركود مكرر بعد التطبيع)
  for (const v of v1Project.product_variants ?? []) {
    const sku = normCode(v.sku);
    if (sku) {
      if (skuSeen.has(sku)) reasons.push({ code: 'S1_DUPLICATE_SKU', sku, variants: [skuSeen.get(sku), v.id] });
      else skuSeen.set(sku, v.id);
    }
    const bc = normCode(v.barcode);
    if (bc) {
      if (bcSeen.has(bc)) reasons.push({ code: 'S2_DUPLICATE_BARCODE', barcode: bc, variants: [bcSeen.get(bc), v.id] });
      else bcSeen.set(bc, v.id);
    }
  }
  if (reasons.length > 0) {
    return { status: 'stopped', projectId: v1Project.id, reasons };
  }

  // 2) الكتالوج + الافتتاحي (S3، S4، S7)
  const catalog = [];
  const opening = [];
  const availableByVar = new Map();
  const handledInv = new Set();

  for (const v of v1Project.product_variants ?? []) {
    const pr = prodById.get(v.product_id) ?? { name: v.label || 'صنف', unit: 'قطعة', price: v.price ?? 0 };
    const mat = invById.get(v.id);
    const kind = mat ? 'material' : 'goods';
    if (mat) handledInv.add(mat.id);

    catalog.push({
      v1VariantId: v.id,
      kind,
      name: mat ? mat.name : pr.name,
      unit: mat ? (mat.unit || 'قطعة') : (pr.unit || 'قطعة'),
      price: v.price ?? pr.price ?? 0,
      sku: normCode(v.sku),
      label: v.label || null,
      barcodes: normCode(v.barcode) ? [normCode(v.barcode)] : [],
    });

    // S3: فحص تعارض حقول الكمية الأربع + رصيد المخزن (لا يُختار أحدها بصمت)
    const wb = balByVar.get(v.id);
    const qtyFields = {};
    for (const k of ['stock', 'qty', 'stock_qty', 'qty_on_hand']) {
      if (v[k] !== undefined && v[k] !== null) qtyFields[k] = Number(v[k]);
    }
    if (wb && wb.qty !== undefined && wb.qty !== null) qtyFields.warehouse_balance = Number(wb.qty);
    const distinctQtys = [...new Set(Object.values(qtyFields))];
    if (distinctQtys.length > 1) {
      report.push({ code: 'S3_QTY_CONFLICT', variantId: v.id, quantities: qtyFields, action: 'opening_count_required' });
      availableByVar.set(v.id, 0);
      continue;
    }

    const agreedQty = distinctQtys.length === 1 ? distinctQtys[0] : 0;
    if (agreedQty <= 0) {
      availableByVar.set(v.id, 0);
      continue;
    }

    // S4: التكلفة من متوسط المخزن ثم المرجعية؛ الصفر أو الغائب ⇒ سطر «تكلفة مطلوبة» ولا يُفترض صفر
    const avgCost = wb && Number(wb.avg_cost) > 0 ? Number(wb.avg_cost) : null;
    const refCost = Number(v.reference_cost) > 0 ? Number(v.reference_cost) : (mat && Number(mat.cost) > 0 ? Number(mat.cost) : null);
    const unitCost = avgCost ?? refCost;
    if (unitCost === null || unitCost <= 0) {
      report.push({ code: 'S4_COST_REQUIRED', variantId: v.id, qty: agreedQty, action: 'cost_required' });
      availableByVar.set(v.id, 0);
      continue;
    }

    opening.push({ v1VariantId: v.id, qty: agreedQty, cost: unitCost, value: Number((agreedQty * unitCost).toFixed(3)) });
    availableByVar.set(v.id, agreedQty);
  }

  // مواد خام مستقلة في inventory_items لم تكن مشتركة مع متغير (S7)
  for (const inv of v1Project.inventory_items ?? []) {
    if (handledInv.has(inv.id)) continue;
    catalog.push({
      v1VariantId: inv.id,
      kind: 'material',
      name: inv.name,
      unit: inv.unit || 'قطعة',
      price: 0,
      sku: null,
      label: null,
      barcodes: [],
    });
    const q = Number(inv.qty ?? 0);
    const cost = Number(inv.cost ?? 0);
    if (q > 0 && cost > 0) {
      opening.push({ v1VariantId: inv.id, qty: q, cost, value: Number((q * cost).toFixed(3)) });
      availableByVar.set(inv.id, q);
    } else if (q > 0) {
      report.push({ code: 'S4_COST_REQUIRED', variantId: inv.id, qty: q, action: 'cost_required' });
      availableByVar.set(inv.id, 0);
    }
  }

  // 3) الحجوزات: حذف مرآة orders (S6)، دمج الهاتف المكرر في زبون واحد، والزائد عن الموجود waitlisted بالأقدم أولاً (S5)
  const bookingIds = new Set((v1Project.bookings ?? []).map((b) => b.id));
  const rawRes = [
    ...(v1Project.bookings ?? []).filter((b) => b.status === 'open'),
    ...(v1Project.orders ?? []).filter((o) => o.status === 'open' && !bookingIds.has(o.booking_id)),
  ];
  // ترتيب الأقدم أولاً (created_at ASC, id ASC)
  rawRes.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));

  const customersByPhone = new Map();
  const customers = [];
  const reservations = [];

  for (const r of rawRes) {
    const phone = normPhone(r.customer_phone);
    if (!phone) {
      report.push({ code: 'BAD_PHONE', bookingId: r.id });
      continue;
    }
    if (!customersByPhone.has(phone)) {
      const cu = { phone, name: String(r.customer_name || 'زبون').trim() };
      customersByPhone.set(phone, cu);
      customers.push(cu);
    }
    const avail = availableByVar.get(r.variant_id) ?? 0;
    const qty = Number(r.qty);
    if (avail >= qty) {
      availableByVar.set(r.variant_id, avail - qty);
      reservations.push({ v1Id: r.id, phone, v1VariantId: r.variant_id, qty, waitlist: false, createdAt: r.created_at });
    } else {
      reservations.push({ v1Id: r.id, phone, v1VariantId: r.variant_id, qty, waitlist: true, createdAt: r.created_at });
      report.push({ code: 'S5_WAITLISTED_EXCESS', bookingId: r.id, variantId: r.variant_id, qty, available: avail });
    }
  }

  // 4) S8: بضاعة عند مندوب ⇒ مؤجل إلى R6 بلا أثر
  for (const g of v1Project.courier_goods ?? []) {
    report.push({ code: 'S8_DEFERRED_TO_R6', courier: g.courier_name, variantId: g.variant_id, qty: g.qty });
  }

  return { status: 'ready', projectId: v1Project.id, catalog, opening, customers, reservations, report };
}
