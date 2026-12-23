-- AI-3 المساعد الذكي: التوجيه بين النماذج (المجاني/المحلي/المدفوع + الاحتياطي)،
-- الإدخال الصوتي والصور في سجل التدقيق، وإضافة مسودة حساب فرعي (accounts.create) ببطاقة معاينة وتأكيد (ترحيل 0119).
SET LOCAL ROLE qayd_owner;

-- 1. توسيع جدول إعدادات المساعد لكل شركة (وضع التوجيه + الصوت + المزوّد الاحتياطي بمفتاح مشفّر) -----------------------
ALTER TABLE app.ai_settings
  ADD COLUMN routing_mode          text NOT NULL DEFAULT 'single' CHECK (routing_mode IN ('single', 'fallback', 'smart')),
  ADD COLUMN voice_enabled         boolean NOT NULL DEFAULT true,
  ADD COLUMN fallback_provider     text CHECK (fallback_provider IS NULL OR fallback_provider IN ('gemini', 'openai', 'anthropic', 'openai_compat')),
  ADD COLUMN fallback_plan_tier    text NOT NULL DEFAULT 'paid' CHECK (fallback_plan_tier IN ('free', 'paid')),
  ADD COLUMN fallback_model        text CHECK (fallback_model IS NULL OR (fallback_model = btrim(fallback_model) AND char_length(fallback_model) BETWEEN 1 AND 120)),
  ADD COLUMN fallback_base_url     text CHECK (fallback_base_url IS NULL OR (fallback_base_url = btrim(fallback_base_url) AND fallback_base_url ~ '^https?://' AND char_length(fallback_base_url) BETWEEN 8 AND 300)),
  ADD COLUMN fallback_api_key_enc  text CHECK (fallback_api_key_enc IS NULL OR char_length(fallback_api_key_enc) BETWEEN 20 AND 4000);

-- 2. توسيع سجل التدقيق ai_audit_log بنوع الإدخال (نص/صوت/صورة) ومسار التوجيه (أساسي/احتياطي) ---------------------------
ALTER TABLE app.ai_audit_log
  ADD COLUMN input_mode text NOT NULL DEFAULT 'text' CHECK (input_mode IN ('text', 'voice', 'image')),
  ADD COLUMN routed_via text NOT NULL DEFAULT 'primary' CHECK (routed_via IN ('primary', 'fallback'));

-- 3. توسيع القائمة البيضاء المغلقة للمسودات في ai_draft_proposals لضم accounts.create (المسودة الثامنة) ----------------
ALTER TABLE app.ai_draft_proposals DROP CONSTRAINT IF EXISTS ai_draft_proposals_command_type_check;
ALTER TABLE app.ai_draft_proposals ADD CONSTRAINT ai_draft_proposals_command_type_check
  CHECK (command_type IN (
    'sales.save',
    'purchases.save',
    'po.save',
    'journal.save_draft',
    'finance.save_draft',
    'parties.create',
    'catalog.create_product',
    'accounts.create'
  ));

