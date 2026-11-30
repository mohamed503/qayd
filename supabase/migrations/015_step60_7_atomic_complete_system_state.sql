-- ============================================================================
-- Migration 015 (STEP 60.7): Unified Atomic System & SaaS State Persistence
-- - Additive only (does NOT modify applied Migrations 001–014)
-- - Replaces split two-RPC persistence (save_system_state_atomic +
--   save_saas_system_state_atomic) with a single PostgreSQL ACID transaction:
--   public.save_complete_system_state_atomic(...)
-- - Covers: saas_plans, subscriptions (incl. cancel_at_period_end, auto_renew,
--   cancelled_at), subscription_payments (incl. idempotency_key),
--   manual_payment_requests (incl. idempotency_key), tenant_usage_metrics,
--   audit_logs (admin), activation_vouchers, platform_announcements.
-- - Enforces service_role-only execution, transaction-scoped advisory lock,
--   set-based upserts, tenant-isolation conflict guards, and full ROLLBACK on
--   any error (no exception swallowing).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.save_complete_system_state_atomic(
  p_subscriptions JSONB DEFAULT '[]'::jsonb,
  p_payments JSONB DEFAULT '[]'::jsonb,
  p_admin_audits JSONB DEFAULT '[]'::jsonb,
  p_vouchers JSONB DEFAULT '[]'::jsonb,
  p_announcements JSONB DEFAULT '[]'::jsonb,
  p_plans JSONB DEFAULT '[]'::jsonb,
  p_manual_payment_requests JSONB DEFAULT '[]'::jsonb,
  p_tenant_usage_metrics JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- 1. التحقق الصارم من هوية المستدعي (service_role فقط)
  PERFORM public.assert_service_role_caller('save_complete_system_state_atomic');

  -- 2. قفل معاملاتي موحّد يمنع تعارض الحفظ المتزامن ويتحرر تلقائياً عند COMMIT/ROLLBACK
  PERFORM pg_advisory_xact_lock(hashtext('complete_system_state_atomic'));

  -- 3. التحقق من أن جميع المعاملات الممررة مصفوفات JSON صالحة (أي خطأ يفرض ROLLBACK كامل)
  IF p_subscriptions IS NOT NULL AND jsonb_typeof(p_subscriptions) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_subscriptions must be a JSON array';
  END IF;
  IF p_payments IS NOT NULL AND jsonb_typeof(p_payments) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_payments must be a JSON array';
  END IF;
  IF p_admin_audits IS NOT NULL AND jsonb_typeof(p_admin_audits) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_admin_audits must be a JSON array';
  END IF;
  IF p_vouchers IS NOT NULL AND jsonb_typeof(p_vouchers) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_vouchers must be a JSON array';
  END IF;
  IF p_announcements IS NOT NULL AND jsonb_typeof(p_announcements) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_announcements must be a JSON array';
  END IF;
  IF p_plans IS NOT NULL AND jsonb_typeof(p_plans) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_plans must be a JSON array';
  END IF;
  IF p_manual_payment_requests IS NOT NULL AND jsonb_typeof(p_manual_payment_requests) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_manual_payment_requests must be a JSON array';
  END IF;
  IF p_tenant_usage_metrics IS NOT NULL AND jsonb_typeof(p_tenant_usage_metrics) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_tenant_usage_metrics must be a JSON array';
  END IF;

  -- 4. كتالوج الباقات القابل للتهيئة (saas_plans)
  INSERT INTO public.saas_plans (
    id, name, pricing_status, configured_price_lyd,
    default_days, trial_days, limits_json, active, updated_at
  )
  SELECT
    x->>'id',
    COALESCE(NULLIF(x->>'name', ''), x->>'id'),
    COALESCE(NULLIF(x->>'pricing_status', ''), 'pending_market_study'),
    CASE
      WHEN x ? 'configured_price_lyd'
        AND x->>'configured_price_lyd' IS NOT NULL
        AND x->>'configured_price_lyd' <> ''
      THEN (x->>'configured_price_lyd')::NUMERIC(12,3)
      ELSE NULL
    END,
    GREATEST(1, COALESCE((x->>'default_days')::INTEGER, 30)),
    GREATEST(0, COALESCE((x->>'trial_days')::INTEGER, 7)),
    COALESCE(x->'limits_json', '{}'::jsonb),
    COALESCE((x->>'active')::BOOLEAN, TRUE),
    NOW()
  FROM jsonb_array_elements(COALESCE(p_plans, '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    pricing_status = EXCLUDED.pricing_status,
    configured_price_lyd = EXCLUDED.configured_price_lyd,
    default_days = EXCLUDED.default_days,
    trial_days = EXCLUDED.trial_days,
    limits_json = EXCLUDED.limits_json,
    active = EXCLUDED.active,
    updated_at = NOW();

  -- 5. الاشتراكات (الأساسية + حقول الإلغاء والتجديد التلقائي في عملية واحدة مع عزل المستأجر)
  INSERT INTO public.subscriptions (
    id, project_id, plan, status, activation_code,
    starts_at, expires_at, price_lyd, payment_method,
    cancel_at_period_end, auto_renew, cancelled_at, updated_at
  )
  SELECT
    (x->>'id')::UUID,
    (x->>'project_id')::UUID,
    x->>'plan',
    x->>'status',
    x->>'activation_code',
    COALESCE(NULLIF(x->>'starts_at', '')::TIMESTAMPTZ, NOW()),
    (x->>'expires_at')::TIMESTAMPTZ,
    COALESCE((x->>'price_lyd')::NUMERIC(12,3), 0),
    COALESCE(x->>'payment_method', ''),
    COALESCE((x->>'cancel_at_period_end')::BOOLEAN, FALSE),
    COALESCE((x->>'auto_renew')::BOOLEAN, FALSE),
    CASE WHEN NULLIF(x->>'cancelled_at', '') IS NOT NULL THEN (x->>'cancelled_at')::TIMESTAMPTZ ELSE NULL END,
    NOW()
  FROM jsonb_array_elements(COALESCE(p_subscriptions, '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    plan = EXCLUDED.plan,
    status = EXCLUDED.status,
    activation_code = EXCLUDED.activation_code,
    starts_at = EXCLUDED.starts_at,
    expires_at = EXCLUDED.expires_at,
    price_lyd = EXCLUDED.price_lyd,
    payment_method = EXCLUDED.payment_method,
    cancel_at_period_end = EXCLUDED.cancel_at_period_end,
    auto_renew = EXCLUDED.auto_renew,
    cancelled_at = EXCLUDED.cancelled_at,
    updated_at = NOW()
  WHERE public.subscriptions.project_id = EXCLUDED.project_id;

  -- 6. دفعات الاشتراكات مع مفاتيح منع التكرار المعزولة لكل مشروع
  WITH incoming_payments AS (
    SELECT
      (x->>'id')::UUID AS id,
      (x->>'subscription_id')::UUID AS subscription_id,
      (x->>'project_id')::UUID AS project_id,
      COALESCE((x->>'amount_lyd')::NUMERIC(12,3), 0) AS amount_lyd,
      COALESCE(NULLIF(x->>'payment_method', ''), 'يدوي') AS payment_method,
      NULLIF(btrim(COALESCE(x->>'idempotency_key', '')), '') AS idempotency_key,
      COALESCE(NULLIF(x->>'paid_at', '')::TIMESTAMPTZ, NOW()) AS paid_at,
      ROW_NUMBER() OVER (
        PARTITION BY (x->>'project_id')::UUID, NULLIF(btrim(COALESCE(x->>'idempotency_key', '')), '')
        ORDER BY COALESCE(NULLIF(x->>'paid_at', '')::TIMESTAMPTZ, NOW()) ASC, (x->>'id')::UUID ASC
      ) AS idem_rn
    FROM jsonb_array_elements(COALESCE(p_payments, '[]'::jsonb)) x
  )
  INSERT INTO public.subscription_payments (
    id, subscription_id, project_id, amount_lyd, payment_method, idempotency_key, paid_at
  )
  SELECT
    ip.id, ip.subscription_id, ip.project_id, ip.amount_lyd, ip.payment_method, ip.idempotency_key, ip.paid_at
  FROM incoming_payments ip
  WHERE (ip.idempotency_key IS NULL OR ip.idem_rn = 1)
    AND NOT EXISTS (
      SELECT 1 FROM public.subscription_payments sp
      WHERE ip.idempotency_key IS NOT NULL
        AND sp.project_id = ip.project_id
        AND sp.idempotency_key = ip.idempotency_key
        AND sp.id <> ip.id
    )
  ON CONFLICT (id) DO UPDATE SET
    amount_lyd = EXCLUDED.amount_lyd,
    payment_method = EXCLUDED.payment_method,
    idempotency_key = COALESCE(EXCLUDED.idempotency_key, public.subscription_payments.idempotency_key),
    paid_at = EXCLUDED.paid_at
  WHERE public.subscription_payments.project_id = EXCLUDED.project_id;

  -- 7. طلبات التحقق من الدفع اليدوي مع منع التكرار المعزول لكل مشروع
  WITH incoming_manual_reqs AS (
    SELECT
      (x->>'id')::UUID AS id,
      (x->>'project_id')::UUID AS project_id,
      COALESCE(NULLIF(x->>'plan_id', ''), 'basic') AS plan_id,
      GREATEST(1, COALESCE((x->>'days')::INTEGER, 30)) AS days,
      GREATEST(0, COALESCE((x->>'amount_lyd')::NUMERIC(12,3), 0)) AS amount_lyd,
      COALESCE(NULLIF(x->>'payment_method', ''), 'موبي كاش') AS payment_method,
      COALESCE(x->>'reference_no', '') AS reference_no,
      COALESCE(x->>'note', '') AS note,
      COALESCE(NULLIF(x->>'status', ''), 'pending_verification') AS status,
      NULLIF(btrim(COALESCE(x->>'idempotency_key', '')), '') AS idempotency_key,
      COALESCE(x->>'admin_note', '') AS admin_note,
      CASE WHEN NULLIF(x->>'verified_at', '') IS NOT NULL THEN (x->>'verified_at')::TIMESTAMPTZ ELSE NULL END AS verified_at,
      COALESCE(NULLIF(x->>'created_at', '')::TIMESTAMPTZ, NOW()) AS created_at,
      ROW_NUMBER() OVER (
        PARTITION BY (x->>'project_id')::UUID, NULLIF(btrim(COALESCE(x->>'idempotency_key', '')), '')
        ORDER BY COALESCE(NULLIF(x->>'created_at', '')::TIMESTAMPTZ, NOW()) ASC, (x->>'id')::UUID ASC
      ) AS idem_rn
    FROM jsonb_array_elements(COALESCE(p_manual_payment_requests, '[]'::jsonb)) x
  )
  INSERT INTO public.manual_payment_requests (
    id, project_id, plan_id, days, amount_lyd, payment_method, reference_no, note,
    status, idempotency_key, admin_note, verified_at, created_at
  )
  SELECT
    im.id, im.project_id, im.plan_id, im.days, im.amount_lyd, im.payment_method, im.reference_no, im.note,
    im.status, im.idempotency_key, im.admin_note, im.verified_at, im.created_at
  FROM incoming_manual_reqs im
  WHERE (im.idempotency_key IS NULL OR im.idem_rn = 1)
    AND NOT EXISTS (
      SELECT 1 FROM public.manual_payment_requests mr
      WHERE im.idempotency_key IS NOT NULL
        AND mr.project_id = im.project_id
        AND mr.idempotency_key = im.idempotency_key
        AND mr.id <> im.id
    )
  ON CONFLICT (id) DO UPDATE SET
    status = EXCLUDED.status,
    admin_note = EXCLUDED.admin_note,
    verified_at = EXCLUDED.verified_at,
    idempotency_key = COALESCE(EXCLUDED.idempotency_key, public.manual_payment_requests.idempotency_key)
  WHERE public.manual_payment_requests.project_id = EXCLUDED.project_id;

  -- 8. مقاييس استخدام المشاريع الشهرية (tenant_usage_metrics)
  INSERT INTO public.tenant_usage_metrics (
    id, project_id, month_key, storage_bytes, operations_count,
    ai_tokens, ai_cost_usd, support_minutes, estimated_cost_lyd, updated_at
  )
  SELECT
    (x->>'id')::UUID,
    (x->>'project_id')::UUID,
    COALESCE(NULLIF(x->>'month_key', ''), to_char(NOW(), 'YYYY-MM')),
    GREATEST(0, COALESCE((x->>'storage_bytes')::BIGINT, 0)),
    GREATEST(0, COALESCE((x->>'operations_count')::INTEGER, 0)),
    GREATEST(0, COALESCE((x->>'ai_tokens')::BIGINT, 0)),
    GREATEST(0, COALESCE((x->>'ai_cost_usd')::NUMERIC(12,6), 0)),
    GREATEST(0, COALESCE((x->>'support_minutes')::INTEGER, 0)),
    GREATEST(0, COALESCE((x->>'estimated_cost_lyd')::NUMERIC(12,3), 0)),
    NOW()
  FROM jsonb_array_elements(COALESCE(p_tenant_usage_metrics, '[]'::jsonb)) x
  ON CONFLICT (project_id, month_key) DO UPDATE SET
    storage_bytes = EXCLUDED.storage_bytes,
    operations_count = EXCLUDED.operations_count,
    ai_tokens = EXCLUDED.ai_tokens,
    ai_cost_usd = EXCLUDED.ai_cost_usd,
    support_minutes = EXCLUDED.support_minutes,
    estimated_cost_lyd = EXCLUDED.estimated_cost_lyd,
    updated_at = NOW();

  -- 9. سجلات تدقيق إدارة المنصة (audit_logs حيث project_id IS NULL)
  INSERT INTO public.audit_logs (
    id, project_id, actor_role, action, entity_type, entity_id, details
  )
  SELECT
    (x->>'id')::UUID,
    NULL,
    COALESCE(x->>'actor_role', 'admin'),
    COALESCE(x->>'action', 'ADMIN_ACTION'),
    COALESCE(x->>'entity_type', 'subscription'),
    COALESCE(x->>'entity_id', ''),
    COALESCE(x->>'details', '')
  FROM jsonb_array_elements(COALESCE(p_admin_audits, '[]'::jsonb)) x
  ON CONFLICT (id) DO NOTHING;

  -- 10. قسائم التفعيل (activation_vouchers)
  INSERT INTO public.activation_vouchers (
    id, code, plan, days, price_lyd, note, status,
    used_by_project_id, used_at, revoked_at, created_at
  )
  SELECT
    (x->>'id')::UUID,
    x->>'code',
    COALESCE(x->>'plan', 'full'),
    GREATEST(1, COALESCE((x->>'days')::INT, 30)),
    COALESCE((x->>'price_lyd')::NUMERIC(14,3), 0),
    COALESCE(x->>'note', ''),
    COALESCE(x->>'status', 'unused'),
    CASE WHEN public.is_valid_uuid(x->>'used_by_project_id') THEN (x->>'used_by_project_id')::UUID ELSE NULL END,
    CASE WHEN NULLIF(x->>'used_at', '') IS NOT NULL THEN (x->>'used_at')::TIMESTAMPTZ ELSE NULL END,
    CASE WHEN NULLIF(x->>'revoked_at', '') IS NOT NULL THEN (x->>'revoked_at')::TIMESTAMPTZ ELSE NULL END,
    COALESCE(NULLIF(x->>'created_at', '')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_vouchers, '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    status = EXCLUDED.status,
    used_by_project_id = EXCLUDED.used_by_project_id,
    used_at = EXCLUDED.used_at,
    revoked_at = EXCLUDED.revoked_at,
    note = EXCLUDED.note;

  -- 11. إعلانات المنصة (platform_announcements)
  INSERT INTO public.platform_announcements (
    id, title, body, tone, active, created_at
  )
  SELECT
    (x->>'id')::UUID,
    COALESCE(x->>'title', ''),
    COALESCE(x->>'body', ''),
    CASE WHEN (x->>'tone') IN ('info', 'success', 'warning') THEN x->>'tone' ELSE 'info' END,
    COALESCE((x->>'active')::BOOLEAN, TRUE),
    COALESCE(NULLIF(x->>'created_at', '')::TIMESTAMPTZ, NOW())
  FROM jsonb_array_elements(COALESCE(p_announcements, '[]'::jsonb)) x
  ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title,
    body = EXCLUDED.body,
    tone = EXCLUDED.tone,
    active = EXCLUDED.active;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'rpc', 'save_complete_system_state_atomic',
    'saved_at', NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_complete_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_complete_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_complete_system_state_atomic(JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;
