-- R6-2 الجزء ب (R6-02B-PLAN B0): البراندات، وفلاتر الأصناف لمكوّن اختيار الأصناف المشترك، والمستوى الرابع للفئات.
SET LOCAL ROLE qayd_owner;

-- B0.1 المستوى الرابع للفئات (قرار المالك): ثلاثة أرقام للمستوى الرابع كباقي المستويات (002001001001).
ALTER TABLE app.categories DROP CONSTRAINT categories_depth_check;
ALTER TABLE app.categories ADD CONSTRAINT categories_depth_check CHECK (depth BETWEEN 1 AND 4);

CREATE OR REPLACE FUNCTION app_private.set_category_depth() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  NEW.depth := CASE WHEN NEW.parent_id IS NULL THEN 1
    ELSE (SELECT c.depth + 1 FROM app.categories c WHERE c.company_id = NEW.company_id AND c.id = NEW.parent_id) END;
  IF NEW.depth IS NULL OR NEW.depth > 4 THEN
    RAISE EXCEPTION 'category depth' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DO $$
BEGIN
  CREATE POLICY migrate_0064 ON app.numbering_defaults FOR ALL TO qayd_owner USING (true) WITH CHECK (true);
  CREATE POLICY migrate_0064 ON app.numbering_schemes FOR ALL TO qayd_owner USING (true) WITH CHECK (true);
  INSERT INTO app.numbering_defaults (entity, level, width) VALUES ('category', 4, 3);
  INSERT INTO app.numbering_schemes (company_id, entity, level, width) SELECT c.id, 'category', 4, 3 FROM app.companies c ORDER BY c.id;
  DROP POLICY migrate_0064 ON app.numbering_defaults;
  DROP POLICY migrate_0064 ON app.numbering_schemes;
END $$;

