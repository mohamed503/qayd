-- أوامر الأجهزة وPIN (R3-05 §3): صف في command_types + معالج do_*، وكلها من run_command.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types DROP CONSTRAINT command_types_audit_kind_check;
ALTER TABLE app.command_types ADD CONSTRAINT command_types_audit_kind_check CHECK (audit_kind IN ('company', 'membership', 'role', 'device'));

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('devices.issue_code', 1, 'company', 'do_devices_issue_code', 'devices.approve', 'company', 'high', false, false, true, 1, '{label,codeHash}', true, NULL, NULL, '{}'),
  ('devices.approve', 1, 'company', 'do_devices_approve', 'devices.approve', 'payload', 'high', false, true, true, 1, '{device,register}', true, 'device', 'device', '{status,register}'),
  ('devices.assign', 1, 'company', 'do_devices_assign', 'devices.transfer', 'payload', 'high', false, true, true, 1, '{device,register,reason}', true, 'device', 'device', '{register}'),
  ('devices.unassign', 1, 'company', 'do_devices_unassign', 'devices.transfer', 'entity', 'high', false, true, true, 1, '{device,reason}', true, 'device', 'device', '{register}'),
  ('devices.set_status', 1, 'company', 'do_devices_set_status', 'devices.approve', 'entity', 'high', true, true, true, 1, '{device,status,reason}', true, 'device', 'device', '{status,register}'),
  ('pins.set', 1, 'company', 'do_pins_set', NULL, 'company', 'high', false, false, true, 1, '{pinHash}', true, NULL, NULL, '{}'),
  ('pins.clear', 1, 'company', 'do_pins_clear', 'members.suspend', 'company', 'high', true, false, true, 1, '{membership,reason}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.entity_of(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
    WHEN p_action IN ('member_invited', 'invitation_revoked') THEN 'invitation'
    WHEN p_action IN ('role_granted', 'role_revoked') THEN 'role_grant'
    WHEN p_action LIKE 'role\_%' THEN 'role'
    WHEN p_action LIKE 'exception\_%' THEN 'permission_exception'
    WHEN p_action LIKE 'ownership\_%' THEN 'ownership_offer'
    WHEN p_action LIKE 'group\_%' THEN 'group_grant'
    WHEN p_action LIKE 'transfer\_%' THEN 'company_transfer'
    WHEN p_action LIKE 'sod\_%' OR p_action = 'company_created' THEN 'company'
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    ELSE 'membership' END
$$;

CREATE OR REPLACE FUNCTION app_private.audit_row(p_kind text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN CASE p_kind
    WHEN 'company' THEN (SELECT jsonb_build_object('sod_mode', c.sod_mode) FROM app.companies c WHERE c.id = p_id)
    WHEN 'membership' THEN (SELECT jsonb_build_object('status', m.status) FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = p_id)
    WHEN 'role' THEN (SELECT jsonb_build_object('name', r.name, 'status', r.status,
        'permissions', (SELECT jsonb_agg(p.permission_key ORDER BY p.permission_key) FROM app.role_permissions p WHERE p.role_id = r.id),
        'limits', (SELECT jsonb_agg(jsonb_build_array(l.limit_key, l.value, l.currency) ORDER BY l.limit_key) FROM app.role_limits l WHERE l.role_id = r.id))
      FROM app.roles r WHERE r.company_id = app.company_id() AND r.id = p_id)
    WHEN 'device' THEN (SELECT jsonb_build_object('status', d.status, 'register',
        (SELECT a.register_id FROM app.device_assignments a WHERE a.company_id = d.company_id AND a.device_id = d.id AND a.ended_at IS NULL))
      FROM app.devices d WHERE d.company_id = app.company_id() AND d.id = p_id) END;
END $$;

-- L12: بلا الصلاحية أصلاً 403 · غير موجود أو خارج النطاق 404 · نسخة أخرى 409. نطاق الجهاز = نقطة بيعه، وغير المربوط للشركة كلها.
CREATE FUNCTION app_private.guard_device(p_id uuid, p_expected integer, p_permission text, OUT status text, OUT register_id uuid)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v integer;
BEGIN
  PERFORM app_private.require_any(p_permission);
  SELECT d.status, d.version INTO status, v FROM app.devices d WHERE d.company_id = app.company_id() AND d.id = p_id FOR UPDATE;
  SELECT a.register_id INTO register_id FROM app.device_assignments a WHERE a.company_id = app.company_id() AND a.device_id = p_id AND a.ended_at IS NULL;
  IF v IS NULL OR NOT app_private.can(p_permission, NULL, NULL, register_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = v::text;
  END IF;
END $$;

-- ربط جديد بعد إغلاق القديم؛ نقطة بيع مشغولة = تعارض التفرد (409).
CREATE FUNCTION app_private.open_assignment(p_device uuid, p_register uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.pos_registers g WHERE g.company_id = app.company_id() AND g.id = p_register AND g.status = 'active') THEN
    RAISE EXCEPTION 'register not active' USING ERRCODE = 'QDSTA';
  END IF;
  INSERT INTO app.device_assignments (id, company_id, device_id, register_id, epoch, started_by)
  VALUES (app_private.new_id(), app.company_id(), p_device, p_register,
    coalesce((SELECT max(a.epoch) FROM app.device_assignments a WHERE a.company_id = app.company_id() AND a.device_id = p_device), 0) + 1, app.user_id());
END $$;

CREATE FUNCTION app_private.close_assignment(p_device uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid;
BEGIN
  UPDATE app.device_assignments a SET ended_at = now(), ended_by = app.user_id()
  WHERE a.company_id = app.company_id() AND a.device_id = p_device AND a.ended_at IS NULL RETURNING a.register_id INTO v;
  PERFORM app_private.end_operators(app.company_id(), p_device, NULL, p_reason);
  RETURN v;
END $$;

CREATE FUNCTION app_private.hex_arg(p text, p_bytes integer, p_field text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NULL OR p !~ ('^[0-9a-f]{' || p_bytes * 2 || '}$') THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN decode(p, 'hex');
END $$;

-- الرمز يشتقه الخادم من معرّف العملية؛ هنا بصمته فقط.
CREATE FUNCTION app_private.do_devices_issue_code(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  h bytea := app_private.hex_arg(p ->> 'codeHash', 32, 'codeHash');
BEGIN
  PERFORM app_private.require_any('devices.approve');
  IF (SELECT count(*) FROM app.device_enrollments e WHERE e.company_id = app.company_id() AND e.created_at > now() - interval '24 hours') >= 50 THEN
    RAISE EXCEPTION 'too many device codes' USING ERRCODE = '54000';
  END IF;
  INSERT INTO app.device_enrollments (id, company_id, token_hash, label, issued_by, expires_at)
  VALUES (v, app.company_id(), h, p ->> 'label', app.user_id(), now() + interval '15 minutes');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'device_code_issued', v);
  RETURN app_private.res('device_enrollment', v);
END $$;

CREATE FUNCTION app_private.do_devices_approve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'device')::uuid;
  r uuid := (p ->> 'register')::uuid;
  d record;
BEGIN
  PERFORM app_private.require_any('devices.approve');
  -- المعلّق غير مربوط: يراه كل معتمِد، والاعتماد بنطاق نقطة البيع المطلوبة أو بالشركة.
  SELECT x.status, x.version INTO d FROM app.devices x WHERE x.company_id = app.company_id() AND x.id = v FOR UPDATE;
  IF d.version IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF d.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  PERFORM app_private.require('devices.approve', NULL, NULL, r);
  IF d.status <> 'pending' THEN
    RAISE EXCEPTION 'not pending' USING ERRCODE = 'QDSTA';
  END IF;
  UPDATE app.devices x SET status = 'active', approved_by = app.user_id(), approved_at = now() WHERE x.company_id = app.company_id() AND x.id = v;
  IF r IS NOT NULL THEN
    PERFORM app_private.open_assignment(v, r);
  END IF;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'device_approved', v);
  RETURN app_private.res('device', v, p_expected + 1);
END $$;

CREATE FUNCTION app_private.do_devices_assign(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'device')::uuid;
  r uuid := (p ->> 'register')::uuid;
  g record;
BEGIN
  SELECT * INTO g FROM app_private.guard_device(v, p_expected, 'devices.transfer');
  PERFORM app_private.require('devices.transfer', NULL, NULL, r);
  IF g.status <> 'active' OR g.register_id IS NOT DISTINCT FROM r THEN
    RAISE EXCEPTION 'not allowed from this state' USING ERRCODE = 'QDSTA';
  END IF;
  PERFORM app_private.close_assignment(v, 'reassigned');
  PERFORM app_private.open_assignment(v, r);
  -- الجهاز نفسه تغيّر: نسخته تزيد فلا يُبنى على ربط قديم.
  UPDATE app.devices x SET updated_at = now() WHERE x.company_id = app.company_id() AND x.id = v;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'device_assigned', v);
  RETURN app_private.res('device', v, p_expected + 1);
END $$;

CREATE FUNCTION app_private.do_devices_unassign(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'device')::uuid;
  g record;
BEGIN
  SELECT * INTO g FROM app_private.guard_device(v, p_expected, 'devices.transfer');
  IF g.register_id IS NULL THEN
    RAISE EXCEPTION 'not assigned' USING ERRCODE = 'QDSTA';
  END IF;
  PERFORM app_private.close_assignment(v, 'reassigned');
  UPDATE app.devices x SET updated_at = now() WHERE x.company_id = app.company_id() AND x.id = v;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'device_unassigned', v);
  RETURN app_private.res('device', v, p_expected + 1);
END $$;

-- الإيقاف والإلغاء يسريان في الطلب التالي: جلسة الجهاز ومشغّله تنتهيان الآن، والإلغاء يحرر نقطة البيع.
CREATE FUNCTION app_private.do_devices_set_status(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'device')::uuid;
  s text := p ->> 'status';
  g record;
BEGIN
  SELECT * INTO g FROM app_private.guard_device(v, p_expected, 'devices.approve');
  IF g.status = s OR g.status = 'revoked' OR (g.status = 'pending' AND s <> 'revoked') THEN
    RAISE EXCEPTION 'not allowed from this state' USING ERRCODE = 'QDSTA';
  END IF;
  UPDATE app.devices x SET status = s WHERE x.company_id = app.company_id() AND x.id = v;
  IF s <> 'active' THEN
    UPDATE app.device_sessions x SET revoked_at = now() WHERE x.company_id = app.company_id() AND x.device_id = v AND x.revoked_at IS NULL;
    PERFORM app_private.end_operators(app.company_id(), v, NULL, 'device');
  END IF;
  IF s = 'revoked' THEN
    PERFORM app_private.close_assignment(v, 'device');
  END IF;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(),
    CASE s WHEN 'active' THEN 'device_reactivated' WHEN 'suspended' THEN 'device_suspended' ELSE 'device_revoked' END, v);
  RETURN app_private.res('device', v, p_expected + 1);
