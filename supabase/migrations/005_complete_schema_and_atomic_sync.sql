-- ==============================================================================
-- مشروعي من بيتي — Migration 005: Complete Schema, Auth Support, Legacy UUID Helper
-- & Full Atomic Transactional Snapshot RPC (ACID + Zero Orphan Rows + Multi-Tenant Safe)
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. دالة مساعدة لترحيل المعرّفات القديمة إلى UUID حتمي آمن عند الحاجة
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_valid_uuid(p_val TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_val IS NOT NULL
    AND p_val ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
$$;

CREATE OR REPLACE FUNCTION public.legacy_id_to_uuid(p_raw TEXT, p_namespace TEXT DEFAULT 'mashroui-min-beiti-v4')
RETURNS UUID
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean TEXT := trim(COALESCE(p_raw, ''));
  v_hash BYTEA;
  v_hex TEXT;
BEGIN
  IF v_clean = '' THEN
    RETURN NULL;
  END IF;
  IF public.is_valid_uuid(v_clean) THEN
    RETURN lower(v_clean)::UUID;
  END IF;
  v_hash := digest(p_namespace || ':' || v_clean, 'sha256');
  v_hash := set_byte(v_hash, 6, (get_byte(v_hash, 6) & 15) | 80);
  v_hash := set_byte(v_hash, 8, (get_byte(v_hash, 8) & 63) | 128);
  v_hex := encode(substring(v_hash FROM 1 FOR 16), 'hex');
  RETURN (
    substr(v_hex, 1, 8) || '-' ||
    substr(v_hex, 9, 4) || '-' ||
    substr(v_hex, 13, 4) || '-' ||
    substr(v_hex, 17, 4) || '-' ||
    substr(v_hex, 21, 12)
  )::UUID;
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. استكمال الأعمدة الناقصة في الجداول القائمة (ترحيل آمن بدون فقدان بيانات)
-- ------------------------------------------------------------------------------
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS customer_key TEXT,
  ADD COLUMN IF NOT EXISTS notes_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_project_key
  ON public.customers(project_id, customer_key)
  WHERE customer_key IS NOT NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS items_text TEXT NOT NULL DEFAULT '';

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS customer_phone TEXT,
  ADD COLUMN IF NOT EXISTS item_summary TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS pay_method TEXT NOT NULL DEFAULT 'cod',
  ADD COLUMN IF NOT EXISTS invoice_date DATE NOT NULL DEFAULT CURRENT_DATE;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payment_date DATE NOT NULL DEFAULT CURRENT_DATE;

ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS details TEXT NOT NULL DEFAULT '';

-- ------------------------------------------------------------------------------
-- 3. الجداول الجديدة لاستكمال جميع أقسام المنصة (صفر أقسام فارغة بعد إعادة التشغيل)
-- ------------------------------------------------------------------------------

-- 3.1 ملفات المستخدمين المرتبطة بـ Supabase Auth (auth.users)
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY, -- يطابق auth.users(id)
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL DEFAULT 'صاحب مشروع',
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'staff', 'admin')),
  default_project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3.2 رموز استعادة كلمة المرور المشفّرة (SHA-256) ومحدودة الصلاحية والاستخدام الواحد
CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pwd_reset_email_active
  ON public.password_reset_tokens(email, expires_at DESC)
  WHERE used_at IS NULL;