-- B0.2 البراندات: اسم فريد في الشركة بعد التطبيع، ولا حذف (يُوقف). الصنف يرتبط ببراند واحد أو بلا براند.
CREATE TABLE app.brands (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE UNIQUE INDEX brands_name_key ON app.brands (company_id, app_private.norm_value(name));
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.brands FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.brands FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.brands FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.brands FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.brands FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

ALTER TABLE app.products ADD COLUMN brand_id uuid;
ALTER TABLE app.products ADD CONSTRAINT products_brand_fkey FOREIGN KEY (company_id, brand_id) REFERENCES app.brands (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX products_brand_idx ON app.products (company_id, brand_id) WHERE brand_id IS NOT NULL;

-- البراند المرسل يجب أن يكون في الشركة وفعّالاً.
CREATE FUNCTION app_private.brand_arg(p_value text) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE b uuid;
BEGIN
  IF p_value IS NULL OR p_value = 'none' THEN
    RETURN NULL;
  END IF;
  SELECT x.id INTO b FROM app.brands x WHERE x.company_id = app.company_id() AND x.id = p_value::uuid AND x.status = 'active';
  IF b IS NULL THEN
    PERFORM app_private.invalid('brand');
  END IF;
  RETURN b;
END $$;

CREATE FUNCTION app_private.do_catalog_create_brand(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require('catalog.manage');
  INSERT INTO app.brands (company_id, id, name) VALUES (app.company_id(), v, p ->> 'name');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'brand_created', v);
  RETURN app_private.res('brand', v, 1);
END $$;

CREATE FUNCTION app_private.do_catalog_update_brand(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'brand')::uuid;
  ver integer;
BEGIN
  PERFORM app_private.require('catalog.manage');
  SELECT x.version INTO ver FROM app.brands x WHERE x.company_id = app.company_id() AND x.id = v FOR UPDATE;
  IF ver IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF ver <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = ver::text;
  END IF;
  UPDATE app.brands x SET name = p ->> 'name', status = p ->> 'status' WHERE x.company_id = app.company_id() AND x.id = v;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'brand_updated', v);
  RETURN app_private.res('brand', v, p_expected + 1);
END $$;
-- B0.3 الصنف ببراند عند الإنشاء (نص 0063 كما هو مع عمود البراند).
CREATE OR REPLACE FUNCTION app_private.do_catalog_create_product(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  c uuid := app.company_id();
  a uuid := (p ->> 'activity')::uuid;
  tr jsonb := p -> 'tracking';
  tpl record;
  t_lot boolean := false;
  t_exp boolean := false;
  t_ser boolean := false;
  t_val text := 'wac';
  t_cond text := 'new';
  t_min smallint := 0;
  x jsonb;
  i integer := 0;
  var uuid;
  u uuid;
BEGIN
  PERFORM app_private.require('catalog.manage', NULL, NULL, NULL, app_private.activity_list(a));
  IF jsonb_typeof(p -> 'variants') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'variants') = 0
     OR jsonb_typeof(coalesce(p -> 'options', '[]')) <> 'array' OR jsonb_array_length(coalesce(p -> 'options', '[]')) > 10 THEN
    PERFORM app_private.invalid('variants');
  END IF;
  IF jsonb_typeof(coalesce(p -> 'units', '[]')) <> 'array' OR jsonb_array_length(coalesce(p -> 'units', '[]')) > 10 THEN
    PERFORM app_private.invalid('units');
  END IF;
  IF tr IS NOT NULL AND jsonb_typeof(tr) = 'object' THEN
    t_lot := coalesce((tr ->> 'track_lot')::boolean, false);
    t_exp := coalesce((tr ->> 'track_expiry')::boolean, false);
    t_ser := coalesce((tr ->> 'track_serial')::boolean, false);
    t_val := coalesce(tr ->> 'valuation', 'wac');
    t_cond := coalesce(tr ->> 'condition', 'new');
    t_min := coalesce((tr ->> 'min_shelf_days')::smallint, 0);
  ELSIF a IS NOT NULL AND p ->> 'kind' <> 'service' THEN
    SELECT tt.track_lot, tt.track_expiry, tt.track_serial, tt.valuation, tt.min_shelf_days INTO tpl
    FROM app.template_applications ta
    JOIN app.template_tracking tt ON tt.template_key = ta.template_key AND tt.version = ta.version
    WHERE ta.company_id = c AND ta.activity_id = a ORDER BY ta.applied_at DESC, ta.id DESC LIMIT 1;
    IF FOUND THEN
      t_lot := tpl.track_lot; t_exp := tpl.track_expiry; t_ser := tpl.track_serial; t_val := tpl.valuation; t_min := tpl.min_shelf_days;
    END IF;
  END IF;
  IF (t_exp AND NOT t_lot) OR (t_val = 'specific' AND NOT t_ser) OR (p ->> 'kind' = 'service' AND (t_lot OR t_exp OR t_ser)) THEN
    PERFORM app_private.invalid('tracking');
  END IF;

  INSERT INTO app.products (company_id, id, kind, name, category_id, activity_id, base_unit, price, track_lot, track_expiry, track_serial, valuation, condition, min_shelf_days, brand_id)
  VALUES (c, v, p ->> 'kind', p ->> 'name', (p ->> 'category')::uuid, a, p ->> 'unit', app_private.money_arg(p -> 'price', 'price'),
    t_lot, t_exp, t_ser, t_val, t_cond, t_min, app_private.brand_arg(p ->> 'brand'));
  FOR x IN SELECT jsonb_array_elements(coalesce(p -> 'options', '[]')) LOOP
    i := i + 1;
    INSERT INTO app.product_options (company_id, product_id, definition_id, position) VALUES (c, v, (x #>> '{}')::uuid, i);
  END LOOP;
  FOR x IN SELECT jsonb_array_elements(p -> 'variants') LOOP
    var := app_private.add_variant(v, x);
    FOR i IN 0 .. jsonb_array_length(coalesce(p -> 'units', '[]')) - 1 LOOP
      IF coalesce(app_private.money_arg(p -> 'units' -> i -> 'factor', 'units'), 0) IN (0, 1) OR nullif(btrim(p -> 'units' -> i ->> 'unit'), '') IS NULL THEN
        PERFORM app_private.invalid('units');
      END IF;
      u := app_private.new_id();
      INSERT INTO app.variant_units (company_id, id, variant_id, unit, factor, price)
      VALUES (c, u, var, btrim(p -> 'units' -> i ->> 'unit'), app_private.money_arg(p -> 'units' -> i -> 'factor', 'units'), app_private.money_arg(p -> 'units' -> i -> 'price', 'units'));
      IF p ->> 'kind' <> 'service' THEN
        INSERT INTO app.variant_barcodes (company_id, barcode, variant_id, unit_id) VALUES (c, app_private.internal_barcode(), var, u);
      END IF;
    END LOOP;
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'product_created', v);
  RETURN app_private.res('product', v, 1);
END $$;

-- التعديل: brand غائب يُبقيه، و'none' يزيله، والمعرّف يضعه. يدخل فروق التدقيق.
CREATE OR REPLACE FUNCTION app_private.do_catalog_update_product(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'product')::uuid;
BEGIN
  PERFORM app_private.guard_product(v, p_expected);
  UPDATE app.products x SET name = p ->> 'name', category_id = (p ->> 'category')::uuid, price = app_private.money_arg(p -> 'price', 'price'), status = p ->> 'status',
    brand_id = CASE WHEN p ? 'brand' THEN app_private.brand_arg(p ->> 'brand') ELSE x.brand_id END
  WHERE x.company_id = app.company_id() AND x.id = v;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'product_updated', v);
  RETURN app_private.res('product', v, p_expected + 1);
END $$;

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
      FROM app.devices d WHERE d.company_id = app.company_id() AND d.id = p_id)
    WHEN 'product' THEN (SELECT jsonb_build_object('name', p.name, 'category', p.category_id, 'price', p.price, 'status', p.status, 'brand', p.brand_id)
      FROM app.products p WHERE p.company_id = app.company_id() AND p.id = p_id)
    WHEN 'variant' THEN (SELECT jsonb_build_object('sku', v.sku, 'label', v.label, 'price', v.price, 'status', v.status)
      FROM app.product_variants v WHERE v.company_id = app.company_id() AND v.id = p_id) END;