END $$;

-- صاحب العضوية وحده، بعد إعادة مصادقة. البصمة من الخادم (Argon2id + pepper)؛ النص لا يصل إلى هنا.
CREATE FUNCTION app_private.do_pins_set(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_member uuid := app_private.require_member();
  h jsonb := p -> 'pinHash';
BEGIN
  PERFORM app_private.require_fresh();
  IF jsonb_typeof(h) IS DISTINCT FROM 'object' OR (h - '{salt,derived,memory,passes,parallelism,kid}'::text[]) <> '{}'::jsonb
     OR jsonb_typeof(h -> 'memory') IS DISTINCT FROM 'number' OR jsonb_typeof(h -> 'passes') IS DISTINCT FROM 'number'
     OR jsonb_typeof(h -> 'parallelism') IS DISTINCT FROM 'number' OR jsonb_typeof(h -> 'kid') IS DISTINCT FROM 'number' THEN
    PERFORM app_private.invalid('pinHash');
  END IF;
  INSERT INTO app.member_pins AS m (company_id, membership_id, salt, memory_kib, passes, parallelism, pepper_kid, verifier)
  VALUES (app.company_id(), v_member, app_private.hex_arg(h ->> 'salt', 16, 'pinHash'), (h ->> 'memory')::integer, (h ->> 'passes')::smallint,
    (h ->> 'parallelism')::smallint, (h ->> 'kid')::smallint, sha256(app_private.hex_arg(h ->> 'derived', 32, 'pinHash')))
  ON CONFLICT (company_id, membership_id) DO UPDATE SET salt = EXCLUDED.salt, memory_kib = EXCLUDED.memory_kib, passes = EXCLUDED.passes,
    parallelism = EXCLUDED.parallelism, pepper_kid = EXCLUDED.pepper_kid, verifier = EXCLUDED.verifier, attempts = 0, pending = 0, locked_at = NULL, set_at = now();
  PERFORM app_private.end_operators(app.company_id(), NULL, v_member, 'pin');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'pin_set', v_member);
  RETURN app_private.res('membership', v_member);
