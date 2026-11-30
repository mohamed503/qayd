-- ==============================================================================
-- Migration 019 (STEP 78 — v2.9.1.1):
--   1. 43-Permission RBAC (permissions_json + default_permissions_for_role
--      + _has_project_permission_for_user + has_project_permission
--      + update_member_permissions_atomic) with REVOKE ALL FROM PUBLIC
--   2. Multi-Tenant Composite Unique Constraints & Same-Project Guards
--   3. LEGACY-QTY-MIGRATION-01: Full CREATE OR REPLACE bodies for
--      save_tenant_snapshot_atomic & save_tenant_variants_atomic (descriptive-only,
--      zero qty/stock_qty writes and zero movement mutations) + dedicated atomic
--      stock movement RPCs (apply_inventory_movement_atomic / apply_variant_movement_atomic)
--   4. Column-level UPDATE ACL on inventory_items & product_variants (no GUC)
--   5. Explicit DROP of all 32 legacy broad FOR ALL RLS policies + 128 granular
--      replacement policies (36 RPC-only + 92 operational CRUD)
-- ==============================================================================
BEGIN;

-- ------------------------------------------------------------------------------
-- 1. عمود permissions_json والقيود المركّبة متعددة المستأجرين
-- ------------------------------------------------------------------------------
ALTER TABLE public.project_members
  ADD COLUMN IF NOT EXISTS permissions_json JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_project_members_permissions_obj') THEN
    ALTER TABLE public.project_members
      ADD CONSTRAINT chk_project_members_permissions_obj CHECK (jsonb_typeof(permissions_json) = 'object');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_suppliers_project_id_id') THEN
    ALTER TABLE public.suppliers ADD CONSTRAINT uq_suppliers_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_purchase_invoices_project_id_id') THEN
    ALTER TABLE public.purchase_invoices ADD CONSTRAINT uq_purchase_invoices_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_purchase_invoices_proj_sup_id') THEN
    ALTER TABLE public.purchase_invoices ADD CONSTRAINT uq_purchase_invoices_proj_sup_id UNIQUE (project_id, supplier_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_inventory_items_project_id_id') THEN
    ALTER TABLE public.inventory_items ADD CONSTRAINT uq_inventory_items_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_product_variants_project_id_id') THEN
    ALTER TABLE public.product_variants ADD CONSTRAINT uq_product_variants_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_customers_project_id_id') THEN
    ALTER TABLE public.customers ADD CONSTRAINT uq_customers_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_products_project_id_id') THEN
    ALTER TABLE public.products ADD CONSTRAINT uq_products_project_id_id UNIQUE (project_id, id);
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. دوال الصلاحيات الـ 43 وفصل RLS عن الدوال الداخلية (REVOKE ALL FROM PUBLIC)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.default_permissions_for_role(p_role TEXT)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT CASE p_role
    WHEN 'manager' THEN '{
      "catalog.view": true, "catalog.manage": true,
      "customers.view": true, "customers.manage": true,
      "orders.view": true, "orders.create": true, "orders.manage": true, "orders.refund": true,
      "invoices.create": true, "payments.collect": true,
      "inventory.view": true, "inventory.edit_catalog": true, "inventory.receive": true, "inventory.adjust": true,
      "transfers.create": true, "transfers.approve": true,
      "audit.count": true,
      "procurement.view": true, "procurement.manage_suppliers": true, "procurement.return": true,
      "logistics.view": true, "logistics.manage_partners": true,
      "expenses.create": true,
      "marketing.view": true, "marketing.manage": true,
      "pos.sell": true, "pos.shift.open": true, "pos.shift.close_own": true, "pos.shift.close_any": true,
      "pos.discount": true, "pos.exchange": true
    }'::jsonb
    WHEN 'accountant' THEN '{
      "catalog.view": true,
      "customers.view": true,
      "orders.view": true, "orders.refund": true,
      "invoices.create": true, "payments.collect": true,
      "inventory.view": true,
      "audit.approve": true,
      "procurement.view": true, "procurement.return": true,
      "logistics.view": true, "logistics.settle": true,
      "reports.finance": true, "expenses.create": true,
      "journal.post": true, "journal.reverse": true,
      "payroll.view": true
    }'::jsonb
    WHEN 'staff' THEN '{
      "catalog.view": true,
      "customers.view": true, "customers.manage": true,
      "orders.view": true, "orders.create": true,
      "inventory.view": true,
      "pos.sell": true, "pos.shift.open": true, "pos.shift.close_own": true
    }'::jsonb
    ELSE '{}'::jsonb
  END;