CREATE OR REPLACE FUNCTION app.ai_create_draft_proposal(
  p_id uuid,
  p_command_type text,
  p_payload jsonb,
  p_preview jsonb,
  p_expires_minutes integer DEFAULT 30
) RETURNS TABLE (
  id           uuid,
  command_type text,
  status       text,
  expires_at   timestamptz,
  created_at   timestamptz
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_mins integer := greatest(1, least(coalesce(p_expires_minutes, 30), 120));
  v_exp timestamptz := now() + make_interval(mins => v_mins);
BEGIN
  PERFORM app_private.require_any('ai.draft');
  IF p_command_type NOT IN (
    'sales.save', 'purchases.save', 'po.save',
    'journal.save_draft', 'finance.save_draft',
    'parties.create', 'catalog.create_product', 'accounts.create'
  ) THEN
    PERFORM app_private.invalid('command_type');
  END IF;

  INSERT INTO app.ai_draft_proposals (company_id, id, user_id, command_type, payload, preview, status, expires_at)
  VALUES (c, p_id, u, p_command_type, p_payload, p_preview, 'pending', v_exp);

  RETURN QUERY
  SELECT x.id, x.command_type, x.status, x.expires_at, x.created_at
  FROM app.ai_draft_proposals x
  WHERE x.company_id = c AND x.id = p_id;
END $$;

-- 4. تحديث أمر حفظ إعدادات المساعد (للمالك فقط) مع دعم الحقول الجديدة والتوافق الكامل مع AI-1 --------------------------
CREATE OR REPLACE FUNCTION app_private.do_ai_save_settings(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_provider text := btrim(coalesce(p ->> 'provider', ''));
  v_tier text := btrim(coalesce(p ->> 'plan_tier', 'free'));
  v_model text := btrim(coalesce(p ->> 'model', ''));
  v_base_url text := NULLIF(btrim(coalesce(p ->> 'base_url', '')), '');
  v_key_enc text := NULLIF(btrim(coalesce(p ->> 'api_key_enc', '')), '');
  v_clear boolean := coalesce((p ->> 'clear_key')::boolean, false);
  v_limit integer := coalesce((p ->> 'daily_token_limit')::integer, 50000);
  v_enabled boolean := coalesce((p ->> 'enabled')::boolean, false);
  v_routing text := btrim(coalesce(p ->> 'routing_mode', 'single'));
  v_voice boolean := CASE WHEN p ? 'voice_enabled' THEN coalesce((p ->> 'voice_enabled')::boolean, true) ELSE true END;
  v_fb_provider text := NULLIF(btrim(coalesce(p ->> 'fallback_provider', '')), '');
  v_fb_tier text := btrim(coalesce(p ->> 'fallback_plan_tier', 'paid'));
  v_fb_model text := NULLIF(btrim(coalesce(p ->> 'fallback_model', '')), '');
  v_fb_base_url text := NULLIF(btrim(coalesce(p ->> 'fallback_base_url', '')), '');
  v_fb_key_enc text := NULLIF(btrim(coalesce(p ->> 'fallback_api_key_enc', '')), '');
  v_clear_fb boolean := coalesce((p ->> 'clear_fallback_key')::boolean, false);
  ex app.ai_settings;
  v_final_key text;
  v_final_fb_key text;
  v_ver integer;
BEGIN
  PERFORM app_private.require('ai.settings.manage', NULL);

  IF v_provider NOT IN ('gemini', 'openai', 'anthropic', 'openai_compat') THEN
    PERFORM app_private.invalid('provider');
  END IF;
  IF v_tier NOT IN ('free', 'paid') THEN
    PERFORM app_private.invalid('plan_tier');
  END IF;
  IF char_length(v_model) NOT BETWEEN 1 AND 120 THEN
    PERFORM app_private.invalid('model');
  END IF;
  IF v_provider = 'openai_compat' AND (v_base_url IS NULL OR v_base_url !~ '^https?://') THEN
    PERFORM app_private.invalid('base_url');
  END IF;
  IF v_provider <> 'openai_compat' THEN
    v_base_url := NULL;
  END IF;
  IF v_limit NOT BETWEEN 1000 AND 10000000 THEN
    PERFORM app_private.invalid('daily_token_limit');
  END IF;
  IF v_routing NOT IN ('single', 'fallback', 'smart') THEN
    PERFORM app_private.invalid('routing_mode');
  END IF;
  IF v_fb_tier NOT IN ('free', 'paid') THEN
    PERFORM app_private.invalid('fallback_plan_tier');
  END IF;
  IF v_fb_provider IS NOT NULL AND v_fb_provider NOT IN ('gemini', 'openai', 'anthropic', 'openai_compat') THEN
    PERFORM app_private.invalid('fallback_provider');
  END IF;
  IF v_fb_provider IS NOT NULL THEN
    IF v_fb_model IS NULL OR char_length(v_fb_model) NOT BETWEEN 1 AND 120 THEN
      PERFORM app_private.invalid('fallback_model');
    END IF;
    IF v_fb_provider = 'openai_compat' AND (v_fb_base_url IS NULL OR v_fb_base_url !~ '^https?://') THEN
      PERFORM app_private.invalid('fallback_base_url');
    END IF;
    IF v_fb_provider <> 'openai_compat' THEN
      v_fb_base_url := NULL;
    END IF;
  ELSE
    v_fb_model := NULL;
    v_fb_base_url := NULL;
  END IF;

  SELECT * INTO ex FROM app.ai_settings x WHERE x.company_id = c FOR UPDATE;

  IF v_clear THEN
    v_final_key := NULL;
  ELSIF v_key_enc IS NOT NULL THEN
    v_final_key := v_key_enc;
  ELSE
    v_final_key := ex.api_key_enc;
  END IF;

  IF v_clear_fb OR v_fb_provider IS NULL THEN
    v_final_fb_key := NULL;
  ELSIF v_fb_key_enc IS NOT NULL THEN
    v_final_fb_key := v_fb_key_enc;
  ELSE
    v_final_fb_key := ex.fallback_api_key_enc;
  END IF;

  IF v_enabled AND v_final_key IS NULL AND v_provider <> 'openai_compat' THEN
    PERFORM app_private.invalid_why('api_key', 'KEY_REQUIRED', NULL);
  END IF;

  IF ex.company_id IS NULL THEN
    INSERT INTO app.ai_settings (
      company_id, provider, plan_tier, model, base_url, api_key_enc, daily_token_limit, enabled,
      routing_mode, voice_enabled, fallback_provider, fallback_plan_tier, fallback_model, fallback_base_url, fallback_api_key_enc,
      version, updated_by, updated_at
    ) VALUES (
      c, v_provider, v_tier, v_model, v_base_url, v_final_key, v_limit, v_enabled,
      v_routing, v_voice, v_fb_provider, v_fb_tier, v_fb_model, v_fb_base_url, v_final_fb_key,
      1, app.user_id(), now()
    )
    RETURNING version INTO v_ver;
  ELSE
    IF p_expected IS NOT NULL AND ex.version <> p_expected THEN
      PERFORM app_private.conflict_version();
    END IF;
    UPDATE app.ai_settings x
    SET provider = v_provider,
        plan_tier = v_tier,
        model = v_model,
        base_url = v_base_url,
        api_key_enc = v_final_key,
        daily_token_limit = v_limit,
        enabled = v_enabled,
        routing_mode = v_routing,
        voice_enabled = v_voice,
        fallback_provider = v_fb_provider,
        fallback_plan_tier = v_fb_tier,
        fallback_model = v_fb_model,
        fallback_base_url = v_fb_base_url,
        fallback_api_key_enc = v_final_fb_key,
        version = x.version + 1,
        updated_by = app.user_id(),
        updated_at = now()
    WHERE x.company_id = c
    RETURNING x.version INTO v_ver;
  END IF;

  PERFORM app_private.record_company_event(c, app.user_id(), 'ai_settings_saved', c);
  RETURN app_private.res('ai_settings', c, v_ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types
SET payload_keys = '{provider,plan_tier,model,base_url,api_key_enc,clear_key,daily_token_limit,enabled,routing_mode,voice_enabled,fallback_provider,fallback_plan_tier,fallback_model,fallback_base_url,fallback_api_key_enc,clear_fallback_key}'
WHERE type = 'ai.save_settings' AND version = 1;
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 5. تحديث دوال القراءة والتشغيل (لا تُعيد api_key_enc أو fallback_api_key_enc للواجهة أبداً) --------------------------
DROP FUNCTION app.read_ai_settings();
CREATE FUNCTION app.read_ai_settings()
RETURNS TABLE (
  company_id         uuid,
  provider           text,
  plan_tier          text,
  model              text,
  base_url           text,
  has_key            boolean,
  daily_token_limit  integer,
  enabled            boolean,
  routing_mode       text,
  voice_enabled      boolean,
  fallback_provider  text,
  fallback_plan_tier text,
  fallback_model     text,
  fallback_base_url  text,
  has_fallback_key   boolean,
  today_tokens       bigint,
  version            integer,
  updated_at         timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_today bigint := 0;
BEGIN
  PERFORM app_private.require_any('ai.ask');
  SELECT coalesce(sum(tokens_in + tokens_out), 0)::bigint INTO v_today
  FROM app.ai_audit_log l
  WHERE l.company_id = c
    AND l.created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Tripoli') AT TIME ZONE 'Africa/Tripoli';

  RETURN QUERY
  SELECT s.company_id, s.provider, s.plan_tier, s.model, s.base_url,
         (s.api_key_enc IS NOT NULL) AS has_key,
         s.daily_token_limit, s.enabled,
         s.routing_mode, s.voice_enabled,
         s.fallback_provider, s.fallback_plan_tier, s.fallback_model, s.fallback_base_url,
         (s.fallback_api_key_enc IS NOT NULL) AS has_fallback_key,
         v_today AS today_tokens, s.version, s.updated_at
  FROM app.ai_settings s
  WHERE s.company_id = c;

  IF NOT FOUND THEN
    RETURN QUERY SELECT c, 'gemini'::text, 'free'::text, 'gemini-2.5-flash'::text, NULL::text,
                        false, 50000, false,
                        'single'::text, true, NULL::text, 'paid'::text, NULL::text, NULL::text, false,
                        v_today, 0, now();
  END IF;
END $$;

DROP FUNCTION app.list_ai_audit_log(uuid);
CREATE FUNCTION app.list_ai_audit_log(p_after uuid DEFAULT NULL)
RETURNS TABLE (
  id              uuid,
  user_id         uuid,
  provider        text,
  model           text,
  question_masked text,
  tools_used      text[],
  status          text,
  input_mode      text,
  routed_via      text,
  guardrail_ms    integer,
  tool_ms         integer,
  llm_ms          integer,
  tokens_in       integer,
  tokens_out      integer,
  error_code      text,
  created_at      timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require('ai.settings.manage', NULL);
  RETURN QUERY
  SELECT l.id, l.user_id, l.provider, l.model, l.question_masked, l.tools_used, l.status,
         l.input_mode, l.routed_via,
         l.guardrail_ms, l.tool_ms, l.llm_ms, l.tokens_in, l.tokens_out, l.error_code, l.created_at
  FROM app.ai_audit_log l
  WHERE l.company_id = c AND (p_after IS NULL OR l.id < p_after)
  ORDER BY l.id DESC
  LIMIT 100;
END $$;

DROP FUNCTION app.ai_runtime_config();
CREATE FUNCTION app.ai_runtime_config()
RETURNS TABLE (
  provider             text,
  plan_tier            text,
  model                text,
  base_url             text,
  api_key_enc          text,
  daily_token_limit    integer,
  enabled              boolean,
  routing_mode         text,
  voice_enabled        boolean,
  fallback_provider    text,
  fallback_plan_tier   text,
  fallback_model       text,
  fallback_base_url    text,
  fallback_api_key_enc text,
  today_tokens         bigint
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_today bigint := 0;
BEGIN
  PERFORM app_private.require_any('ai.ask');
  SELECT coalesce(sum(tokens_in + tokens_out), 0)::bigint INTO v_today
  FROM app.ai_audit_log l
  WHERE l.company_id = c
    AND l.created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Tripoli') AT TIME ZONE 'Africa/Tripoli';

  RETURN QUERY
  SELECT s.provider, s.plan_tier, s.model, s.base_url, s.api_key_enc, s.daily_token_limit, s.enabled,
         s.routing_mode, s.voice_enabled,
         s.fallback_provider, s.fallback_plan_tier, s.fallback_model, s.fallback_base_url, s.fallback_api_key_enc,
         v_today
  FROM app.ai_settings s
  WHERE s.company_id = c;
END $$;

DROP FUNCTION app.ai_record_audit(uuid, text, text, text, text[], text, integer, integer, integer, integer, integer, text);
CREATE FUNCTION app.ai_record_audit(
  p_id uuid,
  p_provider text,
  p_model text,
  p_question_masked text,
  p_tools_used text[],
  p_status text,
  p_guardrail_ms integer,
  p_tool_ms integer,
  p_llm_ms integer,
  p_tokens_in integer,
  p_tokens_out integer,
  p_error_code text DEFAULT NULL,
  p_input_mode text DEFAULT 'text',
  p_routed_via text DEFAULT 'primary'
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_mode text := CASE WHEN p_input_mode IN ('text', 'voice', 'image') THEN p_input_mode ELSE 'text' END;
  v_route text := CASE WHEN p_routed_via IN ('primary', 'fallback') THEN p_routed_via ELSE 'primary' END;
BEGIN
  PERFORM app_private.require_any('ai.ask');
  INSERT INTO app.ai_audit_log (
    company_id, id, user_id, provider, model, question_masked, tools_used, status,
    input_mode, routed_via,
    guardrail_ms, tool_ms, llm_ms, tokens_in, tokens_out, error_code
  ) VALUES (
    c, p_id, app.user_id(), p_provider, p_model, left(coalesce(p_question_masked, ''), 1000),
    coalesce(p_tools_used, '{}'), p_status,
    v_mode, v_route,
    greatest(0, coalesce(p_guardrail_ms, 0)), greatest(0, coalesce(p_tool_ms, 0)), greatest(0, coalesce(p_llm_ms, 0)),
    greatest(0, coalesce(p_tokens_in, 0)), greatest(0, coalesce(p_tokens_out, 0)),
    NULLIF(left(coalesce(p_error_code, ''), 80), '')
  );
END $$;

REVOKE ALL ON FUNCTION app.read_ai_settings(), app.list_ai_audit_log(uuid), app.ai_runtime_config(),
  app.ai_record_audit(uuid, text, text, text, text[], text, integer, integer, integer, integer, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_ai_settings(), app.list_ai_audit_log(uuid), app.ai_runtime_config(),
  app.ai_record_audit(uuid, text, text, text, text[], text, integer, integer, integer, integer, integer, text, text, text) TO qayd_app;