END $$;

CREATE FUNCTION app_private.do_pins_clear(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'membership')::uuid;
BEGIN
  PERFORM app_private.require_any('members.suspend');
  IF NOT EXISTS (SELECT 1 FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = v) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('members.suspend');
  DELETE FROM app.member_pins x WHERE x.company_id = app.company_id() AND x.membership_id = v;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no pin' USING ERRCODE = 'QDSTA';
  END IF;
  PERFORM app_private.end_operators(app.company_id(), NULL, v, 'pin');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'pin_cleared', v);
  RETURN app_private.res('membership', v);
END $$;

-- شاشة الأجهزة: الكل لصاحب النطاق الكامل؛ وإلا أجهزة نقاط بيع نطاقه والمعلّقة (غير مربوطة بعد).
CREATE FUNCTION app.list_devices(p_after uuid) RETURNS TABLE (id uuid, label text, status text, register_id uuid, epoch integer, fingerprint text, version integer, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  v_all boolean;
  v_scope uuid[];
BEGIN
  PERFORM app_private.require_any('devices.approve');
  v_all := app_private.scope_is_all('devices.approve');
  v_scope := CASE WHEN v_all THEN '{}' ELSE app_private.scope_registers('devices.approve') END;
  RETURN QUERY SELECT d.id, d.label, d.status, a.register_id, a.epoch, encode(substring(d.key_hash FROM 1 FOR 8), 'hex'), d.version, d.created_at
  FROM app.devices d LEFT JOIN app.device_assignments a ON a.company_id = d.company_id AND a.device_id = d.id AND a.ended_at IS NULL
  WHERE d.company_id = v_company AND (v_all OR a.register_id = ANY (v_scope) OR (a.register_id IS NULL AND d.status = 'pending'))
    AND (p_after IS NULL OR d.id > p_after)
  ORDER BY d.id LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.list_devices(uuid) TO qayd_app;
