-- إصلاحات تدقيق المساعد الذكي (ترحيل 0120):
-- 1. إضافة فهرس المفتاح الأجنبي الناقص ai_draft_proposals_user_fk_idx (T21).
-- 2. تمرير جميع عمليات كتابة المساعد عبر app.run_command وسحب التنفيذ المباشر للدوال VOLATILE من qayd_app (P34).
SET LOCAL ROLE qayd_owner;

-- 1. فهرس المفتاح الأجنبي على user_id في مقترحات المسودات (T21) ---------------------------------------------------------
CREATE INDEX ai_draft_proposals_user_fk_idx ON app.ai_draft_proposals (user_id);

-- 2. معالجات الأوامر الداخلية للمساعد عبر غلاف app.run_command (P34) ----------------------------------------------------
CREATE FUNCTION app_private.do_ai_record_audit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_id uuid := coalesce((p ->> 'id')::uuid, p_op);
  v_provider text := NULLIF(btrim(coalesce(p ->> 'provider', '')), '');
  v_model text := NULLIF(btrim(coalesce(p ->> 'model', '')), '');
  v_question text := left(coalesce(p ->> 'question_masked', ''), 1000);
  v_tools text[] := coalesce(app_private.text_list(p -> 'tools_used'), '{}');
  v_status text := btrim(coalesce(p ->> 'status', ''));
  v_mode text := CASE WHEN (p ->> 'input_mode') IN ('text', 'voice', 'image') THEN p ->> 'input_mode' ELSE 'text' END;
  v_route text := CASE WHEN (p ->> 'routed_via') IN ('primary', 'fallback') THEN p ->> 'routed_via' ELSE 'primary' END;
  v_guard integer := greatest(0, coalesce((p ->> 'guardrail_ms')::integer, 0));
  v_tool integer := greatest(0, coalesce((p ->> 'tool_ms')::integer, 0));
  v_llm integer := greatest(0, coalesce((p ->> 'llm_ms')::integer, 0));
  v_tin integer := greatest(0, coalesce((p ->> 'tokens_in')::integer, 0));
  v_tout integer := greatest(0, coalesce((p ->> 'tokens_out')::integer, 0));
  v_err text := NULLIF(left(coalesce(p ->> 'error_code', ''), 80), '');
BEGIN
  PERFORM app_private.require_any('ai.ask');
  IF v_status NOT IN ('ok', 'blocked', 'denied', 'limit_reached', 'not_configured', 'error', 'draft_prepared', 'draft_confirmed', 'draft_cancelled') THEN
    PERFORM app_private.invalid('status');
  END IF;
  INSERT INTO app.ai_audit_log (
    company_id, id, user_id, provider, model, question_masked, tools_used, status,
    input_mode, routed_via,
    guardrail_ms, tool_ms, llm_ms, tokens_in, tokens_out, error_code
  ) VALUES (
    c, v_id, app.user_id(), v_provider, v_model, v_question, v_tools, v_status,
    v_mode, v_route,
    v_guard, v_tool, v_llm, v_tin, v_tout, v_err
  );
  RETURN jsonb_build_object('type', 'ai_audit_log', 'id', v_id, 'version', 1);
END $$;

