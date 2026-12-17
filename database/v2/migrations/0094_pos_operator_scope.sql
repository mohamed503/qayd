-- R6-5 (2/5): سياق الكاشير (جهاز + PIN) محصور في أوامر pos.* المعلَّمة operator_ok وقراءات التسعير.
-- run_command يبقى كما هو للجلسة الكاملة؛ وباب الكاشير دالة مستقلة نسخة منه تبدأ بسياق المشغّل وترفض غير المعلَّم (QDOPS → 403 OPERATOR_SCOPE).
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.command_types ADD COLUMN operator_ok boolean NOT NULL DEFAULT false;
ALTER TABLE app.command_types ADD CONSTRAINT command_types_operator_pos CHECK (NOT operator_ok OR type LIKE 'pos.%');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 1. بدء سياق المشغّل: جلسة الجهاز ← المشغّل الحي على نقطة البيع نفسها ← سياق موقّع بمستخدم المشغّل وجلسة المشغّل.
-- جلسة المشغّل ليست جلسة app.sessions، فمفاتيح الخطر العالي (MFA) لا تمر منها أبداً.
-- operator_register (أدناه) يقرأ جلسة المشغّل بصلاحية qayd_auth، فيلزمه قراءة السياق الموقّع.
SET LOCAL ROLE qayd_context;
GRANT EXECUTE ON FUNCTION app.session_id() TO qayd_auth;
SET LOCAL ROLE qayd_owner;

