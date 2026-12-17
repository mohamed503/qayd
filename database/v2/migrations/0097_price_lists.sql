-- R6-5: قوائم الأسعار (P16–P18، O5–O6) وقراءات الكاشير (P9، P34).
-- «الأخص يغلب» في الخادم: النطاق (زبون ← فرع ← شركة) ثم البند (المتغير بالوحدة ← الصنف كله بالوحدة ← الأساسية × العامل «مشتق»)
-- ثم الأحدث بداية؛ ولا شيء ⇒ سعر البطاقة. الواجهة لا تحسب سعراً.
SET LOCAL ROLE qayd_owner;

-- 1. الجداول -----------------------------------------------------------------------------------------------------------
CREATE TABLE app.price_lists (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  no         integer NOT NULL CHECK (no > 0),
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  currency   text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE UNIQUE INDEX price_lists_no ON app.price_lists (company_id, no);
CREATE UNIQUE INDEX price_lists_name ON app.price_lists (company_id, app_private.norm_value(name)) WHERE status = 'active';
CREATE INDEX price_lists_created_by_idx ON app.price_lists (created_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.price_lists FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.price_lists FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'no', 'currency', 'created_by', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.price_lists FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.price_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.price_lists FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.price_lists FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- البند: المتغير أو الصنف كله (variant_id NULL)، بوحدة التعبئة باسمها (الأساسية أو variant_units.unit). الإيقاف بدل الحذف.
CREATE TABLE app.price_list_items (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  list_id    uuid NOT NULL,
  product_id uuid NOT NULL,
  variant_id uuid,
  unit       text NOT NULL CHECK (unit = btrim(unit) AND char_length(unit) BETWEEN 1 AND 20),
  price      numeric(18,3) NOT NULL CHECK (price >= 0),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, list_id) REFERENCES app.price_lists (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, product_id) REFERENCES app.products (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, product_id, variant_id) REFERENCES app.product_variants (company_id, product_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX price_list_items_variant_key ON app.price_list_items (company_id, list_id, variant_id, app_private.norm_value(unit)) WHERE variant_id IS NOT NULL;
CREATE UNIQUE INDEX price_list_items_product_key ON app.price_list_items (company_id, list_id, product_id, app_private.norm_value(unit)) WHERE variant_id IS NULL;
CREATE INDEX price_list_items_product_idx ON app.price_list_items (company_id, product_id);
CREATE INDEX price_list_items_variant_idx ON app.price_list_items (company_id, product_id, variant_id);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.price_list_items FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.price_list_items FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'list_id', 'product_id', 'variant_id', 'unit', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.price_list_items FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.price_list_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.price_list_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.price_list_items FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- الإسناد: الشركة كلها، أو فرع، أو زبون؛ من تاريخ إلى تاريخ (اختياري). الإلغاء إيقاف.
CREATE TABLE app.price_list_assignments (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  list_id    uuid NOT NULL,
  scope      text NOT NULL CHECK (scope IN ('company', 'branch', 'customer')),
  branch_id  uuid,
  party_id   uuid,
  starts_on  date NOT NULL,
  ends_on    date,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, list_id) REFERENCES app.price_lists (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((scope = 'branch') = (branch_id IS NOT NULL) AND (scope = 'customer') = (party_id IS NOT NULL)),
  CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX price_list_assignments_list_idx ON app.price_list_assignments (company_id, list_id);
CREATE INDEX price_list_assignments_branch_idx ON app.price_list_assignments (company_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX price_list_assignments_party_idx ON app.price_list_assignments (company_id, party_id) WHERE party_id IS NOT NULL;
CREATE INDEX price_list_assignments_created_by_idx ON app.price_list_assignments (created_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.price_list_assignments FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.price_list_assignments FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'list_id', 'scope', 'branch_id', 'party_id', 'starts_on', 'ends_on', 'created_by', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.price_list_assignments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.price_list_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.price_list_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.price_list_assignments FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 2. الأوامر ------------------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.price_list_of(p jsonb) RETURNS app.price_lists
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l app.price_lists;
BEGIN
  IF coalesce(p ->> 'list', '') !~ '^[0-9a-f-]{36}$' THEN
    PERFORM app_private.invalid('list');
  END IF;
  SELECT * INTO l FROM app.price_lists x WHERE x.company_id = app.company_id() AND x.id = (p ->> 'list')::uuid FOR UPDATE;
  IF l.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN l;
END $$;

CREATE FUNCTION app_private.price_list_name(p jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v text := btrim(coalesce(p ->> 'name', ''));
BEGIN
  IF char_length(v) NOT BETWEEN 1 AND 120 THEN
    PERFORM app_private.invalid('name');
  END IF;
  RETURN regexp_replace(v, '\s+', ' ', 'g');
END $$;

CREATE FUNCTION app_private.do_prices_create_list(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_name text := app_private.price_list_name(p);
  v_no integer;
BEGIN
  PERFORM app_private.require('prices.manage');
  IF EXISTS (SELECT 1 FROM app.price_lists x WHERE x.company_id = c AND x.status = 'active' AND app_private.norm_value(x.name) = app_private.norm_value(v_name)) THEN
    PERFORM app_private.invalid_why('name', 'NAME_TAKEN', NULL);
  END IF;
  SELECT coalesce(max(x.no), 0) + 1 INTO v_no FROM app.price_lists x WHERE x.company_id = c;
  INSERT INTO app.price_lists (company_id, id, no, name, currency, created_by)
  SELECT c, v, v_no, v_name, x.base_currency, app.user_id() FROM app.companies x WHERE x.id = c;
  PERFORM app_private.record_company_event(c, app.user_id(), 'price_list_created', v);
  RETURN app_private.res('price_list', v, 1);
END $$;

CREATE FUNCTION app_private.do_prices_update_list(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  l app.price_lists;
  v_name text;
  v_status text;
  v_ver integer;
BEGIN
  PERFORM app_private.require('prices.manage');
  l := app_private.price_list_of(p);
  IF p_expected IS NOT NULL AND p_expected <> l.version THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = l.version::text;
  END IF;
  v_name := CASE WHEN p ? 'name' THEN app_private.price_list_name(p) ELSE l.name END;
  v_status := coalesce(p ->> 'status', l.status);
  IF v_status NOT IN ('active', 'inactive') THEN
    PERFORM app_private.invalid('status');
  END IF;
  IF v_status = 'active' AND EXISTS (SELECT 1 FROM app.price_lists x WHERE x.company_id = c AND x.id <> l.id AND x.status = 'active'
      AND app_private.norm_value(x.name) = app_private.norm_value(v_name)) THEN
    PERFORM app_private.invalid_why('name', 'NAME_TAKEN', NULL);
  END IF;
  UPDATE app.price_lists x SET name = v_name, status = v_status WHERE x.company_id = c AND x.id = l.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'price_list_updated', l.id);
  RETURN app_private.res('price_list', l.id, v_ver);
END $$;

-- البنود: استبدال كامل. الموجود يُحدَّث ويُفعَّل، والغائب يُوقف.
CREATE FUNCTION app_private.do_prices_set_items(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  l app.price_lists;
  e jsonb;
  i integer := 0;
  v_prod uuid;
  v_var uuid;
  v_unit text;
  v_price numeric(18,3);
  v_base text;
  v_keep uuid[] := '{}';
  v_id uuid;
  v_ver integer;
BEGIN
  PERFORM app_private.require('prices.manage');
  l := app_private.price_list_of(p);
  IF jsonb_typeof(p -> 'items') IS DISTINCT FROM 'array' THEN
    PERFORM app_private.invalid('items');
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p -> 'items') x LOOP
    i := i + 1;
    -- البند: صنف (لكل متغيراته) أو متغير (والصنف منه)، أو كلاهما متطابقين.
    IF jsonb_typeof(e) <> 'object' OR coalesce(e ->> 'product', '') !~ '^([0-9a-f-]{36})?$'
       OR coalesce(e ->> 'variant', '') !~ '^([0-9a-f-]{36})?$' OR coalesce(e ->> 'product', e ->> 'variant', '') = ''
       OR char_length(btrim(coalesce(e ->> 'unit', ''))) NOT BETWEEN 1 AND 20 THEN
      PERFORM app_private.invalid_why('items', 'ITEM_INVALID', i);
    END IF;
    v_var := nullif(e ->> 'variant', '')::uuid;
    v_prod := coalesce(nullif(e ->> 'product', '')::uuid,
      (SELECT v.product_id FROM app.product_variants v WHERE v.company_id = c AND v.id = v_var));
    v_unit := btrim(e ->> 'unit');
    v_price := app_private.parse_amount(e -> 'price', 'items');
    SELECT pr.base_unit INTO v_base FROM app.products pr WHERE pr.company_id = c AND pr.id = v_prod;
    IF v_base IS NULL OR (v_var IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.product_variants v WHERE v.company_id = c AND v.product_id = v_prod AND v.id = v_var)) THEN
      PERFORM app_private.invalid_why('items', 'ITEM_INVALID', i);
    END IF;
    -- الوحدة: الأساسية، أو وحدة تعبئة فعّالة للمتغير (أو لأي متغير من الصنف للبند العام)
    IF app_private.norm_value(v_unit) = app_private.norm_value(v_base) THEN
      v_unit := v_base;
    ELSE
      SELECT u.unit INTO v_unit FROM app.variant_units u JOIN app.product_variants v ON v.company_id = u.company_id AND v.id = u.variant_id
      WHERE u.company_id = c AND v.product_id = v_prod AND (v_var IS NULL OR u.variant_id = v_var) AND u.status = 'active'
        AND app_private.norm_value(u.unit) = app_private.norm_value(btrim(e ->> 'unit'))
      LIMIT 1;
      IF v_unit IS NULL THEN
        PERFORM app_private.invalid_why('items', 'UNIT_UNKNOWN', i);
      END IF;
    END IF;
    v_id := NULL;
    SELECT x.id INTO v_id FROM app.price_list_items x
    WHERE x.company_id = c AND x.list_id = l.id AND x.product_id = v_prod AND x.variant_id IS NOT DISTINCT FROM v_var
      AND app_private.norm_value(x.unit) = app_private.norm_value(v_unit);
    IF v_id = ANY (v_keep) THEN
      PERFORM app_private.invalid_why('items', 'DUPLICATE', i);
    END IF;
    IF v_id IS NULL THEN
      v_id := app_private.new_id();
      INSERT INTO app.price_list_items (company_id, id, list_id, product_id, variant_id, unit, price) VALUES (c, v_id, l.id, v_prod, v_var, v_unit, v_price);
    ELSE
      UPDATE app.price_list_items x SET price = v_price, status = 'active'
      WHERE x.company_id = c AND x.id = v_id AND (x.price <> v_price OR x.status <> 'active');
    END IF;
    v_keep := v_keep || v_id;
  END LOOP;
  UPDATE app.price_list_items x SET status = 'inactive' WHERE x.company_id = c AND x.list_id = l.id AND x.status = 'active' AND NOT (x.id = ANY (v_keep));
  UPDATE app.price_lists x SET updated_at = now() WHERE x.company_id = c AND x.id = l.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'price_list_items_set', l.id);
  RETURN app_private.res('price_list', l.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_prices_assign(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  l app.price_lists;
  v uuid := app_private.new_id();
  v_scope text := p ->> 'scope';
  v_branch uuid;
  v_party uuid;
  v_from date;
  v_to date;
BEGIN
  PERFORM app_private.require('prices.manage');
  l := app_private.price_list_of(p);
  IF l.status <> 'active' THEN
    RAISE EXCEPTION 'list inactive' USING ERRCODE = 'QDSTA', DETAIL = 'LIST_INACTIVE';
  END IF;
  IF v_scope = 'branch' THEN
    IF coalesce(p ->> 'branch', '') !~ '^[0-9a-f-]{36}$' THEN
      PERFORM app_private.invalid('branch');
    END IF;
    SELECT b.id INTO v_branch FROM app.branches b WHERE b.company_id = c AND b.id = (p ->> 'branch')::uuid AND b.status = 'active';
    IF v_branch IS NULL THEN
      PERFORM app_private.invalid('branch');
    END IF;
  ELSIF v_scope = 'customer' THEN
    IF coalesce(p ->> 'customer', '') !~ '^[0-9a-f-]{36}$' THEN
      PERFORM app_private.invalid('customer');
    END IF;
    SELECT r.party_id INTO v_party FROM app.party_roles r WHERE r.company_id = c AND r.party_id = (p ->> 'customer')::uuid AND r.role = 'customer' AND r.status = 'active';
    IF v_party IS NULL THEN
      PERFORM app_private.invalid('customer');
    END IF;
  ELSIF v_scope IS DISTINCT FROM 'company' THEN
    PERFORM app_private.invalid('scope');
  END IF;
  v_from := CASE WHEN p ? 'startsOn' AND jsonb_typeof(p -> 'startsOn') <> 'null' THEN app_private.date_arg(p ->> 'startsOn', 'startsOn') ELSE app_private.op_date(p_op) END;
  IF p ? 'endsOn' AND jsonb_typeof(p -> 'endsOn') <> 'null' THEN
    v_to := app_private.date_arg(p ->> 'endsOn', 'endsOn');
    IF v_to < v_from THEN
      PERFORM app_private.invalid('endsOn');
    END IF;
  END IF;
  INSERT INTO app.price_list_assignments (company_id, id, list_id, scope, branch_id, party_id, starts_on, ends_on, created_by)
  VALUES (c, v, l.id, v_scope, v_branch, v_party, v_from, v_to, app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'price_list_assigned', v);
  RETURN app_private.res('price_list_assignment', v, 1);
END $$;

CREATE FUNCTION app_private.do_prices_unassign(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  a app.price_list_assignments;
  v_ver integer;
BEGIN
  PERFORM app_private.require('prices.manage');
  IF coalesce(p ->> 'assignment', '') !~ '^[0-9a-f-]{36}$' THEN
    PERFORM app_private.invalid('assignment');
  END IF;
  SELECT * INTO a FROM app.price_list_assignments x WHERE x.company_id = c AND x.id = (p ->> 'assignment')::uuid FOR UPDATE;
  IF a.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF a.status <> 'active' THEN
    RAISE EXCEPTION 'assignment inactive' USING ERRCODE = 'QDSTA', DETAIL = 'ASSIGNMENT_INACTIVE';
  END IF;
  UPDATE app.price_list_assignments x SET status = 'inactive' WHERE x.company_id = c AND x.id = a.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'price_list_unassigned', a.id);
  RETURN app_private.res('price_list_assignment', a.id, v_ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('prices.create_list', 1, 'company', 'do_prices_create_list', 'prices.manage', 'company', 'normal', false, false, true, 1, '{name}', true, NULL, NULL, '{}'),
  ('prices.update_list', 1, 'company', 'do_prices_update_list', 'prices.manage', 'company', 'normal', false, true, false, 1, '{list,name,status}', true, NULL, NULL, '{}'),
  ('prices.set_items', 1, 'company', 'do_prices_set_items', 'prices.manage', 'company', 'normal', false, false, false, 2000, '{list,items}', true, NULL, NULL, '{}'),
  ('prices.assign', 1, 'company', 'do_prices_assign', 'prices.manage', 'company', 'normal', false, false, false, 1, '{list,scope,branch,customer,startsOn,endsOn}', true, NULL, NULL, '{}'),
  ('prices.unassign', 1, 'company', 'do_prices_unassign', 'prices.manage', 'company', 'normal', false, false, false, 1, '{assignment}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 3. التسعير ---------------------------------------------------------------------------------------------------------
-- المرشحون كلهم مرتبين (للمعاينة)، والأول هو الفائز. level: 1 زبون، 2 فرع، 3 شركة. rank: 1 متغير بالوحدة، 2 صنف بالوحدة،
-- 3 متغير بالأساسية × العامل، 4 صنف بالأساسية × العامل.
CREATE FUNCTION app_private.price_candidates(p_variant uuid, p_unit text, p_customer uuid, p_branch uuid, p_date date)
RETURNS TABLE (pos integer, price numeric, source text, list_id uuid, list_name text, level integer, rank integer, by_factor boolean,
  assignment_id uuid, starts_on date, unit text, factor numeric)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v app.product_variants;
  pr app.products;
  u app.variant_units;
  v_unit text;
  v_factor numeric := 1;
  v_card numeric;
BEGIN
  SELECT * INTO v FROM app.product_variants x WHERE x.company_id = c AND x.id = p_variant;
  IF v.id IS NULL THEN
    PERFORM app_private.invalid('variant');
  END IF;
  SELECT * INTO pr FROM app.products x WHERE x.company_id = c AND x.id = v.product_id;
  IF p_unit IS NULL OR app_private.norm_value(p_unit) IN ('base', app_private.norm_value(pr.base_unit)) THEN
    v_unit := pr.base_unit;
  ELSE
    SELECT * INTO u FROM app.variant_units x WHERE x.company_id = c AND x.variant_id = v.id AND x.status = 'active'
      AND app_private.norm_value(x.unit) = app_private.norm_value(p_unit);
    IF u.id IS NULL THEN
      PERFORM app_private.invalid('unit');
    END IF;
    v_unit := u.unit;
    v_factor := u.factor;
  END IF;
  RETURN QUERY
  WITH a AS (
    SELECT x.id, x.list_id, x.starts_on, x.created_at, CASE x.scope WHEN 'customer' THEN 1 WHEN 'branch' THEN 2 ELSE 3 END AS lvl
    FROM app.price_list_assignments x JOIN app.price_lists l ON l.company_id = x.company_id AND l.id = x.list_id AND l.status = 'active'
    WHERE x.company_id = c AND x.status = 'active' AND x.starts_on <= p_date AND (x.ends_on IS NULL OR x.ends_on >= p_date)
      AND (x.scope = 'company' OR (x.scope = 'branch' AND x.branch_id = p_branch) OR (x.scope = 'customer' AND x.party_id = p_customer))
  ), m AS (
    SELECT a.*, i.price AS item_price,
      CASE
        WHEN i.variant_id = v.id AND app_private.norm_value(i.unit) = app_private.norm_value(v_unit) THEN 1
        WHEN i.variant_id IS NULL AND app_private.norm_value(i.unit) = app_private.norm_value(v_unit) THEN 2
        WHEN v_factor <> 1 AND i.variant_id = v.id AND app_private.norm_value(i.unit) = app_private.norm_value(pr.base_unit) THEN 3
        WHEN v_factor <> 1 AND i.variant_id IS NULL AND app_private.norm_value(i.unit) = app_private.norm_value(pr.base_unit) THEN 4
      END AS rnk
    FROM a JOIN app.price_list_items i ON i.company_id = c AND i.list_id = a.list_id AND i.product_id = pr.id AND i.status = 'active'
      AND (i.variant_id IS NULL OR i.variant_id = v.id)
  )
  SELECT (row_number() OVER (ORDER BY m.lvl, m.rnk, m.starts_on DESC, m.created_at DESC))::integer,
    CASE WHEN m.rnk >= 3 THEN round(m.item_price * v_factor, 3) ELSE m.item_price END::numeric,
    'list'::text, m.list_id, l.name, m.lvl, m.rnk, m.rnk >= 3, m.id, m.starts_on, v_unit, v_factor
  FROM m JOIN app.price_lists l ON l.company_id = c AND l.id = m.list_id
  WHERE m.rnk IS NOT NULL
  ORDER BY 1;
  -- سعر البطاقة آخراً: سعر الوحدة إن وُجد، وإلا سعر المتغير (أو الصنف) × العامل.
  v_card := CASE WHEN u.id IS NOT NULL AND u.price IS NOT NULL THEN u.price ELSE round(coalesce(v.price, pr.price) * v_factor, 3) END;
  IF v_card IS NOT NULL THEN
    pos := 1000; price := v_card; source := 'card'; list_id := NULL; list_name := NULL; level := 4; rank := NULL;
    by_factor := u.id IS NOT NULL AND u.price IS NULL; assignment_id := NULL; starts_on := NULL; unit := v_unit; factor := v_factor;
    RETURN NEXT;
  END IF;
END $$;

CREATE FUNCTION app_private.resolve_price_core(p_variant uuid, p_unit text, p_customer uuid, p_branch uuid, p_date date,
  OUT price numeric, OUT source text, OUT list_id uuid, OUT level integer, OUT by_factor boolean, OUT unit text, OUT factor numeric)
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT k.price, k.source, k.list_id, k.level, k.by_factor, k.unit, k.factor
  FROM app_private.price_candidates(p_variant, p_unit, p_customer, p_branch, p_date) k ORDER BY k.pos LIMIT 1
$$;

CREATE FUNCTION app.resolve_price(p_variant uuid, p_unit text, p_customer uuid, p_branch uuid, p_date date DEFAULT NULL,
  OUT price numeric, OUT source text, OUT list_id uuid, OUT level integer, OUT by_factor boolean, OUT unit text, OUT factor numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF app_private.operator_register() IS NULL THEN
    PERFORM app_private.require('prices.view', p_branch);
  ELSE
    PERFORM app_private.require('pos.sell', p_branch, NULL, app_private.operator_register());
  END IF;
  SELECT * INTO price, source, list_id, level, by_factor, unit, factor
  FROM app_private.resolve_price_core(p_variant, p_unit, p_customer, p_branch, coalesce(p_date, app_private.company_today(app.company_id())));
END $$;
GRANT EXECUTE ON FUNCTION app.resolve_price(uuid, text, uuid, uuid, date) TO qayd_app;

-- معاينة السعر: المرشحون مرتبين والفائز أولاً.
CREATE FUNCTION app.preview_price(p_variant uuid, p_unit text, p_customer uuid, p_branch uuid, p_date date DEFAULT NULL)
RETURNS TABLE (pos integer, price numeric, source text, list_id uuid, list_name text, level integer, rank integer, by_factor boolean,
  assignment_id uuid, starts_on date, unit text, factor numeric, winner boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require('prices.view', p_branch);
  IF p_variant IS NULL THEN
    RETURN; -- بلا متغير لا معاينة
  END IF;
  RETURN QUERY SELECT k.*, row_number() OVER (ORDER BY k.pos) = 1
  FROM app_private.price_candidates(p_variant, p_unit, p_customer, p_branch, coalesce(p_date, app_private.company_today(app.company_id()))) k ORDER BY k.pos;
EXCEPTION WHEN SQLSTATE 'QDVAL' THEN
  -- متغير أو وحدة لا تخص الشركة: «غير موجود» كأي معرّف مجهول في قراءة
  RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
END $$;
GRANT EXECUTE ON FUNCTION app.preview_price(uuid, text, uuid, uuid, date) TO qayd_app;

-- 4. قراءات الإدارة -----------------------------------------------------------------------------------------------------
CREATE FUNCTION app.list_price_lists()
RETURNS TABLE (id uuid, no integer, name text, currency text, status text, items integer, assignments jsonb, version integer, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_any('prices.view');
  RETURN QUERY
  SELECT l.id, l.no, l.name, l.currency, l.status,
    (SELECT count(*)::integer FROM app.price_list_items i WHERE i.company_id = l.company_id AND i.list_id = l.id AND i.status = 'active'),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'scope', a.scope, 'branch', a.branch_id, 'branchName', b.name,
       'customer', a.party_id, 'customerName', pa.name, 'startsOn', a.starts_on, 'endsOn', a.ends_on) ORDER BY a.created_at), '[]')
     FROM app.price_list_assignments a
     LEFT JOIN app.branches b ON b.company_id = a.company_id AND b.id = a.branch_id
     LEFT JOIN app.parties pa ON pa.company_id = a.company_id AND pa.id = a.party_id
     WHERE a.company_id = l.company_id AND a.list_id = l.id AND a.status = 'active'),
    l.version, l.updated_at
  FROM app.price_lists l WHERE l.company_id = app.company_id()
  ORDER BY l.status, l.no;
END $$;
GRANT EXECUTE ON FUNCTION app.list_price_lists() TO qayd_app;

CREATE FUNCTION app.read_price_list(p_list uuid)
RETURNS TABLE (list jsonb, items jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l app.price_lists;
BEGIN
  PERFORM app_private.require_any('prices.view');
  SELECT * INTO l FROM app.price_lists x WHERE x.company_id = app.company_id() AND x.id = p_list;
  IF l.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  list := jsonb_build_object('id', l.id, 'no', l.no, 'name', l.name, 'currency', l.currency, 'status', l.status, 'version', l.version);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'product', i.product_id, 'productName', pr.name, 'variant', i.variant_id,
    'variantLabel', v.label, 'sku', v.sku, 'unit', i.unit, 'baseUnit', pr.base_unit, 'price', i.price,
    'cardPrice', coalesce(v.price, pr.price)) ORDER BY pr.name, v.label NULLS FIRST, i.unit), '[]')
  INTO items
  FROM app.price_list_items i JOIN app.products pr ON pr.company_id = i.company_id AND pr.id = i.product_id
  LEFT JOIN app.product_variants v ON v.company_id = i.company_id AND v.id = i.variant_id
  WHERE i.company_id = l.company_id AND i.list_id = l.id AND i.status = 'active';
  RETURN NEXT;
END $$;
GRANT EXECUTE ON FUNCTION app.read_price_list(uuid) TO qayd_app;

-- 5. قراءات الكاشير (سياق المشغّل أو جلسة كاملة بنقطة بيع) -------------------------------------------------------------
CREATE FUNCTION app_private.pos_read_register(p_register uuid) RETURNS app.pos_registers
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_op uuid := app_private.operator_register();
  v_reg uuid := coalesce(p_register, v_op);
  r app.pos_registers;
BEGIN
  IF v_op IS NOT NULL AND v_reg <> v_op THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  IF v_reg IS NULL THEN
    PERFORM app_private.invalid('register');
  END IF;
  r := app_private.pos_register_row(v_reg);
  PERFORM app_private.require('pos.sell', r.branch_id, NULL, r.id);
  RETURN r;
END $$;

-- البحث بالرمز: باركود المتغير (الأساسية)، باركود وحدة التعبئة، ملصق الميزان؛ وإلا CODE_UNKNOWN.
CREATE FUNCTION app.pos_lookup_code(p_code text, p_customer uuid DEFAULT NULL, p_register uuid DEFAULT NULL)
RETURNS TABLE (kind text, variant_id uuid, product_name text, variant_label text, unit text, factor numeric, quantity numeric,
  price numeric, source text, by_factor boolean, weighed boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.pos_registers := app_private.pos_read_register(p_register);
  c uuid := r.company_id;
  v_code text := app_private.norm_code(btrim(coalesce(p_code, '')));
  b app.variant_barcodes;
  sc record;
  pz record;
  v_unit text;
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  IF v_code IS NULL OR char_length(v_code) NOT BETWEEN 1 AND 64 THEN
    PERFORM app_private.invalid('code');
  END IF;
  SELECT * INTO b FROM app.variant_barcodes x WHERE x.company_id = c AND x.barcode = v_code;
  IF b.barcode IS NOT NULL THEN
    kind := CASE WHEN b.unit_id IS NULL THEN 'barcode' ELSE 'unit_barcode' END;
    variant_id := b.variant_id;
    SELECT u.unit INTO v_unit FROM app.variant_units u WHERE u.company_id = c AND u.id = b.unit_id;
    quantity := 1;
    weighed := false;
  ELSE
    SELECT * INTO sc FROM app.parse_scale_label(c, v_code);
    IF sc.kind IS NULL THEN
      RAISE EXCEPTION 'code unknown' USING ERRCODE = 'QDSTA', DETAIL = 'CODE_UNKNOWN';
    END IF;
    kind := 'scale_' || sc.kind;
    variant_id := sc.variant_id;
    weighed := true;
  END IF;
  SELECT * INTO pz FROM app_private.resolve_price_core(variant_id, v_unit, p_customer, r.branch_id, app_private.company_today(app.company_id()));
  IF kind = 'scale_weight' THEN
    quantity := sc.value;
  ELSIF kind = 'scale_price' THEN
    IF coalesce(pz.price, 0) = 0 THEN
      RAISE EXCEPTION 'no price for weighed item' USING ERRCODE = 'QDSTA', DETAIL = 'NO_PRICE';
    END IF;
    quantity := round(sc.value / pz.price, 3);
  END IF;
  SELECT pr.name, v.label INTO product_name, variant_label FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
  WHERE v.company_id = c AND v.id = pos_lookup_code.variant_id;
  unit := pz.unit; factor := pz.factor; price := pz.price; source := pz.source; by_factor := pz.by_factor;
  RETURN NEXT;
END $$;
GRANT EXECUTE ON FUNCTION app.pos_lookup_code(text, uuid, uuid) TO qayd_app;

-- فحص السعر: كل وحدات البيع للمتغير بسعرها ومصدرها، والمتاح في مخزن نقطة البيع.
CREATE FUNCTION app.pos_price_check(p_variant uuid, p_customer uuid DEFAULT NULL, p_register uuid DEFAULT NULL)
RETURNS TABLE (variant_id uuid, product_name text, variant_label text, sku text, on_hand numeric, units jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.pos_registers := app_private.pos_read_register(p_register);
  c uuid := r.company_id;
  v_today date := app_private.company_today(app.company_id());
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  RETURN QUERY
  SELECT v.id, pr.name, v.label, v.sku,
    coalesce((SELECT sb.on_hand FROM app.stock_balances sb WHERE sb.company_id = c AND sb.warehouse_id = r.default_warehouse_id AND sb.variant_id = v.id), 0)::numeric,
    (SELECT jsonb_agg(jsonb_build_object('unit', z.unit, 'factor', z.factor, 'price', z.price, 'source', z.source, 'derived', z.by_factor) ORDER BY z.factor)
     FROM (SELECT k.* FROM app_private.resolve_price_core(v.id, NULL, p_customer, r.branch_id, v_today) k
           UNION ALL
           SELECT k.* FROM app.variant_units u CROSS JOIN LATERAL app_private.resolve_price_core(v.id, u.unit, p_customer, r.branch_id, v_today) k
           WHERE u.company_id = c AND u.variant_id = v.id AND u.status = 'active' AND u.can_sell) z)
  FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
  WHERE v.company_id = c AND v.id = p_variant;
  IF NOT FOUND THEN
    PERFORM app_private.invalid('variant');
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.pos_price_check(uuid, uuid, uuid) TO qayd_app;

-- تسعير السلة: السعر من الخادم لكل سطر، والخصم ضمن سقف المستخدم، والتقريب للنقد، والبصمة بالصيغة نفسها للموافقات.
-- السطر: {variant, unit?, qty, price? (يدوي), discount? %}.
CREATE FUNCTION app.pos_quote_cart(p_cart jsonb, p_register uuid DEFAULT NULL)
RETURNS TABLE (lines jsonb, subtotal numeric, discount numeric, total numeric, cash_total numeric, fingerprint text, shift_id uuid, discount_cap numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.pos_registers := app_private.pos_read_register(p_register);
  c uuid := r.company_id;
  st app.pos_settings := app_private.pos_settings_of(c);
  v_customer uuid;
  v_disc numeric(18,3);
  e jsonb;
  i integer := 0;
  pz record;
  v_qty numeric(18,3);
  v_price numeric(18,3);
  v_src text;
  v_ldisc numeric(18,3);
  v_net numeric(18,3);
  v_out jsonb := '[]';
  v_fp_lines jsonb := '[]';
  v_today date := app_private.company_today(app.company_id());
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  IF jsonb_typeof(p_cart) IS DISTINCT FROM 'object' OR jsonb_typeof(p_cart -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p_cart -> 'lines') > 500 THEN
    PERFORM app_private.invalid('cart');
  END IF;
  IF coalesce(p_cart ->> 'customer', '') !~ '^([0-9a-f-]{36})?$' THEN
    PERFORM app_private.invalid('customer');
  END IF;
  v_customer := nullif(p_cart ->> 'customer', '')::uuid;
  v_disc := CASE WHEN p_cart ? 'discount' AND jsonb_typeof(p_cart -> 'discount') <> 'null' THEN app_private.pos_pct(p_cart -> 'discount', 'discount') ELSE 0 END;
  SELECT x.id INTO shift_id FROM app.pos_shifts x WHERE x.company_id = c AND x.register_id = r.id AND x.opened_by = app.user_id() AND x.status = 'open';
  SELECT k.discount_cap INTO discount_cap FROM app.read_my_pos_policies(r.id) k;
  subtotal := 0;
  FOR e IN SELECT x FROM jsonb_array_elements(p_cart -> 'lines') x LOOP
    i := i + 1;
    IF jsonb_typeof(e) <> 'object' OR coalesce(e ->> 'variant', '') !~ '^[0-9a-f-]{36}$' THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    v_qty := app_private.parse_amount(e -> 'qty', 'lines');
    IF v_qty <= 0 THEN
      PERFORM app_private.invalid_why('lines', 'QTY', i);
    END IF;
    SELECT * INTO pz FROM app_private.resolve_price_core((e ->> 'variant')::uuid, nullif(e ->> 'unit', ''), v_customer, r.branch_id, v_today);
    IF e ? 'price' AND jsonb_typeof(e -> 'price') <> 'null' THEN
      v_price := app_private.parse_amount(e -> 'price', 'lines');
      v_src := CASE WHEN v_price = pz.price THEN pz.source ELSE 'manual' END;
    ELSE
      IF pz.price IS NULL THEN
        PERFORM app_private.invalid_why('lines', 'NO_PRICE', i);
      END IF;
      v_price := pz.price;
      v_src := pz.source;
    END IF;
    v_ldisc := CASE WHEN e ? 'discount' AND jsonb_typeof(e -> 'discount') <> 'null' THEN app_private.pos_pct(e -> 'discount', 'lines') ELSE 0 END;
    v_net := round(v_qty * v_price * (1 - v_ldisc / 100), 3);
    subtotal := subtotal + v_net;
    v_out := v_out || jsonb_build_array(jsonb_build_object('variant', e ->> 'variant', 'unit', pz.unit, 'factor', pz.factor, 'qty', v_qty,
      'price', v_price, 'source', v_src, 'list', pz.list_id, 'derived', pz.by_factor, 'discount', v_ldisc, 'net', v_net,
      'overCap', v_ldisc > coalesce(discount_cap, 0)));
    v_fp_lines := v_fp_lines || jsonb_build_array(jsonb_build_object('variant', e ->> 'variant',
      'unit', CASE WHEN pz.factor = 1 THEN 'base' ELSE pz.unit END, 'qty', v_qty, 'price', v_price, 'source', v_src, 'discount', v_ldisc));
  END LOOP;
  lines := v_out;
  discount := round(subtotal * v_disc / 100, 3);
  total := subtotal - discount;
  cash_total := CASE WHEN st.rounding_step IS NULL THEN total ELSE app.cash_round(total, st.rounding_step, st.rounding_mode) END;
  fingerprint := encode(app.pos_cart_fingerprint(c, r.id, shift_id, v_customer, v_disc, v_fp_lines), 'hex');
  RETURN NEXT;
END $$;
GRANT EXECUTE ON FUNCTION app.pos_quote_cart(jsonb, uuid) TO qayd_app;

-- كتالوج الكاشير: المتغيرات الفعّالة بسعرها الأساسي ووحدات البيع والمخزون والمجموعات السريعة.
CREATE FUNCTION app.pos_catalog(p_query text DEFAULT NULL, p_register uuid DEFAULT NULL, p_limit integer DEFAULT 200)
RETURNS TABLE (variant_id uuid, product_id uuid, product_name text, variant_label text, sku text, barcode text, plu text,
  category text, base_unit text, price numeric, source text, units jsonb, on_hand numeric, groups uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.pos_registers := app_private.pos_read_register(p_register);
  c uuid := r.company_id;
  q text := nullif(app_private.norm_value(coalesce(p_query, '')), '');
  v_today date := app_private.company_today(app.company_id());
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN
    PERFORM app_private.invalid('limit');
  END IF;
  RETURN QUERY
  SELECT v.id, pr.id, pr.name, v.label, v.sku,
    (SELECT min(b.barcode) FROM app.variant_barcodes b WHERE b.company_id = c AND b.variant_id = v.id AND b.unit_id IS NULL),
    v.plu, cat.name, pr.base_unit, z.price, z.source,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('unit', u.unit, 'factor', u.factor, 'default', u.sell_default) ORDER BY u.factor), '[]')
     FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = v.id AND u.status = 'active' AND u.can_sell),
    coalesce((SELECT sb.on_hand FROM app.stock_balances sb WHERE sb.company_id = c AND sb.warehouse_id = r.default_warehouse_id AND sb.variant_id = v.id), 0)::numeric,
    (SELECT coalesce(array_agg(gi.group_id), '{}') FROM app.pos_quick_group_items gi
     JOIN app.pos_quick_groups g ON g.company_id = gi.company_id AND g.id = gi.group_id AND g.status = 'active'
     WHERE gi.company_id = c AND gi.product_id = pr.id)
  FROM app.product_variants v
  JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id AND pr.status = 'active' AND pr.kind <> 'material'
  LEFT JOIN app.categories cat ON cat.company_id = pr.company_id AND cat.id = pr.category_id
  CROSS JOIN LATERAL app_private.resolve_price_core(v.id, NULL, NULL, r.branch_id, v_today) z
  WHERE v.company_id = c AND v.status = 'active'
    AND (q IS NULL OR app_private.norm_value(pr.name) LIKE '%' || q || '%' OR app_private.norm_value(coalesce(v.label, '')) LIKE '%' || q || '%'
      OR v.sku = upper(q) OR v.plu = q OR EXISTS (SELECT 1 FROM app.variant_barcodes b WHERE b.company_id = c AND b.variant_id = v.id AND b.barcode = upper(q)))
  ORDER BY pr.name, v.label NULLS FIRST
  LIMIT p_limit;
END $$;
GRANT EXECUTE ON FUNCTION app.pos_catalog(text, uuid, integer) TO qayd_app;
