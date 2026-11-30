-- ==============================================================================
-- مشروعي من بيتي (Mashroui Min Beiti) — Migration 001: Initial Schema
-- Target: PostgreSQL 15+ / Supabase
-- Currency: LYD (الدينار الليبي) — NUMERIC(12,3) لدعم الدرهم والكسور بدقة محاسبية
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. المشاريع / المستأجرين (Tenants / Projects)
CREATE TABLE IF NOT EXISTS public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL, -- يرتبط بـ auth.users(id) في Supabase
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'sweets',
  stage TEXT NOT NULL DEFAULT 'start' CHECK (stage IN ('start', 'revive', 'scale')),
  city TEXT DEFAULT 'طرابلس',
  whatsapp_phone TEXT,
  logo_url TEXT,
  description TEXT,
  delivery_settings JSONB NOT NULL DEFAULT '{"defaultFee":10,"freeAbove":200,"zones":["طرابلس","بنغازي","مصراتة"]}'::jsonb,
  payment_methods JSONB NOT NULL DEFAULT '["cod","mobicash","sadad"]'::jsonb,
  return_policy TEXT DEFAULT 'يمكن الاستبدال خلال 24 ساعة في حال وجود خطأ في الطلب.',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. أعضاء المشروع والصلاحيات (Project Members & RBAC)
CREATE TABLE IF NOT EXISTS public.project_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff', 'accountant')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, user_id)
);

-- 3. مديرو المنصة (Platform Admins — معزولون تماماً عن مستخدمي المشاريع)
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id UUID PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('super_admin', 'admin', 'support')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. الاشتراكات وسجل المدفوعات (Subscriptions — التحقق على الخادم فقط)
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK (plan IN ('trial', 'basic', 'full')),
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'expired', 'cancelled')),
  activation_code TEXT UNIQUE NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  price_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  payment_method TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.subscription_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id UUID NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  amount_lyd NUMERIC(12,3) NOT NULL CHECK (amount_lyd >= 0),
  payment_method TEXT NOT NULL,
  reference_no TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  recorded_by UUID
);

-- 5. الموردون (Suppliers)
CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  city TEXT,
  notes TEXT,
  balance_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. المخزون والمواد الخام (Inventory Items)
CREATE TABLE IF NOT EXISTS public.inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  sku TEXT,
  unit TEXT NOT NULL DEFAULT 'قطعة',
  base_unit TEXT NOT NULL DEFAULT 'قطعة',
  unit_factor NUMERIC(12,4) NOT NULL DEFAULT 1 CHECK (unit_factor > 0),
  qty NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (qty >= 0),
  min_qty NUMERIC(12,3) NOT NULL DEFAULT 5,
  unit_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (unit_cost_lyd >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. المنتجات والمتجر (Products)
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT DEFAULT 'عام',
  description TEXT,
  image_url TEXT,
  price_lyd NUMERIC(12,3) NOT NULL CHECK (price_lyd >= 0),
  unit_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (unit_cost_lyd >= 0),
  packaging_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  labor_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  overhead_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  waste_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. وصفات الإنتاج / مكونات المنتجات (BOM / Product Recipes)
CREATE TABLE IF NOT EXISTS public.product_recipes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  inventory_item_id UUID NOT NULL REFERENCES public.inventory_items(id) ON DELETE RESTRICT,
  qty_per_unit NUMERIC(12,4) NOT NULL CHECK (qty_per_unit > 0),
  unit TEXT NOT NULL DEFAULT 'قطعة',
  UNIQUE (product_id, inventory_item_id)
);

