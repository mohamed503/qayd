-- أوامر الزبائن والحجوزات وقراءاتها، ومهمة المهلة والسلال (R4-03).
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('customers.create', 1, 'company', 'do_customers_create', 'customers.manage', 'payload', 'normal', false, false, false, 1, '{name,phone,branch}', true, NULL, NULL, '{}'),
  ('customers.update', 1, 'company', 'do_customers_update', 'customers.manage', 'entity', 'normal', false, true, false, 1, '{customer,name,phone,verified,reason}', true, NULL, NULL, '{}'),
  ('reservations.reserve', 1, 'company', 'do_reservations_reserve', 'reservations.create', 'payload', 'normal', false, false, false, 200, '{branch,warehouse,customer,source,lines,waitlist}', true, NULL, NULL, '{}'),
  ('reservations.confirm', 1, 'company', 'do_reservations_confirm', 'reservations.create', 'entity', 'normal', false, false, false, 1, '{reservation}', true, NULL, NULL, '{}'),
  ('reservations.extend', 1, 'company', 'do_reservations_extend', 'reservations.extend', 'entity', 'normal', false, false, false, 1, '{reservation,until,reason}', true, NULL, NULL, '{}'),
  ('reservations.release', 1, 'company', 'do_reservations_release', 'reservations.release', 'entity', 'normal', true, false, false, 1, '{reservation,reason}', true, NULL, NULL, '{}'),
  ('reservations.reallocate', 1, 'company', 'do_reservations_reallocate', 'reservations.release', 'entity', 'normal', false, false, false, 1, '{reservation,warehouse,reason}', true, NULL, NULL, '{}'),
  ('reservations.set_policy', 1, 'company', 'do_reservations_set_policy', 'company.manage', 'company', 'high', false, false, true, 1, '{holdHours,autoRelease,unverifiedOpenMax,cartMinutes}', true, NULL, NULL, '{}');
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
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action IN ('variant_updated', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    ELSE 'membership' END
$$;

CREATE FUNCTION app_private.company_year() RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT extract(year FROM now() AT TIME ZONE x.timezone)::integer FROM app.companies x WHERE x.id = app.company_id()
$$;

-- أنشطة منتجات السطور [{variant}]: المنح المحصور بنشاط لا يمس غيره.
CREATE FUNCTION app_private.variant_activities(p jsonb) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT ARRAY(SELECT DISTINCT pr.activity_id FROM jsonb_to_recordset(p) x (variant uuid)
    JOIN app.product_variants v ON v.company_id = app.company_id() AND v.id = x.variant
    JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
    WHERE pr.activity_id IS NOT NULL ORDER BY 1)
$$;

-- الزبون في نطاق الصلاحية: كل الشركة، أو فرع خدمه. خارجه = غير موجود. يقفل الزبون.
CREATE FUNCTION app_private.guard_customer(p_customer uuid, p_permission text, OUT version integer, OUT verified timestamptz, OUT phone text)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any(p_permission);
  SELECT x.version, x.phone_verified_at, x.phone INTO version, verified, phone FROM app.customers x WHERE x.company_id = c AND x.party_id = p_customer FOR UPDATE;
  IF version IS NULL OR NOT (app_private.scope_is_all(p_permission) OR EXISTS (SELECT 1 FROM app.customer_branches b
      WHERE b.company_id = c AND b.customer_id = p_customer AND b.branch_id = ANY (app_private.scope_branches(p_permission)))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
END $$;

CREATE FUNCTION app_private.do_customers_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  b uuid := (p ->> 'branch')::uuid;
  v uuid := app_private.new_id();
  ph text := app_private.norm_phone(p ->> 'phone');
BEGIN
  PERFORM app_private.require('customers.manage', b);
  IF ph IS NULL THEN
    PERFORM app_private.invalid('phone');
  END IF;
  INSERT INTO app.parties (company_id, id, kind, name) VALUES (c, v, 'person', btrim(p ->> 'name'));
  INSERT INTO app.customers (company_id, party_id, phone) VALUES (c, v, ph);
  INSERT INTO app.customer_branches (company_id, customer_id, branch_id) VALUES (c, v, b);
  PERFORM app_private.record_company_event(c, app.user_id(), 'customer_created', v);
  RETURN app_private.res('customer', v, 1);
END $$;

-- تغيير الهاتف يُسقط توثيقه إلا إن وُثّق في الأمر نفسه.
CREATE FUNCTION app_private.do_customers_update(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'customer')::uuid;
  g record;
  ph text := app_private.norm_phone(p ->> 'phone');
BEGIN
  SELECT * INTO g FROM app_private.guard_customer(v, 'customers.manage');
  IF g.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = g.version::text;
  END IF;
  IF ph IS NULL THEN
    PERFORM app_private.invalid('phone');
  END IF;
  UPDATE app.parties x SET name = btrim(p ->> 'name') WHERE x.company_id = c AND x.id = v;
  UPDATE app.customers x SET phone = ph, version = x.version + 1,
    phone_verified_at = CASE WHEN (p ->> 'verified')::boolean THEN CASE WHEN g.phone = ph AND g.verified IS NOT NULL THEN g.verified ELSE now() END END
  WHERE x.company_id = c AND x.party_id = v;
  PERFORM app_private.record_company_event(c, app.user_id(), 'customer_updated', v);
  RETURN app_private.res('customer', v, p_expected + 1);
END $$;

-- الحجز (L1): الرأس، ثم الصلاحية بالفرع ونشاط السطور. خارج النطاق = غير موجود.
CREATE FUNCTION app_private.guard_reservation(p_id uuid, p_permission text) RETURNS app.reservations
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations;
BEGIN
  PERFORM app_private.require_any(p_permission);
  SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = p_id FOR UPDATE;
  IF r.id IS NULL OR NOT app_private.can(p_permission, r.branch_id, NULL, NULL, app_private.variant_activities(
      (SELECT jsonb_agg(jsonb_build_object('variant', l.variant_id)) FROM app.reservation_lines l WHERE l.company_id = c AND l.reservation_id = p_id))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN r;
END $$;

CREATE FUNCTION app_private.reservation_event(p_company uuid, p_reservation uuid, p_type text, p_actor uuid, p_reason text) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  INSERT INTO app.reservation_events (company_id, id, reservation_id, type, actor_id, reason) VALUES (p_company, app_private.new_id(), p_reservation, p_type, p_actor, nullif(btrim(p_reason), ''))
$$;

-- claims الحجز المفتوحة: [{warehouse, variant, qty, line}] والمعرّفات.
CREATE FUNCTION app_private.reservation_claims(p_company uuid, p_reservation uuid, OUT lines jsonb, OUT ids uuid[])
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', s.warehouse_id, 'variant', s.variant_id, 'qty', s.open, 'line', s.line_no) ORDER BY s.line_no), '[]'),
    coalesce(array_agg(s.id ORDER BY s.id), '{}')
  FROM app.stock_claims s WHERE s.company_id = p_company AND s.reservation_id = p_reservation AND s.open > 0
$$;

-- Q7: الهاتف غير الموثق فوق سقف الحجوزات المفتوحة ⇒ ينتظر اتصالاً بلا claim. waitlist: النقص ⇒ انتظار بدل 409.
CREATE FUNCTION app_private.do_reservations_reserve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  b uuid := (p ->> 'branch')::uuid;
  w uuid := (p ->> 'warehouse')::uuid;
  cu uuid := (p ->> 'customer')::uuid;
  r uuid := app_private.new_id();
  l jsonb := '[]';
  x jsonb;
  i integer := 0;
  pol record;
  ver timestamptz;
  st text;
  why text;
  y integer := app_private.company_year();
BEGIN
  IF jsonb_typeof(p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'lines') = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p -> 'lines') LOOP
    i := i + 1;
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,qty}'::text[]) <> '{}'::jsonb OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    l := l || jsonb_build_object('warehouse', w, 'variant', x ->> 'variant', 'qty', app_private.qty_arg(x -> 'qty', false), 'line', i);
  END LOOP;
  PERFORM app_private.require('reservations.create', b, NULL, NULL, app_private.variant_activities(l));
  IF NOT EXISTS (SELECT 1 FROM app.branch_warehouses x WHERE x.company_id = c AND x.branch_id = b AND x.warehouse_id = w) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF (SELECT count(DISTINCT e ->> 'variant') FROM jsonb_array_elements(l) e) <> i THEN
    PERFORM app_private.invalid('lines');
  END IF;
  -- متغير موجود، بمخزون، ونشط
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant WHERE v.id IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE pr.kind = 'service') THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE v.status <> 'active' OR pr.status <> 'active') THEN
    RAISE EXCEPTION 'inactive variant' USING ERRCODE = 'QDSTA';
  END IF;
  -- الزبون أولاً (سقفه متسق بين حجزين متزامنين)، ثم المخزون
  SELECT g.verified INTO ver FROM app_private.guard_customer(cu, 'customers.view') g;
  SELECT * INTO pol FROM app_private.policy_of(c, app_private.current_policy(c));
  INSERT INTO app.reservation_lines (company_id, reservation_id, line_no, variant_id, qty, unit_price)
  SELECT c, r, e.line, e.variant, e.qty, coalesce(v.price, pr.price) FROM jsonb_to_recordset(l) e (variant uuid, qty numeric, line smallint)
  JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id;
  IF ver IS NULL AND (SELECT count(*) FROM app.reservations x WHERE x.company_id = c AND x.customer_id = cu AND x.hold_status IN ('held', 'confirmed')) >= pol.unverified_open_max THEN
    st := 'waitlisted';
    why := 'unverified_cap';
  ELSE
    PERFORM app_private.lock_stock(c, l);
    st := CASE WHEN app_private.claims_add(c, 'reservation', r, NULL, NULL, l, NOT coalesce((p ->> 'waitlist')::boolean, false)) THEN 'held' ELSE 'waitlisted' END;
    why := CASE WHEN st = 'waitlisted' THEN 'not_available' END;
  END IF;
  INSERT INTO app.reservations (company_id, id, branch_id, year, no, warehouse_id, customer_id, source, policy_id, hold_status, confirm_by, created_by)
  VALUES (c, r, b, y, app_private.next_document_no(b, 'reservation', y), w, cu, p ->> 'source', pol.id, st,
    CASE WHEN st = 'held' THEN now() + make_interval(hours => pol.hold_hours) END, app.user_id());
  INSERT INTO app.customer_branches (company_id, customer_id, branch_id) VALUES (c, cu, b) ON CONFLICT DO NOTHING;
  PERFORM app_private.reservation_event(c, r, CASE WHEN st = 'held' THEN 'reserved' ELSE 'waitlisted' END, app.user_id(), why);
  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_created', r);
  RETURN app_private.res('reservation', r, 1);
