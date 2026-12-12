-- الأوامر بلا رقم (R6-01 §4.1، T3): الحساب ومركز التكلفة وقيمة البعد والشركة الجديدة (نشاطها وفرعها ومخزنها)
-- تأخذ أرقامها من next_code وحده. الحساب يرث نوعه من أبيه، وابن الجذر للأصول والالتزامات يختار مدته (term).
-- نهاية المرحلة الانتقالية: رقم صريح رقمي في الإدراج يُقبل فقط إن كان هو الرقم التالي نفسه (يُستهلك)، وإلا QDVAL 'code'.
-- الرمز الصريح غير الرقمي (رموز v1 المنقولة مثل B1 وW11 في أداة النقل R3-5) يبقى كما هو: لا يصطدم بأرقام العدّاد أبداً،
-- والفهرس الفريد يحميه. الأوامر لا تقبل حقل رقم أصلاً، فهذا طريق النقل وحده.
SET LOCAL ROLE qayd_owner;

CREATE OR REPLACE FUNCTION app_private.assign_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  e text := TG_ARGV[0];
  zero constant uuid := '00000000-0000-0000-0000-000000000000';
  pid uuid;
  pcode text;
  scope uuid := zero;
  lvl smallint := 1;
  v text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.numbering_schemes s WHERE s.company_id = NEW.company_id AND s.entity = e) THEN
    NEW.code := coalesce(NEW.code, '0'); -- شركة غير موجودة: المفتاح الأجنبي يرفضه (لا يسبقه NOT NULL)
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME IN ('accounts', 'cost_centers', 'categories') THEN
    pid := (to_jsonb(NEW) ->> 'parent_id')::uuid;
    IF pid IS NOT NULL THEN
      EXECUTE format('SELECT x.code FROM app.%I x WHERE x.company_id = $1 AND x.id = $2', TG_TABLE_NAME) INTO pcode USING NEW.company_id, pid;
      IF pcode IS NULL THEN
        NEW.code := coalesce(NEW.code, '0'); -- أب من شركة أخرى أو غير موجود: المفتاح الأجنبي يرفضه
        RETURN NEW;
      END IF;
      scope := pid;
    END IF;
    lvl := CASE WHEN TG_TABLE_NAME = 'categories' THEN (to_jsonb(NEW) ->> 'depth')::smallint ELSE app_private.code_level(NEW.company_id, e, pcode) END;
  ELSIF TG_TABLE_NAME = 'dimension_values' THEN
    scope := (to_jsonb(NEW) ->> 'definition_id')::uuid;
  END IF;
  IF NEW.code IS NOT NULL AND NEW.code !~ '^[0-9]+$' THEN
    RETURN NEW; -- رمز منقول من v1
  END IF;
  v := app_private.next_code(NEW.company_id, e, scope, pcode, lvl);
  IF NEW.code IS NOT NULL AND NEW.code <> v THEN
    RAISE EXCEPTION 'code % is not the next number %', NEW.code, v USING ERRCODE = 'QDVAL', DETAIL = 'code';
  END IF;
  NEW.code := v;
  RETURN NEW;
END $$;

-- الشركة الجديدة: النشاط والفرع والمخزن بلا رقم (01، 01، 001)
CREATE OR REPLACE FUNCTION app_private.create_company_rows(p_group uuid, p_name text, p_currency text, p_timezone text, p_activity jsonb, p_branch jsonb, p_warehouse jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  v_user uuid := app.user_id();
  v_activity uuid := app_private.new_id();
  v_branch uuid := app_private.new_id();
  v_warehouse uuid := app_private.new_id();
  v_member uuid := app_private.new_id();
BEGIN
  INSERT INTO app.companies (id, group_id, name, base_currency, timezone, created_by) VALUES (v_company, p_group, p_name, p_currency, p_timezone, v_user);
  INSERT INTO app.activities (id, company_id, name, sector_key) VALUES (v_activity, v_company, p_activity ->> 'name', p_activity ->> 'sector');
  INSERT INTO app.branches (id, company_id, name, is_default) VALUES (v_branch, v_company, p_branch ->> 'name', true);
  INSERT INTO app.branch_activities (company_id, branch_id, activity_id) VALUES (v_company, v_branch, v_activity);
  INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind) VALUES (v_warehouse, v_company, v_branch, p_warehouse ->> 'name', 'sales');
  INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES (v_company, v_branch, v_warehouse);
  INSERT INTO app.company_memberships (id, company_id, user_id) VALUES (v_member, v_company, v_user);
  INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by) VALUES (app_private.new_id(), v_company, v_member, app_private.owner_role(), v_user);
  PERFORM app_private.apply_accounting_template(v_company, NULL, v_user);
