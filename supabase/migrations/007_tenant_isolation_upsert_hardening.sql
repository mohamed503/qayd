-- ==============================================================================
-- مشروعي من بيتي (Mashroui Min Beiti) — Migration 007: Tenant Isolation & UPSERT Hardening
-- الهدف (STEP 04 / MBV5-P0-01):
--   1. تقييد قيود idempotency_key بنطاق project_id في inventory_movements و financial_ledger.
--   2. فحص استباقي داخل save_tenant_snapshot_atomic لمنع أي تصادم معرّفات عابر للمشاريع
--      (TENANT_ISOLATION_VIOLATION) بالاعتماد على فهرس المفتاح الأساسي id (Tier S).
--   3. إضافة شرط WHERE <table>.project_id = p_project_id لجميع أوامر
--      ON CONFLICT (id) DO UPDATE الـ 14 كخط دفاع ثانٍ داخل PostgreSQL.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. تقييد idempotency_key بنطاق المشروع (استبدال القيد العالمي بقيد مركب جزئي)
-- ------------------------------------------------------------------------------
ALTER TABLE public.inventory_movements
  DROP CONSTRAINT IF EXISTS inventory_movements_idempotency_key_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_movements_project_idempotency
  ON public.inventory_movements (project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.financial_ledger
  DROP CONSTRAINT IF EXISTS financial_ledger_idempotency_key_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_ledger_project_idempotency
  ON public.financial_ledger (project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 2. تحصين save_tenant_snapshot_atomic ضد تعديل صفوف مشروع آخر عبر ON CONFLICT (id)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_tenant_snapshot_atomic(
  p_project_id UUID,
  p_snapshot JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_owner UUID;
  v_requested_owner UUID;
  v_owner_id UUID;
  v_sup_ids UUID[];
  v_inv_ids UUID[];
  v_prod_ids UUID[];
  v_cust_ids UUID[];
  v_ord_ids UUID[];
  v_pur_ids UUID[];
  v_mov_ids UUID[];
  v_inv_doc_ids UUID[];
  v_pay_ids UUID[];
  v_ret_ids UUID[];
  v_exp_ids UUID[];
  v_bal_ids UUID[];
  v_ldg_ids UUID[];
  v_cmp_ids UUID[];
  v_aud_ids UUID[];
  v_bad_id TEXT;
  v_cross_tenant_id UUID;
BEGIN
  -- 1. تحقق دفاعي صريح داخل الدالة: محصور بدور service_role حصراً
  PERFORM public.assert_service_role_caller('save_tenant_snapshot_atomic');

  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_UUID: p_project_id is required';
  END IF;
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_SNAPSHOT: p_snapshot must be a JSON object';
  END IF;

  -- التحقق من عدم العبث بملكية مشروع قائم (منع تعديل مشروع مستخدم آخر أو سرقة ملكيته)
  SELECT owner_id INTO v_existing_owner FROM public.projects WHERE id = p_project_id;
  v_requested_owner := CASE
    WHEN public.is_valid_uuid(p_snapshot->>'ownerId') THEN (p_snapshot->>'ownerId')::UUID
    ELSE NULL
  END;

  IF v_existing_owner IS NOT NULL AND v_requested_owner IS NOT NULL AND v_existing_owner <> v_requested_owner THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.project_members pm
      WHERE pm.project_id = p_project_id AND pm.user_id = v_requested_owner
    ) AND NOT EXISTS (
      SELECT 1 FROM public.platform_admins pa
      WHERE pa.user_id = v_requested_owner
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN: caller is not owner or member of target project %', p_project_id;
    END IF;
  END IF;

  -- التحقق الصارم من أن جميع المعرّفات في اللقطة هي UUID صالحة
  SELECT bad_id INTO v_bad_id FROM (
    SELECT x->>'id' AS bad_id FROM jsonb_array_elements(COALESCE(p_snapshot->'suppliers', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'inventory', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'bookings', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'purchases', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'inventoryMovements', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'invoices', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'payments', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'returns', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'expenses', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'balanceItems', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'ledger', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'campaigns', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
    UNION ALL
    SELECT x->>'id' FROM jsonb_array_elements(COALESCE(p_snapshot->'auditLog', '[]'::jsonb)) x WHERE NOT public.is_valid_uuid(x->>'id')
  ) t LIMIT 1;

  IF v_bad_id IS NOT NULL THEN
    RAISE EXCEPTION 'INVALID_UUID: non-UUID identifier rejected: %', v_bad_id;
  END IF;

  -- تجميع قوائم المعرّفات النشطة
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_sup_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'suppliers', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_inv_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'inventory', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_prod_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_cust_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'customers', '[]'::jsonb)) x WHERE public.is_valid_uuid(x->>'id');
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_ord_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'bookings', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_pur_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'purchases', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_mov_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'inventoryMovements', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_inv_doc_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'invoices', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_pay_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'payments', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_ret_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'returns', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_exp_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'expenses', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_bal_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'balanceItems', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_ldg_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'ledger', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_cmp_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'campaigns', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_aud_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'auditLog', '[]'::jsonb)) x;

  -- فحص استباقي لعزل المشاريع: رفض أي معرّف يعود لمشروع آخر قبل أي تعديل (يستخدم فهرس PK)
  SELECT cross_id INTO v_cross_tenant_id FROM (
    SELECT id AS cross_id FROM public.suppliers WHERE id = ANY(v_sup_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.inventory_items WHERE id = ANY(v_inv_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.products WHERE id = ANY(v_prod_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.customers WHERE id = ANY(v_cust_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.orders WHERE id = ANY(v_ord_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.purchases WHERE id = ANY(v_pur_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.inventory_movements WHERE id = ANY(v_mov_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.invoices WHERE id = ANY(v_inv_doc_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.payments WHERE id = ANY(v_pay_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.sales_returns WHERE id = ANY(v_ret_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.expenses WHERE id = ANY(v_exp_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.balance_items WHERE id = ANY(v_bal_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.financial_ledger WHERE id = ANY(v_ldg_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.marketing_campaigns WHERE id = ANY(v_cmp_ids) AND project_id <> p_project_id
    UNION ALL
    SELECT id FROM public.audit_logs WHERE id = ANY(v_aud_ids) AND project_id <> p_project_id
  ) ct LIMIT 1;

  IF v_cross_tenant_id IS NOT NULL THEN
    RAISE EXCEPTION 'TENANT_ISOLATION_VIOLATION: cross-tenant entity id % rejected for project %', v_cross_tenant_id, p_project_id;
  END IF;

  -- owner_id لا يُعدّل أبداً لمشروع قائم
  v_owner_id := COALESCE(v_existing_owner, v_requested_owner, p_project_id);

  INSERT INTO public.projects (
    id, owner_id, slug, name, category, stage, whatsapp_phone, description,
    return_policy, payment_methods, updated_at
  ) VALUES (
    p_project_id,
    v_owner_id,
    COALESCE(NULLIF(p_snapshot->>'storeSlug', ''), p_project_id::TEXT),
    COALESCE(NULLIF(p_snapshot->>'storeName', ''), 'مشروعي'),
    COALESCE(NULLIF(p_snapshot->>'selectedCategory', ''), 'sweets'),
    CASE WHEN (p_snapshot->>'selectedTrack') IN ('start', 'revive', 'scale') THEN p_snapshot->>'selectedTrack' ELSE 'start' END,
    COALESCE(p_snapshot->>'storePhone', ''),
    COALESCE(p_snapshot->>'storeDescription', ''),
    COALESCE(p_snapshot->>'storeReturnPolicy', 'يمكن الاستبدال خلال 24 ساعة في حال وجود خطأ في الطلب.'),
    COALESCE(p_snapshot->'storePaymentMethods', '["cod","mobicash","sadad"]'::jsonb),
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    slug = EXCLUDED.slug,
    name = EXCLUDED.name,
    category = EXCLUDED.category,
    stage = EXCLUDED.stage,
    whatsapp_phone = EXCLUDED.whatsapp_phone,
    description = EXCLUDED.description,
    return_policy = EXCLUDED.return_policy,
    payment_methods = EXCLUDED.payment_methods,
    updated_at = NOW();

  -- حذف السجلات القديمة بترتيب الأبناء قبل الآباء ومحصور بـ project_id = p_project_id
  DELETE FROM public.product_recipes WHERE project_id = p_project_id;
  DELETE FROM public.order_items WHERE project_id = p_project_id;
  DELETE FROM public.payments WHERE project_id = p_project_id AND NOT (id = ANY(v_pay_ids));
  DELETE FROM public.sales_returns WHERE project_id = p_project_id AND NOT (id = ANY(v_ret_ids));
  DELETE FROM public.invoices WHERE project_id = p_project_id AND NOT (id = ANY(v_inv_doc_ids));
  DELETE FROM public.orders WHERE project_id = p_project_id AND NOT (id = ANY(v_ord_ids));
  DELETE FROM public.inventory_movements WHERE project_id = p_project_id AND NOT (id = ANY(v_mov_ids));
  DELETE FROM public.purchases WHERE project_id = p_project_id AND NOT (id = ANY(v_pur_ids));
  DELETE FROM public.products WHERE project_id = p_project_id AND NOT (id = ANY(v_prod_ids));
  DELETE FROM public.inventory_items WHERE project_id = p_project_id AND NOT (id = ANY(v_inv_ids));
  DELETE FROM public.suppliers WHERE project_id = p_project_id AND NOT (id = ANY(v_sup_ids));
  DELETE FROM public.customers WHERE project_id = p_project_id AND NOT (id = ANY(v_cust_ids));
  DELETE FROM public.expenses WHERE project_id = p_project_id AND NOT (id = ANY(v_exp_ids));
  DELETE FROM public.balance_items WHERE project_id = p_project_id AND NOT (id = ANY(v_bal_ids));
  DELETE FROM public.financial_ledger WHERE project_id = p_project_id AND NOT (id = ANY(v_ldg_ids));
  DELETE FROM public.marketing_campaigns WHERE project_id = p_project_id AND NOT (id = ANY(v_cmp_ids));
  DELETE FROM public.audit_logs WHERE project_id = p_project_id AND NOT (id = ANY(v_aud_ids));

  -- الحفظ/التحديث بترتيب الآباء قبل الأبناء مع تقييد كل ON CONFLICT بـ project_id = p_project_id
  INSERT INTO public.suppliers (id, project_id, name, phone, city, notes, balance_lyd)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'name', ''), 'مورد'),
    COALESCE(x->>'phone', ''), COALESCE(x->>'city', ''), COALESCE(x->>'notes', ''), COALESCE((x->>'balance')::NUMERIC, 0)
  FROM jsonb_array_elements(COALESCE(p_snapshot->'suppliers', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, phone = EXCLUDED.phone, city = EXCLUDED.city, notes = EXCLUDED.notes, balance_lyd = EXCLUDED.balance_lyd
  WHERE public.suppliers.project_id = p_project_id;

  INSERT INTO public.inventory_items (id, project_id, supplier_id, name, unit, qty, min_qty, unit_cost_lyd, updated_at)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'supplierId') THEN (x->>'supplierId')::UUID ELSE NULL END,
    COALESCE(NULLIF(x->>'name', ''), 'صنف'), COALESCE(x->>'unit', 'قطعة'),
    GREATEST(0, COALESCE((x->>'qty')::NUMERIC, 0)), COALESCE((x->>'min')::NUMERIC, 5), GREATEST(0, COALESCE((x->>'unitCost')::NUMERIC, 0)), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'inventory', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    supplier_id = EXCLUDED.supplier_id, name = EXCLUDED.name, unit = EXCLUDED.unit, qty = EXCLUDED.qty, min_qty = EXCLUDED.min_qty, unit_cost_lyd = EXCLUDED.unit_cost_lyd, updated_at = NOW()
  WHERE public.inventory_items.project_id = p_project_id;

  INSERT INTO public.products (id, project_id, name, category, description, image_url, price_lyd, unit_cost_lyd, is_active, updated_at)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'name', ''), 'منتج'),
    COALESCE(x->>'category', 'عام'), COALESCE(x->>'desc', ''), COALESCE(x->>'img', ''),
    GREATEST(0, COALESCE((x->>'price')::NUMERIC, 0)), GREATEST(0, COALESCE((x->>'unitCost')::NUMERIC, 0)), COALESCE((x->>'isActive')::BOOLEAN, TRUE), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, category = EXCLUDED.category, description = EXCLUDED.description, image_url = EXCLUDED.image_url, price_lyd = EXCLUDED.price_lyd, unit_cost_lyd = EXCLUDED.unit_cost_lyd, is_active = EXCLUDED.is_active, updated_at = NOW()
  WHERE public.products.project_id = p_project_id;

  INSERT INTO public.product_recipes (project_id, product_id, inventory_item_id, qty_per_unit, unit)
  SELECT p_project_id, (p->>'id')::UUID, (r->>'inventoryItemId')::UUID, GREATEST(0.0001, COALESCE((r->>'qtyPerUnit')::NUMERIC, 1)), COALESCE(NULLIF(r->>'unit', ''), 'قطعة')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) p, jsonb_array_elements(COALESCE(p->'recipe', '[]'::jsonb)) r
  WHERE public.is_valid_uuid(r->>'inventoryItemId') AND EXISTS (SELECT 1 FROM public.inventory_items ii WHERE ii.id = (r->>'inventoryItemId')::UUID AND ii.project_id = p_project_id);

  INSERT INTO public.customers (id, project_id, customer_key, name, phone, city, address, segment, loyalty_points, marketing_opt_in, notes_json, updated_at)
  SELECT (x->>'id')::UUID, p_project_id, x->>'key', COALESCE(NULLIF(x->>'name', ''), 'زبونة'),
    COALESCE(x->>'phone', ''), COALESCE(x->>'city', ''), COALESCE(x->>'address', ''),
    CASE WHEN (x->>'segment') IN ('lead','new','repeat','vip','inactive') THEN x->>'segment' ELSE 'new' END,
    COALESCE((x->>'loyaltyPoints')::INT, 0), COALESCE((x->>'marketingOptIn')::BOOLEAN, FALSE), COALESCE(x->'notes', '{}'::jsonb), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'customers', '[]'::jsonb)) x
  WHERE public.is_valid_uuid(x->>'id')
  ON CONFLICT (id) DO UPDATE SET
    customer_key = EXCLUDED.customer_key, name = EXCLUDED.name, phone = EXCLUDED.phone, segment = EXCLUDED.segment, loyalty_points = EXCLUDED.loyalty_points, marketing_opt_in = EXCLUDED.marketing_opt_in, notes_json = EXCLUDED.notes_json, updated_at = NOW()
  WHERE public.customers.project_id = p_project_id;

  INSERT INTO public.orders (id, project_id, order_no, customer_name, customer_phone, items_text, delivery_address, courier_name, delivery_date, delivery_time, payment_method, status, subtotal_lyd, delivery_fee_lyd, total_lyd, paid_lyd, cogs_lyd, stock_deducted, stock_restored, invoiced, notes, updated_at)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'orderNo', ''), 'ORD-' || substr(x->>'id', 1, 8)),
    COALESCE(NULLIF(x->>'customer', ''), 'زبونة'), COALESCE(x->>'phone', ''), COALESCE(x->>'items', ''), COALESCE(x->>'address', ''), COALESCE(x->>'courier', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END,
    COALESCE(x->>'time', '16:00'), COALESCE(x->>'payMethod', 'cod'),
    CASE WHEN (x->>'status') IN ('pending','confirmed','preparing','ready','with_courier','delivered','cancelled','returned') THEN x->>'status' ELSE 'preparing' END,
    COALESCE((x->>'total')::NUMERIC, 0), COALESCE((x->>'deliveryFee')::NUMERIC, 0), COALESCE((x->>'total')::NUMERIC, 0) + COALESCE((x->>'deliveryFee')::NUMERIC, 0),
    COALESCE((x->>'paid')::NUMERIC, COALESCE((x->>'deposit')::NUMERIC, 0)), COALESCE((x->>'cogs')::NUMERIC, 0),
    COALESCE((x->>'stockDeducted')::BOOLEAN, FALSE), COALESCE((x->>'stockRestored')::BOOLEAN, FALSE), COALESCE((x->>'invoiced')::BOOLEAN, FALSE), COALESCE(x->>'notes', ''), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'bookings', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    order_no = EXCLUDED.order_no, customer_name = EXCLUDED.customer_name, customer_phone = EXCLUDED.customer_phone, items_text = EXCLUDED.items_text, delivery_address = EXCLUDED.delivery_address, courier_name = EXCLUDED.courier_name, delivery_date = EXCLUDED.delivery_date, delivery_time = EXCLUDED.delivery_time, payment_method = EXCLUDED.payment_method, status = EXCLUDED.status, subtotal_lyd = EXCLUDED.subtotal_lyd, delivery_fee_lyd = EXCLUDED.delivery_fee_lyd, total_lyd = EXCLUDED.total_lyd, paid_lyd = EXCLUDED.paid_lyd, cogs_lyd = EXCLUDED.cogs_lyd, stock_deducted = EXCLUDED.stock_deducted, stock_restored = EXCLUDED.stock_restored, invoiced = EXCLUDED.invoiced, notes = EXCLUDED.notes, updated_at = NOW()
  WHERE public.orders.project_id = p_project_id;

  INSERT INTO public.order_items (project_id, order_id, product_id, product_name, qty, unit_price_lyd, unit_cost_lyd, line_total_lyd)
  SELECT p_project_id, (o->>'id')::UUID,
    CASE WHEN public.is_valid_uuid(li->>'productId') AND EXISTS (SELECT 1 FROM public.products pr WHERE pr.id = (li->>'productId')::UUID AND pr.project_id = p_project_id) THEN (li->>'productId')::UUID ELSE NULL END,
    COALESCE(NULLIF(li->>'name', ''), 'منتج'), GREATEST(0.001, COALESCE((li->>'qty')::NUMERIC, 1)), GREATEST(0, COALESCE((li->>'unitPrice')::NUMERIC, 0)), GREATEST(0, COALESCE((li->>'unitCost')::NUMERIC, 0)), COALESCE((li->>'lineTotal')::NUMERIC, 0)
  FROM jsonb_array_elements(COALESCE(p_snapshot->'bookings', '[]'::jsonb)) o, jsonb_array_elements(COALESCE(o->'lineItems', '[]'::jsonb)) li;

  INSERT INTO public.purchases (id, project_id, supplier_id, supplier_name, inventory_item_id, item_name, qty, unit, unit_cost_lyd, total_cost_lyd, purchase_date, note)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'supplierId') AND EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = (x->>'supplierId')::UUID AND s.project_id = p_project_id) THEN (x->>'supplierId')::UUID ELSE NULL END,
    COALESCE(NULLIF(x->>'supplierName', ''), 'مورد عام'),
    CASE WHEN public.is_valid_uuid(x->>'inventoryItemId') AND EXISTS (SELECT 1 FROM public.inventory_items ii WHERE ii.id = (x->>'inventoryItemId')::UUID AND ii.project_id = p_project_id) THEN (x->>'inventoryItemId')::UUID ELSE NULL END,
    COALESCE(x->>'itemName', ''), GREATEST(0.0001, COALESCE((x->>'qty')::NUMERIC, 1)), COALESCE(x->>'unit', 'قطعة'), GREATEST(0, COALESCE((x->>'unitCost')::NUMERIC, 0)), GREATEST(0, COALESCE((x->>'totalCost')::NUMERIC, 0)),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END, COALESCE(x->>'note', '')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'purchases', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    supplier_name = EXCLUDED.supplier_name, qty = EXCLUDED.qty, unit_cost_lyd = EXCLUDED.unit_cost_lyd, total_cost_lyd = EXCLUDED.total_cost_lyd, purchase_date = EXCLUDED.purchase_date, note = EXCLUDED.note
  WHERE public.purchases.project_id = p_project_id;

  INSERT INTO public.inventory_movements (id, project_id, inventory_item_id, movement_type, qty_delta, unit_cost_lyd, reference_type, reference_id, idempotency_key, note)
  SELECT (x->>'id')::UUID, p_project_id, (x->>'inventoryItemId')::UUID,
    CASE WHEN (x->>'type') IN ('purchase_in','order_out','return_in','cancel_restore','adjustment') THEN x->>'type' ELSE 'adjustment' END,
    COALESCE((x->>'qtyDelta')::NUMERIC, 0), COALESCE((x->>'unitCost')::NUMERIC, 0), COALESCE(x->>'referenceType', ''),
    CASE WHEN public.is_valid_uuid(x->>'referenceId') THEN (x->>'referenceId')::UUID ELSE NULL END,
    NULLIF(x->>'idempotencyKey', ''), COALESCE(x->>'note', '')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'inventoryMovements', '[]'::jsonb)) x
  WHERE public.is_valid_uuid(x->>'inventoryItemId') AND EXISTS (SELECT 1 FROM public.inventory_items ii WHERE ii.id = (x->>'inventoryItemId')::UUID AND ii.project_id = p_project_id)
  ON CONFLICT (id) DO UPDATE SET
    qty_delta = EXCLUDED.qty_delta, unit_cost_lyd = EXCLUDED.unit_cost_lyd, note = EXCLUDED.note
  WHERE public.inventory_movements.project_id = p_project_id;

  INSERT INTO public.invoices (id, project_id, invoice_no, order_id, customer_name, customer_phone, item_summary, subtotal_lyd, delivery_fee_lyd, total_lyd, paid_lyd, cogs_lyd, pay_method, status, invoice_date)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'invoiceNo', ''), 'INV-' || substr(x->>'id', 1, 8)),
    CASE WHEN public.is_valid_uuid(x->>'orderId') AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = (x->>'orderId')::UUID AND o.project_id = p_project_id) THEN (x->>'orderId')::UUID ELSE NULL END,
    COALESCE(NULLIF(x->>'customer', ''), 'زبونة'), COALESCE(x->>'phone', ''), COALESCE(x->>'item', ''),
    COALESCE((x->>'subtotal')::NUMERIC, COALESCE((x->>'total')::NUMERIC, 0)), COALESCE((x->>'deliveryFee')::NUMERIC, 0),
    COALESCE((x->>'total')::NUMERIC, COALESCE((x->>'amount')::NUMERIC, 0)), COALESCE((x->>'paid')::NUMERIC, 0), COALESCE((x->>'cogs')::NUMERIC, 0),
    COALESCE(x->>'payMethod', 'cod'),
    CASE WHEN (x->>'status') IN ('unpaid','partial','paid','refunded','void') THEN x->>'status' ELSE 'unpaid' END,
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'invoices', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    invoice_no = EXCLUDED.invoice_no, customer_name = EXCLUDED.customer_name, customer_phone = EXCLUDED.customer_phone, item_summary = EXCLUDED.item_summary, subtotal_lyd = EXCLUDED.subtotal_lyd, delivery_fee_lyd = EXCLUDED.delivery_fee_lyd, total_lyd = EXCLUDED.total_lyd, paid_lyd = EXCLUDED.paid_lyd, cogs_lyd = EXCLUDED.cogs_lyd, pay_method = EXCLUDED.pay_method, status = EXCLUDED.status, invoice_date = EXCLUDED.invoice_date
  WHERE public.invoices.project_id = p_project_id;

  INSERT INTO public.payments (id, project_id, invoice_id, order_id, payment_type, method, amount_lyd, note, payment_date)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'invoiceId') AND EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = (x->>'invoiceId')::UUID AND inv.project_id = p_project_id) THEN (x->>'invoiceId')::UUID ELSE NULL END,
    CASE WHEN public.is_valid_uuid(x->>'orderId') AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = (x->>'orderId')::UUID AND o.project_id = p_project_id) THEN (x->>'orderId')::UUID ELSE NULL END,
    CASE WHEN (x->>'type') IN ('deposit','partial','final','refund') THEN x->>'type' ELSE 'partial' END,
    COALESCE(x->>'method', 'cod'), GREATEST(0.001, COALESCE((x->>'amount')::NUMERIC, 0.001)), COALESCE(x->>'note', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'payments', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    payment_type = EXCLUDED.payment_type, method = EXCLUDED.method, amount_lyd = EXCLUDED.amount_lyd, note = EXCLUDED.note, payment_date = EXCLUDED.payment_date
  WHERE public.payments.project_id = p_project_id;

  INSERT INTO public.sales_returns (id, project_id, order_id, invoice_id, amount_lyd, cogs_reversed_lyd, reason, return_date)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'orderId') AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = (x->>'orderId')::UUID AND o.project_id = p_project_id) THEN (x->>'orderId')::UUID ELSE NULL END,
    CASE WHEN public.is_valid_uuid(x->>'invoiceId') AND EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = (x->>'invoiceId')::UUID AND inv.project_id = p_project_id) THEN (x->>'invoiceId')::UUID ELSE NULL END,
    GREATEST(0.001, COALESCE((x->>'amount')::NUMERIC, 0.001)), COALESCE((x->>'cogsReversed')::NUMERIC, 0), COALESCE(x->>'reason', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'returns', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    amount_lyd = EXCLUDED.amount_lyd, cogs_reversed_lyd = EXCLUDED.cogs_reversed_lyd, reason = EXCLUDED.reason
  WHERE public.sales_returns.project_id = p_project_id;

  INSERT INTO public.expenses (id, project_id, title, category, amount_lyd, is_inventory_purchase, expense_date)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'title', ''), 'مصروف'), COALESCE(x->>'cat', COALESCE(x->>'category', 'أخرى')),
    GREATEST(0.001, COALESCE((x->>'amount')::NUMERIC, 0.001)), COALESCE((x->>'isInventoryPurchase')::BOOLEAN, FALSE),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'expenses', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title, category = EXCLUDED.category, amount_lyd = EXCLUDED.amount_lyd, is_inventory_purchase = EXCLUDED.is_inventory_purchase, expense_date = EXCLUDED.expense_date
  WHERE public.expenses.project_id = p_project_id;

  INSERT INTO public.balance_items (id, project_id, kind, party, amount_lyd, paid_lyd, due_date, note, status)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN (x->>'kind') IN ('receivable_debt','payable_debt','asset','liability') THEN x->>'kind' ELSE 'receivable_debt' END,
    COALESCE(NULLIF(x->>'party', ''), 'طرف'), GREATEST(0.001, COALESCE((x->>'amount')::NUMERIC, 0.001)), GREATEST(0, COALESCE((x->>'paid')::NUMERIC, 0)),
    CASE WHEN (x->>'dueDate') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'dueDate', 1, 10))::DATE ELSE NULL END,
    COALESCE(x->>'note', ''), CASE WHEN (x->>'status') IN ('open','partial','settled') THEN x->>'status' ELSE 'open' END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'balanceItems', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    party = EXCLUDED.party, amount_lyd = EXCLUDED.amount_lyd, paid_lyd = EXCLUDED.paid_lyd, due_date = EXCLUDED.due_date, note = EXCLUDED.note, status = EXCLUDED.status
  WHERE public.balance_items.project_id = p_project_id;

  INSERT INTO public.financial_ledger (id, project_id, entry_type, category, title, amount_lyd, direction, reference_type, reference_id, idempotency_key, entry_date)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN (x->>'entryType') IN ('revenue','cogs','opex','purchase','cash_in','cash_out','refund','debt_in','debt_out','asset','liability') THEN x->>'entryType' ELSE 'opex' END,
    COALESCE(x->>'category', 'عام'), COALESCE(NULLIF(x->>'title', ''), 'قيد مالي'), COALESCE((x->>'amount')::NUMERIC, 0),
    CASE WHEN (x->>'direction') IN ('credit','debit') THEN x->>'direction' ELSE 'debit' END, COALESCE(x->>'referenceType', ''),
    CASE WHEN public.is_valid_uuid(x->>'referenceId') THEN (x->>'referenceId')::UUID ELSE NULL END, NULLIF(x->>'idempotencyKey', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'ledger', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title, amount_lyd = EXCLUDED.amount_lyd, entry_date = EXCLUDED.entry_date
  WHERE public.financial_ledger.project_id = p_project_id;

  INSERT INTO public.marketing_campaigns (id, project_id, name, channel, spend_lyd, leads_count, orders_count, revenue_lyd, start_date)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'name', ''), 'حملة'), COALESCE(x->>'channel', 'فيسبوك'),
    COALESCE((x->>'spend')::NUMERIC, 0), COALESCE((x->>'leads')::INT, 0), COALESCE((x->>'orders')::INT, 0), COALESCE((x->>'revenue')::NUMERIC, 0),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'campaigns', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, channel = EXCLUDED.channel, spend_lyd = EXCLUDED.spend_lyd, leads_count = EXCLUDED.leads_count, orders_count = EXCLUDED.orders_count, revenue_lyd = EXCLUDED.revenue_lyd, start_date = EXCLUDED.start_date
  WHERE public.marketing_campaigns.project_id = p_project_id;

  INSERT INTO public.audit_logs (id, project_id, actor_role, action, entity_type, entity_id, details)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(x->>'actor', 'owner'), COALESCE(NULLIF(x->>'action', ''), 'ACTION'), COALESCE(NULLIF(x->>'entityType', ''), 'project'), COALESCE(x->>'entityId', ''), COALESCE(x->>'details', '')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'auditLog', '[]'::jsonb)) x
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.project_settings (project_id, dark_mode, doctor_case, tpl_filter, tpl_brand, tpl_product, active_challenge_level, demo_unlock_all, store_delivery_fee, calc, crm_meta, academy, trainer, completed_level_tasks, content_calendar, saved_products, cart, updated_at)
  VALUES (
    p_project_id, COALESCE((p_snapshot->>'darkMode')::BOOLEAN, FALSE), COALESCE(p_snapshot->>'doctorCase', 'ghost'), COALESCE(p_snapshot->>'tplFilter', 'all'),
    COALESCE(p_snapshot->>'tplBrand', ''), COALESCE(p_snapshot->>'tplProduct', ''), COALESCE((p_snapshot->>'activeChallengeLevel')::INT, 1),
    COALESCE((p_snapshot->>'demoUnlockAll')::BOOLEAN, FALSE), COALESCE((p_snapshot->>'storeDeliveryFee')::NUMERIC, 10),
    COALESCE(p_snapshot->'calc', '{}'::jsonb), COALESCE(p_snapshot->'crm', '{"notes":{},"done":{},"loyaltyPoints":{},"optIn":{},"referrals":[]}'::jsonb),
    COALESCE(p_snapshot->'academy', '{"open":null,"answers":{}}'::jsonb), COALESCE(p_snapshot->'trainer', '{"active":null,"round":0,"picks":[],"best":{}}'::jsonb),
    COALESCE(p_snapshot->'completedLevelTasks', '{}'::jsonb), COALESCE(p_snapshot->'contentCalendar', '[]'::jsonb), COALESCE(p_snapshot->'savedProducts', '[]'::jsonb),
    COALESCE(p_snapshot->'cart', '{}'::jsonb), NOW()
  )
  ON CONFLICT (project_id) DO UPDATE SET
    dark_mode = EXCLUDED.dark_mode, doctor_case = EXCLUDED.doctor_case, tpl_filter = EXCLUDED.tpl_filter, tpl_brand = EXCLUDED.tpl_brand, tpl_product = EXCLUDED.tpl_product,
    active_challenge_level = EXCLUDED.active_challenge_level, demo_unlock_all = EXCLUDED.demo_unlock_all, store_delivery_fee = EXCLUDED.store_delivery_fee,
    calc = EXCLUDED.calc, crm_meta = EXCLUDED.crm_meta, academy = EXCLUDED.academy, trainer = EXCLUDED.trainer, completed_level_tasks = EXCLUDED.completed_level_tasks,
    content_calendar = EXCLUDED.content_calendar, saved_products = EXCLUDED.saved_products, cart = EXCLUDED.cart, updated_at = NOW();

  RETURN jsonb_build_object('ok', TRUE, 'project_id', p_project_id, 'saved_at', NOW());
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. تأكيد قصر استدعاء save_tenant_snapshot_atomic على service_role فقط
-- ------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.save_tenant_snapshot_atomic(UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_tenant_snapshot_atomic(UUID, JSONB) FROM anon;
REVOKE ALL ON FUNCTION public.save_tenant_snapshot_atomic(UUID, JSONB) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.save_tenant_snapshot_atomic(UUID, JSONB) TO service_role;
