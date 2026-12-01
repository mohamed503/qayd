-- الغلاف ومعالجات الأوامر (R2-03 §4، R3-04 §3). الأوامر الداخلية cmd_* تبقى بلا EXECUTE: البابان الوحيدان run_command وrun_account_command.
SET LOCAL ROLE qayd_owner;

-- الكتالوج بترحيل فقط: المالك يتجاوز RLS لهذه الجملة وحدها.
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('members.invite', 1, 'company', 'do_members_invite', 'members.invite', 'payload', 'high', false, true, 50, '{email,grants}', true, NULL, NULL, '{}'),
  ('members.revoke_invitation', 1, 'company', 'do_members_revoke_invitation', 'members.invite', 'entity', 'high', false, true, 1, '{invitation}', true, NULL, NULL, '{}'),
  ('members.set_status', 1, 'company', 'do_members_set_status', 'members.suspend', 'company', 'high', true, true, 1, '{membership,status,reason}', true, 'membership', 'membership', '{status}'),
  ('roles.create', 1, 'company', 'do_roles_create', 'roles.manage', 'company', 'high', false, true, 200, '{key,name,permissions,limits}', true, NULL, NULL, '{}'),
  ('roles.update', 1, 'company', 'do_roles_update', 'roles.manage', 'company', 'high', true, true, 200, '{role,name,status,permissions,limits,reason}', true, 'role', 'role', '{name,status,permissions,limits}'),
  ('roles.grant', 1, 'company', 'do_roles_grant', 'roles.manage', 'payload', 'high', false, true, 1, '{membership,role,branch,warehouse,register,activity,expires,reason}', true, NULL, NULL, '{}'),
  ('roles.revoke', 1, 'company', 'do_roles_revoke', 'roles.manage', 'entity', 'high', true, true, 1, '{grant,reason}', true, NULL, NULL, '{}'),
  ('roles.set_exception', 1, 'company', 'do_roles_set_exception', 'roles.manage', 'payload', 'high', false, true, 1, '{membership,permission,effect,branch,warehouse,register,activity,expires,reason}', true, NULL, NULL, '{}'),
  ('roles.revoke_exception', 1, 'company', 'do_roles_revoke_exception', 'roles.manage', 'entity', 'high', true, true, 1, '{exception,reason}', true, NULL, NULL, '{}'),
  ('org.offer_ownership', 1, 'company', 'do_org_offer_ownership', 'roles.manage', 'company', 'high', false, true, 1, '{membership}', true, NULL, NULL, '{}'),
  ('org.cancel_ownership', 1, 'company', 'do_org_cancel_ownership', 'roles.manage', 'company', 'high', false, true, 1, '{offer}', true, NULL, NULL, '{}'),
  ('org.accept_ownership', 1, 'company', 'do_org_accept_ownership', NULL, 'company', 'high', false, true, 1, '{offer}', true, NULL, NULL, '{}'),
  ('org.set_sod_mode', 1, 'company', 'do_org_set_sod_mode', 'company.manage', 'company', 'high', false, true, 1, '{mode}', true, 'company', NULL, '{sod_mode}'),
  ('org.grant_reports', 1, 'company', 'do_org_grant_reports', 'company.manage', 'company', 'high', false, true, 1, '{groupMembership}', true, NULL, NULL, '{}'),
  ('org.revoke_reports', 1, 'company', 'do_org_revoke_reports', 'company.manage', 'company', 'high', false, true, 1, '{grant}', true, NULL, NULL, '{}'),
  ('org.request_transfer', 1, 'company', 'do_org_request_transfer', 'company.manage', 'company', 'high', false, true, 1, '{toGroup}', true, NULL, NULL, '{}'),
  ('org.cancel_transfer', 1, 'company', 'do_org_cancel_transfer', 'company.manage', 'company', 'high', false, true, 1, '{transfer}', true, NULL, NULL, '{}'),
  ('org.create_company', 1, 'account', 'do_org_create_company', NULL, 'account', 'normal', false, false, 1, '{group,name,currency,timezone,activity,branch,warehouse}', true, NULL, NULL, '{}'),
  ('org.group_add_member', 1, 'account', 'do_org_group_add_member', NULL, 'account', 'high', false, false, 1, '{group,user}', false, NULL, NULL, '{}'),
  ('org.group_set_status', 1, 'account', 'do_org_group_set_status', NULL, 'account', 'high', false, false, 1, '{membership,status}', false, NULL, NULL, '{}'),
  ('org.group_set_permission', 1, 'account', 'do_org_group_set_permission', NULL, 'account', 'high', false, false, 1, '{membership,permission,on}', false, NULL, NULL, '{}'),
  ('org.accept_transfer', 1, 'account', 'do_org_accept_transfer', NULL, 'account', 'high', false, false, 1, '{transfer}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- قيمة قابلة للتعديل قبل الأمر وبعده.
CREATE FUNCTION app_private.audit_row(p_kind text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN CASE p_kind
    WHEN 'company' THEN (SELECT jsonb_build_object('sod_mode', c.sod_mode) FROM app.companies c WHERE c.id = p_id)
    WHEN 'membership' THEN (SELECT jsonb_build_object('status', m.status) FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = p_id)
    WHEN 'role' THEN (SELECT jsonb_build_object('name', r.name, 'status', r.status,
        'permissions', (SELECT jsonb_agg(p.permission_key ORDER BY p.permission_key) FROM app.role_permissions p WHERE p.role_id = r.id),
        'limits', (SELECT jsonb_agg(jsonb_build_array(l.limit_key, l.value, l.currency) ORDER BY l.limit_key) FROM app.role_limits l WHERE l.role_id = r.id))
      FROM app.roles r WHERE r.company_id = app.company_id() AND r.id = p_id) END;
END $$;

CREATE FUNCTION app_private.res(p_type text, p_id uuid, p_version integer DEFAULT NULL) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT jsonb_build_object('type', p_type, 'id', p_id, 'version', p_version) $$;

-- L12: بلا صلاحية أصلاً 42501 · غير موجود أو خارج نطاقه P0002 (لا فرق) · نسخة أخرى QDVER لمن يملك رؤيته.
CREATE FUNCTION app_private.guard_target(p_kind text, p_id uuid, p_expected integer) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r record;
  v_key text := CASE WHEN p_kind = 'membership' THEN 'members.suspend' ELSE 'roles.manage' END;
BEGIN
  PERFORM app_private.require_any(v_key);
  CASE p_kind
    WHEN 'membership' THEN SELECT m.version, NULL::uuid AS b, NULL::uuid AS w, NULL::uuid AS g, NULL::uuid AS a INTO r FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = p_id;
    WHEN 'role' THEN SELECT x.version, NULL::uuid AS b, NULL::uuid AS w, NULL::uuid AS g, NULL::uuid AS a INTO r FROM app.roles x WHERE x.company_id = app.company_id() AND x.id = p_id;
    WHEN 'grant' THEN SELECT x.version, x.branch_id AS b, x.warehouse_id AS w, x.register_id AS g, x.activity_id AS a INTO r FROM app.role_grants x
      WHERE x.company_id = app.company_id() AND x.id = p_id AND x.revoked_at IS NULL;
    WHEN 'exception' THEN SELECT x.version, x.branch_id AS b, x.warehouse_id AS w, x.register_id AS g, x.activity_id AS a INTO r FROM app.permission_exceptions x
      WHERE x.company_id = app.company_id() AND x.id = p_id AND x.revoked_at IS NULL;
  END CASE;
  IF r.version IS NULL OR NOT app_private.can(v_key, r.b, r.w, r.g, app_private.activity_list(r.a)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF r.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = r.version::text;
  END IF;
END $$;

CREATE FUNCTION app_private.do_members_invite(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  -- الدعوة ترسل بريداً: شركة تجريبية لا تصير مرسلاً مزعجاً. الشركة مقفولة، فالعدّ بلا سباق.
  IF (SELECT count(*) FROM app.invitations i WHERE i.company_id = app.company_id() AND i.created_at > now() - interval '24 hours') >= 100 THEN
    PERFORM app_private.require_any('members.invite');
    RAISE EXCEPTION 'too many invitations' USING ERRCODE = '54000';
  END IF;
  -- بصمة عشوائية لا رمز لها: الرمز يولد في العامل لحظة الإرسال (L6).
  PERFORM app_private.cmd_invite(v, p ->> 'email', sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), coalesce(p -> 'grants', '[]'));
  PERFORM app_private.enqueue(app.company_id(), 'mail.invitation', 'invitation:' || v, v, p_op);
  RETURN app_private.res('invitation', v);
END $$;
CREATE FUNCTION app_private.do_members_revoke_invitation(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_revoke_invitation((p ->> 'invitation')::uuid);
  RETURN app_private.res('invitation', (p ->> 'invitation')::uuid);
END $$;
CREATE FUNCTION app_private.do_members_set_status(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'membership')::uuid;
BEGIN
  PERFORM app_private.guard_target('membership', v, p_expected);
  -- المنتهي يعود بدعوة فقط
  IF EXISTS (SELECT 1 FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = v AND (m.status = 'ended' OR m.status = p ->> 'status')) THEN
    RAISE EXCEPTION 'not allowed from this state' USING ERRCODE = 'QDSTA';
  END IF;
  PERFORM app_private.cmd_set_membership_status(v, p ->> 'status', p_expected);
  RETURN app_private.res('membership', v, p_expected + 1);
END $$;
CREATE FUNCTION app_private.text_list(p jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT ARRAY(SELECT jsonb_array_elements_text(coalesce(p, '[]'))) $$;
CREATE FUNCTION app_private.do_roles_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.cmd_create_role(v, p ->> 'key', p ->> 'name', app_private.text_list(p -> 'permissions'), p -> 'limits');
  RETURN app_private.res('role', v, 1);
END $$;
CREATE FUNCTION app_private.do_roles_update(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'role')::uuid;
BEGIN
  PERFORM app_private.guard_target('role', v, p_expected);
  PERFORM app_private.cmd_update_role(v, p_expected, p ->> 'name', p ->> 'status', app_private.text_list(p -> 'permissions'), p -> 'limits', p ->> 'reason');
  RETURN app_private.res('role', v, p_expected + 1);
END $$;
CREATE FUNCTION app_private.do_roles_grant(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  IF (p ->> 'expires')::timestamptz <= now() THEN
    PERFORM app_private.invalid('expires');
  END IF;
  PERFORM app_private.cmd_grant_role(v, (p ->> 'membership')::uuid, (p ->> 'role')::uuid, (p ->> 'branch')::uuid, (p ->> 'warehouse')::uuid,
    (p ->> 'register')::uuid, (p ->> 'activity')::uuid, (p ->> 'expires')::timestamptz, p ->> 'reason');
  RETURN app_private.res('role_grant', v, 1);
END $$;
CREATE FUNCTION app_private.do_roles_revoke(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'grant')::uuid;
BEGIN
  PERFORM app_private.guard_target('grant', v, p_expected);
  PERFORM app_private.cmd_revoke_grant(v, p_expected);
  RETURN app_private.res('role_grant', v, p_expected + 1);
END $$;
CREATE FUNCTION app_private.do_roles_set_exception(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  IF (p ->> 'expires')::timestamptz <= now() OR (p ->> 'effect' = 'allow' AND p ->> 'expires' IS NULL) THEN
    PERFORM app_private.invalid('expires');
  END IF;
  IF p ->> 'effect' = 'allow' AND char_length(btrim(coalesce(p ->> 'reason', ''))) < 3 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  PERFORM app_private.cmd_set_exception(v, (p ->> 'membership')::uuid, p ->> 'permission', p ->> 'effect', p ->> 'reason', (p ->> 'branch')::uuid, (p ->> 'warehouse')::uuid,
    (p ->> 'register')::uuid, (p ->> 'activity')::uuid, (p ->> 'expires')::timestamptz);
  RETURN app_private.res('permission_exception', v, 1);
END $$;
CREATE FUNCTION app_private.do_roles_revoke_exception(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'exception')::uuid;
BEGIN
  PERFORM app_private.guard_target('exception', v, p_expected);
  PERFORM app_private.cmd_revoke_exception(v, p_expected);
  RETURN app_private.res('permission_exception', v, p_expected + 1);
END $$;
CREATE FUNCTION app_private.do_org_offer_ownership(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.cmd_offer_ownership(v, (p ->> 'membership')::uuid);
  RETURN app_private.res('ownership_offer', v);
END $$;
CREATE FUNCTION app_private.do_org_cancel_ownership(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_cancel_ownership((p ->> 'offer')::uuid);
  RETURN app_private.res('ownership_offer', (p ->> 'offer')::uuid);
END $$;
CREATE FUNCTION app_private.do_org_accept_ownership(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_accept_ownership((p ->> 'offer')::uuid);
  RETURN app_private.res('ownership_offer', (p ->> 'offer')::uuid);
END $$;
CREATE FUNCTION app_private.do_org_set_sod_mode(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_set_sod_mode(p ->> 'mode');
  RETURN app_private.res('company', app.company_id());
END $$;
CREATE FUNCTION app_private.do_org_grant_reports(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.cmd_group_grant(v, (p ->> 'groupMembership')::uuid, 'group.reports.view');
  RETURN app_private.res('group_grant', v);
END $$;
CREATE FUNCTION app_private.do_org_revoke_reports(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_group_revoke((p ->> 'grant')::uuid);
  RETURN app_private.res('group_grant', (p ->> 'grant')::uuid);
END $$;
CREATE FUNCTION app_private.do_org_request_transfer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  -- نقل إلى المجموعة نفسها قيد جدول؛ يُسمّى هنا
  IF EXISTS (SELECT 1 FROM app.companies c WHERE c.id = app.company_id() AND c.group_id = (p ->> 'toGroup')::uuid) THEN
    PERFORM app_private.require('company.manage');
    PERFORM app_private.invalid('toGroup');
  END IF;
  PERFORM app_private.cmd_request_transfer(v, (p ->> 'toGroup')::uuid);
  RETURN app_private.res('company_transfer', v);
END $$;
CREATE FUNCTION app_private.do_org_cancel_transfer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_cancel_transfer((p ->> 'transfer')::uuid);
  RETURN app_private.res('company_transfer', (p ->> 'transfer')::uuid);
END $$;

-- الغلاف: جملة واحدة = معاملة واحدة = رحلة واحدة.
CREATE FUNCTION app.run_command(p_token bytea, p_company uuid, p_operation uuid, p_type text, p_version integer, p_payload jsonb, p_expected integer,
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
  SELECT * INTO c FROM app.begin_context(p_token, p_company);
  PERFORM app_private.check_operation_time(p_operation);
  ct := app_private.check_command('company', p_type, p_version, p_payload, p_expected);
  v_hash := app_private.request_hash(p_type, p_version, p_payload, p_expected);

  -- L0: المكرر المتزامن ينتظر الأول عند المفتاح.
  t := clock_timestamp();
  INSERT INTO app.operations (company_id, operation_id, type, payload_version, request_hash, actor_id, session_id, request_id, occurred_at)
  VALUES (p_company, p_operation, p_type, p_version, v_hash, c.user_id, c.session_id, p_request, p_occurred) ON CONFLICT DO NOTHING;
  replayed := NOT FOUND;
  lock_ms := extract(epoch FROM clock_timestamp() - t) * 1000;
  IF replayed THEN
    SELECT * INTO o FROM app.operations x WHERE x.company_id = p_company AND x.operation_id = p_operation;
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

  IF c.company_status = 'read_only' AND ct.permission IS NOT NULL
     AND NOT (SELECT p.when_read_only FROM app.permissions p WHERE p.key = ct.permission) THEN
    RAISE EXCEPTION 'read only' USING ERRCODE = 'QDRON';
  END IF;
  IF ct.permission IS NOT NULL THEN
    PERFORM app_private.require_any(ct.permission);
  END IF;
  IF ct.locks_company THEN
    t := clock_timestamp();
    PERFORM app_private.lock_company(p_company);
    lock_ms := lock_ms + extract(epoch FROM clock_timestamp() - t) * 1000;
  END IF;

  PERFORM set_config('app.op', p_operation::text, true), set_config('app.op_reason', coalesce(p_payload ->> 'reason', ''), true), set_config('app.op_event', '', true);
  IF ct.audit_kind IS NOT NULL THEN
    v_entity := CASE WHEN ct.audit_key IS NULL THEN p_company ELSE (p_payload ->> ct.audit_key)::uuid END;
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
        VALUES (p_company, v_event, k, CASE WHEN f = k THEN v_before -> k END, CASE WHEN f = k THEN v_after -> k END, f <> k);
      END IF;
    END LOOP;
  END IF;
  UPDATE app.operations x SET result_type = result ->> 'type', result_id = (result ->> 'id')::uuid, result_version = (result ->> 'version')::integer
  WHERE x.company_id = p_company AND x.operation_id = p_operation;
  -- لا يبقى إعداد بعد الأمر داخل معاملة أوسع (الاختبارات)
  PERFORM set_config('app.op', '', true);
END $$;

SET LOCAL ROLE qayd_auth;
-- لإقلاع الخادم: مخططه يطابق حقول القاعدة وإلا لا يقلع.
CREATE FUNCTION app.command_catalog() RETURNS TABLE (type text, version integer, scope text, permission text, payload_keys text[], needs_version boolean, max_lines integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT c.type, c.version::integer, c.scope, c.permission, c.payload_keys, c.needs_version, c.max_lines::integer FROM app.command_types c;
END $$;
GRANT EXECUTE ON FUNCTION app.command_catalog() TO qayd_app;

CREATE FUNCTION app_private.do_org_create_company(p_token bytea, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN jsonb_build_object('type', 'company', 'version', 1, 'id',
    app_private.cmd_create_company(p_token, (p ->> 'group')::uuid, p ->> 'name', p ->> 'currency', p ->> 'timezone', p -> 'activity', p -> 'branch', p -> 'warehouse'));
END $$;
CREATE FUNCTION app_private.do_org_group_add_member(p_token bytea, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.cmd_group_add_member(p_token, v, (p ->> 'group')::uuid, (p ->> 'user')::uuid);
  RETURN jsonb_build_object('type', 'group_membership', 'id', v, 'version', 1);
END $$;
CREATE FUNCTION app_private.do_org_group_set_status(p_token bytea, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_group_set_status(p_token, (p ->> 'membership')::uuid, p ->> 'status');
  RETURN jsonb_build_object('type', 'group_membership', 'id', p -> 'membership', 'version', NULL);
END $$;
CREATE FUNCTION app_private.do_org_group_set_permission(p_token bytea, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_group_set_permission(p_token, (p ->> 'membership')::uuid, p ->> 'permission', (p ->> 'on')::boolean);
  RETURN jsonb_build_object('type', 'group_membership', 'id', p -> 'membership', 'version', NULL);
END $$;
CREATE FUNCTION app_private.do_org_accept_transfer(p_token bytea, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.cmd_accept_transfer(p_token, (p ->> 'transfer')::uuid);
  RETURN jsonb_build_object('type', 'company_transfer', 'id', p -> 'transfer', 'version', NULL);
END $$;

-- أوامر الحساب (L2): جلسة كاملة بلا سياق شركة.
CREATE FUNCTION app.run_account_command(p_token bytea, p_operation uuid, p_type text, p_version integer, p_payload jsonb, p_request uuid,
  OUT replayed boolean, OUT result jsonb, OUT lock_ms numeric)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  l record;
  ct app.command_types;
  o app.account_operations;
  v_hash bytea;
  t timestamptz;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL OR app.company_id() IS NOT NULL THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000';
  END IF;
  PERFORM app_private.check_operation_time(p_operation);
  ct := app_private.check_command('account', p_type, p_version, p_payload, NULL);
  v_hash := app_private.request_hash(p_type, p_version, p_payload, NULL);
  t := clock_timestamp();
  INSERT INTO app.account_operations (user_id, operation_id, type, payload_version, request_hash, session_id, request_id)
  VALUES (l.user_id, p_operation, p_type, p_version, v_hash, l.session_id, p_request) ON CONFLICT DO NOTHING;
  replayed := NOT FOUND;
  lock_ms := extract(epoch FROM clock_timestamp() - t) * 1000;
  IF replayed THEN
    SELECT * INTO o FROM app.account_operations x WHERE x.user_id = l.user_id AND x.operation_id = p_operation;
    IF o.request_hash <> v_hash THEN
      RAISE EXCEPTION 'operation id reused' USING ERRCODE = 'QDOPR';
    END IF;
    result := jsonb_build_object('type', o.result_type, 'id', o.result_id, 'version', o.result_version);
    RETURN;
  END IF;
  PERFORM set_config('app.op', p_operation::text, true), set_config('app.op_reason', '', true), set_config('app.op_event', '', true);
  EXECUTE format('SELECT app_private.%I($1, $2)', ct.handler) INTO result USING p_token, p_payload;
  IF result ->> 'id' IS NULL OR (ct.audited AND coalesce(current_setting('app.op_event', true), '') = '') THEN
    RAISE EXCEPTION 'command % left no result or audit', p_type USING ERRCODE = 'XX000';
  END IF;
  -- المجموعة بلا شركة: سجلها أمني باسم الأمر.
  IF NOT ct.audited THEN
    PERFORM app_private.log_security(l.user_id, l.session_id, replace(p_type, '.', '_'));
  END IF;
  UPDATE app.account_operations x SET result_type = result ->> 'type', result_id = (result ->> 'id')::uuid, result_version = (result ->> 'version')::integer
  WHERE x.user_id = l.user_id AND x.operation_id = p_operation;
  PERFORM set_config('app.op', '', true);
END $$;
GRANT EXECUTE ON FUNCTION app.run_account_command(bytea, uuid, text, integer, jsonb, uuid) TO qayd_app;

SET LOCAL ROLE qayd_owner;
-- شاشة التدقيق: الأحدث أولاً، بمفتاح المعرّف الزمني.
CREATE FUNCTION app.list_audit(p_after uuid) RETURNS TABLE (id uuid, at timestamptz, action text, entity_type text, entity_id uuid, actor_name text, reason text, operation_id uuid, changes jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_company uuid := app.company_id();
BEGIN
  PERFORM app_private.require('audit.view');
  RETURN QUERY WITH page AS MATERIALIZED (
      SELECT e.* FROM app.audit_events e WHERE e.company_id = v_company AND (p_after IS NULL OR e.id < p_after) ORDER BY e.id DESC LIMIT 101),
    actors AS MATERIALIZED (SELECT m.id AS membership, m.user_id FROM app.company_memberships m WHERE m.company_id = v_company AND m.user_id IN (SELECT p.actor_id FROM page p))
  SELECT p.id, p.at, p.action, p.entity_type, p.entity_id, n.display_name, p.reason, p.operation_id,
    (SELECT jsonb_agg(jsonb_build_object('field', x.field, 'old', x.old_value, 'new', x.new_value, 'masked', x.masked) ORDER BY x.field)
      FROM app.audit_changes x WHERE x.company_id = v_company AND x.event_id = p.id)
  FROM page p
  LEFT JOIN actors a ON a.user_id = p.actor_id
  LEFT JOIN app_private.member_names(v_company, ARRAY(SELECT a2.membership FROM actors a2)) n ON n.membership_id = a.membership
  ORDER BY p.id DESC;
END $$;
GRANT EXECUTE ON FUNCTION app.run_command(bytea, uuid, uuid, text, integer, jsonb, integer, timestamptz, uuid), app.list_audit(uuid) TO qayd_app;