CREATE FUNCTION app_private.do_ai_create_draft_proposal(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_id uuid := coalesce((p ->> 'id')::uuid, p_op);
  v_cmd text := btrim(coalesce(p ->> 'command_type', ''));
  v_payload jsonb := coalesce(p -> 'payload', '{}'::jsonb);
  v_preview jsonb := coalesce(p -> 'preview', '{}'::jsonb);
  v_mins integer := greatest(1, least(coalesce((p ->> 'expires_minutes')::integer, 30), 120));
  v_exp timestamptz := now() + make_interval(mins => v_mins);
  v_created timestamptz;
BEGIN
  PERFORM app_private.require_any('ai.draft');
  IF v_cmd NOT IN (
    'sales.save', 'purchases.save', 'po.save',
    'journal.save_draft', 'finance.save_draft',
    'parties.create', 'catalog.create_product', 'accounts.create'
  ) THEN
    PERFORM app_private.invalid('command_type');
  END IF;
  INSERT INTO app.ai_draft_proposals (company_id, id, user_id, command_type, payload, preview, status, expires_at)
  VALUES (c, v_id, u, v_cmd, v_payload, v_preview, 'pending', v_exp)
  RETURNING created_at INTO v_created;

  RETURN jsonb_build_object(
    'type', 'ai_draft_proposal',
    'id', v_id,
    'version', 1,
    'command_type', v_cmd,
    'status', 'pending',
    'expires_at', v_exp,
    'created_at', v_created
  );
END $$;

CREATE FUNCTION app_private.do_ai_claim_draft_proposal(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_id uuid := (p ->> 'proposal')::uuid;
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
  SET status = 'confirming'
  WHERE x.company_id = c AND x.id = v_id;

  RETURN jsonb_build_object(
    'type', 'ai_draft_proposal',
    'id', d.id,
    'version', 1,
    'command_type', d.command_type,
    'payload', d.payload,
    'preview', d.preview,
    'status', 'confirming',
    'expires_at', d.expires_at
  );
END $$;

CREATE FUNCTION app_private.do_ai_finish_draft_proposal(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_id uuid := (p ->> 'proposal')::uuid;
  v_status text := btrim(coalesce(p ->> 'status', ''));
  v_op_id uuid := (p ->> 'operation_id')::uuid;
  v_etype text := NULLIF(left(coalesce(p ->> 'entity_type', ''), 80), '');
  v_eid uuid := (p ->> 'entity_id')::uuid;
  v_ever integer := (p ->> 'entity_version')::integer;
  v_err text := NULLIF(left(coalesce(p ->> 'error_code', ''), 80), '');
BEGIN
  PERFORM app_private.require_any('ai.draft');
  IF v_status NOT IN ('confirmed', 'failed') THEN
    PERFORM app_private.invalid('status');
  END IF;
  UPDATE app.ai_draft_proposals
  SET status = v_status,
      operation_id = coalesce(v_op_id, operation_id),
      result_entity_type = v_etype,
      result_entity_id = v_eid,
      result_version = v_ever,
      error_code = v_err,
      decided_at = now()
  WHERE company_id = c AND id = v_id AND user_id = u AND status = 'confirming';

  RETURN jsonb_build_object('type', 'ai_draft_proposal', 'id', v_id, 'version', 1, 'status', v_status);
END $$;

CREATE FUNCTION app_private.do_ai_cancel_draft_proposal(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_id uuid := (p ->> 'proposal')::uuid;
  d app.ai_draft_proposals;
  v_now timestamptz := now();
BEGIN
  PERFORM app_private.require_any('ai.draft');
  SELECT * INTO d
  FROM app.ai_draft_proposals x
  WHERE x.company_id = c AND x.id = v_id AND x.user_id = u
  FOR UPDATE;

  IF d.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF d.status <> 'pending' THEN
    RAISE EXCEPTION 'draft proposal not pending' USING ERRCODE = 'QDSTA', DETAIL = upper(d.status);
  END IF;

  UPDATE app.ai_draft_proposals x
  SET status = 'cancelled', decided_at = v_now
  WHERE x.company_id = c AND x.id = v_id;

  RETURN jsonb_build_object('type', 'ai_draft_proposal', 'id', d.id, 'version', 1, 'status', 'cancelled', 'decided_at', v_now);
END $$;

-- 3. تسجيل الأوامر الخمسة في app.command_types -------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('ai.record_audit', 1, 'company', 'do_ai_record_audit', 'ai.ask', 'company', 'normal', false, false, false, 1,
   '{id,provider,model,question_masked,tools_used,status,guardrail_ms,tool_ms,llm_ms,tokens_in,tokens_out,error_code,input_mode,routed_via}', false, NULL, NULL, '{}', false),
  ('ai.create_draft_proposal', 1, 'company', 'do_ai_create_draft_proposal', 'ai.draft', 'company', 'normal', false, false, false, 1,
   '{id,command_type,payload,preview,expires_minutes}', false, NULL, NULL, '{}', false),
  ('ai.claim_draft_proposal', 1, 'company', 'do_ai_claim_draft_proposal', 'ai.draft', 'company', 'normal', false, false, false, 1,
   '{proposal}', false, NULL, NULL, '{}', false),
  ('ai.finish_draft_proposal', 1, 'company', 'do_ai_finish_draft_proposal', 'ai.draft', 'company', 'normal', false, false, false, 1,
   '{proposal,status,operation_id,entity_type,entity_id,entity_version,error_code}', false, NULL, NULL, '{}', false),
  ('ai.cancel_draft_proposal', 1, 'company', 'do_ai_cancel_draft_proposal', 'ai.draft', 'company', 'normal', false, false, false, 1,
   '{proposal}', false, NULL, NULL, '{}', false);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 4. إزالة دوال الكتابة المباشرة السابقة بعد نقلها إلى app.run_command (إلزام P34 وT3) ---------------------------------
DROP FUNCTION
  app.ai_record_audit(uuid, text, text, text, text[], text, integer, integer, integer, integer, integer, text, text, text),
  app.ai_create_draft_proposal(uuid, text, jsonb, jsonb, integer),
  app.ai_claim_draft_proposal(uuid),
  app.ai_finish_draft_proposal(uuid, text, uuid, text, uuid, integer, text),
  app.ai_cancel_draft_proposal(uuid);
