-- ==============================================================================
-- Migration 011: Phase 10–12 Persistence, Relational Tables, RLS & Atomic Sync
-- STEP 52 — توحيد التخزين السحابي لكيانات المراحل 10–12 بدون المساس بـ 001–010
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. جداول النظام SaaS (المرحلة 10: قسائم التفعيل الليبية + إعلانات المنصة)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activation_vouchers (
  id UUID PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL DEFAULT 'full',
  days INT NOT NULL CHECK (days > 0),
  price_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (price_lyd >= 0),
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'used', 'revoked')),
  used_by_project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
  used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.platform_announcements (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'info' CHECK (tone IN ('info', 'success', 'warning')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activation_vouchers_status_created
  ON public.activation_vouchers (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_platform_announcements_active_created
  ON public.platform_announcements (active, created_at DESC)
  WHERE active = TRUE;

ALTER TABLE public.activation_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_announcements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS activation_vouchers_admin_all ON public.activation_vouchers;
CREATE POLICY activation_vouchers_admin_all ON public.activation_vouchers
  FOR ALL
  USING (public.is_platform_admin((SELECT auth.uid())))
  WITH CHECK (public.is_platform_admin((SELECT auth.uid())));

DROP POLICY IF EXISTS platform_announcements_auth_read ON public.platform_announcements;
CREATE POLICY platform_announcements_auth_read ON public.platform_announcements
  FOR SELECT
  USING (active = TRUE OR public.is_platform_admin((SELECT auth.uid())));

DROP POLICY IF EXISTS platform_announcements_admin_write ON public.platform_announcements;
CREATE POLICY platform_announcements_admin_write ON public.platform_announcements
  FOR ALL
  USING (public.is_platform_admin((SELECT auth.uid())))
  WITH CHECK (public.is_platform_admin((SELECT auth.uid())));

-- ------------------------------------------------------------------------------
-- 2. توسعة الجداول القائمة بأعمدة المراحل 11–12 (Additive Only — آمن 100%)
-- ------------------------------------------------------------------------------
ALTER TABLE public.project_settings
  ADD COLUMN IF NOT EXISTS ui_theme TEXT NOT NULL DEFAULT 'emerald',
  ADD COLUMN IF NOT EXISTS refund_delivery_on_return BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS business_sector TEXT NOT NULL DEFAULT 'food',
  ADD COLUMN IF NOT EXISTS fx_rates JSONB NOT NULL DEFAULT '{"USD":5.5,"EUR":5.95,"TRY":0.16}'::jsonb,
  ADD COLUMN IF NOT EXISTS feasibility JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS marketing_coach JSONB NOT NULL DEFAULT '{"recommendations":[],"budgetOverrideLYD":null,"lastAnalyzedAt":null}'::jsonb;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS variants_json JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS shipping_payer TEXT NOT NULL DEFAULT 'customer',
  ADD COLUMN IF NOT EXISTS variant_label TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS custom_note TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS pre_order_json JSONB;

ALTER TABLE public.financial_ledger
  ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS account_id TEXT NOT NULL DEFAULT '';

-- السماح باتجاهات in/out بجانب credit/debit في financial_ledger
ALTER TABLE public.financial_ledger DROP CONSTRAINT IF EXISTS financial_ledger_direction_check;
ALTER TABLE public.financial_ledger
  ADD CONSTRAINT financial_ledger_direction_check CHECK (direction IN ('credit', 'debit', 'in', 'out'));

ALTER TABLE public.marketing_campaigns
  ADD COLUMN IF NOT EXISTS meta_json JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ------------------------------------------------------------------------------
-- 3. جداول المرحلة 11 المعزولة بالمستأجر (Logistics, Procurement, Payroll, Coupons)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.logistics_partners (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  partner_type TEXT NOT NULL DEFAULT 'courier' CHECK (partner_type IN ('courier', 'fulfillment')),
  phone TEXT NOT NULL DEFAULT '',
  default_ship_fee_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (default_ship_fee_lyd >= 0),
  return_fee_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (return_fee_lyd >= 0),
  storage_fee_per_order_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (storage_fee_per_order_lyd >= 0),
  warehouse_notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.courier_settlements (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  courier_name TEXT NOT NULL,
  amount_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (amount_lyd >= 0),
  target_account TEXT NOT NULL DEFAULT 'cash',
  storage_fees_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (storage_fees_lyd >= 0),
  return_fees_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (return_fees_lyd >= 0),
  note TEXT NOT NULL DEFAULT '',
  settlement_date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.purchase_invoices (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  invoice_no TEXT NOT NULL,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT NOT NULL DEFAULT '',
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_amount_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (total_amount_lyd >= 0),
  paid_amount_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (paid_amount_lyd >= 0),
  remaining_amount_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (remaining_amount_lyd >= 0),
  status TEXT NOT NULL DEFAULT 'credit',
  payment_splits_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  invoice_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.employees (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role_title TEXT NOT NULL DEFAULT 'موظف',
  phone TEXT NOT NULL DEFAULT '',
  base_salary_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (base_salary_lyd >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.employee_advances (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  employee_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  employee_name TEXT NOT NULL DEFAULT '',
  amount_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (amount_lyd >= 0),
  settled_amount_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (settled_amount_lyd >= 0),
  payment_splits_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  advance_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.salary_payments (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  employee_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  employee_name TEXT NOT NULL DEFAULT '',
  salary_month TEXT NOT NULL,
  gross_salary_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (gross_salary_lyd >= 0),
  deducted_advance_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (deducted_advance_lyd >= 0),
  net_paid_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (net_paid_lyd >= 0),
  payment_splits_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.coupons (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  discount_type TEXT NOT NULL DEFAULT 'percent' CHECK (discount_type IN ('percent', 'fixed')),
  value_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (value_lyd >= 0),
  min_order_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (min_order_lyd >= 0),
  max_uses INT NOT NULL DEFAULT 100 CHECK (max_uses >= 1),
  used_count INT NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, code)
);

-- فهارس Tier S للاستعلامات المعزولة بالمستأجر
CREATE INDEX IF NOT EXISTS idx_logistics_partners_project_created ON public.logistics_partners (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_courier_settlements_project_date ON public.courier_settlements (project_id, settlement_date DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_project_date ON public.purchase_invoices (project_id, invoice_date DESC);
CREATE INDEX IF NOT EXISTS idx_employees_project_created ON public.employees (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_employee_advances_project_emp ON public.employee_advances (project_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_salary_payments_project_month ON public.salary_payments (project_id, salary_month DESC);
CREATE INDEX IF NOT EXISTS idx_coupons_project_active ON public.coupons (project_id, active);

-- تفعيل RLS الصارم بـ InitPlan (SELECT auth.uid()) على جميع الجداول السبعة الجديدة
ALTER TABLE public.logistics_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salary_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'logistics_partners', 'courier_settlements', 'purchase_invoices',
    'employees', 'employee_advances', 'salary_payments', 'coupons'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I_tenant_isolation ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY %I_tenant_isolation ON public.%I FOR ALL USING (public.is_project_member(project_id, (SELECT auth.uid()))) WITH CHECK (public.is_project_member(project_id, (SELECT auth.uid())))',
      tbl, tbl
    );
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 4. تحديث save_system_state_atomic لحفظ القسائم والإعلانات ذرياً (متوافق خلفياً)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_system_state_atomic(
  p_subscriptions JSONB,
  p_payments JSONB,
  p_admin_audits JSONB,
  p_vouchers JSONB DEFAULT '[]'::jsonb,
  p_announcements JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_service_role_caller('save_system_state_atomic');

  INSERT INTO public.subscriptions (id, project_id, plan, status, activation_code, starts_at, expires_at, price_lyd, payment_method, updated_at)
  SELECT
    (x->>'id')::UUID, (x->>'project_id')::UUID, x->>'plan', x->>'status', x->>'activation_code',
    COALESCE((x->>'starts_at')::TIMESTAMPTZ, NOW()), (x->>'expires_at')::TIMESTAMPTZ,
    COALESCE((x->>'price_lyd')::NUMERIC, 0), COALESCE(x->>'payment_method', ''), NOW()
  FROM jsonb_array_elements(COALESCE(p_subscriptions, '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    plan = EXCLUDED.plan, status = EXCLUDED.status, activation_code = EXCLUDED.activation_code,
    starts_at = EXCLUDED.starts_at, expires_at = EXCLUDED.expires_at,
    price_lyd = EXCLUDED.price_lyd, payment_method = EXCLUDED.payment_method, updated_at = NOW();

  INSERT INTO public.subscription_payments (id, subscription_id, project_id, amount_lyd, payment_method, paid_at)
  SELECT
    (x->>'id')::UUID, (x->>'subscription_id')::UUID, (x->>'project_id')::UUID,
    COALESCE((x->>'amount_lyd')::NUMERIC, 0), COALESCE(x->>'payment_method', 'يدوي'),
    COALESCE((x->>'paid_at')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_payments, '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    amount_lyd = EXCLUDED.amount_lyd, payment_method = EXCLUDED.payment_method, paid_at = EXCLUDED.paid_at;

  INSERT INTO public.audit_logs (id, project_id, actor_role, action, entity_type, entity_id, details)
  SELECT
    (x->>'id')::UUID, NULL, COALESCE(x->>'actor_role', 'admin'), COALESCE(x->>'action', 'ADMIN_ACTION'),
    COALESCE(x->>'entity_type', 'subscription'), COALESCE(x->>'entity_id', ''), COALESCE(x->>'details', '')
  FROM jsonb_array_elements(COALESCE(p_admin_audits, '[]'::jsonb)) x
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.activation_vouchers (id, code, plan, days, price_lyd, note, status, used_by_project_id, used_at, revoked_at, created_at)
  SELECT
    (x->>'id')::UUID, x->>'code', COALESCE(x->>'plan', 'full'), GREATEST(1, COALESCE((x->>'days')::INT, 30)),
    COALESCE((x->>'price_lyd')::NUMERIC, 0), COALESCE(x->>'note', ''), COALESCE(x->>'status', 'unused'),
    CASE WHEN public.is_valid_uuid(x->>'used_by_project_id') THEN (x->>'used_by_project_id')::UUID ELSE NULL END,
    CASE WHEN NULLIF(x->>'used_at', '') IS NOT NULL THEN (x->>'used_at')::TIMESTAMPTZ ELSE NULL END,
    CASE WHEN NULLIF(x->>'revoked_at', '') IS NOT NULL THEN (x->>'revoked_at')::TIMESTAMPTZ ELSE NULL END,
    COALESCE((x->>'created_at')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_vouchers, '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    status = EXCLUDED.status, used_by_project_id = EXCLUDED.used_by_project_id,
    used_at = EXCLUDED.used_at, revoked_at = EXCLUDED.revoked_at, note = EXCLUDED.note;

  INSERT INTO public.platform_announcements (id, title, body, tone, active, created_at)
  SELECT
    (x->>'id')::UUID, COALESCE(x->>'title', ''), COALESCE(x->>'body', ''),
    CASE WHEN (x->>'tone') IN ('info', 'success', 'warning') THEN x->>'tone' ELSE 'info' END,
    COALESCE((x->>'active')::BOOLEAN, TRUE),
    COALESCE((x->>'created_at')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_announcements, '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title, body = EXCLUDED.body, tone = EXCLUDED.tone, active = EXCLUDED.active;

  RETURN jsonb_build_object('ok', TRUE, 'saved_at', NOW());
END;
$$;

REVOKE ALL ON FUNCTION public.save_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB) FROM anon;
REVOKE ALL ON FUNCTION public.save_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.save_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;

-- ------------------------------------------------------------------------------
-- 5. دالة مكمّلة ذرية لحفظ كيانات المراحل 11–12 المعزولة بالمستأجر (مع advisory lock)
--    تُستدعى داخل save_tenant_snapshot_atomic بعد الحفظ الأساسي في نفس المعاملة
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_tenant_phase11_12_atomic(
  p_project_id UUID,
  p_snapshot JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_service_role_caller('save_tenant_phase11_12_atomic');
  PERFORM pg_advisory_xact_lock(hashtext('tenant_snapshot_' || p_project_id::TEXT));

  -- تحديث أعمدة project_settings للمراحل 11–12
  UPDATE public.project_settings SET
    ui_theme = COALESCE(NULLIF(p_snapshot->>'uiTheme', ''), 'emerald'),
    refund_delivery_on_return = COALESCE((p_snapshot->>'refundDeliveryOnReturn')::BOOLEAN, FALSE),
    business_sector = COALESCE(NULLIF(p_snapshot->>'businessSector', ''), 'food'),
    fx_rates = COALESCE(p_snapshot->'fxRates', '{"USD":5.5,"EUR":5.95,"TRY":0.16}'::jsonb),
    feasibility = COALESCE(p_snapshot->'feasibility', '{}'::jsonb),
    marketing_coach = COALESCE(p_snapshot->'marketingCoach', '{"recommendations":[],"budgetOverrideLYD":null,"lastAnalyzedAt":null}'::jsonb),
    updated_at = NOW()
  WHERE project_id = p_project_id;

  -- تحديث الأعمدة الإضافية على products / orders / financial_ledger / marketing_campaigns
  UPDATE public.products pr SET
    variants_json = COALESCE(x->'variants', '[]'::jsonb)
  FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) x
  WHERE pr.project_id = p_project_id AND pr.id = (x->>'id')::UUID;

  UPDATE public.orders ord SET
    shipping_payer = CASE WHEN (x->>'shippingPayer') = 'merchant' THEN 'merchant' ELSE 'customer' END,
    variant_label = COALESCE(x->>'variantLabel', ''),
    custom_note = COALESCE(x->>'customNote', ''),
    pre_order_json = CASE WHEN x ? 'preOrder' AND x->'preOrder' IS NOT NULL AND x->'preOrder' <> 'null'::jsonb THEN x->'preOrder' ELSE NULL END
  FROM jsonb_array_elements(COALESCE(p_snapshot->'bookings', '[]'::jsonb)) x
  WHERE ord.project_id = p_project_id AND ord.id = (x->>'id')::UUID;

  UPDATE public.financial_ledger ldg SET
    direction = CASE WHEN (x->>'direction') IN ('credit', 'debit', 'in', 'out') THEN x->>'direction' ELSE ldg.direction END,
    method = COALESCE(x->>'method', ''),
    account_id = COALESCE(x->>'accountId', '')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'ledger', '[]'::jsonb)) x
  WHERE ldg.project_id = p_project_id AND ldg.id = (x->>'id')::UUID;

  UPDATE public.marketing_campaigns mc SET
    meta_json = jsonb_strip_nulls(jsonb_build_object(
      'productId', x->'productId',
      'cogsLYD', x->'cogsLYD',
      'contributionMarginPct', x->'contributionMarginPct',
      'expectedRevenue', x->'expectedRevenue',
      'expectedOrders', x->'expectedOrders',
      'expectedRoas', x->'expectedRoas',
      'notes', x->'notes'
    ))
  FROM jsonb_array_elements(COALESCE(p_snapshot->'campaigns', '[]'::jsonb)) x
  WHERE mc.project_id = p_project_id AND mc.id = (x->>'id')::UUID;

  -- مزامنة الجداول السبعة الجديدة مع حذف اليتيم وعزل المستأجر
  DELETE FROM public.logistics_partners WHERE project_id = p_project_id;
  INSERT INTO public.logistics_partners (id, project_id, name, partner_type, phone, default_ship_fee_lyd, return_fee_lyd, storage_fee_per_order_lyd, warehouse_notes, created_at)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'name', ''), 'شركة توصيل'),
    CASE WHEN (x->>'type') = 'fulfillment' THEN 'fulfillment' ELSE 'courier' END,
    COALESCE(x->>'phone', ''), COALESCE((x->>'defaultShipFee')::NUMERIC, 0), COALESCE((x->>'returnFee')::NUMERIC, 0),
    COALESCE((x->>'storageFeePerOrder')::NUMERIC, 0), COALESCE(x->>'warehouseNotes', ''), COALESCE((x->>'createdAt')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_snapshot->'logisticsPartners', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, partner_type = EXCLUDED.partner_type, phone = EXCLUDED.phone,
    default_ship_fee_lyd = EXCLUDED.default_ship_fee_lyd, return_fee_lyd = EXCLUDED.return_fee_lyd,
    storage_fee_per_order_lyd = EXCLUDED.storage_fee_per_order_lyd, warehouse_notes = EXCLUDED.warehouse_notes
  WHERE public.logistics_partners.project_id = p_project_id;

  DELETE FROM public.courier_settlements WHERE project_id = p_project_id;
  INSERT INTO public.courier_settlements (id, project_id, courier_name, amount_lyd, target_account, storage_fees_lyd, return_fees_lyd, note, settlement_date, created_at)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'courierName', ''), 'مندوب'),
    COALESCE((x->>'amount')::NUMERIC, 0), COALESCE(x->>'targetAccount', 'cash'),
    COALESCE((x->>'storageFees')::NUMERIC, 0), COALESCE((x->>'returnFees')::NUMERIC, 0), COALESCE(x->>'note', ''),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END,
    COALESCE((x->>'createdAt')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_snapshot->'courierSettlements', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET amount_lyd = EXCLUDED.amount_lyd, target_account = EXCLUDED.target_account
  WHERE public.courier_settlements.project_id = p_project_id;

  DELETE FROM public.purchase_invoices WHERE project_id = p_project_id;
  INSERT INTO public.purchase_invoices (id, project_id, invoice_no, supplier_id, supplier_name, items_json, total_amount_lyd, paid_amount_lyd, remaining_amount_lyd, status, payment_splits_json, invoice_date, note, created_at)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'invoiceNo', ''), 'PUR-101'),
    CASE WHEN public.is_valid_uuid(x->>'supplierId') THEN (x->>'supplierId')::UUID ELSE NULL END,
    COALESCE(x->>'supplierName', ''), COALESCE(x->'items', '[]'::jsonb),
    COALESCE((x->>'totalAmount')::NUMERIC, 0), COALESCE((x->>'paidAmount')::NUMERIC, 0), COALESCE((x->>'remainingAmount')::NUMERIC, 0),
    COALESCE(x->>'status', 'credit'), COALESCE(x->'paymentSplits', '[]'::jsonb),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END,
    COALESCE(x->>'note', ''), COALESCE((x->>'createdAt')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_snapshot->'purchaseInvoices', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET paid_amount_lyd = EXCLUDED.paid_amount_lyd, remaining_amount_lyd = EXCLUDED.remaining_amount_lyd, status = EXCLUDED.status, payment_splits_json = EXCLUDED.payment_splits_json
  WHERE public.purchase_invoices.project_id = p_project_id;

  DELETE FROM public.salary_payments WHERE project_id = p_project_id;
  DELETE FROM public.employee_advances WHERE project_id = p_project_id;
  DELETE FROM public.employees WHERE project_id = p_project_id;

  INSERT INTO public.employees (id, project_id, name, role_title, phone, base_salary_lyd, active, created_at)
  SELECT (x->>'id')::UUID, p_project_id, COALESCE(NULLIF(x->>'name', ''), 'موظف'), COALESCE(x->>'role', 'موظف'),
    COALESCE(x->>'phone', ''), COALESCE((x->>'baseSalary')::NUMERIC, 0), COALESCE((x->>'active')::BOOLEAN, TRUE),
    COALESCE((x->>'createdAt')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_snapshot->'employees', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, role_title = EXCLUDED.role_title, base_salary_lyd = EXCLUDED.base_salary_lyd, active = EXCLUDED.active
  WHERE public.employees.project_id = p_project_id;

  INSERT INTO public.employee_advances (id, project_id, employee_id, employee_name, amount_lyd, settled_amount_lyd, payment_splits_json, advance_date, note, created_at)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'employeeId') THEN (x->>'employeeId')::UUID ELSE NULL END,
    COALESCE(x->>'employeeName', ''), COALESCE((x->>'amount')::NUMERIC, 0), COALESCE((x->>'settledAmount')::NUMERIC, 0),
    COALESCE(x->'paymentSplits', '[]'::jsonb),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END,
    COALESCE(x->>'note', ''), COALESCE((x->>'createdAt')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_snapshot->'employeeAdvances', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET settled_amount_lyd = EXCLUDED.settled_amount_lyd
  WHERE public.employee_advances.project_id = p_project_id;

  INSERT INTO public.salary_payments (id, project_id, employee_id, employee_name, salary_month, gross_salary_lyd, deducted_advance_lyd, net_paid_lyd, payment_splits_json, payment_date, note, created_at)
  SELECT (x->>'id')::UUID, p_project_id,
    CASE WHEN public.is_valid_uuid(x->>'employeeId') THEN (x->>'employeeId')::UUID ELSE NULL END,
    COALESCE(x->>'employeeName', ''), COALESCE(x->>'month', to_char(CURRENT_DATE, 'YYYY-MM')),
    COALESCE((x->>'grossSalary')::NUMERIC, 0), COALESCE((x->>'deductedAdvance')::NUMERIC, 0), COALESCE((x->>'netPaid')::NUMERIC, 0),
    COALESCE(x->'paymentSplits', '[]'::jsonb),
    CASE WHEN (x->>'date') ~ '^\d{4}-\d{2}-\d{2}' THEN (substr(x->>'date', 1, 10))::DATE ELSE CURRENT_DATE END,
    COALESCE(x->>'note', ''), COALESCE((x->>'createdAt')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_snapshot->'salaryPayments', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET net_paid_lyd = EXCLUDED.net_paid_lyd
  WHERE public.salary_payments.project_id = p_project_id;

  DELETE FROM public.coupons WHERE project_id = p_project_id;
  INSERT INTO public.coupons (id, project_id, code, discount_type, value_lyd, min_order_lyd, max_uses, used_count, active, created_at)
  SELECT (x->>'id')::UUID, p_project_id, UPPER(COALESCE(NULLIF(x->>'code', ''), 'CODE')),
    CASE WHEN (x->>'type') = 'fixed' THEN 'fixed' ELSE 'percent' END,
    COALESCE((x->>'value')::NUMERIC, 0), COALESCE((x->>'minOrder')::NUMERIC, 0),
    GREATEST(1, COALESCE((x->>'maxUses')::INT, 100)), GREATEST(0, COALESCE((x->>'usedCount')::INT, 0)),
    COALESCE((x->>'active')::BOOLEAN, TRUE), COALESCE((x->>'createdAt')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_snapshot->'coupons', '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET used_count = EXCLUDED.used_count, active = EXCLUDED.active
  WHERE public.coupons.project_id = p_project_id;

  RETURN jsonb_build_object('ok', TRUE, 'project_id', p_project_id);
END;
$$;

REVOKE ALL ON FUNCTION public.save_tenant_phase11_12_atomic(UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_tenant_phase11_12_atomic(UUID, JSONB) FROM anon;
REVOKE ALL ON FUNCTION public.save_tenant_phase11_12_atomic(UUID, JSONB) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.save_tenant_phase11_12_atomic(UUID, JSONB) TO service_role;