$$;
REVOKE ALL ON FUNCTION public.default_permissions_for_role(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.default_permissions_for_role(TEXT) TO service_role;

-- دالة داخلية حصراً للـ RPCs (ممنوعة عن PUBLIC وanon وauthenticated)
CREATE OR REPLACE FUNCTION public._has_project_permission_for_user(
  p_project_id UUID,
  p_perm TEXT,
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_perms JSONB;
  v_defaults JSONB;
BEGIN
  IF p_user_id IS NULL OR p_project_id IS NULL OR p_perm IS NULL OR btrim(p_perm) = '' THEN
    RETURN FALSE;
  END IF;

  IF EXISTS (SELECT 1 FROM public.projects p WHERE p.id = p_project_id AND p.owner_id = p_user_id) THEN
    RETURN TRUE;
  END IF;

  IF p_perm IN ('rbac.manage', 'branches.manage', 'coa.manage', 'payroll.manage') THEN
    RETURN FALSE;
  END IF;

  SELECT pm.role, COALESCE(pm.permissions_json, '{}'::jsonb)
    INTO v_role, v_perms
    FROM public.project_members pm
   WHERE pm.project_id = p_project_id AND pm.user_id = p_user_id
   LIMIT 1;

  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF v_role = 'owner' THEN RETURN TRUE; END IF;

  IF v_perms ? p_perm AND jsonb_typeof(v_perms -> p_perm) = 'boolean' THEN
    RETURN (v_perms ->> p_perm)::BOOLEAN;
  END IF;

  v_defaults := public.default_permissions_for_role(v_role);
  RETURN COALESCE((v_defaults ->> p_perm)::BOOLEAN, FALSE);
END;
$$;
REVOKE ALL ON FUNCTION public._has_project_permission_for_user(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._has_project_permission_for_user(UUID, TEXT, UUID) TO service_role;

-- دالة RLS المكشوفة للمصادقين: معاملان فقط وتستخدم auth.uid() حصراً
CREATE OR REPLACE FUNCTION public.has_project_permission(
  p_project_id UUID,
  p_perm TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public._has_project_permission_for_user(p_project_id, p_perm, (SELECT auth.uid()));
$$;
REVOKE ALL ON FUNCTION public.has_project_permission(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_project_permission(UUID, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_member_permissions_atomic(
  p_project_id UUID,
  p_actor_user_id UUID,
  p_target_user_id UUID,
  p_permissions_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_updated JSONB;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id AND owner_id = p_actor_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_OWNER_ONLY';
  END IF;
  IF p_permissions_json IS NULL OR jsonb_typeof(p_permissions_json) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PERMISSIONS_JSON';
  END IF;
  UPDATE public.project_members
     SET permissions_json = p_permissions_json
   WHERE project_id = p_project_id AND user_id = p_target_user_id AND role <> 'owner'
  RETURNING permissions_json INTO v_updated;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND_OR_OWNER_PROTECTED'; END IF;
  RETURN jsonb_build_object('ok', TRUE, 'target_user_id', p_target_user_id, 'permissions_json', v_updated);
END;
$$;
REVOKE ALL ON FUNCTION public.update_member_permissions_atomic(UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_member_permissions_atomic(UUID, UUID, UUID, JSONB) TO service_role;

-- ------------------------------------------------------------------------------
-- 3. LEGACY-QTY-MIGRATION-01: نسخ متوافقة كاملة لدالتي اللقطة (وصفية فقط بلا كتابة كميات)
--    + دوال الحركات المخزنية الذرية المخصّصة (Idempotent)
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

  -- قفل استشاري على مستوى المعاملة يمنع Deadlock وLost Updates عند التزامن متعدد النسخ
  PERFORM pg_advisory_xact_lock(hashtext('tenant:' || p_project_id::text));

  -- التحقق من عدم العبث بملكية مشروع قائم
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

  -- تجميع قوائم المعرّفات النشطة (مع استبعاد inventory_movements المحكومة بـ RPC الحركة فقط)
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_sup_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'suppliers', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_inv_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'inventory', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_prod_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_cust_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'customers', '[]'::jsonb)) x WHERE public.is_valid_uuid(x->>'id');
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_ord_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'bookings', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_pur_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'purchases', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_inv_doc_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'invoices', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_pay_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'payments', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_ret_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'returns', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_exp_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'expenses', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_bal_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'balanceItems', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_ldg_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'ledger', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_cmp_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'campaigns', '[]'::jsonb)) x;
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[]) INTO v_aud_ids FROM jsonb_array_elements(COALESCE(p_snapshot->'auditLog', '[]'::jsonb)) x;

  -- فحص استباقي لعزل المشاريع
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
  -- LEGACY-QTY-MIGRATION-01: لا تُحذف inventory_movements ولا تُعدّل كميات inventory_items عبر اللقطة
  DELETE FROM public.product_recipes WHERE project_id = p_project_id;
  DELETE FROM public.order_items WHERE project_id = p_project_id;
  DELETE FROM public.payments WHERE project_id = p_project_id AND NOT (id = ANY(v_pay_ids));
  DELETE FROM public.sales_returns WHERE project_id = p_project_id AND NOT (id = ANY(v_ret_ids));
  DELETE FROM public.invoices WHERE project_id = p_project_id AND NOT (id = ANY(v_inv_doc_ids));
  DELETE FROM public.orders WHERE project_id = p_project_id AND NOT (id = ANY(v_ord_ids));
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

  -- LEGACY-QTY-MIGRATION-01: حفظ الحقول الوصفية فقط لصنف المخزون؛ لا قراءة ولا كتابة ولا تصفير لـ inventory_items.qty
  INSERT INTO public.inventory_items (id, project_id, supplier_id, name, unit, min_qty, unit_cost_lyd, updated_at)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'supplierId') THEN (x->>'supplierId')::UUID ELSE NULL END,
    COALESCE(NULLIF(x->>'name', ''), 'صنف'), COALESCE(x->>'unit', 'قطعة'),
    COALESCE((x->>'min')::NUMERIC, 5), GREATEST(0, COALESCE((x->>'unitCost')::NUMERIC, 0)), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'inventory', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    supplier_id = EXCLUDED.supplier_id,
    name = EXCLUDED.name,
    unit = EXCLUDED.unit,
    min_qty = EXCLUDED.min_qty,
    unit_cost_lyd = EXCLUDED.unit_cost_lyd,
    updated_at = NOW()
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

  RETURN jsonb_build_object('ok', TRUE, 'project_id', p_project_id, 'saved_at', NOW(), 'qty_write_mode', 'descriptive_only');
END;
$$;
REVOKE ALL ON FUNCTION public.save_tenant_snapshot_atomic(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_tenant_snapshot_atomic(UUID, JSONB) TO service_role;

CREATE OR REPLACE FUNCTION public.save_tenant_variants_atomic(
  p_project_id UUID,
  p_snapshot JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cat JSONB;
  v_attr JSONB;
  v_var JSONB;
BEGIN
  PERFORM public.assert_service_role_caller('save_tenant_variants_atomic');
  PERFORM pg_advisory_xact_lock(hashtext('variants:' || p_project_id::text));

  -- أ. حفظ التصنيفات الهرمية (بالترتيب حسب العمق 1 ثم 2 ثم 3)
  FOR v_cat IN
    SELECT elem FROM jsonb_array_elements(COALESCE(p_snapshot->'categories', '[]'::jsonb)) AS elem
    ORDER BY COALESCE((elem->>'depth')::int, 1) ASC
  LOOP
    INSERT INTO public.product_categories (
      id, project_id, parent_id, name, slug, depth, sort_order, is_active, updated_at
    ) VALUES (
      (v_cat->>'id')::uuid,
      p_project_id,
      NULLIF(v_cat->>'parentId', '')::uuid,
      COALESCE(v_cat->>'name', 'تصنيف'),
      COALESCE(v_cat->>'slug', ''),
      GREATEST(1, LEAST(3, COALESCE((v_cat->>'depth')::int, 1))),
      COALESCE((v_cat->>'sortOrder')::int, 0),
      COALESCE((v_cat->>'isActive')::boolean, TRUE),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      parent_id = EXCLUDED.parent_id,
      name = EXCLUDED.name,
      slug = EXCLUDED.slug,
      depth = EXCLUDED.depth,
      sort_order = EXCLUDED.sort_order,
      is_active = EXCLUDED.is_active,
      updated_at = NOW()
    WHERE public.product_categories.project_id = p_project_id;
  END LOOP;

  -- ب. حفظ خصائص المنتجات
  FOR v_attr IN
    SELECT elem FROM jsonb_array_elements(COALESCE(p_snapshot->'productAttributes', '[]'::jsonb)) AS elem
  LOOP
    INSERT INTO public.product_attributes (
      id, project_id, product_id, name, values_json, sort_order
    ) VALUES (
      (v_attr->>'id')::uuid,
      p_project_id,
      (v_attr->>'productId')::uuid,
      COALESCE(v_attr->>'name', 'خاصية'),
      COALESCE(v_attr->'values', '[]'::jsonb),
      COALESCE((v_attr->>'sortOrder')::int, 0)
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      values_json = EXCLUDED.values_json,
      sort_order = EXCLUDED.sort_order
    WHERE public.product_attributes.project_id = p_project_id;
  END LOOP;

  -- ج. LEGACY-QTY-MIGRATION-01: حفظ بيانات المتغير الوصفية فقط؛ لا قراءة ولا كتابة ولا تصفير لـ product_variants.stock_qty
  --    ولا تُنشأ أو تُعدّل variant_stock_movements عبر لقطة الوصف
  FOR v_var IN
    SELECT elem FROM jsonb_array_elements(COALESCE(p_snapshot->'productVariants', '[]'::jsonb)) AS elem
  LOOP
    INSERT INTO public.product_variants (
      id, project_id, product_id, sku, barcode, label, attributes_json,
      price_lyd, cost_lyd, min_stock, image_url, is_active, updated_at
    ) VALUES (
      (v_var->>'id')::uuid,
      p_project_id,
      (v_var->>'productId')::uuid,
      COALESCE(v_var->>'sku', ''),
      COALESCE(v_var->>'barcode', ''),
      COALESCE(v_var->>'label', ''),
      COALESCE(v_var->'attributes', '{}'::jsonb),
      GREATEST(0, COALESCE((v_var->>'price')::numeric, 0)),
      GREATEST(0, COALESCE((v_var->>'cost')::numeric, 0)),
      GREATEST(0, COALESCE((v_var->>'minStock')::numeric, 0)),
      COALESCE(v_var->>'img', ''),
      COALESCE((v_var->>'isActive')::boolean, TRUE),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      sku = EXCLUDED.sku,
      barcode = EXCLUDED.barcode,
      label = EXCLUDED.label,
      attributes_json = EXCLUDED.attributes_json,
      price_lyd = EXCLUDED.price_lyd,
      cost_lyd = EXCLUDED.cost_lyd,
      min_stock = EXCLUDED.min_stock,
      image_url = EXCLUDED.image_url,
      is_active = EXCLUDED.is_active,
      updated_at = NOW()
    WHERE public.product_variants.project_id = p_project_id;
  END LOOP;

  RETURN jsonb_build_object('ok', TRUE, 'projectId', p_project_id, 'qty_write_mode', 'descriptive_only');
END;
$$;
REVOKE ALL ON FUNCTION public.save_tenant_variants_atomic(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_tenant_variants_atomic(UUID, JSONB) TO service_role;

-- دوال الحركات المخزنية الذرية المخصّصة (المسار الوحيد المسموح لتغيير qty / stock_qty)
CREATE OR REPLACE FUNCTION public.apply_inventory_movement_atomic(
  p_project_id UUID,
  p_inventory_item_id UUID,
  p_movement_type TEXT,
  p_qty_delta NUMERIC,
  p_unit_cost_lyd NUMERIC DEFAULT 0,
  p_reference_type TEXT DEFAULT '',
  p_reference_id UUID DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL,
  p_note TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cur_qty NUMERIC;
  v_next_qty NUMERIC;
  v_mov_id UUID;
BEGIN
  PERFORM public.assert_service_role_caller('apply_inventory_movement_atomic');
  IF p_project_id IS NULL OR p_inventory_item_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_UUID: p_project_id and p_inventory_item_id are required';
  END IF;
  IF p_movement_type NOT IN ('purchase_in','order_out','return_in','cancel_restore','adjustment','dispose_out') THEN
    RAISE EXCEPTION 'INVALID_MOVEMENT_TYPE: %', p_movement_type;
  END IF;

  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    SELECT id INTO v_mov_id
      FROM public.inventory_movements
     WHERE project_id = p_project_id AND idempotency_key = p_idempotency_key
     LIMIT 1;
    IF FOUND THEN
      SELECT qty INTO v_cur_qty
        FROM public.inventory_items
       WHERE id = p_inventory_item_id AND project_id = p_project_id;
      RETURN jsonb_build_object('ok', TRUE, 'duplicate', TRUE, 'movement_id', v_mov_id, 'qty', v_cur_qty);
    END IF;
  END IF;

  SELECT qty INTO v_cur_qty
    FROM public.inventory_items
   WHERE id = p_inventory_item_id AND project_id = p_project_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVENTORY_ITEM_NOT_FOUND';
  END IF;

  v_next_qty := v_cur_qty + COALESCE(p_qty_delta, 0);
  IF v_next_qty < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_STOCK: resulting qty % < 0', v_next_qty;
  END IF;

  UPDATE public.inventory_items
     SET qty = v_next_qty, updated_at = NOW()
   WHERE id = p_inventory_item_id AND project_id = p_project_id;

  INSERT INTO public.inventory_movements (
    project_id, inventory_item_id, movement_type, qty_delta, unit_cost_lyd,
    reference_type, reference_id, idempotency_key, note
  ) VALUES (
    p_project_id, p_inventory_item_id, p_movement_type, COALESCE(p_qty_delta, 0),
    GREATEST(0, COALESCE(p_unit_cost_lyd, 0)), COALESCE(p_reference_type, ''),
    p_reference_id, NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''), COALESCE(p_note, '')
  )
  RETURNING id INTO v_mov_id;

  RETURN jsonb_build_object('ok', TRUE, 'duplicate', FALSE, 'movement_id', v_mov_id, 'qty', v_next_qty);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_inventory_movement_atomic(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_inventory_movement_atomic(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, UUID, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.apply_variant_movement_atomic(
  p_project_id UUID,
  p_variant_id UUID,
  p_movement_type TEXT,
  p_qty_delta NUMERIC,
  p_unit_cost_lyd NUMERIC DEFAULT 0,
  p_reference_type TEXT DEFAULT '',
  p_reference_id UUID DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL,
  p_note TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cur_qty NUMERIC;
  v_next_qty NUMERIC;
  v_mov_id UUID;
BEGIN
  PERFORM public.assert_service_role_caller('apply_variant_movement_atomic');
  IF p_project_id IS NULL OR p_variant_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_UUID: p_project_id and p_variant_id are required';
  END IF;

  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    SELECT id INTO v_mov_id
      FROM public.variant_stock_movements
     WHERE project_id = p_project_id AND idempotency_key = p_idempotency_key
     LIMIT 1;
    IF FOUND THEN
      SELECT stock_qty INTO v_cur_qty
        FROM public.product_variants
       WHERE id = p_variant_id AND project_id = p_project_id;
      RETURN jsonb_build_object('ok', TRUE, 'duplicate', TRUE, 'movement_id', v_mov_id, 'stock_qty', v_cur_qty);
    END IF;
  END IF;

  SELECT stock_qty INTO v_cur_qty
    FROM public.product_variants
   WHERE id = p_variant_id AND project_id = p_project_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRODUCT_VARIANT_NOT_FOUND';
  END IF;

  v_next_qty := v_cur_qty + COALESCE(p_qty_delta, 0);
  IF v_next_qty < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_VARIANT_STOCK: resulting stock_qty % < 0', v_next_qty;
  END IF;

  UPDATE public.product_variants
     SET stock_qty = v_next_qty, updated_at = NOW()
   WHERE id = p_variant_id AND project_id = p_project_id;

  INSERT INTO public.variant_stock_movements (
    project_id, variant_id, movement_type, qty_delta, unit_cost_lyd,
    reference_type, reference_id, idempotency_key, note
  ) VALUES (
    p_project_id, p_variant_id, COALESCE(NULLIF(p_movement_type, ''), 'adjustment'), COALESCE(p_qty_delta, 0),
    GREATEST(0, COALESCE(p_unit_cost_lyd, 0)), COALESCE(p_reference_type, ''),
    p_reference_id, NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''), COALESCE(p_note, '')
  )
  RETURNING id INTO v_mov_id;

  RETURN jsonb_build_object('ok', TRUE, 'duplicate', FALSE, 'movement_id', v_mov_id, 'stock_qty', v_next_qty);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_variant_movement_atomic(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_variant_movement_atomic(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, UUID, TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- 4. حماية أعمدة الكميات عبر ACL عمودي حقيقي (صفر اعتماد على GUC)
-- ------------------------------------------------------------------------------
REVOKE UPDATE ON public.inventory_items FROM PUBLIC, anon, authenticated, service_role;
REVOKE UPDATE ON public.product_variants FROM PUBLIC, anon, authenticated, service_role;

GRANT UPDATE (supplier_id, name, sku, unit, base_unit, unit_factor, min_qty, unit_cost_lyd, updated_at)
  ON public.inventory_items TO authenticated, service_role;
GRANT UPDATE (product_id, sku, barcode, label, attributes_json, price_lyd, cost_lyd, min_stock, image_url, is_active, updated_at)
  ON public.product_variants TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_inventory_items_qty ON public.inventory_items;
DROP TRIGGER IF EXISTS trg_guard_product_variants_qty ON public.product_variants;
DROP FUNCTION IF EXISTS public.guard_direct_qty_mutation();

-- ------------------------------------------------------------------------------
-- 5. مشغلات حماية مراجع نفس المشروع (Same-Project Guards)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_legacy_same_project_refs()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_TABLE_NAME = 'customers' AND NEW.referred_by IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = NEW.referred_by AND c.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERRAL_FORBIDDEN';
    END IF;
  ELSIF TG_TABLE_NAME = 'product_variants' THEN
    IF NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = NEW.product_id AND p.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'CROSS_TENANT_VARIANT_PRODUCT_FORBIDDEN';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_legacy_same_project_refs() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_customer_referred_by_same_project ON public.customers;
CREATE TRIGGER trg_guard_customer_referred_by_same_project
  BEFORE INSERT OR UPDATE OF referred_by, project_id ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_same_project_refs();

DROP TRIGGER IF EXISTS trg_guard_variant_product_same_project ON public.product_variants;
CREATE TRIGGER trg_guard_variant_product_same_project
  BEFORE INSERT OR UPDATE OF product_id, project_id ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_same_project_refs();

-- ------------------------------------------------------------------------------
-- 6. إسقاط جميع السياسات الـ 32 الواسعة القديمة (002:12, 005:5, 011:7, 016:4, 017:2, 018:2)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS suppliers_tenant_isolation ON public.suppliers;
DROP POLICY IF EXISTS inventory_items_tenant_isolation ON public.inventory_items;
DROP POLICY IF EXISTS products_tenant_isolation ON public.products;
DROP POLICY IF EXISTS product_recipes_tenant_isolation ON public.product_recipes;
DROP POLICY IF EXISTS customers_tenant_isolation ON public.customers;
DROP POLICY IF EXISTS orders_tenant_isolation ON public.orders;
DROP POLICY IF EXISTS order_items_tenant_isolation ON public.order_items;
DROP POLICY IF EXISTS inventory_movements_tenant_isolation ON public.inventory_movements;
DROP POLICY IF EXISTS invoices_tenant_isolation ON public.invoices;
DROP POLICY IF EXISTS payments_tenant_isolation ON public.payments;
DROP POLICY IF EXISTS financial_ledger_tenant_isolation ON public.financial_ledger;
DROP POLICY IF EXISTS marketing_campaigns_tenant_isolation ON public.marketing_campaigns;
DROP POLICY IF EXISTS project_settings_tenant_isolation ON public.project_settings;
DROP POLICY IF EXISTS purchases_tenant_isolation ON public.purchases;
DROP POLICY IF EXISTS expenses_tenant_isolation ON public.expenses;
DROP POLICY IF EXISTS sales_returns_tenant_isolation ON public.sales_returns;
DROP POLICY IF EXISTS balance_items_tenant_isolation ON public.balance_items;
DROP POLICY IF EXISTS logistics_partners_tenant_isolation ON public.logistics_partners;
DROP POLICY IF EXISTS courier_settlements_tenant_isolation ON public.courier_settlements;
DROP POLICY IF EXISTS purchase_invoices_tenant_isolation ON public.purchase_invoices;
DROP POLICY IF EXISTS employees_tenant_isolation ON public.employees;
DROP POLICY IF EXISTS employee_advances_tenant_isolation ON public.employee_advances;
DROP POLICY IF EXISTS salary_payments_tenant_isolation ON public.salary_payments;
DROP POLICY IF EXISTS coupons_tenant_isolation ON public.coupons;
DROP POLICY IF EXISTS product_categories_tenant_policy ON public.product_categories;
DROP POLICY IF EXISTS product_attributes_tenant_policy ON public.product_attributes;
DROP POLICY IF EXISTS product_variants_tenant_policy ON public.product_variants;
DROP POLICY IF EXISTS variant_stock_movements_tenant_policy ON public.variant_stock_movements;
DROP POLICY IF EXISTS appointment_settings_tenant_isolation ON public.appointment_settings;
DROP POLICY IF EXISTS appointments_tenant_isolation ON public.appointments;
DROP POLICY IF EXISTS repair_tickets_tenant_isolation ON public.repair_tickets;
DROP POLICY IF EXISTS repair_ticket_parts_tenant_isolation ON public.repair_ticket_parts;

-- ------------------------------------------------------------------------------
-- 7. السياسات البديلة الدقيقة الـ 128 (36 سياسة للـ 9 جداول RPC-only + 92 للـ 23 جدولاً تشغيلياً)
-- ------------------------------------------------------------------------------
DO $$
DECLARE rec RECORD;
BEGIN
  FOR rec IN SELECT * FROM (VALUES
    ('financial_ledger','reports.finance'),('inventory_movements','inventory.view'),
    ('variant_stock_movements','inventory.view'),('courier_settlements','logistics.view'),
    ('purchases','procurement.view'),('purchase_invoices','procurement.view'),
    ('sales_returns','orders.view'),('employee_advances','payroll.view'),('salary_payments','payroll.view')
  ) AS t(tbl, sel_p) LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_sel_rbac', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_ins_deny', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_upd_deny', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_del_deny', rec.tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.has_project_permission(project_id, %L));', rec.tbl||'_sel_rbac', rec.tbl, rec.sel_p);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (FALSE);', rec.tbl||'_ins_deny', rec.tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);', rec.tbl||'_upd_deny', rec.tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (FALSE);', rec.tbl||'_del_deny', rec.tbl);
  END LOOP;

  FOR rec IN SELECT * FROM (VALUES
    ('suppliers','procurement.view','procurement.manage_suppliers','procurement.manage_suppliers','DENY'),
    ('inventory_items','inventory.view','inventory.edit_catalog','inventory.edit_catalog','DENY'),
    ('products','catalog.view','catalog.manage','catalog.manage','OWNER'),
    ('product_recipes','catalog.view','catalog.manage','catalog.manage','catalog.manage'),
    ('product_categories','catalog.view','catalog.manage','catalog.manage','OWNER'),
    ('product_attributes','catalog.view','catalog.manage','catalog.manage','OWNER'),
    ('product_variants','catalog.view','catalog.manage','catalog.manage','DENY'),
    ('customers','customers.view','customers.manage','customers.manage','OWNER'),
    ('orders','orders.view','orders.create','orders.manage','DENY'),
    ('order_items','orders.view','orders.create','orders.manage','DENY'),
    ('invoices','orders.view','invoices.create','OWNER','DENY'),
    ('payments','orders.view','payments.collect','DENY','DENY'),
    ('marketing_campaigns','marketing.view','marketing.manage','marketing.manage','OWNER'),
    ('coupons','marketing.view','marketing.manage','marketing.manage','OWNER'),
    ('project_settings','MEMBER','settings.manage','settings.manage','DENY'),
    ('expenses','reports.finance','expenses.create','OWNER','DENY'),
    ('balance_items','reports.finance','journal.post','journal.post','DENY'),
    ('logistics_partners','logistics.view','logistics.manage_partners','logistics.manage_partners','DENY'),
    ('employees','payroll.view','payroll.manage','payroll.manage','DENY'),
    ('appointment_settings','MEMBER','settings.manage','settings.manage','DENY'),
    ('appointments','orders.view','orders.manage','orders.manage','OWNER'),
    ('repair_tickets','orders.view','orders.manage','orders.manage','DENY'),
    ('repair_ticket_parts','orders.view','orders.manage','orders.manage','DENY')
  ) AS t(tbl, sel_p, ins_p, upd_p, del_p) LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_sel_rbac', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_ins_rbac', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_upd_rbac', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_del_rbac', rec.tbl);
    IF rec.sel_p = 'MEMBER' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_project_member(project_id));', rec.tbl||'_sel_rbac', rec.tbl);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.has_project_permission(project_id, %L));', rec.tbl||'_sel_rbac', rec.tbl, rec.sel_p);
    END IF;
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, %L));', rec.tbl||'_ins_rbac', rec.tbl, rec.ins_p);
    IF rec.upd_p = 'DENY' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);', rec.tbl||'_upd_rbac', rec.tbl);
    ELSIF rec.upd_p = 'OWNER' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.is_project_owner(project_id)) WITH CHECK (public.is_project_owner(project_id));', rec.tbl||'_upd_rbac', rec.tbl);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, %L)) WITH CHECK (public.has_project_permission(project_id, %L));', rec.tbl||'_upd_rbac', rec.tbl, rec.upd_p, rec.upd_p);
    END IF;
    IF rec.del_p = 'DENY' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (FALSE);', rec.tbl||'_del_rbac', rec.tbl);
    ELSIF rec.del_p = 'OWNER' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.is_project_owner(project_id));', rec.tbl||'_del_rbac', rec.tbl);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.has_project_permission(project_id, %L));', rec.tbl||'_del_rbac', rec.tbl, rec.del_p);
    END IF;
  END LOOP;
END $$;

COMMIT;
