-- محرك القرار والنطاق والسقف ومنع التصعيد وفصل المهام وMFA (R2-01 §5، R3-03 §6).
SET LOCAL ROLE qayd_context;
-- قراءة السياق مرة واحدة (توقيع واحد بدل ثلاثة).
CREATE FUNCTION app_private.current_ctx(OUT company uuid, OUT usr uuid, OUT session uuid)
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v text[] := app_private.read_context();
BEGIN
  company := v[1]::uuid;
  usr := v[2]::uuid;
  session := v[3]::uuid;
END $$;
GRANT EXECUTE ON FUNCTION app_private.current_ctx() TO qayd_authz, qayd_owner, qayd_auth;

-- مهلة MFA: تبدأ مع أول صلاحية عالية الخطر، وتُكتب مرة.
SET LOCAL ROLE qayd_owner;
ALTER TABLE app.users ADD COLUMN mfa_grace_started_at timestamptz;
GRANT SELECT (mfa_grace_started_at) ON app.users TO qayd_authz;
CREATE FUNCTION app_private.guard_mfa_grace() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF OLD.mfa_grace_started_at IS NOT NULL THEN
    RAISE EXCEPTION 'mfa grace is written once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_grace BEFORE UPDATE OF mfa_grace_started_at ON app.users FOR EACH ROW
  WHEN (OLD.mfa_grace_started_at IS DISTINCT FROM NEW.mfa_grace_started_at) EXECUTE FUNCTION app_private.guard_mfa_grace();

