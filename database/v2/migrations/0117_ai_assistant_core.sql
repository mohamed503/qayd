-- AI-1 المساعد الذكي القارئ والشارح (ترحيل 0117):
-- إعدادات ربط لكل شركة (جيميناي / شات جي بي تي / كلود / خادم متوافق — مجاني أو مدفوع)
-- بمفتاح مشفّر لا يُعاد للواجهة أبداً + سجل تدقيق ومراقبة لكل سؤال وأداة + صلاحيات وعزل RLS.
SET LOCAL ROLE qayd_owner;

-- 1. جدول إعدادات المساعد الذكي لكل شركة -----------------------------------------------------------------------------
CREATE TABLE app.ai_settings (
  company_id        uuid PRIMARY KEY REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  provider          text NOT NULL DEFAULT 'gemini' CHECK (provider IN ('gemini', 'openai', 'anthropic', 'openai_compat')),
  plan_tier         text NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'paid')),
  model             text NOT NULL CHECK (model = btrim(model) AND char_length(model) BETWEEN 1 AND 120),
  base_url          text CHECK (base_url IS NULL OR (base_url = btrim(base_url) AND base_url ~ '^https?://' AND char_length(base_url) BETWEEN 8 AND 300)),
  api_key_enc       text CHECK (api_key_enc IS NULL OR char_length(api_key_enc) BETWEEN 20 AND 4000),
  daily_token_limit integer NOT NULL DEFAULT 50000 CHECK (daily_token_limit BETWEEN 1000 AND 10000000),
  enabled           boolean NOT NULL DEFAULT false,
  version           integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by        uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_settings_updated_by_idx ON app.ai_settings (updated_by);