END $$;

-- المحجوز يتأكد بلا مهلة؛ والمنتظر يُحجز الآن كله أو 409.
CREATE FUNCTION app_private.do_reservations_confirm(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.create');
  l jsonb;
BEGIN
  IF r.hold_status = 'waitlisted' THEN
    SELECT jsonb_agg(jsonb_build_object('warehouse', r.warehouse_id, 'variant', x.variant_id, 'qty', x.qty, 'line', x.line_no) ORDER BY x.line_no)
    INTO l FROM app.reservation_lines x WHERE x.company_id = c AND x.reservation_id = r.id;
    PERFORM app_private.lock_stock(c, l);
    PERFORM app_private.claims_add(c, 'reservation', r.id, NULL, NULL, l, true);
  ELSIF r.hold_status <> 'held' THEN
    RAISE EXCEPTION 'reservation is %', r.hold_status USING ERRCODE = 'QDSTA';
  END IF;
  UPDATE app.reservations x SET hold_status = 'confirmed', confirm_by = NULL, overdue_at = NULL, version = x.version + 1 WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'confirmed', app.user_id(), NULL);
  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_confirmed', r.id);
  RETURN app_private.res('reservation', r.id, r.version + 1);
END $$;

-- مهلة جديدة لمحجوز لم يتأكد، حتى حد الدور بالأيام من الآن.
CREATE FUNCTION app_private.do_reservations_extend(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.extend');
  u timestamptz := (p ->> 'until')::timestamptz;
  lim numeric;
BEGIN
  IF r.hold_status <> 'held' THEN
    RAISE EXCEPTION 'reservation is %', r.hold_status USING ERRCODE = 'QDSTA';
  END IF;
  IF u <= now() THEN
    PERFORM app_private.invalid('until');
  END IF;
  lim := app_private.effective_limit('reservations.extend_max_days', r.branch_id, NULL, NULL, app_private.variant_activities(
    (SELECT jsonb_agg(jsonb_build_object('variant', l.variant_id)) FROM app.reservation_lines l WHERE l.company_id = c AND l.reservation_id = r.id)));
  IF lim <> 'Infinity'::numeric AND u > now() + make_interval(days => 1) * lim::float8 THEN
    RAISE EXCEPTION 'over extension limit' USING ERRCODE = '42501';
  END IF;
  UPDATE app.reservations x SET confirm_by = u, overdue_at = NULL, version = x.version + 1 WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'extended', app.user_id(), p ->> 'reason');
  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_extended', r.id);
  RETURN app_private.res('reservation', r.id, r.version + 1);
