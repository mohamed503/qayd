-- AI-2 المساعد الذكي: مقترحات المسودات فقط مع معاينة وتأكيد بشري قبل الحفظ عبر app.run_command (ترحيل 0118).
-- لا يسمح بأي أمر ترحيل أو حذف أو حركة مال/مخزون مباشرة.
SET LOCAL ROLE qayd_owner;

-- 1. جدول مقترحات المسودات (معزول بـ company_id و user_id وبحالة قفل ذري لمنع التنفيذ المزدوج) ------------------------------
CREATE TABLE app.ai_draft_proposals (
  company_id         uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                 uuid NOT NULL,
  user_id            uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  command_type       text NOT NULL CHECK (command_type IN (
                       'sales.save',
                       'purchases.save',
                       'po.save',
                       'journal.save_draft',
                       'finance.save_draft',
                       'parties.create',
                       'catalog.create_product'
                     )),
  payload            jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 65536),
  preview            jsonb NOT NULL CHECK (jsonb_typeof(preview) = 'object' AND pg_column_size(preview) <= 32768),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirming', 'confirmed', 'cancelled', 'expired', 'failed')),
  operation_id       uuid,
  result_entity_type text CHECK (result_entity_type IS NULL OR char_length(result_entity_type) <= 80),
  result_entity_id   uuid,
  result_version     integer CHECK (result_version IS NULL OR result_version >= 1),
  error_code         text CHECK (error_code IS NULL OR char_length(error_code) <= 80),
  expires_at         timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  decided_at         timestamptz,
  PRIMARY KEY (company_id, id)
);
CREATE INDEX ai_draft_proposals_user_idx ON app.ai_draft_proposals (company_id, user_id, id DESC);
CREATE INDEX ai_draft_proposals_status_idx ON app.ai_draft_proposals (company_id, status, expires_at);
CREATE TRIGGER t40_keep BEFORE DELETE ON app.ai_draft_proposals FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 2. تفعيل وإلزام عزل الشركات (RLS) ------------------------------------------------------------------------------------
ALTER TABLE app.ai_draft_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.ai_draft_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.ai_draft_proposals FOR ALL TO qayd_app, qayd_owner
  USING (company_id = (SELECT app.company_id()))
  WITH CHECK (company_id = (SELECT app.company_id()));

-- 3. توسيع حالات سجل التدقيق ai_audit_log لتسجيل دورة حياة المسودات ----------------------------------------------------
ALTER TABLE app.ai_audit_log DROP CONSTRAINT IF EXISTS ai_audit_log_status_check;
ALTER TABLE app.ai_audit_log ADD CONSTRAINT ai_audit_log_status_check
  CHECK (status IN ('ok', 'blocked', 'denied', 'limit_reached', 'not_configured', 'error', 'draft_prepared', 'draft_confirmed', 'draft_cancelled'));

-- 4. صلاحية تحضير المسودات (بنطاق مخزن لتقبلها أدوار الفروع والمخازن، ولا تغني عن صلاحية الأمر الأصلي عند التأكيد) -------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('ai.draft', 'warehouse', false, 'write', 'normal', false, false, false);
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id::uuid, 'ai.draft' FROM (VALUES
  ('00000000-0000-7000-9000-000000000001'),
  ('00000000-0000-7000-9000-000000000002'),
  ('00000000-0000-7000-9000-000000000003'),
  ('00000000-0000-7000-9000-000000000004'),
  ('00000000-0000-7000-9000-000000000005'),
  ('00000000-0000-7000-9000-000000000006')
) AS r(id);
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;