-- 2. سجل مراقبة وتدقيق المساعد (بلا مفاتيح API ولا بيانات زبائن خام) --------------------------------------------------
CREATE TABLE app.ai_audit_log (
  company_id      uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id              uuid NOT NULL,
  user_id         uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  provider        text,
  model           text,
  question_masked text NOT NULL CHECK (char_length(question_masked) <= 1000),
  tools_used      text[] NOT NULL DEFAULT '{}',
  status          text NOT NULL CHECK (status IN ('ok', 'blocked', 'denied', 'limit_reached', 'not_configured', 'error')),
  guardrail_ms    integer NOT NULL DEFAULT 0 CHECK (guardrail_ms >= 0),
  tool_ms         integer NOT NULL DEFAULT 0 CHECK (tool_ms >= 0),
  llm_ms          integer NOT NULL DEFAULT 0 CHECK (llm_ms >= 0),
  tokens_in       integer NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out      integer NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  error_code      text CHECK (error_code IS NULL OR char_length(error_code) <= 80),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE INDEX ai_audit_log_list_idx ON app.ai_audit_log (company_id, id DESC);
CREATE INDEX ai_audit_log_day_idx ON app.ai_audit_log (company_id, created_at);
CREATE INDEX ai_audit_log_user_idx ON app.ai_audit_log (user_id);
CREATE TRIGGER t40_keep BEFORE DELETE ON app.ai_audit_log FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 3. تفعيل وإلزام عزل الشركات (RLS) ------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_settings', 'ai_audit_log'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- 4. الصلاحيات ----------------------------------------------------------------------------------------------------------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('ai.settings.manage', 'company', false, 'write', 'high', true, false, false),
  ('ai.ask', 'warehouse', false, 'read', 'normal', false, true, false);
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id::uuid, k FROM (VALUES
  ('00000000-0000-7000-9000-000000000001', '{ai.settings.manage,ai.ask}'::text[]),
  ('00000000-0000-7000-9000-000000000002', '{ai.ask}'),
  ('00000000-0000-7000-9000-000000000003', '{ai.ask}'),
  ('00000000-0000-7000-9000-000000000004', '{ai.ask}'),
  ('00000000-0000-7000-9000-000000000005', '{ai.ask}'),
  ('00000000-0000-7000-9000-000000000006', '{ai.ask}')
) AS r(id, ks), unnest(r.ks) AS k;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;

-- 5. أمر حفظ إعدادات المساعد (للمالك فقط، عبر app.run_command) ----------------------------------------------------------
CREATE FUNCTION app_private.do_ai_save_settings(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  ex app.ai_settings;
  v_final_key text;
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

  SELECT * INTO ex FROM app.ai_settings x WHERE x.company_id = c FOR UPDATE;

  IF v_clear THEN
    v_final_key := NULL;
  ELSIF v_key_enc IS NOT NULL THEN
    v_final_key := v_key_enc;
  ELSE
    v_final_key := ex.api_key_enc;
  END IF;

  IF v_enabled AND v_final_key IS NULL AND v_provider <> 'openai_compat' THEN
    PERFORM app_private.invalid_why('api_key', 'KEY_REQUIRED', NULL);
  END IF;

  IF ex.company_id IS NULL THEN
    INSERT INTO app.ai_settings (company_id, provider, plan_tier, model, base_url, api_key_enc, daily_token_limit, enabled, version, updated_by, updated_at)
    VALUES (c, v_provider, v_tier, v_model, v_base_url, v_final_key, v_limit, v_enabled, 1, app.user_id(), now())
    RETURNING version INTO v_ver;
  ELSE
    IF p_expected IS NOT NULL AND ex.version <> p_expected THEN
      PERFORM app_private.conflict_version();
    END IF;
    UPDATE app.ai_settings
    SET provider = v_provider,
        plan_tier = v_tier,
        model = v_model,
        base_url = v_base_url,
        api_key_enc = v_final_key,
        daily_token_limit = v_limit,
        enabled = v_enabled,
        version = version + 1,
        updated_by = app.user_id(),
        updated_at = now()
    WHERE company_id = c
    RETURNING version INTO v_ver;
  END IF;

  PERFORM app_private.record_company_event(c, app.user_id(), 'ai_settings_saved', c);
  RETURN app_private.res('ai_settings', c, v_ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('ai.save_settings', 1, 'company', 'do_ai_save_settings', 'ai.settings.manage', 'company', 'high', false, false, false, 1,
   '{provider,plan_tier,model,base_url,api_key_enc,clear_key,daily_token_limit,enabled}', true, NULL, NULL, '{}', false);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 6. دوال القراءة للواجهة (لا تُعيد api_key_enc أبداً) ------------------------------------------------------------------
CREATE FUNCTION app.read_ai_settings()
RETURNS TABLE (
  company_id        uuid,
  provider          text,
  plan_tier         text,
  model             text,
  base_url          text,
  has_key           boolean,
  daily_token_limit integer,
  enabled           boolean,
  today_tokens      bigint,
  version           integer,
  updated_at        timestamptz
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
         s.daily_token_limit, s.enabled, v_today AS today_tokens, s.version, s.updated_at
  FROM app.ai_settings s
  WHERE s.company_id = c;

  IF NOT FOUND THEN
    RETURN QUERY SELECT c, 'gemini'::text, 'free'::text, 'gemini-2.5-flash'::text, NULL::text,
                        false, 50000, false, v_today, 0, now();
  END IF;
END $$;

CREATE FUNCTION app.list_ai_audit_log(p_after uuid DEFAULT NULL)
RETURNS TABLE (
  id              uuid,
  user_id         uuid,
  provider        text,
  model           text,
  question_masked text,
  tools_used      text[],
  status          text,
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
         l.guardrail_ms, l.tool_ms, l.llm_ms, l.tokens_in, l.tokens_out, l.error_code, l.created_at
  FROM app.ai_audit_log l
  WHERE l.company_id = c AND (p_after IS NULL OR l.id < p_after)
  ORDER BY l.id DESC
  LIMIT 100;
END $$;

-- 7. دوال تشغيل داخلية يستخدمها خادم AI فقط (غير معرّضة في COMPANY_READS) -----------------------------------------------
CREATE FUNCTION app.ai_runtime_config()
RETURNS TABLE (
  provider          text,
  plan_tier         text,
  model             text,
  base_url          text,
  api_key_enc       text,
  daily_token_limit integer,
  enabled           boolean,
  today_tokens      bigint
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
  SELECT s.provider, s.plan_tier, s.model, s.base_url, s.api_key_enc, s.daily_token_limit, s.enabled, v_today
  FROM app.ai_settings s
  WHERE s.company_id = c;
END $$;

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
  p_error_code text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('ai.ask');
  INSERT INTO app.ai_audit_log (
    company_id, id, user_id, provider, model, question_masked, tools_used, status,
    guardrail_ms, tool_ms, llm_ms, tokens_in, tokens_out, error_code
  ) VALUES (
    c, p_id, app.user_id(), p_provider, p_model, left(coalesce(p_question_masked, ''), 1000),
    coalesce(p_tools_used, '{}'), p_status,
    greatest(0, coalesce(p_guardrail_ms, 0)), greatest(0, coalesce(p_tool_ms, 0)), greatest(0, coalesce(p_llm_ms, 0)),
    greatest(0, coalesce(p_tokens_in, 0)), greatest(0, coalesce(p_tokens_out, 0)),
    NULLIF(left(coalesce(p_error_code, ''), 80), '')
  );
END $$;

REVOKE ALL ON FUNCTION app.read_ai_settings(), app.list_ai_audit_log(uuid), app.ai_runtime_config(),
  app.ai_record_audit(uuid, text, text, text, text[], text, integer, integer, integer, integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_ai_settings(), app.list_ai_audit_log(uuid), app.ai_runtime_config(),
  app.ai_record_audit(uuid, text, text, text, text[], text, integer, integer, integer, integer, integer, text) TO qayd_app;