END $$;

CREATE FUNCTION app_private.do_reservations_release(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.release');
  o record;
BEGIN
  IF r.hold_status NOT IN ('held', 'confirmed', 'waitlisted') THEN
    RAISE EXCEPTION 'reservation is %', r.hold_status USING ERRCODE = 'QDSTA';
  END IF;
  SELECT * INTO o FROM app_private.reservation_claims(c, r.id);
  PERFORM app_private.lock_stock(c, o.lines);
  PERFORM app_private.claims_close(c, o.ids);
  UPDATE app.reservations x SET hold_status = 'released', closed_at = now(), confirm_by = NULL, version = x.version + 1 WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'released', app.user_id(), p ->> 'reason');
  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_released', r.id);
  RETURN app_private.res('reservation', r.id, r.version + 1);
END $$;

-- نقل claims إلى مخزن آخر للفرع في معاملة واحدة: أقفال المخزنين معاً بالترتيب، وتحرير ثم حجز كله أو 409.
CREATE FUNCTION app_private.do_reservations_reallocate(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.release');
  w uuid := (p ->> 'warehouse')::uuid;
  o record;
  n jsonb;
BEGIN
  IF r.hold_status NOT IN ('held', 'confirmed') THEN
    RAISE EXCEPTION 'reservation is %', r.hold_status USING ERRCODE = 'QDSTA';
  END IF;
  IF w = r.warehouse_id THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.branch_warehouses x WHERE x.company_id = c AND x.branch_id = r.branch_id AND x.warehouse_id = w) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO o FROM app_private.reservation_claims(c, r.id);
  SELECT jsonb_agg(e || jsonb_build_object('warehouse', w)) INTO n FROM jsonb_array_elements(o.lines) e;
  PERFORM app_private.lock_stock(c, o.lines || n);
  PERFORM app_private.claims_close(c, o.ids);
  PERFORM app_private.claims_add(c, 'reservation', r.id, NULL, NULL, n, true);
  UPDATE app.reservations x SET warehouse_id = w, version = x.version + 1 WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'reallocated', app.user_id(), p ->> 'reason');
  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_reallocated', r.id);
  RETURN app_private.res('reservation', r.id, r.version + 1);
