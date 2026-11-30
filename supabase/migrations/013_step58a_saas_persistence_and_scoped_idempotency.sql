-- ============================================================================
-- Migration 013 (STEP 58A): Complete SaaS Persistence & Tenant-Scoped Idempotency
-- - Additive only (does NOT modify applied Migrations 001–012)
-- - Fixes global UNIQUE scope on manual_payment_requests.idempotency_key and
--   subscription_payments.idempotency_key -> scoped per (project_id, idempotency_key)
-- - Adds atomic RPC save_saas_system_state_atomic (service_role only + advisory lock)
-- ============================================================================

-- 1. استبدال القيد العالمي لـ idempotency_key بقيد معزول لكل مشروع (project_id, idempotency_key)
ALTER TABLE public.manual_payment_requests
  DROP CONSTRAINT IF EXISTS manual_payment_requests_idempotency_key_key;

DROP INDEX IF EXISTS public.idx_manual_payment_requests_project_idem_unique;
CREATE UNIQUE INDEX idx_manual_payment_requests_project_idem_unique
  ON public.manual_payment_requests (project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND btrim(idempotency_key) <> '';

DROP INDEX IF EXISTS public.idx_subscription_payments_idem_unique;
CREATE UNIQUE INDEX idx_subscription_payments_project_idem_unique
  ON public.subscription_payments (project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND btrim(idempotency_key) <> '';

-- 2. دالة RPC ذرية لحفظ كتالوج الباقات وطلبات الدفع اليدوي وحقول الإلغاء ومفاتيح منع التكرار ومقاييس الاستهلاك
CREATE OR REPLACE FUNCTION public.save_saas_system_state_atomic(
  p_plans JSONB DEFAULT '[]'::jsonb,
  p_manual_payment_requests JSONB DEFAULT '[]'::jsonb,
  p_subscriptions_meta JSONB DEFAULT '[]'::jsonb,
  p_payment_idempotency JSONB DEFAULT '[]'::jsonb,
  p_tenant_usage_metrics JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item JSONB;
  v_id UUID;
  v_pid UUID;
BEGIN
  PERFORM public.assert_service_role_caller();
  PERFORM pg_advisory_xact_lock(hashtext('saas_system_state_atomic'));

  -- أ) حفظ وتحديث كتالوج الباقات القابل للتهيئة (saas_plans)
  IF jsonb_typeof(p_plans) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_plans) LOOP
      INSERT INTO public.saas_plans (
        id, name, pricing_status, configured_price_lyd, default_days, trial_days, limits_json, active, updated_at
      ) VALUES (
        v_item->>'id',
        COALESCE(NULLIF(v_item->>'name', ''), v_item->>'id'),
        COALESCE(NULLIF(v_item->>'pricing_status', ''), 'pending_market_study'),
        CASE WHEN v_item ? 'configured_price_lyd' AND v_item->>'configured_price_lyd' IS NOT NULL AND v_item->>'configured_price_lyd' <> ''
          THEN (v_item->>'configured_price_lyd')::NUMERIC(12,3) ELSE NULL END,
        GREATEST(1, COALESCE((v_item->>'default_days')::INTEGER, 30)),
        GREATEST(0, COALESCE((v_item->>'trial_days')::INTEGER, 7)),
        COALESCE(v_item->'limits_json', '{}'::jsonb),
        COALESCE((v_item->>'active')::BOOLEAN, TRUE),
        NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        pricing_status = EXCLUDED.pricing_status,
        configured_price_lyd = EXCLUDED.configured_price_lyd,
        default_days = EXCLUDED.default_days,
        trial_days = EXCLUDED.trial_days,
        limits_json = EXCLUDED.limits_json,
        active = EXCLUDED.active,
        updated_at = NOW();
    END LOOP;
  END IF;

  -- ب) حفظ وتحديث طلبات التحقق من الدفع اليدوي (manual_payment_requests) مع عزل المستأجرين
  IF jsonb_typeof(p_manual_payment_requests) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_manual_payment_requests) LOOP
      v_id := (v_item->>'id')::UUID;
      v_pid := (v_item->>'project_id')::UUID;
      INSERT INTO public.manual_payment_requests (
        id, project_id, plan_id, days, amount_lyd, payment_method, reference_no, note,
        status, idempotency_key, admin_note, verified_at, created_at
      ) VALUES (
        v_id,
        v_pid,
        COALESCE(NULLIF(v_item->>'plan_id', ''), 'basic'),
        GREATEST(1, COALESCE((v_item->>'days')::INTEGER, 30)),
        GREATEST(0, COALESCE((v_item->>'amount_lyd')::NUMERIC(12,3), 0)),
        COALESCE(NULLIF(v_item->>'payment_method', ''), 'موبي كاش'),
        COALESCE(v_item->>'reference_no', ''),
        COALESCE(v_item->>'note', ''),
        COALESCE(NULLIF(v_item->>'status', ''), 'pending_verification'),
        NULLIF(btrim(COALESCE(v_item->>'idempotency_key', '')), ''),
        COALESCE(v_item->>'admin_note', ''),
        CASE WHEN NULLIF(v_item->>'verified_at', '') IS NOT NULL THEN (v_item->>'verified_at')::TIMESTAMPTZ ELSE NULL END,
        COALESCE(NULLIF(v_item->>'created_at', '')::TIMESTAMPTZ, NOW())
      )
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        admin_note = EXCLUDED.admin_note,
        verified_at = EXCLUDED.verified_at
      WHERE public.manual_payment_requests.project_id = EXCLUDED.project_id;
    END LOOP;
  END IF;

  -- ج) تحديث حقول الإلغاء والتجديد التلقائي على جدول subscriptions
  IF jsonb_typeof(p_subscriptions_meta) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_subscriptions_meta) LOOP
      UPDATE public.subscriptions
      SET
        cancel_at_period_end = COALESCE((v_item->>'cancel_at_period_end')::BOOLEAN, FALSE),
        auto_renew = COALESCE((v_item->>'auto_renew')::BOOLEAN, FALSE),
        cancelled_at = CASE WHEN NULLIF(v_item->>'cancelled_at', '') IS NOT NULL THEN (v_item->>'cancelled_at')::TIMESTAMPTZ ELSE NULL END
      WHERE id = (v_item->>'id')::UUID
        AND project_id = (v_item->>'project_id')::UUID;
    END LOOP;
  END IF;

  -- د) تحديث مفاتيح منع التكرار على subscription_payments
  IF jsonb_typeof(p_payment_idempotency) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_payment_idempotency) LOOP
      UPDATE public.subscription_payments
      SET idempotency_key = NULLIF(btrim(COALESCE(v_item->>'idempotency_key', '')), '')
      WHERE id = (v_item->>'id')::UUID
        AND project_id = (v_item->>'project_id')::UUID;
    END LOOP;
  END IF;

  -- هـ) حفظ مقاييس تكلفة تشغيل كل مستأجر (tenant_usage_metrics)
  IF jsonb_typeof(p_tenant_usage_metrics) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_tenant_usage_metrics) LOOP
      v_id := (v_item->>'id')::UUID;
      v_pid := (v_item->>'project_id')::UUID;
      INSERT INTO public.tenant_usage_metrics (
        id, project_id, month_key, storage_bytes, operations_count,
        ai_tokens, ai_cost_usd, support_minutes, estimated_cost_lyd, updated_at
      ) VALUES (
        v_id,
        v_pid,
        COALESCE(NULLIF(v_item->>'month_key', ''), to_char(NOW(), 'YYYY-MM')),
        GREATEST(0, COALESCE((v_item->>'storage_bytes')::BIGINT, 0)),
        GREATEST(0, COALESCE((v_item->>'operations_count')::INTEGER, 0)),
        GREATEST(0, COALESCE((v_item->>'ai_tokens')::BIGINT, 0)),
        GREATEST(0, COALESCE((v_item->>'ai_cost_usd')::NUMERIC(12,6), 0)),
        GREATEST(0, COALESCE((v_item->>'support_minutes')::INTEGER, 0)),
        GREATEST(0, COALESCE((v_item->>'estimated_cost_lyd')::NUMERIC(12,3), 0)),
        NOW()
      )
      ON CONFLICT (project_id, month_key) DO UPDATE SET
        storage_bytes = EXCLUDED.storage_bytes,
        operations_count = EXCLUDED.operations_count,
        ai_tokens = EXCLUDED.ai_tokens,
        ai_cost_usd = EXCLUDED.ai_cost_usd,
        support_minutes = EXCLUDED.support_minutes,
        estimated_cost_lyd = EXCLUDED.estimated_cost_lyd,
        updated_at = NOW();
    END LOOP;
  END IF;

  RETURN jsonb_build_object('ok', TRUE);
END;
$$;

REVOKE ALL ON FUNCTION public.save_saas_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_saas_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_saas_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;