END $$;

-- الحساب: تحت أب تجميعي من الشركة، يرث نوعه، والرقم التالي تحته (المستوى الخامس ⇒ QDVAL 'parent').
-- النتيجة مرجع فقط (type، id، version) كي تطابق إعادة الأمر؛ الرقم يُقرأ من الحساب.
-- ابن جذر الأصول أو الالتزامات يختار مدته، ولا مدة لغيره.
CREATE OR REPLACE FUNCTION app_private.do_accounts_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  pa app.accounts;
BEGIN
  PERFORM app_private.require('coa.manage');
  IF NOT (p ->> 'posting')::boolean AND (p ? 'control' OR p ? 'currency') THEN
    PERFORM app_private.invalid(CASE WHEN p ? 'control' THEN 'control' ELSE 'currency' END);
  END IF;
  SELECT * INTO pa FROM app.accounts x WHERE x.company_id = app.company_id() AND x.id = (p ->> 'parent')::uuid;
  IF pa.id IS NULL OR pa.is_posting THEN
    PERFORM app_private.invalid('parent');
  END IF;
  IF (pa.parent_id IS NULL AND pa.type IN ('asset', 'liability')) <> (p ? 'term') THEN
    PERFORM app_private.invalid('term');
  END IF;
  INSERT INTO app.accounts (company_id, id, name, type, parent_id, is_posting, control_kind, currency, term)
  VALUES (app.company_id(), v, p ->> 'name', pa.type, pa.id, (p ->> 'posting')::boolean, p ->> 'control', p ->> 'currency', p ->> 'term');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'account_created', v);
  RETURN app_private.res('account', v, 1);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_cost_centers_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require('coa.manage');
  INSERT INTO app.cost_centers (company_id, id, name, parent_id) VALUES (app.company_id(), v, p ->> 'name', (p ->> 'parent')::uuid);
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'cost_center_created', v);
  RETURN app_private.res('cost_center', v, 1);
END $$;

CREATE OR REPLACE FUNCTION app_private.add_dimension_value(p_definition uuid, p jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (p - 'name') <> '{}'::jsonb THEN
    PERFORM app_private.invalid('values');
  END IF;
  INSERT INTO app.dimension_values (company_id, id, definition_id, name) VALUES (app.company_id(), app_private.new_id(), p_definition, p ->> 'name');
END $$;

CREATE OR REPLACE FUNCTION app_private.do_dimensions_add_value(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'dimension')::uuid;
BEGIN
  PERFORM app_private.require('coa.manage');
  PERFORM 1 FROM app.dimension_definitions d WHERE d.company_id = app.company_id() AND d.id = v FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.add_dimension_value(v, jsonb_build_object('name', p ->> 'name'));
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'dimension_value_added', v);
  RETURN app_private.res('dimension_definition', v);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET payload_keys = '{name,parent,posting,control,currency,term}' WHERE type = 'accounts.create' AND version = 1;