END $$;

CREATE FUNCTION app_private.do_reservations_set_policy(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  n integer;
BEGIN
  PERFORM app_private.require('company.manage');
  SELECT coalesce(max(x.version), 0) + 1 INTO n FROM app.reservation_policies x WHERE x.company_id = c;
  INSERT INTO app.reservation_policies (company_id, id, version, hold_hours, auto_release, unverified_open_max, cart_minutes, created_by)
  VALUES (c, v, n, (p ->> 'holdHours')::smallint, (p ->> 'autoRelease')::boolean, (p ->> 'unverifiedOpenMax')::smallint, (p ->> 'cartMinutes')::smallint, app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_policy_set', v);
  RETURN app_private.res('reservation_policy', v, n);
END $$;

-- القراءة: الزبائن والحجوزات في نطاق الفرع (أو الشركة كلها).
CREATE FUNCTION app.list_customers(p_after uuid) RETURNS TABLE (id uuid, name text, phone text, verified boolean, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  a boolean;
  s uuid[];
BEGIN
  PERFORM app_private.require_any('customers.view');
  a := app_private.scope_is_all('customers.view');
  s := CASE WHEN NOT a THEN app_private.scope_branches('customers.view') END;
  RETURN QUERY SELECT cu.party_id, pa.name, cu.phone, cu.phone_verified_at IS NOT NULL, cu.version
  FROM app.customers cu JOIN app.parties pa ON pa.company_id = cu.company_id AND pa.id = cu.party_id
  WHERE cu.company_id = c AND (p_after IS NULL OR cu.party_id > p_after)
    AND (a OR EXISTS (SELECT 1 FROM app.customer_branches b WHERE b.company_id = c AND b.customer_id = cu.party_id AND b.branch_id = ANY (s)))
  ORDER BY cu.party_id LIMIT 101;
END $$;

CREATE FUNCTION app.find_customer(p_phone text) RETURNS TABLE (id uuid, name text, phone text, verified boolean, open_reservations integer, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('customers.view');
  RETURN QUERY SELECT cu.party_id, pa.name, cu.phone, cu.phone_verified_at IS NOT NULL,
    (SELECT count(*)::integer FROM app.reservations r WHERE r.company_id = c AND r.customer_id = cu.party_id AND r.hold_status IN ('held', 'confirmed', 'waitlisted')), cu.version
  FROM app.customers cu JOIN app.parties pa ON pa.company_id = cu.company_id AND pa.id = cu.party_id
  WHERE cu.company_id = c AND cu.phone = app_private.norm_phone(p_phone)
    AND (app_private.scope_is_all('customers.view') OR EXISTS (SELECT 1 FROM app.customer_branches b
      WHERE b.company_id = c AND b.customer_id = cu.party_id AND b.branch_id = ANY (app_private.scope_branches('customers.view'))));
END $$;

CREATE FUNCTION app.list_reservations(p_after uuid) RETURNS TABLE (id uuid, no bigint, branch_id uuid, warehouse_id uuid, customer_id uuid, customer_name text, phone text,
  hold_status text, confirm_by timestamptz, overdue boolean, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s uuid[];
BEGIN
  PERFORM app_private.require_any('reservations.view');
  s := app_private.scope_branches('reservations.view');
  RETURN QUERY SELECT r.id, r.no, r.branch_id, r.warehouse_id, r.customer_id, pa.name, cu.phone, r.hold_status, r.confirm_by, r.overdue_at IS NOT NULL, r.created_at, r.version
  FROM app.reservations r
  JOIN app.customers cu ON cu.company_id = r.company_id AND cu.party_id = r.customer_id
  JOIN app.parties pa ON pa.company_id = r.company_id AND pa.id = r.customer_id
  WHERE r.company_id = c AND r.branch_id = ANY (s) AND (p_after IS NULL OR r.id > p_after) ORDER BY r.id LIMIT 101;
END $$;

CREATE FUNCTION app.read_reservation(p_reservation uuid) RETURNS TABLE (id uuid, no bigint, branch_id uuid, warehouse_id uuid, customer_id uuid, source text, hold_status text,
  confirm_by timestamptz, overdue boolean, closed_at timestamptz, version integer, lines jsonb, events jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('reservations.view');
  RETURN QUERY SELECT r.id, r.no, r.branch_id, r.warehouse_id, r.customer_id, r.source, r.hold_status, r.confirm_by, r.overdue_at IS NOT NULL, r.closed_at, r.version,
    (SELECT jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'qty', l.qty, 'unitPrice', l.unit_price,
        'held', (SELECT coalesce(sum(s.open), 0) FROM app.stock_claims s WHERE s.company_id = c AND s.reservation_id = r.id AND s.line_no = l.line_no)) ORDER BY l.line_no)
       FROM app.reservation_lines l WHERE l.company_id = c AND l.reservation_id = r.id),
    (SELECT jsonb_agg(jsonb_build_object('type', e.type, 'at', e.at, 'actor', e.actor_id, 'reason', e.reason) ORDER BY e.id)
       FROM app.reservation_events e WHERE e.company_id = c AND e.reservation_id = r.id)
  FROM app.reservations r WHERE r.company_id = c AND r.id = p_reservation
    AND app_private.can('reservations.view', r.branch_id, NULL, NULL, app_private.variant_activities(
      (SELECT jsonb_agg(jsonb_build_object('variant', l.variant_id)) FROM app.reservation_lines l WHERE l.company_id = c AND l.reservation_id = r.id)));
END $$;

-- أرصدة المخزن: والمحجوز والمتاح.
DROP FUNCTION app.list_stock(uuid, uuid);
CREATE FUNCTION app.list_stock(p_warehouse uuid, p_after uuid) RETURNS TABLE (id uuid, product_id uuid, product_name text, label text, on_hand numeric, reserved numeric, available numeric,
  value numeric, average numeric, held boolean, seq bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT s.variant_id, p.id, p.name, v.label, s.on_hand, s.reserved, s.on_hand - s.reserved,
    CASE WHEN x.costs THEN s.value END, CASE WHEN x.costs AND s.on_hand > 0 THEN round(s.value / s.on_hand, 3) END, s.held_at IS NOT NULL, s.seq
  FROM app.stock_balances s
  JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
  JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
  CROSS JOIN LATERAL (SELECT app_private.can('inventory.view', NULL, p_warehouse, NULL, app_private.activity_list(p.activity_id)) AS sees,
    app_private.can('inventory.adjust', NULL, p_warehouse, NULL, app_private.activity_list(p.activity_id)) AS costs) x
  WHERE s.company_id = c AND s.warehouse_id = p_warehouse AND (p_after IS NULL OR s.variant_id > p_after) AND x.sees
  ORDER BY s.variant_id LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_customers(uuid), app.find_customer(text), app.list_reservations(uuid), app.read_reservation(uuid), app.list_stock(uuid, uuid) TO qayd_app;

-- مهمة العامل: المهلة (SPEC §10: تنبيه مرة، والتحرير التلقائي باختيار المتجر) والسلال المنتهية. ترتيب الأقفال نفسه: الرأس ← المخزن ← الرصيد ← claims.
ALTER TABLE app.jobs NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.jobs (id, kind, every, next_operation_id) VALUES (app_private.new_id(), 'reservations.expire', '1 minute', app_private.new_id());
ALTER TABLE app.jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY ops_read ON app.reservations FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_update ON app.reservations FOR UPDATE TO qayd_ops USING (true) WITH CHECK (true);
CREATE POLICY ops_insert ON app.reservation_events FOR INSERT TO qayd_ops WITH CHECK (true);
CREATE POLICY ops_read ON app.reservation_policies FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_update ON app.stock_claims FOR UPDATE TO qayd_ops USING (true) WITH CHECK (true);
GRANT SELECT ON app.reservations, app.reservation_policies TO qayd_ops;
GRANT UPDATE (hold_status, closed_at, confirm_by, overdue_at, version) ON app.reservations TO qayd_ops;
GRANT INSERT ON app.reservation_events TO qayd_ops;
GRANT UPDATE (released) ON app.stock_claims TO qayd_ops;
GRANT UPDATE (reserved) ON app.stock_balances TO qayd_ops;
GRANT EXECUTE ON FUNCTION app_private.policy_of(uuid, uuid), app_private.reservation_claims(uuid, uuid), app_private.lock_stock(uuid, jsonb, boolean),
  app_private.claims_close(uuid, uuid[]), app_private.reservation_event(uuid, uuid, text, uuid, text) TO qayd_ops;

SET LOCAL ROLE qayd_ops;
CREATE FUNCTION app.worker_expire_reservations() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r record;
  g record;
  o record;
  n integer := 0;
BEGIN
  FOR r IN SELECT x.company_id, x.id, x.policy_id FROM app.reservations x
    WHERE x.hold_status = 'held' AND x.overdue_at IS NULL AND x.confirm_by <= now() ORDER BY x.confirm_by LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
    n := n + 1;
    IF (SELECT x.auto_release FROM app_private.policy_of(r.company_id, r.policy_id) x) THEN
      SELECT * INTO o FROM app_private.reservation_claims(r.company_id, r.id);
      PERFORM app_private.lock_stock(r.company_id, o.lines, false);
      PERFORM app_private.claims_close(r.company_id, o.ids);
      UPDATE app.reservations x SET hold_status = 'expired', closed_at = now(), confirm_by = NULL, version = x.version + 1 WHERE x.company_id = r.company_id AND x.id = r.id;
      PERFORM app_private.reservation_event(r.company_id, r.id, 'expired', NULL, NULL);
    ELSE
      UPDATE app.reservations x SET overdue_at = now() WHERE x.company_id = r.company_id AND x.id = r.id;
      PERFORM app_private.reservation_event(r.company_id, r.id, 'overdue', NULL, NULL);
    END IF;
  END LOOP;
  FOR g IN SELECT DISTINCT s.company_id, s.warehouse_id, s.variant_id FROM app.stock_claims s WHERE s.open > 0 AND s.kind = 'cart' AND s.expires_at <= now() LIMIT 200 LOOP
    n := n + 1;
    PERFORM app_private.lock_stock(g.company_id, jsonb_build_array(jsonb_build_object('warehouse', g.warehouse_id, 'variant', g.variant_id)), false);
    PERFORM app_private.claims_close(g.company_id, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = g.company_id AND s.warehouse_id = g.warehouse_id
      AND s.variant_id = g.variant_id AND s.open > 0 AND s.kind = 'cart' AND s.expires_at <= now()));
  END LOOP;
  RETURN n >= 200;
END $$;
GRANT EXECUTE ON FUNCTION app.worker_expire_reservations() TO qayd_worker;
SET LOCAL ROLE qayd_owner;