-- 9. العملاء (CRM Customers)
CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  city TEXT,
  address TEXT,
  segment TEXT NOT NULL DEFAULT 'lead' CHECK (segment IN ('lead', 'new', 'repeat', 'vip', 'inactive')),
  loyalty_points INTEGER NOT NULL DEFAULT 0,
  referral_code TEXT,
  referred_by UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  occasion_note TEXT,
  preferences_note TEXT,
  next_followup_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. الطلبات وبنودها (Orders & Order Items)
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  order_no TEXT NOT NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  delivery_address TEXT,
  courier_name TEXT,
  delivery_date DATE,
  delivery_time TEXT,
  payment_method TEXT NOT NULL DEFAULT 'cod',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'preparing', 'ready', 'with_courier', 'delivered', 'cancelled', 'returned')),
  subtotal_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  discount_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  delivery_fee_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  total_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  paid_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  cogs_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  stock_deducted BOOLEAN NOT NULL DEFAULT FALSE,
  stock_restored BOOLEAN NOT NULL DEFAULT FALSE,
  invoiced BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, order_no)
);

CREATE TABLE IF NOT EXISTS public.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  qty NUMERIC(12,3) NOT NULL CHECK (qty > 0),
  unit_price_lyd NUMERIC(12,3) NOT NULL CHECK (unit_price_lyd >= 0),
  unit_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  line_total_lyd NUMERIC(12,3) NOT NULL
);

-- 11. حركات المخزون (Inventory Movements — تمنع تكرار الخصم أو الإضافة عبر idempotency_key)
CREATE TABLE IF NOT EXISTS public.inventory_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  inventory_item_id UUID NOT NULL REFERENCES public.inventory_items(id) ON DELETE CASCADE,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('purchase_in', 'order_out', 'return_in', 'cancel_restore', 'adjustment')),
  qty_delta NUMERIC(12,3) NOT NULL,
  unit_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  reference_type TEXT,
  reference_id UUID,
  idempotency_key TEXT UNIQUE,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. الفواتير والتحصيلات والدفعات الجزئية (Invoices & Payments)
CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  invoice_no TEXT NOT NULL,
  order_id UUID UNIQUE REFERENCES public.orders(id) ON DELETE SET NULL, -- يمنع تكرار الفاتورة لنفس الطلبية!
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  subtotal_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  delivery_fee_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  total_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  paid_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  cogs_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partial', 'paid', 'refunded', 'void')),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, invoice_no)
);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  payment_type TEXT NOT NULL CHECK (payment_type IN ('deposit', 'partial', 'final', 'refund')),
  method TEXT NOT NULL DEFAULT 'cod',
  amount_lyd NUMERIC(12,3) NOT NULL CHECK (amount_lyd > 0),
  reference_no TEXT,
  note TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. السجل المالي والمصاريف والأصول/الالتزامات (Financial Ledger)
CREATE TABLE IF NOT EXISTS public.financial_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('revenue', 'cogs', 'opex', 'purchase', 'cash_in', 'cash_out', 'refund', 'debt_in', 'debt_out', 'asset', 'liability')),
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  amount_lyd NUMERIC(12,3) NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
  reference_type TEXT,
  reference_id UUID,
  idempotency_key TEXT UNIQUE,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. الحملات التسويقية وتقويم المحتوى (Marketing Campaigns & Calendar)
CREATE TABLE IF NOT EXISTS public.marketing_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  channel TEXT NOT NULL,
  spend_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  leads_count INTEGER NOT NULL DEFAULT 0,
  orders_count INTEGER NOT NULL DEFAULT 0,
  revenue_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  start_date DATE,
  end_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. سجل التدقيق الشامل (Audit Log — لكل عملية حساسة أو إدارية أو مالية)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES public.projects(id) ON DELETE CASCADE,
  actor_id UUID,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  before_data JSONB,
  after_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- الفهارس الأساسية للأداء العالي مع آلاف المستخدمين
CREATE INDEX IF NOT EXISTS idx_projects_owner ON public.projects(owner_id);
CREATE INDEX IF NOT EXISTS idx_orders_project_status ON public.orders(project_id, status, delivery_date);
CREATE INDEX IF NOT EXISTS idx_invoices_project_issued ON public.invoices(project_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_project_date ON public.financial_ledger(project_id, entry_date DESC, entry_type);
CREATE INDEX IF NOT EXISTS idx_inv_moves_project_item ON public.inventory_movements(project_id, inventory_item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customers_project_seg ON public.customers(project_id, segment);
CREATE INDEX IF NOT EXISTS idx_audit_project_time ON public.audit_logs(project_id, created_at DESC);
