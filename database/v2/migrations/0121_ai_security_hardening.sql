-- 0121: تحصين أمان المساعد الذكي (الدفعة 2):
-- 1) دالة app.ai_test_config() مقيدة حصراً بـ ai.settings.manage داخل معاملة واحدة (إغلاق TOCTOU في /ai/test-connection).
-- 2) تعافي تلقائي لمقترحات المسودات العالقة في حالة confirming عند تعطل الخادم منتصف التأكيد.

SET LOCAL ROLE qayd_owner;

CREATE OR REPLACE FUNCTION app.ai_test_config()
RETURNS TABLE (
  provider text,
  plan_tier text,
  model text,
  base_url text,
  api_key_enc text,
  fallback_provider text,
  fallback_plan_tier text,
  fallback_model text,
  fallback_base_url text,
  fallback_api_key_enc text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
BEGIN
  PERFORM app_private.require('ai.settings.manage', NULL);
  RETURN QUERY
  SELECT
    s.provider, s.plan_tier, s.model, s.base_url, s.api_key_enc,
    s.fallback_provider, s.fallback_plan_tier, s.fallback_model,
    s.fallback_base_url, s.fallback_api_key_enc
  FROM app.ai_settings s
  WHERE s.company_id = c;
END $$;

REVOKE ALL ON FUNCTION app.ai_test_config() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_test_config() TO qayd_app;

-- تحديث do_ai_claim_draft_proposal لتسجيل وقت المطالبة وoperation_id ذرياً
-- ومعالجة أي مقترح عالق في confirming لأكثر من 5 دقائق حتى لا يبقى مقفلاً للأبد.
CREATE OR REPLACE FUNCTION app_private.do_ai_claim_draft_proposal(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_id uuid := (p ->> 'proposal')::uuid;
  v_req_op uuid := COALESCE(NULLIF(btrim(coalesce(p ->> 'operation_id', '')), '')::uuid, p_op);
  d app.ai_draft_proposals;
BEGIN
  PERFORM app_private.require_any('ai.draft');
  SELECT * INTO d
  FROM app.ai_draft_proposals x
  WHERE x.company_id = c AND x.id = v_id AND x.user_id = u
  FOR UPDATE;

  IF d.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  -- إن علق المقترح في confirming لأكثر من 5 دقائق بسبب تعطل الخادم، نُحوّله إلى failed تلقائياً
  IF d.status = 'confirming' AND coalesce(d.decided_at, d.created_at) <= now() - interval '5 minutes' THEN
    UPDATE app.ai_draft_proposals x
    SET status = 'failed', decided_at = now(), error_code = 'CONFIRM_TIMEOUT'
    WHERE x.company_id = c AND x.id = v_id;
    RAISE EXCEPTION 'draft proposal timed out while confirming' USING ERRCODE = 'QDSTA', DETAIL = 'CONFIRM_TIMEOUT';
  END IF;

  IF d.status <> 'pending' THEN
    RAISE EXCEPTION 'draft proposal not pending' USING ERRCODE = 'QDSTA', DETAIL = upper(d.status);
  END IF;
  IF d.expires_at <= now() THEN
    UPDATE app.ai_draft_proposals x
    SET status = 'expired', decided_at = now(), error_code = 'PROPOSAL_EXPIRED'
    WHERE x.company_id = c AND x.id = v_id;
    RAISE EXCEPTION 'draft proposal expired' USING ERRCODE = 'QDSTA', DETAIL = 'EXPIRED';
  END IF;

  UPDATE app.ai_draft_proposals x
  SET status = 'confirming',
      operation_id = coalesce(x.operation_id, v_req_op),
      decided_at = now()
  WHERE x.company_id = c AND x.id = v_id;

  RETURN jsonb_build_object(
    'type', 'ai_draft_proposal',
    'id', d.id,
    'version', 1,
    'command_type', d.command_type,
    'payload', d.payload,
    'preview', d.preview,
    'status', 'confirming',
    'operation_id', coalesce(d.operation_id, v_req_op),
    'expires_at', d.expires_at
  );
END $$;

-- دالة تنظيف دورية للعامل الخلفي (qayd_worker) لتصفية المقترحات العالقة في confirming > 5 دقائق.
CREATE OR REPLACE FUNCTION app.worker_reap_stuck_ai_drafts() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE app.ai_draft_proposals
  SET status = 'failed',
      decided_at = now(),
      error_code = 'CONFIRM_TIMEOUT'
  WHERE status = 'confirming'
    AND coalesce(decided_at, created_at) <= now() - interval '5 minutes';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

REVOKE ALL ON FUNCTION app.worker_reap_stuck_ai_drafts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_reap_stuck_ai_drafts() TO qayd_worker;