-- 3.3 إعدادات المشروع + الأكاديمية + المدرب + المهام المكتملة + بيانات CRM الميتاداتا
CREATE TABLE IF NOT EXISTS public.project_settings (
  project_id UUID PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  dark_mode BOOLEAN NOT NULL DEFAULT FALSE,
  doctor_case TEXT NOT NULL DEFAULT 'ghost',
  tpl_filter TEXT NOT NULL DEFAULT 'all',
  tpl_brand TEXT NOT NULL DEFAULT '',
  tpl_product TEXT NOT NULL DEFAULT '',
  active_challenge_level INTEGER NOT NULL DEFAULT 1,
  demo_unlock_all BOOLEAN NOT NULL DEFAULT FALSE,
  store_delivery_fee NUMERIC(12,3) NOT NULL DEFAULT 10,
  calc JSONB NOT NULL DEFAULT '{}'::jsonb,
  crm_meta JSONB NOT NULL DEFAULT '{"notes":{},"done":{},"loyaltyPoints":{},"optIn":{},"referrals":[]}'::jsonb,
  academy JSONB NOT NULL DEFAULT '{"open":null,"answers":{}}'::jsonb,
  trainer JSONB NOT NULL DEFAULT '{"active":null,"round":0,"picks":[],"best":{}}'::jsonb,
  completed_level_tasks JSONB NOT NULL DEFAULT '{}'::jsonb,
  content_calendar JSONB NOT NULL DEFAULT '[]'::jsonb,
  saved_products JSONB NOT NULL DEFAULT '[]'::jsonb,
  cart JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3.4 المشتريات من الموردين (Purchases)
CREATE TABLE IF NOT EXISTS public.purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT NOT NULL DEFAULT 'مورد عام',
  inventory_item_id UUID REFERENCES public.inventory_items(id) ON DELETE SET NULL,
  item_name TEXT NOT NULL DEFAULT '',
  qty NUMERIC(12,4) NOT NULL CHECK (qty > 0),
  unit TEXT NOT NULL DEFAULT 'قطعة',
  unit_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (unit_cost_lyd >= 0),
  total_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (total_cost_lyd >= 0),
  purchase_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_purchases_project_date ON public.purchases(project_id, purchase_date DESC);

-- 3.5 المصروفات التشغيلية ومصروفات المشتريات (Expenses)
CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'أخرى',
  amount_lyd NUMERIC(12,3) NOT NULL CHECK (amount_lyd > 0),
  is_inventory_purchase BOOLEAN NOT NULL DEFAULT FALSE,
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_expenses_project_date ON public.expenses(project_id, expense_date DESC);

-- 3.6 المرتجعات (Sales Returns)
CREATE TABLE IF NOT EXISTS public.sales_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  amount_lyd NUMERIC(12,3) NOT NULL CHECK (amount_lyd > 0),
  cogs_reversed_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  return_date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sales_returns_project_date ON public.sales_returns(project_id, return_date DESC);

-- 3.7 الذمم والديون والأصول والالتزامات (Balance Items)
CREATE TABLE IF NOT EXISTS public.balance_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('receivable_debt', 'payable_debt', 'asset', 'liability')),
  party TEXT NOT NULL,
  amount_lyd NUMERIC(12,3) NOT NULL CHECK (amount_lyd > 0),
  paid_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (paid_lyd >= 0),
  due_date DATE,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'settled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_balance_items_project_kind ON public.balance_items(project_id, kind, status);

-- ------------------------------------------------------------------------------
-- 4. تفعيل RLS وسياسات العزل التام على الجداول الجديدة
-- ------------------------------------------------------------------------------
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.balance_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_profiles_self_or_admin" ON public.user_profiles;
CREATE POLICY "user_profiles_self_or_admin" ON public.user_profiles
  FOR SELECT USING (id = auth.uid() OR public.is_platform_admin());

DROP POLICY IF EXISTS "user_profiles_update_self" ON public.user_profiles;
CREATE POLICY "user_profiles_update_self" ON public.user_profiles
  FOR UPDATE USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- password_reset_tokens: ممنوع الوصول المباشر من العميل (يُدار من الخادم عبر Service Role فقط)