UPDATE app.command_types SET payload_keys = '{name,parent}' WHERE type = 'cost_centers.create' AND version = 1;
UPDATE app.command_types SET payload_keys = '{dimension,name}' WHERE type = 'dimensions.add_value' AND version = 1;
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- القراءات تعيد الرقم (عمود code في آخر الصف كي لا يتغير ترتيب ما قبله) --------------------------
DROP FUNCTION app.list_products(uuid);
CREATE FUNCTION app.list_products(p_after uuid) RETURNS TABLE (id uuid, name text, kind text, category_id uuid, activity_id uuid, price numeric, status text, variants integer, version integer, code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT p.id, p.name, p.kind, p.category_id, p.activity_id, p.price, p.status,
    (SELECT count(*)::integer FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id AND v.status = 'active'), p.version, p.code
  FROM app.products p WHERE p.company_id = c AND (p_after IS NULL OR p.id > p_after) ORDER BY p.id LIMIT 101;
END $$;

DROP FUNCTION app.list_categories(uuid);
CREATE FUNCTION app.list_categories(p_after uuid) RETURNS TABLE (id uuid, parent_id uuid, name text, depth smallint, status text, version integer, code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT x.id, x.parent_id, x.name, x.depth, x.status, x.version, x.code FROM app.categories x
  WHERE x.company_id = c AND (p_after IS NULL OR x.id > p_after) ORDER BY x.id LIMIT 101;
END $$;

DROP FUNCTION app.list_customers(uuid);
CREATE FUNCTION app.list_customers(p_after uuid) RETURNS TABLE (id uuid, name text, phone text, verified boolean, version integer, code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  a boolean;
  s uuid[];
BEGIN
  PERFORM app_private.require_any('customers.view');
  a := app_private.scope_is_all('customers.view');
  s := CASE WHEN NOT a THEN app_private.scope_branches('customers.view') END;
  RETURN QUERY SELECT cu.party_id, pa.name, cu.phone, cu.phone_verified_at IS NOT NULL, cu.version, pa.code
  FROM app.customers cu JOIN app.parties pa ON pa.company_id = cu.company_id AND pa.id = cu.party_id
  WHERE cu.company_id = c AND (p_after IS NULL OR cu.party_id > p_after)
    AND (a OR EXISTS (SELECT 1 FROM app.customer_branches b WHERE b.company_id = c AND b.customer_id = cu.party_id AND b.branch_id = ANY (s)))
  ORDER BY cu.party_id LIMIT 101;
END $$;

DROP FUNCTION app.list_parties(text, uuid);
CREATE FUNCTION app.list_parties(p_role text, p_after uuid)
RETURNS TABLE (id uuid, kind text, name text, roles jsonb, version integer, code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_member();
  PERFORM app_private.read_scope('{customers.view,procurement.view,reports.finance}');
  RETURN QUERY
  SELECT x.id, x.kind, x.name,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('role', r.role, 'status', r.status, 'credit_limit', r.credit_limit) ORDER BY r.role), '[]'::jsonb)
     FROM app.party_roles r WHERE r.company_id = x.company_id AND r.party_id = x.id),
    x.version, x.code
  FROM app.parties x
  WHERE x.company_id = c AND (p_after IS NULL OR x.id > p_after)
    AND (p_role IS NULL OR EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = x.id AND r.role = p_role))
  ORDER BY x.id
  LIMIT 101;
END $$;

DROP FUNCTION app.list_treasuries(uuid);
CREATE FUNCTION app.list_treasuries(p_after uuid)
RETURNS TABLE (id uuid, kind text, name text, branch_id uuid, register_id uuid, account_id uuid, currency text, status text, balance numeric(18,3), version integer, code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{reports.finance,treasury.count}');
  RETURN QUERY
  SELECT t.id, t.kind, t.name, t.branch_id, t.register_id, t.account_id, t.currency, t.status,
    (SELECT coalesce(sum(l.amount_tx), 0)::numeric(18,3) FROM app.journal_lines l
     WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.currency = t.currency AND l.book = 'main'),
    t.version, t.code
  FROM app.treasuries t
  WHERE t.company_id = c AND (s.is_all OR t.branch_id = ANY (s.branches)) AND (p_after IS NULL OR t.id > p_after)
  ORDER BY t.id
  LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_products(uuid), app.list_categories(uuid), app.list_customers(uuid), app.list_parties(text, uuid), app.list_treasuries(uuid) TO qayd_app;