END $$;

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
    WHEN p_action IN ('branch_created', 'warehouse_created', 'register_created') THEN left(p_action, -8)
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action LIKE 'brand\_%' THEN 'brand' -- R6-2B
    WHEN p_action IN ('variant_updated', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_request\_%' THEN 'stock_request'
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
    WHEN p_action LIKE 'stock\_writedown\_%' THEN 'stock_writedown'
    WHEN p_action LIKE 'stock\_draft\_%' THEN 'stock_draft' -- R6-2
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'count\_%' THEN 'count'
    WHEN p_action LIKE 'lot\_%' THEN 'lot'
    WHEN p_action LIKE 'substitution\_%' THEN 'substitution_group'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    WHEN p_action LIKE 'account\_%' THEN 'account'
    WHEN p_action LIKE 'cost\_center\_%' THEN 'cost_center'
    WHEN p_action LIKE 'dimension\_%' THEN 'dimension_definition'
    WHEN p_action LIKE 'accounting\_%' THEN 'accounting_profile'
    WHEN p_action = 'determination_set' THEN 'account_determination'
    WHEN p_action LIKE 'rule\_set\_%' THEN 'posting_rule_set'
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action LIKE 'fiscal\_year\_%' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    WHEN p_action LIKE 'party\_%' THEN 'party'
    WHEN p_action LIKE 'treasury\_transfer\_%' THEN 'treasury_transfer'
    WHEN p_action LIKE 'treasury\_%' THEN 'treasury'
    WHEN p_action LIKE 'payment\_%' THEN 'payment'
    WHEN p_action = 'allocation_recorded' THEN 'allocation'
    WHEN p_action = 'receivable_written_off' THEN 'open_item'
    WHEN p_action = 'credit_allowance_set' THEN 'credit_allowance'
    WHEN p_action = 'fx_policy_set' THEN 'fx_rate_policy'
    WHEN p_action = 'fx_revalued' THEN 'fx_revaluation'
    WHEN p_action LIKE 'fx\_rate\_%' THEN 'fx_rate'
    WHEN p_action LIKE 'approval\_policy\_%' THEN 'approval_policy'
    WHEN p_action LIKE 'approval\_%' THEN 'approval_request'
    WHEN p_action LIKE 'expense\_%' THEN 'expense'
    WHEN p_action LIKE 'payroll\_%' THEN 'payroll_run'
    WHEN p_action = 'advance_granted' THEN 'employee_advance'
    WHEN p_action LIKE 'period\_%' THEN 'period'
    ELSE 'membership' END
$$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET payload_keys = '{kind,name,category,activity,unit,price,options,variants,tracking,units,brand}' WHERE type = 'catalog.create_product';
UPDATE app.command_types SET payload_keys = '{product,name,category,price,status,reason,brand}', audit_fields = '{name,category,price,status,brand}' WHERE type = 'catalog.update_product';
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('catalog.create_brand', 1, 'company', 'do_catalog_create_brand', 'catalog.manage', 'company', 'normal', false, false, false, 1, '{name}', true, NULL, NULL, '{}'),
  ('catalog.update_brand', 1, 'company', 'do_catalog_update_brand', 'catalog.manage', 'company', 'normal', false, true, false, 1, '{brand,name,status}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- B0.4 القراءات -----------------------------------------------------------------------------------------
CREATE FUNCTION app.list_brands(p_after uuid) RETURNS TABLE (id uuid, name text, status text, products integer, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT b.id, b.name, b.status, (SELECT count(*)::integer FROM app.products p WHERE p.company_id = c AND p.brand_id = b.id), b.version
  FROM app.brands b WHERE b.company_id = c AND (p_after IS NULL OR b.id > p_after) ORDER BY b.id LIMIT 101;
END $$;

-- الأصناف لمكوّن الاختيار المشترك: الفئة ببادئة رقمها (تشمل ما تحتها)، والبراند (أو none)، والرصيد في مخزن الفاتورة
-- (أو مجموع المخازن المرئية) مع فلتره: in > 0، out = 0، le ≤ N. فلاتر الرصيد لا تُرجع الخدمات.
DROP FUNCTION app.list_items(text, text, uuid);
CREATE FUNCTION app.list_items(p_q text, p_tracking text, p_category text, p_brand text, p_warehouse uuid, p_stock text, p_le integer, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, category_code text, brand_id uuid, brand text,
  base_unit text, price numeric, status text, tracking text, variants integer, barcode text, on_hand numeric, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  q text := nullif(lower(btrim(p_q)), '');
  qc text := app_private.norm_code(nullif(btrim(p_q), ''));
BEGIN
  PERFORM app_private.require_any('catalog.view');
  -- صيغ الفلاتر يفحصها الخادم (422 بحقلها)؛ هنا القيمة غير الصالحة لا تطابق شيئاً.
  IF p_warehouse IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = p_warehouse AND app_private.can('inventory.view', NULL, w.id)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name, cat.code, p.brand_id, br.name, p.base_unit, p.price, p.status, app_private.tracking_of(p),
    (SELECT count(*)::integer FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id),
    (SELECT b.barcode FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      WHERE b.company_id = c AND v.product_id = p.id ORDER BY b.unit_id NULLS FIRST, v.id, b.created_at, b.barcode LIMIT 1),
    oh.qty, p.version
  FROM app.products p
  LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
  LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
  CROSS JOIN LATERAL (SELECT CASE WHEN p.kind <> 'service' THEN (SELECT coalesce(sum(s.on_hand), 0) FROM app.stock_balances s
      JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
      WHERE s.company_id = c AND v.product_id = p.id AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)
        AND app_private.can('inventory.view', NULL, s.warehouse_id, NULL, app_private.activity_list(p.activity_id))) END AS qty) oh
  WHERE p.company_id = c AND (p_after IS NULL OR p.id > p_after)
    AND (p_tracking IS NULL OR app_private.tracking_of(p) = p_tracking)
    AND (p_category IS NULL OR (p_category ~ '^[0-9]{1,20}$' AND cat.code LIKE p_category || '%'))
    AND (p_brand IS NULL OR (p_brand = 'none' AND p.brand_id IS NULL)
      OR (lower(p_brand) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND p.brand_id = CASE WHEN p_brand <> 'none' THEN lower(p_brand)::uuid END))
    AND (p_stock IS NULL OR (p_stock = 'in' AND oh.qty > 0) OR (p_stock = 'out' AND oh.qty = 0) OR (p_stock = 'le' AND oh.qty <= coalesce(p_le, 0)))
    AND (q IS NULL OR lower(p.name) LIKE '%' || q || '%' OR p.code = btrim(p_q)
      OR EXISTS (SELECT 1 FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
                 WHERE b.company_id = c AND b.barcode = qc AND v.product_id = p.id)
      OR EXISTS (SELECT 1 FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id AND v.sku = qc))
  ORDER BY p.id LIMIT 101;
END $$;

DROP FUNCTION app.read_item(uuid);
CREATE FUNCTION app.read_item(p_product uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, category_code text, brand_id uuid, brand text, base_unit text, price numeric, status text, tracking jsonb,
  variants jsonb, balances jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name, cat.code, p.brand_id, br.name, p.base_unit, p.price, p.status,
    jsonb_build_object('kind', app_private.tracking_of(p), 'lot', p.track_lot, 'expiry', p.track_expiry, 'serial', p.track_serial, 'valuation', p.valuation),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'label', v.label, 'sku', v.sku, 'price', coalesce(v.price, p.price), 'status', v.status,
        'units', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'unit', u.unit, 'factor', u.factor, 'price', u.price) ORDER BY u.factor), '[]')
          FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = v.id),
        'barcodes', (SELECT coalesce(jsonb_agg(jsonb_build_object('barcode', b.barcode, 'unit', b.unit_id, 'unitName', coalesce(u.unit, p.base_unit),
            'internal', b.barcode ~ '^200[0-9]{10}$') ORDER BY b.unit_id NULLS FIRST, b.created_at, b.barcode), '[]')
          FROM app.variant_barcodes b LEFT JOIN app.variant_units u ON u.company_id = b.company_id AND u.id = b.unit_id
          WHERE b.company_id = c AND b.variant_id = v.id)) ORDER BY v.id), '[]')
     FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', w.id, 'name', w.name, 'variant', s.variant_id, 'onHand', s.on_hand)
        || CASE WHEN app_private.can('inventory.adjust', NULL, w.id, NULL, app_private.activity_list(p.activity_id)) THEN jsonb_build_object('value', s.value) ELSE '{}' END
        ORDER BY w.code, s.variant_id), '[]')
     FROM app.stock_balances s JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
     JOIN app.warehouses w ON w.company_id = s.company_id AND w.id = s.warehouse_id
     WHERE s.company_id = c AND v.product_id = p.id AND app_private.can('inventory.view', NULL, w.id, NULL, app_private.activity_list(p.activity_id))),
    p.version
  FROM app.products p
  LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
  LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
  WHERE p.company_id = c AND p.id = p_product;
END $$;

GRANT EXECUTE ON FUNCTION app.list_brands(uuid), app.list_items(text, text, text, text, uuid, text, integer, uuid), app.read_item(uuid) TO qayd_app;
