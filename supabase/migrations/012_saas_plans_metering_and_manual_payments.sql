-- ============================================================================
-- Migration 012: SaaS Commercial Readiness — Configurable Plans, Manual Payment
-- Verification, Tenant Cost Metering, and Renewal Idempotency (STEP 58)
-- - Additive & Backward-Compatible (does NOT alter Migrations 001–011)
-- - Strict PostgreSQL RLS using (SELECT auth.uid()) InitPlan pattern
-- ============================================================================

-- 1. جدول كتالوج الباقات القابل للتهيئة من لوحة الإدارة (دون قفل أسعار نهائية في الكود)
CREATE TABLE IF NOT EXISTS public.saas_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  pricing_status TEXT NOT NULL DEFAULT 'pending_market_study'
    CHECK (pricing_status IN ('pending_market_study', 'draft', 'published')),
  configured_price_lyd NUMERIC(12,3) CHECK (configured_price_lyd IS NULL OR configured_price_lyd >= 0),
  default_days INTEGER NOT NULL DEFAULT 30 CHECK (default_days > 0),
  trial_days INTEGER NOT NULL DEFAULT 7 CHECK (trial_days >= 0),
  limits_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. جدول طلبات التحقق من الدفع اليدوي (المرحلة الأولى)
CREATE TABLE IF NOT EXISTS public.manual_payment_requests (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,
  days INTEGER NOT NULL DEFAULT 30 CHECK (days > 0),
  amount_lyd NUMERIC(12,3) NOT NULL CHECK (amount_lyd >= 0),
  payment_method TEXT NOT NULL,
  reference_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_verification'
    CHECK (status IN ('pending_verification', 'verified', 'rejected', 'failed')),
  idempotency_key TEXT UNIQUE,
  admin_note TEXT NOT NULL DEFAULT '',
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_manual_payment_requests_project_created
  ON public.manual_payment_requests (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_manual_payment_requests_status
  ON public.manual_payment_requests (status, created_at DESC);

-- 3. جدول قياس تكلفة تشغيل كل مستأجر شهرياً (التخزين + الذكاء الاصطناعي + الدعم)
CREATE TABLE IF NOT EXISTS public.tenant_usage_metrics (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  month_key TEXT NOT NULL,
  storage_bytes BIGINT NOT NULL DEFAULT 0 CHECK (storage_bytes >= 0),
  operations_count INTEGER NOT NULL DEFAULT 0 CHECK (operations_count >= 0),
  ai_tokens BIGINT NOT NULL DEFAULT 0 CHECK (ai_tokens >= 0),
  ai_cost_usd NUMERIC(12,6) NOT NULL DEFAULT 0 CHECK (ai_cost_usd >= 0),
  support_minutes INTEGER NOT NULL DEFAULT 0 CHECK (support_minutes >= 0),
  estimated_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (estimated_cost_lyd >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, month_key)
);

CREATE INDEX IF NOT EXISTS idx_tenant_usage_metrics_project_month
  ON public.tenant_usage_metrics (project_id, month_key DESC);

-- 4. أعمدة إضافية غير هدّامة على الاشتراكات ومدفوعات الاشتراكات
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS auto_renew BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

ALTER TABLE public.subscription_payments
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_payments_idem_unique
  ON public.subscription_payments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 5. تفعيل RLS بسياسة عزل المستأجرين وحماية لوحة الإدارة
ALTER TABLE public.saas_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manual_payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_usage_metrics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS saas_plans_read_all ON public.saas_plans;
CREATE POLICY saas_plans_read_all ON public.saas_plans
  FOR SELECT TO authenticated
  USING (active = TRUE);

DROP POLICY IF EXISTS saas_plans_admin_all ON public.saas_plans;
CREATE POLICY saas_plans_admin_all ON public.saas_plans
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = (SELECT auth.uid())));

DROP POLICY IF EXISTS manual_pay_req_tenant_select ON public.manual_payment_requests;
CREATE POLICY manual_pay_req_tenant_select ON public.manual_payment_requests
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.project_members pm
      WHERE pm.project_id = manual_payment_requests.project_id
        AND pm.user_id = (SELECT auth.uid())
    )
    OR EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS manual_pay_req_owner_insert ON public.manual_payment_requests;
CREATE POLICY manual_pay_req_owner_insert ON public.manual_payment_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    status = 'pending_verification'
    AND EXISTS (
      SELECT 1 FROM public.project_members pm
      WHERE pm.project_id = manual_payment_requests.project_id
        AND pm.user_id = (SELECT auth.uid())
        AND pm.role = 'owner'
    )
  );

DROP POLICY IF EXISTS tenant_usage_metrics_tenant_select ON public.tenant_usage_metrics;
CREATE POLICY tenant_usage_metrics_tenant_select ON public.tenant_usage_metrics
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.project_members pm
      WHERE pm.project_id = tenant_usage_metrics.project_id
        AND pm.user_id = (SELECT auth.uid())
    )
    OR EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = (SELECT auth.uid()))
  );