-- 5. دوال إدارة مقترحات المسودات (SECURITY DEFINER لـ qayd_app، مقيّدة بالشركة والمستخدم نفسه) ---------------------------
CREATE FUNCTION app.ai_create_draft_proposal(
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
    'parties.create', 'catalog.create_product'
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

-- قفل ذري للمقترح قبل تنفيذ app.run_command: يمنع تأكيد مقترح مستخدم آخر أو تكرار التنفيذ أو تنفيذ مقترح منتهي الصلاحية
CREATE FUNCTION app.ai_claim_draft_proposal(p_id uuid)
RETURNS TABLE (
  id           uuid,
  command_type text,
  payload      jsonb,
  preview      jsonb,
  status       text,
  expires_at   timestamptz
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  d app.ai_draft_proposals;
BEGIN
  PERFORM app_private.require_any('ai.draft');
  SELECT * INTO d
  FROM app.ai_draft_proposals x
  WHERE x.company_id = c AND x.id = p_id AND x.user_id = u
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
    WHERE x.company_id = c AND x.id = p_id;
    RAISE EXCEPTION 'draft proposal expired' USING ERRCODE = 'QDSTA', DETAIL = 'EXPIRED';
  END IF;

  UPDATE app.ai_draft_proposals x
  SET status = 'confirming'
  WHERE x.company_id = c AND x.id = p_id;

  RETURN QUERY
  SELECT d.id, d.command_type, d.payload, d.preview, 'confirming'::text, d.expires_at;
END $$;

CREATE FUNCTION app.ai_finish_draft_proposal(
  p_id uuid,
  p_status text,
  p_operation_id uuid DEFAULT NULL,
  p_entity_type text DEFAULT NULL,
  p_entity_id uuid DEFAULT NULL,
  p_version integer DEFAULT NULL,
  p_error_code text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
BEGIN
  PERFORM app_private.require_any('ai.draft');
  IF p_status NOT IN ('confirmed', 'failed') THEN
    PERFORM app_private.invalid('status');
  END IF;
  UPDATE app.ai_draft_proposals
  SET status = p_status,
      operation_id = coalesce(p_operation_id, operation_id),
      result_entity_type = NULLIF(left(coalesce(p_entity_type, ''), 80), ''),
      result_entity_id = p_entity_id,
      result_version = p_version,
      error_code = NULLIF(left(coalesce(p_error_code, ''), 80), ''),
      decided_at = now()
  WHERE company_id = c AND id = p_id AND user_id = u AND status = 'confirming';
END $$;

CREATE FUNCTION app.ai_cancel_draft_proposal(p_id uuid)
RETURNS TABLE (id uuid, status text, decided_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  d app.ai_draft_proposals;
BEGIN
  PERFORM app_private.require_any('ai.draft');
  SELECT * INTO d
  FROM app.ai_draft_proposals x
  WHERE x.company_id = c AND x.id = p_id AND x.user_id = u
  FOR UPDATE;

  IF d.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF d.status <> 'pending' THEN
    RAISE EXCEPTION 'draft proposal not pending' USING ERRCODE = 'QDSTA', DETAIL = upper(d.status);
  END IF;

  UPDATE app.ai_draft_proposals x
  SET status = 'cancelled', decided_at = now()
  WHERE x.company_id = c AND x.id = p_id;

  RETURN QUERY
  SELECT x.id, x.status, x.decided_at
  FROM app.ai_draft_proposals x
  WHERE x.company_id = c AND x.id = p_id;
END $$;

CREATE FUNCTION app.list_ai_draft_proposals(p_after uuid DEFAULT NULL)
RETURNS TABLE (
  id                 uuid,
  command_type       text,
  preview            jsonb,
  status             text,
  result_entity_type text,
  result_entity_id   uuid,
  error_code         text,
  expires_at         timestamptz,
  created_at         timestamptz,
  decided_at         timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
BEGIN
  PERFORM app_private.require_any('ai.draft');
  RETURN QUERY
  SELECT x.id, x.command_type, x.preview, x.status, x.result_entity_type, x.result_entity_id,
         x.error_code, x.expires_at, x.created_at, x.decided_at
  FROM app.ai_draft_proposals x
  WHERE x.company_id = c AND x.user_id = u AND (p_after IS NULL OR x.id < p_after)
  ORDER BY x.id DESC
  LIMIT 50;
END $$;

REVOKE ALL ON FUNCTION
  app.ai_create_draft_proposal(uuid, text, jsonb, jsonb, integer),
  app.ai_claim_draft_proposal(uuid),
  app.ai_finish_draft_proposal(uuid, text, uuid, text, uuid, integer, text),
  app.ai_cancel_draft_proposal(uuid),
  app.list_ai_draft_proposals(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.ai_create_draft_proposal(uuid, text, jsonb, jsonb, integer),
  app.ai_claim_draft_proposal(uuid),
  app.ai_finish_draft_proposal(uuid, text, uuid, text, uuid, integer, text),
  app.ai_cancel_draft_proposal(uuid),
  app.list_ai_draft_proposals(uuid)
TO qayd_app;