SET LOCAL ROLE qayd_auth;
CREATE FUNCTION app.begin_operator_context(p_pos bytea, p_operator bytea,
  OUT user_id uuid, OUT session_id uuid, OUT company_id uuid, OUT company_status text, OUT register_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d record;
  o record;
BEGIN
  SELECT * INTO d FROM app_private.live_device(p_pos);
  SELECT * INTO o FROM app_private.live_operator(d.session_id, d.company_id, d.register_id, p_operator);
  IF d.session_id IS NULL OR d.register_id IS NULL OR o.session_id IS NULL THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000';
  END IF;
  -- القراءات تجري في معاملة READ ONLY، فلا يُحدَّث آخر ظهور إلا في معاملة كتابة.
  IF current_setting('transaction_read_only') = 'off' THEN
    UPDATE app.operator_sessions x SET last_seen_at = now() WHERE x.id = o.session_id AND x.last_seen_at < now() - interval '30 seconds';
  END IF;
  PERFORM app_private.sign_context(d.company_id, o.user_id, o.session_id);
  user_id := o.user_id;
  session_id := o.session_id;
  company_id := d.company_id;
  company_status := 'active'; -- live_device يشترط شركة فعالة
  register_id := d.register_id;
END $$;
GRANT EXECUTE ON FUNCTION app.begin_operator_context(bytea, bytea) TO qayd_app, qayd_owner;

-- نقطة بيع المشغّل في السياق الحالي، أو NULL في جلسة كاملة.
CREATE FUNCTION app_private.operator_register() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT o.register_id FROM app.operator_sessions o
  WHERE o.id = app.session_id() AND o.company_id = app.company_id() AND o.user_id = app.user_id() AND o.ended_at IS NULL
$$;
GRANT EXECUTE ON FUNCTION app_private.operator_register() TO qayd_owner;
SET LOCAL ROLE qayd_owner;

-- في سياق المشغّل لا يُقبل إلا نقطة بيعه؛ وفي الجلسة الكاملة نقطة البيع من الحمولة.
CREATE FUNCTION app_private.pos_register_arg(p jsonb) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_op uuid := app_private.operator_register();
  v uuid;
BEGIN
  IF p ? 'register' THEN
    v := (p ->> 'register')::uuid;
  END IF;
  IF v_op IS NOT NULL THEN
    IF v IS NOT NULL AND v <> v_op THEN
      RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
    END IF;
    RETURN v_op;
  END IF;
  IF v IS NULL THEN
    PERFORM app_private.invalid('register');
  END IF;
  RETURN v;
END $$;

-- 2. باب أوامر الكاشير: نسخة run_command (0020) مع begin_operator_context، والأمر لا بد معلَّم operator_ok.
CREATE FUNCTION app.run_operator_command(p_pos bytea, p_operator bytea, p_operation uuid, p_type text, p_version integer, p_payload jsonb, p_expected integer,
  p_occurred timestamptz, p_request uuid, OUT replayed boolean, OUT result jsonb, OUT lock_ms numeric)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  ct app.command_types;
  o app.operations;
  v_hash bytea;
  v_entity uuid;
  v_before jsonb;
  v_after jsonb;
  v_event uuid;
  f text;
  k text;
  t timestamptz;
BEGIN
  SELECT * INTO c FROM app.begin_operator_context(p_pos, p_operator);
  PERFORM app_private.check_operation_time(p_operation);
  ct := app_private.check_command('company', p_type, p_version, p_payload, p_expected);
  IF NOT ct.operator_ok THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  v_hash := app_private.request_hash(p_type, p_version, p_payload, p_expected);

  t := clock_timestamp();
  INSERT INTO app.operations (company_id, operation_id, type, payload_version, request_hash, actor_id, session_id, request_id, occurred_at)
  VALUES (c.company_id, p_operation, p_type, p_version, v_hash, c.user_id, c.session_id, p_request, p_occurred) ON CONFLICT DO NOTHING;
  replayed := NOT FOUND;
  lock_ms := extract(epoch FROM clock_timestamp() - t) * 1000;
  IF replayed THEN
    SELECT * INTO o FROM app.operations x WHERE x.company_id = c.company_id AND x.operation_id = p_operation;
    IF o.actor_id IS DISTINCT FROM c.user_id THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
    END IF;
    IF o.request_hash <> v_hash THEN
      RAISE EXCEPTION 'operation id reused' USING ERRCODE = 'QDOPR';
    END IF;
    IF ct.permission IS NOT NULL THEN
      PERFORM app_private.require_any(ct.permission);
    END IF;
    result := app_private.res(o.result_type, o.result_id, o.result_version);
    RETURN;
  END IF;

  IF ct.permission IS NOT NULL THEN
    PERFORM app_private.require_any(ct.permission);
  END IF;
  IF ct.locks_company THEN
    t := clock_timestamp();
    PERFORM app_private.lock_company(c.company_id);
    lock_ms := lock_ms + extract(epoch FROM clock_timestamp() - t) * 1000;
  END IF;

  PERFORM set_config('app.op', p_operation::text, true), set_config('app.op_reason', coalesce(p_payload ->> 'reason', ''), true), set_config('app.op_event', '', true);
  IF ct.audit_kind IS NOT NULL THEN
    v_entity := CASE WHEN ct.audit_key IS NULL THEN c.company_id ELSE (p_payload ->> ct.audit_key)::uuid END;
    v_before := app_private.audit_row(ct.audit_kind, v_entity);
  END IF;

  EXECUTE format('SELECT app_private.%I($1, $2, $3)', ct.handler) INTO result USING p_operation, p_payload, p_expected;

  v_event := nullif(current_setting('app.op_event', true), '')::uuid;
  IF result ->> 'id' IS NULL OR (ct.audited AND v_event IS NULL) THEN
    RAISE EXCEPTION 'command % left no result or audit', p_type USING ERRCODE = 'XX000';
  END IF;
  IF v_before IS NOT NULL THEN
    v_after := app_private.audit_row(ct.audit_kind, v_entity);
    FOREACH f IN ARRAY ct.audit_fields LOOP
      k := ltrim(f, '!');
      IF v_before -> k IS DISTINCT FROM v_after -> k THEN
        INSERT INTO app.audit_changes (company_id, event_id, field, old_value, new_value, masked)
        VALUES (c.company_id, v_event, k, CASE WHEN f = k THEN v_before -> k END, CASE WHEN f = k THEN v_after -> k END, f <> k);
      END IF;
    END LOOP;
  END IF;
  UPDATE app.operations x SET result_type = result ->> 'type', result_id = (result ->> 'id')::uuid, result_version = (result ->> 'version')::integer
  WHERE x.company_id = c.company_id AND x.operation_id = p_operation;
  PERFORM set_config('app.op', '', true);
END $$;
GRANT EXECUTE ON FUNCTION app.run_operator_command(bytea, bytea, uuid, text, integer, jsonb, integer, timestamptz, uuid) TO qayd_app;

-- 3. حالة الرمز السري لكل عضو (P10، «الإدارة ← الرمز السري»): معيَّن، أو غير معيَّن، أو مقفل بعد 5 محاولات.
-- جدول الرموز ملك qayd_auth، فالمساعد يقرأ الحالة وحدها (لا ملح ولا متحقق) للأعضاء الذين تعيدهم list_members بنطاقها.
SET LOCAL ROLE qayd_auth;
CREATE FUNCTION app_private.member_pin_states(p_company uuid, p_members uuid[])
RETURNS TABLE (membership_id uuid, state text, set_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT p.membership_id, CASE WHEN p.locked_at IS NOT NULL THEN 'locked' ELSE 'set' END, p.set_at
  FROM app.member_pins p WHERE p.company_id = p_company AND p_company = app.company_id() AND p.membership_id = ANY (p_members)
$$;
GRANT EXECUTE ON FUNCTION app_private.member_pin_states(uuid, uuid[]) TO qayd_owner;
SET LOCAL ROLE qayd_owner;

CREATE FUNCTION app.list_member_pins(p_after uuid) RETURNS TABLE (id uuid, display_name text, status text, pin text, pin_set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_any('members.suspend');
  RETURN QUERY
  WITH m AS (SELECT * FROM app.list_members(p_after))
  SELECT m.id, m.display_name, m.status, coalesce(s.state, 'none'), s.set_at
  FROM m LEFT JOIN app_private.member_pin_states(app.company_id(), ARRAY(SELECT m.id FROM m)) s ON s.membership_id = m.id
  ORDER BY m.id;
END $$;
GRANT EXECUTE ON FUNCTION app.list_member_pins(uuid) TO qayd_app;