SET LOCAL ROLE qayd_auth;
CREATE FUNCTION app_private.start_mfa_grace(p_membership uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  UPDATE app.users u SET mfa_grace_started_at = now()
  WHERE u.id = (SELECT m.user_id FROM app.company_memberships m WHERE m.id = p_membership) AND u.mfa_grace_started_at IS NULL
$$;
GRANT EXECUTE ON FUNCTION app_private.start_mfa_grace(uuid) TO qayd_owner;
-- تعطيل MFA (بأي طريق) يُسقط أثره عن الجلسات القائمة.
CREATE FUNCTION app_private.drop_session_mfa() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.sessions SET mfa_at = NULL WHERE user_id = OLD.user_id AND mfa_at IS NOT NULL;
  RETURN NULL;
END $$;
GRANT EXECUTE ON FUNCTION app_private.drop_session_mfa() TO qayd_owner;
SET LOCAL ROLE qayd_owner;
CREATE TRIGGER t50_sessions AFTER DELETE ON app.mfa_totp FOR EACH ROW EXECUTE FUNCTION app_private.drop_session_mfa();

SET LOCAL ROLE qayd_authz;

CREATE FUNCTION app_private.role_is_high(p_role uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.role_permissions rp JOIN app.permissions p ON p.key = rp.permission_key WHERE rp.role_id = p_role AND p.risk = 'high')
$$;
CREATE FUNCTION app_private.role_holders(p_role uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT DISTINCT g.membership_id FROM app.role_grants g WHERE g.role_id = p_role AND g.revoked_at IS NULL
$$;
GRANT EXECUTE ON FUNCTION app_private.role_is_high(uuid), app_private.role_holders(uuid) TO qayd_owner;

SET LOCAL ROLE qayd_owner;
CREATE FUNCTION app_private.grace_on_grant() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF app_private.role_is_high(NEW.role_id) THEN
    PERFORM app_private.start_mfa_grace(NEW.membership_id);
  END IF;
  RETURN NULL;
END $$;
CREATE FUNCTION app_private.grace_on_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.permissions p WHERE p.key = NEW.permission_key AND p.risk = 'high') THEN
    PERFORM app_private.start_mfa_grace(h) FROM app_private.role_holders(NEW.role_id) h;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER t50_grace AFTER INSERT ON app.role_grants FOR EACH ROW EXECUTE FUNCTION app_private.grace_on_grant();
CREATE TRIGGER t50_grace AFTER INSERT ON app.role_permissions FOR EACH ROW EXECUTE FUNCTION app_private.grace_on_role();

SET LOCAL ROLE qayd_authz;

-- مفاتيح يشملها المخزن المخدوم (غير المملوك) للفرع: رؤية وبيع فقط.
CREATE FUNCTION app_private.served_key(p_permission text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT p_permission IN ('inventory.view', 'pos.sell') $$;

-- من يسأل وعن أي مفتاح: العضوية وحالة الشركة وMFA. المفتاح المجهول خطأ برمجة.
CREATE FUNCTION app_private.principal(p_company uuid, p_user uuid, p_session uuid, p_permission text,
  OUT membership uuid, OUT reason text, OUT mfa_ok boolean)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  p app.permissions;
  v_status text;
  v_grace timestamptz;
BEGIN
  SELECT * INTO p FROM app.permissions x WHERE x.key = p_permission;
  IF p.key IS NULL THEN
    RAISE EXCEPTION 'unknown permission %', p_permission USING ERRCODE = '22023';
  END IF;
  SELECT m.id, c.status, u.mfa_grace_started_at INTO membership, v_status, v_grace
  FROM app.company_memberships m
  JOIN app.companies c ON c.id = m.company_id
  JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
  WHERE m.company_id = p_company AND m.user_id = p_user AND m.status = 'active';
  IF membership IS NULL THEN
    reason := 'not_member';
    RETURN;
  END IF;
  IF NOT (v_status = 'active' OR (v_status = 'read_only' AND p.when_read_only)
      OR (v_status = 'suspended' AND p.when_suspended AND app_private.is_owner_member(p_company, membership))) THEN
    reason := 'company_state';
  END IF;
  mfa_ok := p.risk <> 'high' OR coalesce(v_grace + interval '14 days' > now(), false)
    OR EXISTS (SELECT 1 FROM app.sessions s WHERE s.id = p_session AND s.user_id = p_user AND s.mfa_at IS NOT NULL);
END $$;

CREATE FUNCTION app_private.is_owner_member(p_company uuid, p_membership uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.role_grants g WHERE g.company_id = p_company AND g.membership_id = p_membership
    AND g.role_id = app_private.owner_role() AND g.revoked_at IS NULL)
$$;

-- قواعد العضو الحية للمفتاح مجمّعة مرة واحدة، مصفّاة بالنشاط: السماح يحتاج كل السطور من نشاطه، والمنع يكفيه سطر أو نشاط مجهول.
-- plpgsql لا SQL: خطتها تُخزَّن (دالة SQL تُخطَّط كل استدعاء، وكان ذلك أغلب زمن القرار).
CREATE FUNCTION app_private.rules_of(p_company uuid, p_membership uuid, p_permission text, p_activities uuid[],
  OUT a_all boolean, OUT d_all boolean, OUT d_any boolean, OUT ab uuid[], OUT aw uuid[], OUT ar uuid[], OUT db uuid[], OUT dw uuid[], OUT dr uuid[])
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT coalesce(bool_or(num_nonnulls(g.branch_id, g.warehouse_id, g.register_id) = 0), false),
    coalesce(array_agg(g.branch_id) FILTER (WHERE g.branch_id IS NOT NULL), '{}'),
    coalesce(array_agg(g.warehouse_id) FILTER (WHERE g.warehouse_id IS NOT NULL), '{}'),
    coalesce(array_agg(g.register_id) FILTER (WHERE g.register_id IS NOT NULL), '{}')
  INTO a_all, ab, aw, ar
  FROM app.role_grants g
  JOIN app.roles r ON r.id = g.role_id AND r.status = 'active'
  JOIN app.role_permissions rp ON rp.role_id = g.role_id AND rp.permission_key = p_permission
  WHERE g.company_id = p_company AND g.membership_id = p_membership AND g.revoked_at IS NULL
    AND (g.expires_at IS NULL OR g.expires_at > now())
    AND (g.activity_id IS NULL OR (cardinality(p_activities) > 0 AND p_activities <@ ARRAY[g.activity_id]));
  SELECT a_all OR coalesce(bool_or(e.effect = 'allow' AND num_nonnulls(e.branch_id, e.warehouse_id, e.register_id) = 0), false),
    coalesce(bool_or(e.effect = 'deny' AND num_nonnulls(e.branch_id, e.warehouse_id, e.register_id) = 0), false),
    coalesce(bool_or(e.effect = 'deny'), false),
    ab || coalesce(array_agg(e.branch_id) FILTER (WHERE e.effect = 'allow' AND e.branch_id IS NOT NULL), '{}'),
    aw || coalesce(array_agg(e.warehouse_id) FILTER (WHERE e.effect = 'allow' AND e.warehouse_id IS NOT NULL), '{}'),
    ar || coalesce(array_agg(e.register_id) FILTER (WHERE e.effect = 'allow' AND e.register_id IS NOT NULL), '{}'),
    coalesce(array_agg(e.branch_id) FILTER (WHERE e.effect = 'deny' AND e.branch_id IS NOT NULL), '{}'),
    coalesce(array_agg(e.warehouse_id) FILTER (WHERE e.effect = 'deny' AND e.warehouse_id IS NOT NULL), '{}'),
    coalesce(array_agg(e.register_id) FILTER (WHERE e.effect = 'deny' AND e.register_id IS NOT NULL), '{}')
  INTO a_all, d_all, d_any, ab, aw, ar, db, dw, dr
  FROM app.permission_exceptions e
  WHERE e.company_id = p_company AND e.membership_id = p_membership AND e.revoked_at IS NULL AND e.permission_key = p_permission
    AND (e.expires_at IS NULL OR e.expires_at > now())
    AND (e.activity_id IS NULL OR CASE e.effect
      WHEN 'allow' THEN cardinality(p_activities) > 0 AND p_activities <@ ARRAY[e.activity_id]
      ELSE cardinality(p_activities) = 0 OR e.activity_id = ANY (p_activities) END);
END $$;

-- هدف موجود ومتسق؟ يكمل فرع نقطة البيع وعهدة المخزن والفروع التي يخدمها. ok=false لأي معرّف مجهول أو من شركة أخرى.
CREATE FUNCTION app_private.resolve_target(p_company uuid, p_permission text, p_branch uuid, p_warehouse uuid, p_register uuid, p_activities uuid[],
  OUT ok boolean, OUT branch uuid, OUT home uuid, OUT served uuid[])
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_serving uuid[];
BEGIN
  ok := false;
  served := '{}';
  branch := p_branch;
  IF p_register IS NOT NULL THEN
    SELECT r.branch_id INTO branch FROM app.pos_registers r WHERE r.company_id = p_company AND r.id = p_register;
    IF branch IS NULL OR (p_branch IS NOT NULL AND p_branch <> branch) THEN
      RETURN;
    END IF;
  ELSIF p_branch IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = p_company AND b.id = p_branch) THEN
    RETURN;
  END IF;
  IF p_warehouse IS NOT NULL THEN
    SELECT w.home_branch_id INTO home FROM app.warehouses w WHERE w.company_id = p_company AND w.id = p_warehouse;
    IF home IS NULL THEN
      RETURN;
    END IF;
    SELECT coalesce(array_agg(bw.branch_id), '{}') INTO v_serving FROM app.branch_warehouses bw WHERE bw.company_id = p_company AND bw.warehouse_id = p_warehouse;
    IF branch IS NOT NULL AND branch <> home AND branch <> ALL (v_serving) THEN
      RETURN;
    END IF;
    IF app_private.served_key(p_permission) THEN
      served := v_serving;
    END IF;
  END IF;
  IF cardinality(p_activities) > 0 AND EXISTS (SELECT 1 FROM unnest(p_activities) x WHERE NOT EXISTS (
       SELECT 1 FROM app.activities a WHERE a.company_id = p_company AND a.id = x)) THEN
    RETURN;
  END IF;
  ok := true;
END $$;

-- هل تغطي مجموعة قواعد (الكل، فروع، مخازن، نقاط) الهدف المحلول؟ بلا مكان في الهدف = مستوى الشركة.
CREATE FUNCTION app_private.covers(g_all boolean, g_branches uuid[], g_warehouses uuid[], g_registers uuid[],
  t_branch uuid, t_warehouse uuid, t_register uuid, t_asked_branch uuid, t_home uuid, t_served uuid[]) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF g_all THEN
    RETURN true;
  END IF;
  -- فرع: كل جزء من الهدف داخله؛ والمخزن عهدته، أو يخدمه لمفتاح يقبل ذلك
  IF t_warehouse IS NULL THEN
    IF t_branch = ANY (g_branches) THEN
      RETURN true;
    END IF;
  ELSIF t_branch IS NULL THEN
    IF t_home = ANY (g_branches) OR t_served && g_branches THEN
      RETURN true;
    END IF;
  ELSIF t_branch = ANY (g_branches) AND (t_home = t_branch OR t_branch = ANY (t_served)) THEN
    RETURN true;
  END IF;
  -- مخزن: الهدف هو وحده
  IF t_register IS NULL AND t_asked_branch IS NULL AND t_warehouse = ANY (g_warehouses) THEN
    RETURN true;
  END IF;
  -- نقطة بيع: عليها، ومن مخزن يبيع منه فرعها
  RETURN coalesce(t_register = ANY (g_registers), false) AND (t_warehouse IS NULL OR t_branch = ANY (t_served));
END $$;

-- القرار الواحد: 'ok' أو سبب. كل ما عداه يمر به.
CREATE FUNCTION app_private.decide(p_company uuid, p_user uuid, p_session uuid, p_permission text,
  p_branch uuid, p_warehouse uuid, p_register uuid, p_activities uuid[], p_mfa boolean) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  w record;
  t record;
  r record;
  v_acts uuid[] := coalesce(p_activities, '{}');
BEGIN
  SELECT * INTO w FROM app_private.principal(p_company, p_user, p_session, p_permission);
  IF w.reason IS NOT NULL THEN
    RETURN w.reason;
  END IF;
  SELECT * INTO t FROM app_private.resolve_target(p_company, p_permission, p_branch, p_warehouse, p_register, v_acts);
  IF NOT t.ok THEN
    RETURN 'target';
  END IF;
  SELECT * INTO r FROM app_private.rules_of(p_company, w.membership, p_permission, v_acts);
  IF r.d_any AND app_private.covers(r.d_all, r.db, r.dw, r.dr, t.branch, p_warehouse, p_register, p_branch, t.home, t.served) THEN
    RETURN 'denied';
  END IF;
  IF NOT app_private.covers(r.a_all, r.ab, r.aw, r.ar, t.branch, p_warehouse, p_register, p_branch, t.home, t.served) THEN
    RETURN 'no_grant';
  END IF;
  IF p_mfa AND NOT w.mfa_ok THEN
    RETURN 'mfa';
  END IF;
  RETURN 'ok';
END $$;

CREATE FUNCTION app_private.can(p_permission text, p_branch uuid DEFAULT NULL, p_warehouse uuid DEFAULT NULL, p_register uuid DEFAULT NULL, p_activities uuid[] DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  RETURN app_private.decide(c.company, c.usr, c.session, p_permission, p_branch, p_warehouse, p_register, p_activities, true) = 'ok';
END $$;

-- نطاق المفتاح دفعة واحدة: الكل، أو معرّفات فعلية بعد المنع. مطابق لـ can على كل هدف منفرد.
CREATE FUNCTION app_private.scope_of(p_company uuid, p_user uuid, p_session uuid, p_permission text, p_activities uuid[],
  OUT membership uuid, OUT reason text, OUT is_all boolean, OUT company boolean, OUT branches uuid[], OUT warehouses uuid[], OUT registers uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  w record;
  v_acts uuid[] := coalesce(p_activities, '{}');
  v_served boolean := app_private.served_key(p_permission);
  r record;
BEGIN
  is_all := false;
  company := false;
  branches := '{}';
  warehouses := '{}';
  registers := '{}';
  SELECT * INTO w FROM app_private.principal(p_company, p_user, p_session, p_permission);
  membership := w.membership;
  reason := w.reason;
  IF reason IS NOT NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_acts) x WHERE NOT EXISTS (SELECT 1 FROM app.activities a WHERE a.company_id = p_company AND a.id = x)) THEN
    reason := 'target';
    RETURN;
  END IF;
  SELECT * INTO r FROM app_private.rules_of(p_company, w.membership, p_permission, v_acts);
  IF r.d_all OR NOT (r.a_all OR cardinality(r.ab || r.aw || r.ar) > 0) THEN
    reason := CASE WHEN r.d_all THEN 'denied' ELSE 'no_grant' END;
    RETURN;
  END IF;
  IF NOT w.mfa_ok THEN
    reason := 'mfa';
    RETURN;
  END IF;
  company := r.a_all;
  IF r.a_all AND NOT r.d_any THEN
    is_all := true;
    RETURN; -- الكل: لا قوائم تُحسب
  END IF;
  SELECT coalesce(array_agg(b.id), '{}') INTO branches FROM app.branches b
  WHERE b.company_id = p_company AND (r.a_all OR b.id = ANY (r.ab)) AND b.id <> ALL (r.db);
  SELECT coalesce(array_agg(x.id), '{}') INTO warehouses FROM app.warehouses x
  WHERE x.company_id = p_company
    AND (r.a_all OR x.home_branch_id = ANY (r.ab) OR x.id = ANY (r.aw)
      OR (v_served AND EXISTS (SELECT 1 FROM app.branch_warehouses bw WHERE bw.company_id = p_company AND bw.warehouse_id = x.id AND bw.branch_id = ANY (r.ab))))
    AND NOT (x.home_branch_id = ANY (r.db) OR x.id = ANY (r.dw)
      OR (v_served AND EXISTS (SELECT 1 FROM app.branch_warehouses bw WHERE bw.company_id = p_company AND bw.warehouse_id = x.id AND bw.branch_id = ANY (r.db))));
  SELECT coalesce(array_agg(p.id), '{}') INTO registers FROM app.pos_registers p
  WHERE p.company_id = p_company AND (r.a_all OR p.branch_id = ANY (r.ab) OR p.id = ANY (r.ar)) AND NOT (p.branch_id = ANY (r.db) OR p.id = ANY (r.dr));
  IF NOT company AND cardinality(branches || warehouses || registers) = 0 THEN
    reason := 'denied';
  END IF;
END $$;

CREATE FUNCTION app_private.scope_is_all(p_permission text, p_activities uuid[] DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  RETURN (SELECT s.is_all FROM app_private.scope_of(c.company, c.usr, c.session, p_permission, p_activities) s);
END $$;

-- القوائم الفعلية دائماً، ولو كان النطاق «الكل».
CREATE FUNCTION app_private.scope_branches(p_permission text, p_activities uuid[] DEFAULT NULL) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  s record;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  SELECT * INTO s FROM app_private.scope_of(c.company, c.usr, c.session, p_permission, p_activities);
  RETURN CASE WHEN s.is_all THEN ARRAY(SELECT x.id FROM app.branches x WHERE x.company_id = c.company) ELSE s.branches END;
END $$;
CREATE FUNCTION app_private.scope_warehouses(p_permission text, p_activities uuid[] DEFAULT NULL) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  s record;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  SELECT * INTO s FROM app_private.scope_of(c.company, c.usr, c.session, p_permission, p_activities);
  RETURN CASE WHEN s.is_all THEN ARRAY(SELECT x.id FROM app.warehouses x WHERE x.company_id = c.company) ELSE s.warehouses END;
END $$;
CREATE FUNCTION app_private.scope_registers(p_permission text, p_activities uuid[] DEFAULT NULL) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  s record;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  SELECT * INTO s FROM app_private.scope_of(c.company, c.usr, c.session, p_permission, p_activities);
  RETURN CASE WHEN s.is_all THEN ARRAY(SELECT x.id FROM app.pos_registers x WHERE x.company_id = c.company) ELSE s.registers END;
END $$;

-- أعلى سقف بين المنح المغطية. لا سقف = صفر (K6)؛ المالك بلا حد، ومئة للنسبة.
CREATE FUNCTION app_private.limit_for(p_company uuid, p_user uuid, p_limit text, p_branch uuid, p_warehouse uuid, p_register uuid, p_activities uuid[]) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  l app.permission_limits;
  v_acts uuid[] := coalesce(p_activities, '{}');
  t record;
  v_member uuid;
  v_currency text;
  v numeric;
BEGIN
  SELECT * INTO l FROM app.permission_limits x WHERE x.key = p_limit;
  IF l.key IS NULL THEN
    RAISE EXCEPTION 'unknown limit %', p_limit USING ERRCODE = '22023';
  END IF;
  IF app_private.decide(p_company, p_user, NULL, l.permission_key, p_branch, p_warehouse, p_register, p_activities, false) <> 'ok' THEN
    RETURN 0;
  END IF;
  SELECT m.id, c.base_currency INTO v_member, v_currency FROM app.company_memberships m JOIN app.companies c ON c.id = m.company_id
  WHERE m.company_id = p_company AND m.user_id = p_user AND m.status = 'active';
  IF l.unit <> 'percent' AND app_private.is_owner_member(p_company, v_member) THEN
    RETURN 'Infinity';
  END IF;
  SELECT * INTO t FROM app_private.resolve_target(p_company, l.permission_key, p_branch, p_warehouse, p_register, v_acts);
  SELECT max(rl.value) INTO v
  FROM app.role_grants g
  JOIN app.roles r ON r.id = g.role_id AND r.status = 'active'
  JOIN app.role_permissions rp ON rp.role_id = g.role_id AND rp.permission_key = l.permission_key
  JOIN app.role_limits rl ON rl.role_id = g.role_id AND rl.limit_key = p_limit AND (rl.currency IS NULL OR rl.currency = v_currency)
  WHERE g.company_id = p_company AND g.membership_id = v_member AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
    AND (g.activity_id IS NULL OR (cardinality(v_acts) > 0 AND v_acts <@ ARRAY[g.activity_id]))
    AND app_private.covers(num_nonnulls(g.branch_id, g.warehouse_id, g.register_id) = 0, ARRAY[g.branch_id], ARRAY[g.warehouse_id], ARRAY[g.register_id],
      t.branch, p_warehouse, p_register, p_branch, t.home, t.served);
  RETURN coalesce(v, 0);
END $$;
CREATE FUNCTION app_private.effective_limit(p_limit text, p_branch uuid DEFAULT NULL, p_warehouse uuid DEFAULT NULL, p_register uuid DEFAULT NULL, p_activities uuid[] DEFAULT NULL) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.limit_for(c.company, c.usr, p_limit, p_branch, p_warehouse, p_register, p_activities) FROM app_private.current_ctx() c
$$;

-- رفض واحد لا يقول لماذا، إلا MFA لصاحبه.
CREATE FUNCTION app_private.refuse(p_reason text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p_reason = 'mfa' THEN
    RAISE EXCEPTION 'mfa required' USING ERRCODE = 'QDMFA';
  END IF;
  RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
END $$;
CREATE FUNCTION app_private.require(p_permission text, p_branch uuid DEFAULT NULL, p_warehouse uuid DEFAULT NULL, p_register uuid DEFAULT NULL, p_activities uuid[] DEFAULT NULL) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  v text;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  v := app_private.decide(c.company, c.usr, c.session, p_permission, p_branch, p_warehouse, p_register, p_activities, true);
  IF v IS DISTINCT FROM 'ok' THEN
    PERFORM app_private.refuse(v);
  END IF;
END $$;
-- للقوائم: أي نطاق يكفي لفتح الشاشة، والنطاق يدخل استعلامها.
CREATE FUNCTION app_private.require_any(p_permission text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  v text;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  SELECT s.reason INTO v FROM app_private.scope_of(c.company, c.usr, c.session, p_permission, NULL) s;
  IF v IS NOT NULL OR c.company IS NULL THEN
    PERFORM app_private.refuse(v);
  END IF;
END $$;

CREATE FUNCTION app_private.session_fresh(p_session uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.sessions s WHERE s.id = p_session AND s.reauth_at > now() - interval '10 minutes')
$$;

-- منع التصعيد ------------------------------------------------------------
-- نطاق أوسع أو مساوٍ: المخزن والنقطة تحت فرعهما المالك فقط.
CREATE FUNCTION app_private.scope_contains(p_company uuid, o_branch uuid, o_warehouse uuid, o_register uuid, o_activity uuid,
  i_branch uuid, i_warehouse uuid, i_register uuid, i_activity uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT (o_activity IS NULL OR coalesce(o_activity = i_activity, false)) AND CASE
    WHEN o_branch IS NOT NULL THEN coalesce(o_branch = i_branch, false)
      OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = p_company AND w.id = i_warehouse AND w.home_branch_id = o_branch)
      OR EXISTS (SELECT 1 FROM app.pos_registers r WHERE r.company_id = p_company AND r.id = i_register AND r.branch_id = o_branch)
    WHEN o_warehouse IS NOT NULL THEN coalesce(o_warehouse = i_warehouse, false)
    WHEN o_register IS NOT NULL THEN coalesce(o_register = i_register, false)
    ELSE true END
$$;
-- منع يمس أي جزء من النطاق (ومنه المخزن المخدوم للرؤية والبيع).
CREATE FUNCTION app_private.scope_touches(p_company uuid, p_permission text, d_branch uuid, d_warehouse uuid, d_register uuid, d_activity uuid,
  n_branch uuid, n_warehouse uuid, n_register uuid, n_activity uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT (d_activity IS NULL OR n_activity IS NULL OR d_activity = n_activity) AND (
    app_private.scope_contains(p_company, d_branch, d_warehouse, d_register, NULL, n_branch, n_warehouse, n_register, NULL)
    OR app_private.scope_contains(p_company, n_branch, n_warehouse, n_register, NULL, d_branch, d_warehouse, d_register, NULL)
    OR (app_private.served_key(p_permission) AND EXISTS (
      SELECT 1 FROM app.warehouses w
      WHERE w.company_id = p_company
        AND (w.id = d_warehouse OR w.home_branch_id = d_branch
          OR EXISTS (SELECT 1 FROM app.branch_warehouses bw WHERE bw.company_id = p_company AND bw.warehouse_id = w.id AND bw.branch_id = d_branch))
        AND (w.id = n_warehouse OR w.home_branch_id = n_branch
          OR EXISTS (SELECT 1 FROM app.branch_warehouses bw WHERE bw.company_id = p_company AND bw.warehouse_id = w.id
              AND bw.branch_id = coalesce(n_branch, (SELECT r.branch_id FROM app.pos_registers r WHERE r.company_id = p_company AND r.id = n_register)))))))
$$;

-- هل يملك المانح المفتاح بدور (لا باستثناء مؤقت) بنطاق أوسع أو مساوٍ ومدة لا تقصر، وبلا منع يمسه؟
CREATE FUNCTION app_private.holds(p_company uuid, p_membership uuid, p_permission text,
  p_branch uuid, p_warehouse uuid, p_register uuid, p_activity uuid, p_expires timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.role_grants g
      JOIN app.roles r ON r.id = g.role_id AND r.status = 'active'
      JOIN app.role_permissions rp ON rp.role_id = g.role_id AND rp.permission_key = p_permission
      WHERE g.company_id = p_company AND g.membership_id = p_membership AND g.revoked_at IS NULL
        AND (g.expires_at IS NULL OR (g.expires_at > now() AND p_expires IS NOT NULL AND p_expires <= g.expires_at))
        AND app_private.scope_contains(p_company, g.branch_id, g.warehouse_id, g.register_id, g.activity_id, p_branch, p_warehouse, p_register, p_activity))
    AND NOT EXISTS (SELECT 1 FROM app.permission_exceptions e
      WHERE e.company_id = p_company AND e.membership_id = p_membership AND e.revoked_at IS NULL AND e.permission_key = p_permission AND e.effect = 'deny'
        AND (e.expires_at IS NULL OR e.expires_at > now())
        AND app_private.scope_touches(p_company, p_permission, e.branch_id, e.warehouse_id, e.register_id, e.activity_id, p_branch, p_warehouse, p_register, p_activity))
$$;

CREATE FUNCTION app_private.scope_rank(p_branch uuid, p_warehouse uuid, p_register uuid) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN p_register IS NOT NULL THEN 3 WHEN p_warehouse IS NOT NULL THEN 2 WHEN p_branch IS NOT NULL THEN 1 ELSE 0 END
$$;

-- NULL = لا مخالفة. p_target فارغ = مدعو لم تنشأ عضويته، أو تعريف دور بلا حامل.
CREATE FUNCTION app_private.grant_violation(p_company uuid, p_actor uuid, p_target uuid, p_role uuid,
  p_branch uuid, p_warehouse uuid, p_register uuid, p_activity uuid, p_expires timestamptz) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_actor uuid;
  v_currency text;
  v_keys text;
BEGIN
  SELECT m.id, c.base_currency INTO v_actor, v_currency FROM app.company_memberships m JOIN app.companies c ON c.id = m.company_id
  WHERE m.company_id = p_company AND m.user_id = p_actor AND m.status = 'active';
  IF v_actor IS NULL THEN
    RETURN 'NOT_MEMBER';
  END IF;
  IF v_actor = p_target THEN
    RETURN 'SELF';
  END IF;
  IF p_role = app_private.owner_role() THEN
    RETURN 'OWNER_BY_OFFER_ONLY';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.roles r WHERE r.id = p_role AND (r.company_id IS NULL OR r.company_id = p_company)) THEN
    RETURN 'ROLE';
  END IF;
  IF NOT app_private.holds(p_company, v_actor, 'roles.manage', p_branch, p_warehouse, p_register, p_activity, now()) THEN
    RETURN 'ROLES_MANAGE';
  END IF;
  SELECT string_agg(p.key, ',' ORDER BY p.key) INTO v_keys FROM app.role_permissions rp JOIN app.permissions p ON p.key = rp.permission_key
  WHERE rp.role_id = p_role
    AND app_private.scope_rank(p_branch, p_warehouse, p_register) > array_position(ARRAY['company', 'branch', 'warehouse', 'register'], p.finest_scope) - 1;
  IF v_keys IS NOT NULL THEN
    RETURN 'SCOPE_TOO_NARROW:' || v_keys;
  END IF;
  IF p_activity IS NOT NULL THEN
    SELECT string_agg(p.key, ',' ORDER BY p.key) INTO v_keys FROM app.role_permissions rp JOIN app.permissions p ON p.key = rp.permission_key
    WHERE rp.role_id = p_role AND NOT p.by_activity;
    IF v_keys IS NOT NULL THEN
      RETURN 'NOT_BY_ACTIVITY:' || v_keys;
    END IF;
  END IF;
  SELECT string_agg(rp.permission_key, ',' ORDER BY rp.permission_key) INTO v_keys FROM app.role_permissions rp
  WHERE rp.role_id = p_role AND NOT app_private.holds(p_company, v_actor, rp.permission_key, p_branch, p_warehouse, p_register, p_activity, p_expires);
  IF v_keys IS NOT NULL THEN
    RETURN 'NOT_HELD:' || v_keys;
  END IF;
  IF app_private.is_owner_member(p_company, v_actor) THEN
    RETURN NULL; -- المالك بلا سقف
  END IF;
  SELECT string_agg(rl.limit_key, ',' ORDER BY rl.limit_key) INTO v_keys
  FROM app.role_limits rl JOIN app.permission_limits l ON l.key = rl.limit_key
  WHERE rl.role_id = p_role AND rl.value > coalesce((SELECT max(x.value) FROM app.role_grants g
      JOIN app.roles r ON r.id = g.role_id AND r.status = 'active'
      JOIN app.role_permissions rp ON rp.role_id = g.role_id AND rp.permission_key = l.permission_key
      JOIN app.role_limits x ON x.role_id = g.role_id AND x.limit_key = rl.limit_key AND x.currency IS NOT DISTINCT FROM rl.currency
      WHERE g.company_id = p_company AND g.membership_id = v_actor AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
        AND app_private.scope_contains(p_company, g.branch_id, g.warehouse_id, g.register_id, g.activity_id, p_branch, p_warehouse, p_register, p_activity)), 0);
  IF v_keys IS NOT NULL THEN
    RETURN 'LIMIT:' || v_keys;
  END IF;
  RETURN NULL;
END $$;

-- استثناء: القواعد نفسها على مفتاح واحد. رفع المنع منح، فيمر من هنا أيضاً.
CREATE FUNCTION app_private.exception_violation(p_company uuid, p_actor uuid, p_target uuid, p_permission text, p_gives boolean,
  p_branch uuid, p_warehouse uuid, p_register uuid, p_activity uuid, p_expires timestamptz) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_actor uuid;
  p app.permissions;
BEGIN
  SELECT m.id INTO v_actor FROM app.company_memberships m WHERE m.company_id = p_company AND m.user_id = p_actor AND m.status = 'active';
  SELECT * INTO p FROM app.permissions x WHERE x.key = p_permission;
  IF p.key IS NULL THEN
    RAISE EXCEPTION 'unknown permission %', p_permission USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN
    RETURN 'NOT_MEMBER';
  END IF;
  IF v_actor = p_target THEN
    RETURN 'SELF';
  END IF;
  IF app_private.is_owner_member(p_company, p_target) AND NOT app_private.is_owner_member(p_company, v_actor) THEN
    RETURN 'OWNER_TARGET';
  END IF;
  IF NOT app_private.holds(p_company, v_actor, 'roles.manage', p_branch, p_warehouse, p_register, p_activity, now()) THEN
    RETURN 'ROLES_MANAGE';
  END IF;
  IF app_private.scope_rank(p_branch, p_warehouse, p_register) > array_position(ARRAY['company', 'branch', 'warehouse', 'register'], p.finest_scope) - 1 THEN
    RETURN 'SCOPE_TOO_NARROW:' || p.key;
  END IF;
  IF p_activity IS NOT NULL AND NOT p.by_activity THEN
    RETURN 'NOT_BY_ACTIVITY:' || p.key;
  END IF;
  IF p_gives AND NOT app_private.holds(p_company, v_actor, p_permission, p_branch, p_warehouse, p_register, p_activity, p_expires) THEN
    RETURN 'NOT_HELD:' || p.key;
  END IF;
  RETURN NULL;
END $$;

-- فصل المهام -------------------------------------------------------------
-- أزواج «نفس المستخدم» التي تكتمل عند العضو بالمفاتيح الجديدة. المالك مستثنى (K7).
CREATE FUNCTION app_private.sod_conflicts(p_company uuid, p_membership uuid, p_new text[]) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  WITH held AS (
    SELECT unnest(p_new) AS key
    UNION
    SELECT rp.permission_key FROM app.role_grants g JOIN app.roles r ON r.id = g.role_id AND r.status = 'active'
      JOIN app.role_permissions rp ON rp.role_id = g.role_id
      WHERE g.company_id = p_company AND g.membership_id = p_membership AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
    UNION
    SELECT e.permission_key FROM app.permission_exceptions e
      WHERE e.company_id = p_company AND e.membership_id = p_membership AND e.revoked_at IS NULL AND e.effect = 'allow' AND e.expires_at > now())
  SELECT string_agg(s.permission_a || ' x ' || s.permission_b, ',' ORDER BY s.permission_a)
  FROM app.sod_rules s
  WHERE s.level IN ('same_user', 'both')
    AND s.permission_a IN (SELECT key FROM held) AND s.permission_b IN (SELECT key FROM held)
    AND (s.permission_a = ANY (p_new) OR s.permission_b = ANY (p_new))
    AND NOT coalesce(app_private.is_owner_member(p_company, p_membership), false)
$$;
CREATE FUNCTION app_private.role_keys(p_role uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(array_agg(rp.permission_key), '{}') FROM app.role_permissions rp WHERE rp.role_id = p_role
$$;
CREATE FUNCTION app_private.sod_mode(p_company uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$ SELECT c.sod_mode FROM app.companies c WHERE c.id = p_company $$;

-- «نفس المستخدم» وقت المنح: فرض، أو سبب مكتوب.
CREATE FUNCTION app_private.sod_check_user(p_company uuid, p_membership uuid, p_new text[], p_reason text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v text := app_private.sod_conflicts(p_company, p_membership, p_new);
BEGIN
  IF v IS NOT NULL AND (app_private.sod_mode(p_company) IS DISTINCT FROM 'self_approval_logged' OR char_length(btrim(coalesce(p_reason, ''))) < 3) THEN
    RAISE EXCEPTION 'separation of duties: %', v USING ERRCODE = 'QDSOD';
  END IF;
END $$;

-- «نفس المستند» وقت الأمر: true = اعتماد ذاتي مقبول بسبب، يُعلَّم المستند. المالك كغيره (K7).
CREATE FUNCTION app_private.sod_check_document(p_permission text, p_prior text, p_prior_user uuid, p_reason text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  IF NOT EXISTS (SELECT 1 FROM app.permissions p WHERE p.key = p_permission) OR NOT EXISTS (SELECT 1 FROM app.permissions p WHERE p.key = p_prior)
     OR c.usr IS NULL OR p_prior_user IS NULL THEN
    RAISE EXCEPTION 'bad separation check' USING ERRCODE = '22023';
  END IF;
  IF c.usr <> p_prior_user OR NOT EXISTS (SELECT 1 FROM app.sod_rules s WHERE s.level IN ('same_document', 'both')
       AND s.permission_a = least(p_permission, p_prior) AND s.permission_b = greatest(p_permission, p_prior)) THEN
    RETURN false;
  END IF;
  IF app_private.sod_mode(c.company) IS DISTINCT FROM 'self_approval_logged' OR char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'separation of duties: % x %', p_prior, p_permission USING ERRCODE = 'QDSOD';
  END IF;
  RETURN true;
END $$;

-- ما يمنع الفرض: زوج بلا شخصين مؤهلين، أو غير مالك يجمع زوج «نفس المستخدم» أصلاً.
CREATE FUNCTION app_private.sod_enforce_blockers(p_company uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  WITH have AS MATERIALIZED (
    SELECT DISTINCT m.id AS member, rp.permission_key AS key
    FROM app.company_memberships m JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
    JOIN app.role_grants g ON g.company_id = m.company_id AND g.membership_id = m.id AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
    JOIN app.roles r ON r.id = g.role_id AND r.status = 'active'
    JOIN app.role_permissions rp ON rp.role_id = g.role_id
    WHERE m.company_id = p_company AND m.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM app.permission_exceptions e WHERE e.company_id = p_company AND e.membership_id = m.id AND e.permission_key = rp.permission_key
        AND e.effect = 'deny' AND e.revoked_at IS NULL AND (e.expires_at IS NULL OR e.expires_at > now())
        AND num_nonnulls(e.branch_id, e.warehouse_id, e.register_id, e.activity_id) = 0))
  SELECT string_agg(s.permission_a || ' x ' || s.permission_b, ',' ORDER BY s.permission_a)
  FROM app.sod_rules s
  WHERE EXISTS (SELECT 1 FROM have h WHERE h.key IN (s.permission_a, s.permission_b)) -- زوج لا يملكه أحد (قدرة غير مبنية) لا يمنع
    AND (NOT EXISTS (SELECT 1 FROM have a JOIN have b ON b.key = s.permission_b AND b.member <> a.member WHERE a.key = s.permission_a)
      OR (s.level IN ('same_user', 'both') AND EXISTS (SELECT 1 FROM have a JOIN have b ON b.key = s.permission_b AND b.member = a.member
        WHERE a.key = s.permission_a AND NOT app_private.is_owner_member(p_company, a.member))))
$$;

-- سبب الرفض لشاشة الإدارة، لصاحب roles.manage.
CREATE FUNCTION app_private.why(p_membership uuid, p_permission text, p_branch uuid DEFAULT NULL, p_warehouse uuid DEFAULT NULL, p_register uuid DEFAULT NULL, p_activities uuid[] DEFAULT NULL) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  v_user uuid;
BEGIN
  PERFORM app_private.require('roles.manage');
  SELECT * INTO c FROM app_private.current_ctx();
  SELECT m.user_id INTO v_user FROM app.company_memberships m WHERE m.company_id = c.company AND m.id = p_membership;
  RETURN app_private.decide(c.company, v_user, NULL, p_permission, p_branch, p_warehouse, p_register, p_activities, false);
END $$;

GRANT EXECUTE ON FUNCTION
  app_private.can(text, uuid, uuid, uuid, uuid[]), app_private.require(text, uuid, uuid, uuid, uuid[]), app_private.require_any(text),
  app_private.scope_of(uuid, uuid, uuid, text, uuid[]), app_private.scope_is_all(text, uuid[]), app_private.scope_branches(text, uuid[]),
  app_private.scope_warehouses(text, uuid[]), app_private.scope_registers(text, uuid[]),
  app_private.effective_limit(text, uuid, uuid, uuid, uuid[]), app_private.why(uuid, text, uuid, uuid, uuid, uuid[]),
  app_private.session_fresh(uuid), app_private.is_owner_member(uuid, uuid),
  app_private.grant_violation(uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, timestamptz),
  app_private.exception_violation(uuid, uuid, uuid, text, boolean, uuid, uuid, uuid, uuid, timestamptz),
  app_private.sod_check_user(uuid, uuid, text[], text), app_private.sod_check_document(text, text, uuid, text),
  app_private.sod_enforce_blockers(uuid), app_private.role_keys(uuid),
  app_private.decide(uuid, uuid, uuid, text, uuid, uuid, uuid, uuid[], boolean) TO qayd_owner;
GRANT EXECUTE ON FUNCTION
  app_private.decide(uuid, uuid, uuid, text, uuid, uuid, uuid, uuid[], boolean), app_private.scope_of(uuid, uuid, uuid, text, uuid[]),
  app_private.grant_violation(uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, timestamptz),
  app_private.sod_check_user(uuid, uuid, text[], text), app_private.role_keys(uuid), app_private.is_owner_member(uuid, uuid), app_private.session_fresh(uuid) TO qayd_auth;

SET LOCAL ROLE qayd_owner;
-- الأمر المالي والإداري: قفل عضويته (يتسلسل مع السحب) ثم القرار بلقطة جديدة. القفل على العضوية يكفي المنح: كل سحب يقفلها أولاً.
CREATE FUNCTION app_private.can_for_update(p_permission text, p_branch uuid DEFAULT NULL, p_warehouse uuid DEFAULT NULL, p_register uuid DEFAULT NULL, p_activities uuid[] DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_member uuid;
BEGIN
  SELECT m.id INTO v_member FROM app.company_memberships m
  WHERE m.company_id = (SELECT app.company_id()) AND m.user_id = (SELECT app.user_id()) FOR SHARE;
  PERFORM 1 FROM app.role_grants g WHERE g.company_id = (SELECT app.company_id()) AND g.membership_id = v_member AND g.revoked_at IS NULL FOR SHARE;
  RETURN app_private.can(p_permission, p_branch, p_warehouse, p_register, p_activities);
END $$;

-- العقد الذي تركته R3-2: في السياق لصاحبه بجلسته، وخارجه (قبول الدعوة) بلا MFA: فُحص عند الإرسال.
CREATE OR REPLACE FUNCTION app_private.authorize(p_company uuid, p_user uuid, p_permission text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  IF c.company = p_company AND c.usr = p_user THEN
    RETURN app_private.decide(p_company, p_user, c.session, p_permission, NULL, NULL, NULL, NULL, true) = 'ok';
  END IF;
  RETURN app_private.decide(p_company, p_user, NULL, p_permission, NULL, NULL, NULL, NULL, false) = 'ok';
END $$;
-- يعلن MFA لصاحبه.
CREATE OR REPLACE FUNCTION app_private.require_permission(p_permission text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require(p_permission);
END $$;