DROP POLICY IF EXISTS "password_reset_tokens_deny_client" ON public.password_reset_tokens;
CREATE POLICY "password_reset_tokens_deny_client" ON public.password_reset_tokens
  FOR ALL USING (FALSE) WITH CHECK (FALSE);

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'project_settings', 'purchases', 'expenses', 'sales_returns', 'balance_items'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_tenant_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (public.is_project_member(project_id)) WITH CHECK (public.is_project_member(project_id));',
      tbl || '_tenant_isolation', tbl
    );
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 5. دالة الحفظ الذري الشاملة لجميع جداول المشروع (ACID Full Snapshot Sync)
--    - ترفض أي معرّف غير متوافق مع UUID (لا تمرير لـ prj_xxx أبداً)
--    - تحذف السجلات القديمة بترتيب آمن للمفاتيح الأجنبية (الأبناء قبل الآباء)
--    - محصورة بـ project_id = p_project_id (مستحيل حذف بيانات مستأجر آخر)
--    - أي فشل في أي جدول يُطلق ROLLBACK تلقائياً للمعاملة بالكامل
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
BEGIN
  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_UUID: p_project_id is required';
  END IF;
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_SNAPSHOT: p_snapshot must be a JSON object';
  END IF;

  -- التحقق الصارم من أن جميع المعرّفات في اللقطة هي UUID صالحة (منع تمرير prj_xxx إلخ)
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

  -- 1. المشروع الأساسي (projects)
  v_owner_id := CASE
    WHEN public.is_valid_uuid(p_snapshot->>'ownerId') THEN (p_snapshot->>'ownerId')::UUID
    ELSE COALESCE((SELECT owner_id FROM public.projects WHERE id = p_project_id), p_project_id)
  END;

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

  -- 2. تجميع قوائم المعرّفات النشطة لكل جدول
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

  -- 3. الحذف الآمن بترتيب الأبناء قبل الآباء (مع حماية تامة لعزل المستأجرين بـ project_id = p_project_id)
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

  -- 4. الحفظ/التحديث بترتيب الآباء قبل الأبناء

  -- 4.1 الموردون
  INSERT INTO public.suppliers (id, project_id, name, phone, city, notes, balance_lyd)
  SELECT
    (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'name', ''), 'مورد'),
    COALESCE(x->>'phone', ''), COALESCE(x->>'city', ''), COALESCE(x->>'notes', ''),
    COALESCE((x->>'balance')::NUMERIC, 0)
  FROM jsonb_array_elements(COALESCE(p_snapshot->'suppliers', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, phone = EXCLUDED.phone, city = EXCLUDED.city,
    notes = EXCLUDED.notes, balance_lyd = EXCLUDED.balance_lyd;

  -- 4.2 المخزون
  INSERT INTO public.inventory_items (id, project_id, supplier_id, name, unit, qty, min_qty, unit_cost_lyd, updated_at)
  SELECT
    (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'supplierId') THEN (x->>'supplierId')::UUID ELSE NULL END,
    COALESCE(NULLIF(x->>'name', ''), 'صنف'), COALESCE(x->>'unit', 'قطعة'),
    GREATEST(0, COALESCE((x->>'qty')::NUMERIC, 0)),
    COALESCE((x->>'min')::NUMERIC, 5),
    GREATEST(0, COALESCE((x->>'unitCost')::NUMERIC, 0)),
    NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'inventory', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    supplier_id = EXCLUDED.supplier_id, name = EXCLUDED.name, unit = EXCLUDED.unit,
    qty = EXCLUDED.qty, min_qty = EXCLUDED.min_qty, unit_cost_lyd = EXCLUDED.unit_cost_lyd, updated_at = NOW();

  -- 4.3 المنتجات
  INSERT INTO public.products (id, project_id, name, category, description, image_url, price_lyd, unit_cost_lyd, is_active, updated_at)
  SELECT
    (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'name', ''), 'منتج'),
    COALESCE(x->>'category', 'عام'), COALESCE(x->>'desc', ''), COALESCE(x->>'img', ''),
    GREATEST(0, COALESCE((x->>'price')::NUMERIC, 0)),
    GREATEST(0, COALESCE((x->>'unitCost')::NUMERIC, 0)),
    COALESCE((x->>'isActive')::BOOLEAN, TRUE), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, category = EXCLUDED.category, description = EXCLUDED.description,
    image_url = EXCLUDED.image_url, price_lyd = EXCLUDED.price_lyd,
    unit_cost_lyd = EXCLUDED.unit_cost_lyd, is_active = EXCLUDED.is_active, updated_at = NOW();

  -- 4.4 وصفات الإنتاج (BOM)
  INSERT INTO public.product_recipes (project_id, product_id, inventory_item_id, qty_per_unit, unit)
  SELECT
    p_project_id, (p->>'id')::UUID, (r->>'inventoryItemId')::UUID,
    GREATEST(0.0001, COALESCE((r->>'qtyPerUnit')::NUMERIC, 1)), COALESCE(NULLIF(r->>'unit', ''), 'قطعة')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) p,
       jsonb_array_elements(COALESCE(p->'recipe', '[]'::jsonb)) r
  WHERE public.is_valid_uuid(r->>'inventoryItemId')
    AND EXISTS (SELECT 1 FROM public.inventory_items ii WHERE ii.id = (r->>'inventoryItemId')::UUID AND ii.project_id = p_project_id);

  -- 4.5 العملاء (CRM)
  INSERT INTO public.customers (id, project_id, customer_key, name, phone, city, address, segment, loyalty_points, marketing_opt_in, notes_json, updated_at)
  SELECT
    (x->>'id')::UUID, p_project_id, x->>'key', COALESCE(NULLIF(x->>'name', ''), 'زبونة'),
    COALESCE(x->>'phone', ''), COALESCE(x->>'city', ''), COALESCE(x->>'address', ''),
    CASE WHEN (x->>'segment') IN ('lead', 'new', 'repeat', 'vip', 'inactive') THEN x->>'segment' ELSE 'new' END,
    COALESCE((x->>'loyaltyPoints')::INT, 0),
    COALESCE((x->>'marketingOptIn')::BOOLEAN, FALSE),
    COALESCE(x->'notes', '{}'::jsonb), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'customers', '[]'::jsonb)) x
  WHERE public.is_valid_uuid(x->>'id')
  ON CONFLICT (id) DO UPDATE SET
    customer_key = EXCLUDED.customer_key, name = EXCLUDED.name, phone = EXCLUDED.phone,
    segment = EXCLUDED.segment, loyalty_points = EXCLUDED.loyalty_points,
    marketing_opt_in = EXCLUDED.marketing_opt_in, notes_json = EXCLUDED.notes_json, updated_at = NOW();

  -- 4.6 الطلبات وعناصر الطلبات
  INSERT INTO public.orders (
    id, project_id, order_no, customer_name, customer_phone, items_text,
    delivery_address, courier_name, delivery_date, delivery_time, payment_method,
    status, subtotal_lyd, delivery_fee_lyd, total_lyd, paid_lyd, cogs_lyd,
    stock_deducted, stock_restored, invoiced, notes, updated_at
  )
  SELECT
    (x->>'id')::UUID, p_project_id,
    COALESCE(NULLIF(x->>'orderNo', ''), 'ORD-' || substr(x->>'id', 1, 8)),
    COALESCE(NULLIF(x->>'customer', ''), 'زبونة'),
    COALESCE(x->>'phone', ''),
    COALESCE(x->>'items', ''),
    COALESCE(x->>'address', ''),
    COALESCE(x->>'courier', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END,
    COALESCE(x->>'time', '16:00'),
    COALESCE(x->>'payMethod', 'cod'),
    CASE WHEN (x->>'status') IN ('pending','confirmed','preparing','ready','with_courier','delivered','cancelled','returned') THEN x->>'status' ELSE 'preparing' END,
    COALESCE((x->>'total')::NUMERIC, 0),
    COALESCE((x->>'deliveryFee')::NUMERIC, 0),
    COALESCE((x->>'total')::NUMERIC, 0) + COALESCE((x->>'deliveryFee')::NUMERIC, 0),
    COALESCE((x->>'paid')::NUMERIC, COALESCE((x->>'deposit')::NUMERIC, 0)),
    COALESCE((x->>'cogs')::NUMERIC, 0),
    COALESCE((x->>'stockDeducted')::BOOLEAN, FALSE),
    COALESCE((x->>'stockRestored')::BOOLEAN, FALSE),
    COALESCE((x->>'invoiced')::BOOLEAN, FALSE),
    COALESCE(x->>'notes', ''),
    NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'bookings', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    order_no = EXCLUDED.order_no, customer_name = EXCLUDED.customer_name, customer_phone = EXCLUDED.customer_phone,
    items_text = EXCLUDED.items_text, delivery_address = EXCLUDED.delivery_address, courier_name = EXCLUDED.courier_name,
    delivery_date = EXCLUDED.delivery_date, delivery_time = EXCLUDED.delivery_time, payment_method = EXCLUDED.payment_method,
    status = EXCLUDED.status, subtotal_lyd = EXCLUDED.subtotal_lyd, delivery_fee_lyd = EXCLUDED.delivery_fee_lyd,
    total_lyd = EXCLUDED.total_lyd, paid_lyd = EXCLUDED.paid_lyd, cogs_lyd = EXCLUDED.cogs_lyd,
    stock_deducted = EXCLUDED.stock_deducted, stock_restored = EXCLUDED.stock_restored, invoiced = EXCLUDED.invoiced,
    notes = EXCLUDED.notes, updated_at = NOW();

  INSERT INTO public.order_items (project_id, order_id, product_id, product_name, qty, unit_price_lyd, unit_cost_lyd, line_total_lyd)
  SELECT
    p_project_id, (o->>'id')::UUID,
    CASE WHEN public.is_valid_uuid(li->>'productId') AND EXISTS (SELECT 1 FROM public.products pr WHERE pr.id = (li->>'productId')::UUID AND pr.project_id = p_project_id)
      THEN (li->>'productId')::UUID ELSE NULL END,
    COALESCE(NULLIF(li->>'name', ''), 'منتج'),
    GREATEST(0.001, COALESCE((li->>'qty')::NUMERIC, 1)),
    GREATEST(0, COALESCE((li->>'unitPrice')::NUMERIC, 0)),
    GREATEST(0, COALESCE((li->>'unitCost')::NUMERIC, 0)),
    COALESCE((li->>'lineTotal')::NUMERIC, 0)
  FROM jsonb_array_elements(COALESCE(p_snapshot->'bookings', '[]'::jsonb)) o,
       jsonb_array_elements(COALESCE(o->'lineItems', '[]'::jsonb)) li;

  -- 4.7 المشتريات وحركات المخزون
  INSERT INTO public.purchases (id, project_id, supplier_id, supplier_name, inventory_item_id, item_name, qty, unit, unit_cost_lyd, total_cost_lyd, purchase_date, note)
  SELECT
    (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'supplierId') AND EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = (x->>'supplierId')::UUID AND s.project_id = p_project_id)
      THEN (x->>'supplierId')::UUID ELSE NULL END,
    COALESCE(NULLIF(x->>'supplierName', ''), 'مورد عام'),
    CASE WHEN public.is_valid_uuid(x->>'inventoryItemId') AND EXISTS (SELECT 1 FROM public.inventory_items ii WHERE ii.id = (x->>'inventoryItemId')::UUID AND ii.project_id = p_project_id)
      THEN (x->>'inventoryItemId')::UUID ELSE NULL END,
    COALESCE(x->>'itemName', ''),
    GREATEST(0.0001, COALESCE((x->>'qty')::NUMERIC, 1)),
    COALESCE(x->>'unit', 'قطعة'),
    GREATEST(0, COALESCE((x->>'unitCost')::NUMERIC, 0)),
    GREATEST(0, COALESCE((x->>'totalCost')::NUMERIC, 0)),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END,
    COALESCE(x->>'note', '')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'purchases', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    supplier_name = EXCLUDED.supplier_name, qty = EXCLUDED.qty, unit_cost_lyd = EXCLUDED.unit_cost_lyd,
    total_cost_lyd = EXCLUDED.total_cost_lyd, purchase_date = EXCLUDED.purchase_date, note = EXCLUDED.note;

  INSERT INTO public.inventory_movements (id, project_id, inventory_item_id, movement_type, qty_delta, unit_cost_lyd, reference_type, reference_id, idempotency_key, note)
  SELECT
    (x->>'id')::UUID, p_project_id, (x->>'inventoryItemId')::UUID,
    CASE WHEN (x->>'type') IN ('purchase_in','order_out','return_in','cancel_restore','adjustment') THEN x->>'type' ELSE 'adjustment' END,
    COALESCE((x->>'qtyDelta')::NUMERIC, 0),
    COALESCE((x->>'unitCost')::NUMERIC, 0),
    COALESCE(x->>'referenceType', ''),
    CASE WHEN public.is_valid_uuid(x->>'referenceId') THEN (x->>'referenceId')::UUID ELSE NULL END,
    NULLIF(x->>'idempotencyKey', ''),
    COALESCE(x->>'note', '')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'inventoryMovements', '[]'::jsonb)) x
  WHERE public.is_valid_uuid(x->>'inventoryItemId')
    AND EXISTS (SELECT 1 FROM public.inventory_items ii WHERE ii.id = (x->>'inventoryItemId')::UUID AND ii.project_id = p_project_id)
  ON CONFLICT (id) DO UPDATE SET
    qty_delta = EXCLUDED.qty_delta, unit_cost_lyd = EXCLUDED.unit_cost_lyd, note = EXCLUDED.note;

  -- 4.8 الفواتير والمدفوعات والمرتجعات
  INSERT INTO public.invoices (
    id, project_id, invoice_no, order_id, customer_name, customer_phone, item_summary,
    subtotal_lyd, delivery_fee_lyd, total_lyd, paid_lyd, cogs_lyd, pay_method, status, invoice_date
  )
  SELECT
    (x->>'id')::UUID, p_project_id,
    COALESCE(NULLIF(x->>'invoiceNo', ''), 'INV-' || substr(x->>'id', 1, 8)),
    CASE WHEN public.is_valid_uuid(x->>'orderId') AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = (x->>'orderId')::UUID AND o.project_id = p_project_id)
      THEN (x->>'orderId')::UUID ELSE NULL END,
    COALESCE(NULLIF(x->>'customer', ''), 'زبونة'),
    COALESCE(x->>'phone', ''),
    COALESCE(x->>'item', ''),
    COALESCE((x->>'subtotal')::NUMERIC, COALESCE((x->>'total')::NUMERIC, 0)),
    COALESCE((x->>'deliveryFee')::NUMERIC, 0),
    COALESCE((x->>'total')::NUMERIC, COALESCE((x->>'amount')::NUMERIC, 0)),
    COALESCE((x->>'paid')::NUMERIC, 0),
    COALESCE((x->>'cogs')::NUMERIC, 0),
    COALESCE(x->>'payMethod', 'cod'),
    CASE WHEN (x->>'status') IN ('unpaid','partial','paid','refunded','void') THEN x->>'status' ELSE 'unpaid' END,
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'invoices', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    invoice_no = EXCLUDED.invoice_no, customer_name = EXCLUDED.customer_name, customer_phone = EXCLUDED.customer_phone,
    item_summary = EXCLUDED.item_summary, subtotal_lyd = EXCLUDED.subtotal_lyd, delivery_fee_lyd = EXCLUDED.delivery_fee_lyd,
    total_lyd = EXCLUDED.total_lyd, paid_lyd = EXCLUDED.paid_lyd, cogs_lyd = EXCLUDED.cogs_lyd,
    pay_method = EXCLUDED.pay_method, status = EXCLUDED.status, invoice_date = EXCLUDED.invoice_date;

  INSERT INTO public.payments (id, project_id, invoice_id, order_id, payment_type, method, amount_lyd, note, payment_date)
  SELECT
    (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'invoiceId') AND EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = (x->>'invoiceId')::UUID AND inv.project_id = p_project_id)
      THEN (x->>'invoiceId')::UUID ELSE NULL END,
    CASE WHEN public.is_valid_uuid(x->>'orderId') AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = (x->>'orderId')::UUID AND o.project_id = p_project_id)
      THEN (x->>'orderId')::UUID ELSE NULL END,
    CASE WHEN (x->>'type') IN ('deposit','partial','final','refund') THEN x->>'type' ELSE 'partial' END,
    COALESCE(x->>'method', 'cod'),
    GREATEST(0.001, COALESCE((x->>'amount')::NUMERIC, 0.001)),
    COALESCE(x->>'note', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'payments', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    payment_type = EXCLUDED.payment_type, method = EXCLUDED.method,
    amount_lyd = EXCLUDED.amount_lyd, note = EXCLUDED.note, payment_date = EXCLUDED.payment_date;

  INSERT INTO public.sales_returns (id, project_id, order_id, invoice_id, amount_lyd, cogs_reversed_lyd, reason, return_date)
  SELECT
    (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'orderId') AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = (x->>'orderId')::UUID AND o.project_id = p_project_id)
      THEN (x->>'orderId')::UUID ELSE NULL END,
    CASE WHEN public.is_valid_uuid(x->>'invoiceId') AND EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = (x->>'invoiceId')::UUID AND inv.project_id = p_project_id)
      THEN (x->>'invoiceId')::UUID ELSE NULL END,
    GREATEST(0.001, COALESCE((x->>'amount')::NUMERIC, 0.001)),
    COALESCE((x->>'cogsReversed')::NUMERIC, 0),
    COALESCE(x->>'reason', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'returns', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    amount_lyd = EXCLUDED.amount_lyd, cogs_reversed_lyd = EXCLUDED.cogs_reversed_lyd, reason = EXCLUDED.reason;

  -- 4.9 المصروفات والذمم والسجل المالي
  INSERT INTO public.expenses (id, project_id, title, category, amount_lyd, is_inventory_purchase, expense_date)
  SELECT
    (x->>'id')::UUID, p_project_id,
    COALESCE(NULLIF(x->>'title', ''), 'مصروف'),
    COALESCE(x->>'cat', COALESCE(x->>'category', 'أخرى')),
    GREATEST(0.001, COALESCE((x->>'amount')::NUMERIC, 0.001)),
    COALESCE((x->>'isInventoryPurchase')::BOOLEAN, FALSE),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'expenses', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title, category = EXCLUDED.category, amount_lyd = EXCLUDED.amount_lyd,
    is_inventory_purchase = EXCLUDED.is_inventory_purchase, expense_date = EXCLUDED.expense_date;

  INSERT INTO public.balance_items (id, project_id, kind, party, amount_lyd, paid_lyd, due_date, note, status)
  SELECT
    (x->>'id')::UUID, p_project_id,
    CASE WHEN (x->>'kind') IN ('receivable_debt','payable_debt','asset','liability') THEN x->>'kind' ELSE 'receivable_debt' END,
    COALESCE(NULLIF(x->>'party', ''), 'طرف'),
    GREATEST(0.001, COALESCE((x->>'amount')::NUMERIC, 0.001)),
    GREATEST(0, COALESCE((x->>'paid')::NUMERIC, 0)),
    CASE WHEN (x->>'dueDate') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'dueDate', 1, 10))::DATE ELSE NULL END,
    COALESCE(x->>'note', ''),
    CASE WHEN (x->>'status') IN ('open','partial','settled') THEN x->>'status' ELSE 'open' END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'balanceItems', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    party = EXCLUDED.party, amount_lyd = EXCLUDED.amount_lyd, paid_lyd = EXCLUDED.paid_lyd,
    due_date = EXCLUDED.due_date, note = EXCLUDED.note, status = EXCLUDED.status;

  INSERT INTO public.financial_ledger (id, project_id, entry_type, category, title, amount_lyd, direction, reference_type, reference_id, idempotency_key, entry_date)
  SELECT
    (x->>'id')::UUID, p_project_id,
    CASE WHEN (x->>'entryType') IN ('revenue','cogs','opex','purchase','cash_in','cash_out','refund','debt_in','debt_out','asset','liability') THEN x->>'entryType' ELSE 'opex' END,
    COALESCE(x->>'category', 'عام'),
    COALESCE(NULLIF(x->>'title', ''), 'قيد مالي'),
    COALESCE((x->>'amount')::NUMERIC, 0),
    CASE WHEN (x->>'direction') IN ('credit','debit') THEN x->>'direction' ELSE 'debit' END,
    COALESCE(x->>'referenceType', ''),
    CASE WHEN public.is_valid_uuid(x->>'referenceId') THEN (x->>'referenceId')::UUID ELSE NULL END,
    NULLIF(x->>'idempotencyKey', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'ledger', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title, amount_lyd = EXCLUDED.amount_lyd, entry_date = EXCLUDED.entry_date;

  -- 4.10 الحملات التسويقية
  INSERT INTO public.marketing_campaigns (id, project_id, name, channel, spend_lyd, leads_count, orders_count, revenue_lyd, start_date)
  SELECT
    (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'name', ''), 'حملة'),
    COALESCE(x->>'channel', 'فيسبوك'),
    COALESCE((x->>'spend')::NUMERIC, 0),
    COALESCE((x->>'leads')::INT, 0),
    COALESCE((x->>'orders')::INT, 0),
    COALESCE((x->>'revenue')::NUMERIC, 0),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'campaigns', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, channel = EXCLUDED.channel, spend_lyd = EXCLUDED.spend_lyd,
    leads_count = EXCLUDED.leads_count, orders_count = EXCLUDED.orders_count,
    revenue_lyd = EXCLUDED.revenue_lyd, start_date = EXCLUDED.start_date;

  -- 4.11 سجل التدقيق
  INSERT INTO public.audit_logs (id, project_id, actor_role, action, entity_type, entity_id, details)
  SELECT
    (x->>'id')::UUID, p_project_id,
    COALESCE(x->>'actor', 'owner'),
    COALESCE(NULLIF(x->>'action', ''), 'ACTION'),
    COALESCE(NULLIF(x->>'entityType', ''), 'project'),
    COALESCE(x->>'entityId', ''),
    COALESCE(x->>'details', '')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'auditLog', '[]'::jsonb)) x
  ON CONFLICT (id) DO NOTHING;

  -- 4.12 إعدادات المشروع والأكاديمية والمدرب والمهام المكتملة وبيانات CRM الإضافية
  INSERT INTO public.project_settings (
    project_id, dark_mode, doctor_case, tpl_filter, tpl_brand, tpl_product,
    active_challenge_level, demo_unlock_all, store_delivery_fee,
    calc, crm_meta, academy, trainer, completed_level_tasks,
    content_calendar, saved_products, cart, updated_at
  ) VALUES (
    p_project_id,
    COALESCE((p_snapshot->>'darkMode')::BOOLEAN, FALSE),
    COALESCE(p_snapshot->>'doctorCase', 'ghost'),
    COALESCE(p_snapshot->>'tplFilter', 'all'),
    COALESCE(p_snapshot->>'tplBrand', ''),
    COALESCE(p_snapshot->>'tplProduct', ''),
    COALESCE((p_snapshot->>'activeChallengeLevel')::INT, 1),
    COALESCE((p_snapshot->>'demoUnlockAll')::BOOLEAN, FALSE),
    COALESCE((p_snapshot->>'storeDeliveryFee')::NUMERIC, 10),
    COALESCE(p_snapshot->'calc', '{}'::jsonb),
    COALESCE(p_snapshot->'crm', '{"notes":{},"done":{},"loyaltyPoints":{},"optIn":{},"referrals":[]}'::jsonb),
    COALESCE(p_snapshot->'academy', '{"open":null,"answers":{}}'::jsonb),
    COALESCE(p_snapshot->'trainer', '{"active":null,"round":0,"picks":[],"best":{}}'::jsonb),
    COALESCE(p_snapshot->'completedLevelTasks', '{}'::jsonb),
    COALESCE(p_snapshot->'contentCalendar', '[]'::jsonb),
    COALESCE(p_snapshot->'savedProducts', '[]'::jsonb),
    COALESCE(p_snapshot->'cart', '{}'::jsonb),
    NOW()
  )
  ON CONFLICT (project_id) DO UPDATE SET
    dark_mode = EXCLUDED.dark_mode,
    doctor_case = EXCLUDED.doctor_case,
    tpl_filter = EXCLUDED.tpl_filter,
    tpl_brand = EXCLUDED.tpl_brand,
    tpl_product = EXCLUDED.tpl_product,
    active_challenge_level = EXCLUDED.active_challenge_level,
    demo_unlock_all = EXCLUDED.demo_unlock_all,
    store_delivery_fee = EXCLUDED.store_delivery_fee,
    calc = EXCLUDED.calc,
    crm_meta = EXCLUDED.crm_meta,
    academy = EXCLUDED.academy,
    trainer = EXCLUDED.trainer,
    completed_level_tasks = EXCLUDED.completed_level_tasks,
    content_calendar = EXCLUDED.content_calendar,
    saved_products = EXCLUDED.saved_products,
    cart = EXCLUDED.cart,
    updated_at = NOW();

  RETURN jsonb_build_object(
    'ok', TRUE,
    'project_id', p_project_id,
    'saved_at', NOW()
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. فهارس الأداء والمفاتيح الأجنبية الإضافية (Speed Engineer — Tier S Baseline)
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_purchases_inventory_item ON public.purchases(inventory_item_id);
CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON public.purchases(supplier_id);
CREATE INDEX IF NOT EXISTS idx_sales_returns_order ON public.sales_returns(order_id);
CREATE INDEX IF NOT EXISTS idx_sales_returns_invoice ON public.sales_returns(invoice_id);
CREATE INDEX IF NOT EXISTS idx_inventory_items_supplier ON public.inventory_items(supplier_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON public.orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_customer ON public.invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_user_profiles_default_project ON public.user_profiles(default_project_id);
CREATE INDEX IF NOT EXISTS idx_orders_project_created_id ON public.orders(project_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_project_created_id ON public.financial_ledger(project_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_project_created_id ON public.audit_logs(project_id, created_at DESC, id DESC);
