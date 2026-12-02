-- أوامر الكتالوج وقراءاته (R4-01): صف في command_types + do_*، والقراءة دوال تفحص القرار.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types DROP CONSTRAINT command_types_audit_kind_check;
ALTER TABLE app.command_types ADD CONSTRAINT command_types_audit_kind_check CHECK (audit_kind IN ('company', 'membership', 'role', 'device', 'product', 'variant'));

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('catalog.define_attribute', 1, 'company', 'do_catalog_define_attribute', 'catalog.manage', 'company', 'normal', false, false, false, 200, '{key,name,values}', true, NULL, NULL, '{}'),
  ('catalog.add_attribute_values', 1, 'company', 'do_catalog_add_attribute_values', 'catalog.manage', 'entity', 'normal', false, false, false, 200, '{definition,values}', true, NULL, NULL, '{}'),
  ('catalog.create_category', 1, 'company', 'do_catalog_create_category', 'catalog.manage', 'company', 'normal', false, false, false, 1, '{name,parent}', true, NULL, NULL, '{}'),
  ('catalog.create_product', 1, 'company', 'do_catalog_create_product', 'catalog.manage', 'payload', 'normal', false, false, false, 200, '{kind,name,category,activity,unit,price,options,variants}', true, NULL, NULL, '{}'),
  ('catalog.update_product', 1, 'company', 'do_catalog_update_product', 'catalog.manage', 'entity', 'normal', false, true, false, 1, '{product,name,category,price,status,reason}', true, 'product', 'product', '{name,category,price,status}'),
  ('catalog.add_variants', 1, 'company', 'do_catalog_add_variants', 'catalog.manage', 'entity', 'normal', false, false, false, 200, '{product,variants}', true, NULL, NULL, '{}'),
  ('catalog.update_variant', 1, 'company', 'do_catalog_update_variant', 'catalog.manage', 'entity', 'normal', false, true, false, 1, '{variant,sku,label,price,status,reason}', true, 'variant', 'variant', '{sku,label,price,status}'),
  ('catalog.add_barcode', 1, 'company', 'do_catalog_add_barcode', 'catalog.manage', 'entity', 'normal', false, false, false, 1, '{variant,barcode,unit}', true, NULL, NULL, '{}'),
  ('catalog.remove_barcode', 1, 'company', 'do_catalog_remove_barcode', 'catalog.manage', 'entity', 'normal', false, false, false, 1, '{barcode}', true, NULL, NULL, '{}'),
  ('catalog.add_unit', 1, 'company', 'do_catalog_add_unit', 'catalog.manage', 'entity', 'normal', false, false, false, 1, '{variant,unit,factor,price}', true, NULL, NULL, '{}'),
  ('catalog.set_reference_cost', 1, 'company', 'do_catalog_set_reference_cost', 'catalog.manage', 'entity', 'normal', false, false, false, 1, '{variant,cost,source}', true, NULL, NULL, '{}'),
  ('catalog.set_recipe', 1, 'company', 'do_catalog_set_recipe', 'catalog.manage', 'entity', 'normal', false, false, false, 200, '{variant,components}', true, NULL, NULL, '{}'),
  ('templates.apply', 1, 'company', 'do_templates_apply', 'templates.apply', 'company', 'high', false, false, true, 1, '{template,activity}', true, NULL, NULL, '{}');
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
      FROM app.devices d WHERE d.company_id = app.company_id() AND d.id = p_id)
    WHEN 'product' THEN (SELECT jsonb_build_object('name', p.name, 'category', p.category_id, 'price', p.price, 'status', p.status)
      FROM app.products p WHERE p.company_id = app.company_id() AND p.id = p_id)
    WHEN 'variant' THEN (SELECT jsonb_build_object('sku', v.sku, 'label', v.label, 'price', v.price, 'status', v.status)
      FROM app.product_variants v WHERE v.company_id = app.company_id() AND v.id = p_id) END;
END $$;

-- L12 للمنتج: بلا catalog.manage أصلاً 403 · غير موجود أو خارج نشاط المنح 404 · نسخة أخرى 409. يقفل المنتج.
CREATE FUNCTION app_private.guard_product(p_product uuid, p_expected integer, OUT activity_id uuid, OUT status text, OUT version integer)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  SELECT p.activity_id, p.status, p.version INTO activity_id, status, version FROM app.products p
  WHERE p.company_id = app.company_id() AND p.id = p_product FOR UPDATE;
  IF version IS NULL OR NOT app_private.can('catalog.manage', NULL, NULL, NULL, app_private.activity_list(activity_id)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_expected IS NOT NULL AND version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = version::text;
  END IF;
END $$;

-- المتغير عبر منتجه (قفل المنتج أولاً: ترتيب ثابت).
CREATE FUNCTION app_private.guard_variant(p_variant uuid, OUT product_id uuid, OUT activity_id uuid)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE g record;
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  SELECT v.product_id INTO product_id FROM app.product_variants v WHERE v.company_id = app.company_id() AND v.id = p_variant;
  IF product_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO g FROM app_private.guard_product(product_id, NULL);
  activity_id := g.activity_id;
END $$;

CREATE FUNCTION app_private.money_arg(p jsonb, p_field text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NULL OR jsonb_typeof(p) = 'null' THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p) <> 'number' OR (p::text)::numeric < 0 OR (p::text)::numeric > 99999999999.999 OR round((p::text)::numeric, 3) <> (p::text)::numeric THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN (p::text)::numeric;
END $$;

CREATE FUNCTION app_private.code_arg(p text, p_field text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v text := app_private.norm_code(p);
BEGIN
  IF p IS NOT NULL AND v IS NULL THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN v;
END $$;

-- متغير واحد: قيمة لكل سمة من سمات المنتج، ومفتاح التوليفة بترتيب السمات. التكرار = تعارض التفرد (409).
CREATE FUNCTION app_private.add_variant(p_product uuid, p jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  c uuid := app.company_id();
  vals uuid[];
  n_opts integer;
  combo text;
  b text;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (p - '{values,sku,label,price,barcodes}'::text[]) <> '{}'::jsonb
     OR jsonb_typeof(coalesce(p -> 'values', '[]')) <> 'array' OR jsonb_typeof(coalesce(p -> 'barcodes', '[]')) <> 'array' THEN
    PERFORM app_private.invalid('variants');
  END IF;
  SELECT coalesce(array_agg(x::uuid), '{}') INTO vals FROM jsonb_array_elements_text(coalesce(p -> 'values', '[]')) x;
  SELECT count(*) INTO n_opts FROM app.product_options o WHERE o.company_id = c AND o.product_id = p_product;
  -- كل قيمة من سمة معلنة للمنتج، وسمة واحدة لكل قيمة، وكل السمات مغطاة
  SELECT string_agg(av.id::text, ',' ORDER BY o.position) INTO combo
  FROM unnest(vals) u (id)
  JOIN app.attribute_values av ON av.company_id = c AND av.id = u.id
  JOIN app.product_options o ON o.company_id = c AND o.product_id = p_product AND o.definition_id = av.definition_id
  HAVING count(*) = cardinality(vals) AND count(DISTINCT o.definition_id) = cardinality(vals);
  IF cardinality(vals) <> n_opts OR (n_opts > 0 AND combo IS NULL) THEN
    PERFORM app_private.invalid('variants');
  END IF;
  INSERT INTO app.product_variants (company_id, id, product_id, sku, label, price, combo_key)
  VALUES (c, v, p_product, app_private.code_arg(p ->> 'sku', 'sku'), nullif(btrim(p ->> 'label'), ''), app_private.money_arg(p -> 'price', 'price'), coalesce(combo, ''));
  INSERT INTO app.variant_values (company_id, product_id, variant_id, definition_id, value_id)
  SELECT c, p_product, v, av.definition_id, av.id FROM unnest(vals) u (id) JOIN app.attribute_values av ON av.company_id = c AND av.id = u.id;
  FOR b IN SELECT jsonb_array_elements_text(coalesce(p -> 'barcodes', '[]')) LOOP
    INSERT INTO app.variant_barcodes (company_id, barcode, variant_id) VALUES (c, app_private.code_arg(b, 'barcode'), v);
  END LOOP;
  RETURN v;
END $$;

CREATE FUNCTION app_private.add_values(p_definition uuid, p jsonb) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  t text;
  n integer := 0;
BEGIN
  FOR t IN SELECT jsonb_array_elements_text(coalesce(p, '[]')) LOOP
    n := n + 1;
    INSERT INTO app.attribute_values (company_id, id, definition_id, value, position)
    VALUES (app.company_id(), app_private.new_id(), p_definition, btrim(t), least(n, 1000));
  END LOOP;
  RETURN n;
END $$;

CREATE FUNCTION app_private.do_catalog_define_attribute(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require('catalog.manage');
  INSERT INTO app.attribute_definitions (company_id, id, key, name) VALUES (app.company_id(), v, p ->> 'key', p ->> 'name');
  PERFORM app_private.add_values(v, p -> 'values');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'attribute_defined', v);
  RETURN app_private.res('attribute_definition', v, 1);
END $$;

CREATE FUNCTION app_private.do_catalog_add_attribute_values(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'definition')::uuid;
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  PERFORM 1 FROM app.attribute_definitions d WHERE d.company_id = app.company_id() AND d.id = v FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('catalog.manage');
  PERFORM app_private.add_values(v, p -> 'values');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'attribute_values_added', v);
  RETURN app_private.res('attribute_definition', v);
END $$;

CREATE FUNCTION app_private.do_catalog_create_category(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require('catalog.manage');
  INSERT INTO app.categories (company_id, id, parent_id, name, depth) VALUES (app.company_id(), v, (p ->> 'parent')::uuid, p ->> 'name', 1);
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'category_created', v);
  RETURN app_private.res('category', v, 1);
END $$;

-- المنتج بسماته ومتغيراته في أمر واحد؛ بلا سمات = متغير واحد بلا قيم.
CREATE FUNCTION app_private.do_catalog_create_product(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  c uuid := app.company_id();
  a uuid := (p ->> 'activity')::uuid;
  x jsonb;
  i integer := 0;
BEGIN
  PERFORM app_private.require('catalog.manage', NULL, NULL, NULL, app_private.activity_list(a));
  IF jsonb_typeof(p -> 'variants') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'variants') = 0
     OR jsonb_typeof(coalesce(p -> 'options', '[]')) <> 'array' OR jsonb_array_length(coalesce(p -> 'options', '[]')) > 10 THEN
    PERFORM app_private.invalid('variants');
  END IF;
  INSERT INTO app.products (company_id, id, kind, name, category_id, activity_id, base_unit, price)
  VALUES (c, v, p ->> 'kind', p ->> 'name', (p ->> 'category')::uuid, a, p ->> 'unit', app_private.money_arg(p -> 'price', 'price'));
  FOR x IN SELECT jsonb_array_elements(coalesce(p -> 'options', '[]')) LOOP
    i := i + 1;
    INSERT INTO app.product_options (company_id, product_id, definition_id, position) VALUES (c, v, (x #>> '{}')::uuid, i);
  END LOOP;
  FOR x IN SELECT jsonb_array_elements(p -> 'variants') LOOP
    PERFORM app_private.add_variant(v, x);
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'product_created', v);
  RETURN app_private.res('product', v, 1);
END $$;

CREATE FUNCTION app_private.do_catalog_update_product(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'product')::uuid;
BEGIN
  PERFORM app_private.guard_product(v, p_expected);
  UPDATE app.products x SET name = p ->> 'name', category_id = (p ->> 'category')::uuid, price = app_private.money_arg(p -> 'price', 'price'), status = p ->> 'status'
  WHERE x.company_id = app.company_id() AND x.id = v;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'product_updated', v);
  RETURN app_private.res('product', v, p_expected + 1);
END $$;

CREATE FUNCTION app_private.do_catalog_add_variants(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'product')::uuid;
  x jsonb;
BEGIN
  PERFORM app_private.guard_product(v, NULL);
  IF jsonb_typeof(p -> 'variants') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'variants') = 0 THEN
    PERFORM app_private.invalid('variants');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p -> 'variants') LOOP
    PERFORM app_private.add_variant(v, x);
  END LOOP;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'product_variants_added', v);
  RETURN app_private.res('product', v);
END $$;

CREATE FUNCTION app_private.do_catalog_update_variant(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'variant')::uuid;
  g record;
  cur integer;
BEGIN
  SELECT * INTO g FROM app_private.guard_variant(v);
  SELECT x.version INTO cur FROM app.product_variants x WHERE x.company_id = app.company_id() AND x.id = v FOR UPDATE;
  IF cur <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = cur::text;
  END IF;
  -- آخر متغير نشط لمنتج نشط لا يُعطَّل: عطّل المنتج نفسه
  IF p ->> 'status' = 'inactive' AND NOT EXISTS (SELECT 1 FROM app.product_variants x WHERE x.company_id = app.company_id() AND x.product_id = g.product_id AND x.status = 'active' AND x.id <> v)
     AND EXISTS (SELECT 1 FROM app.products x WHERE x.company_id = app.company_id() AND x.id = g.product_id AND x.status = 'active') THEN
    RAISE EXCEPTION 'last active variant' USING ERRCODE = 'QDSTA';
  END IF;
  UPDATE app.product_variants x SET sku = app_private.code_arg(p ->> 'sku', 'sku'), label = nullif(btrim(p ->> 'label'), ''),
    price = app_private.money_arg(p -> 'price', 'price'), status = p ->> 'status'
  WHERE x.company_id = app.company_id() AND x.id = v;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'variant_updated', v);
  RETURN app_private.res('variant', v, p_expected + 1);
END $$;

CREATE FUNCTION app_private.do_catalog_add_barcode(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'variant')::uuid;
BEGIN
  PERFORM app_private.guard_variant(v);
  INSERT INTO app.variant_barcodes (company_id, barcode, variant_id, unit_id)
  VALUES (app.company_id(), app_private.code_arg(p ->> 'barcode', 'barcode'), v, (p ->> 'unit')::uuid);
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'barcode_added', v);
  RETURN app_private.res('variant', v);
END $$;

CREATE FUNCTION app_private.do_catalog_remove_barcode(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  b text := app_private.code_arg(p ->> 'barcode', 'barcode');
  v uuid;
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  SELECT x.variant_id INTO v FROM app.variant_barcodes x WHERE x.company_id = app.company_id() AND x.barcode = b;
  IF v IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.guard_variant(v);
  DELETE FROM app.variant_barcodes x WHERE x.company_id = app.company_id() AND x.barcode = b;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'barcode_removed', v);
  RETURN app_private.res('variant', v);
END $$;

CREATE FUNCTION app_private.do_catalog_add_unit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'variant')::uuid;
  u uuid := app_private.new_id();
BEGIN
  PERFORM app_private.guard_variant(v);
  IF coalesce(app_private.money_arg(p -> 'factor', 'factor'), 0) IN (0, 1) THEN
    PERFORM app_private.invalid('factor');
  END IF;
  INSERT INTO app.variant_units (company_id, id, variant_id, unit, factor, price)
  VALUES (app.company_id(), u, v, btrim(p ->> 'unit'), app_private.money_arg(p -> 'factor', 'factor'), app_private.money_arg(p -> 'price', 'price'));
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'unit_added', v);
  RETURN app_private.res('variant_unit', u);
END $$;

CREATE FUNCTION app_private.do_catalog_set_reference_cost(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'variant')::uuid;
BEGIN
  PERFORM app_private.guard_variant(v);
  IF app_private.money_arg(p -> 'cost', 'cost') IS NULL THEN
    PERFORM app_private.invalid('cost');
  END IF;
  INSERT INTO app.variant_reference_costs (company_id, id, variant_id, cost, source, set_by)
  VALUES (app.company_id(), app_private.new_id(), v, app_private.money_arg(p -> 'cost', 'cost'), btrim(p ->> 'source'), app.user_id());
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'reference_cost_set', v);
  RETURN app_private.res('variant', v);
END $$;

-- التركيبة تُستبدل كلها؛ تعديلات التركيبات في الشركة متسلسلة كي لا تمر دورتان متزامنتان.
CREATE FUNCTION app_private.do_catalog_set_recipe(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'variant')::uuid;
  c uuid := app.company_id();
  x jsonb;
BEGIN
  PERFORM app_private.guard_variant(v);
  PERFORM pg_advisory_xact_lock(hashtextextended('recipes:' || c::text, 0));
  DELETE FROM app.recipes r WHERE r.company_id = c AND r.output_variant_id = v;
  FOR x IN SELECT jsonb_array_elements(coalesce(p -> 'components', '[]')) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,qty,wastePct}'::text[]) <> '{}'::jsonb OR (x ->> 'variant')::uuid = v THEN
      PERFORM app_private.invalid('components');
    END IF;
    INSERT INTO app.recipes (company_id, output_variant_id, component_variant_id, qty, waste_pct)
    VALUES (c, v, (x ->> 'variant')::uuid, app_private.money_arg(x -> 'qty', 'components'), coalesce(app_private.money_arg(x -> 'wastePct', 'components'), 0));
  END LOOP;
  IF EXISTS (
    WITH RECURSIVE down (id) AS (
      SELECT r.component_variant_id FROM app.recipes r WHERE r.company_id = c AND r.output_variant_id = v
      UNION SELECT r.component_variant_id FROM app.recipes r JOIN down d ON r.company_id = c AND r.output_variant_id = d.id)
    SELECT 1 FROM down WHERE id = v) THEN
    PERFORM app_private.invalid('components');
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'recipe_set', v);
  RETURN app_private.res('variant', v);
END $$;

-- القالب نسخ: السمة الموجودة بمفتاحها تُكمَّل بقيمها الناقصة، ولا يُمس ما عدّله التاجر.
CREATE FUNCTION app_private.do_templates_apply(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  t app.sector_templates;
  a record;
  d uuid;
  v uuid;
BEGIN
  PERFORM app_private.require('templates.apply');
  SELECT * INTO t FROM app.sector_templates s WHERE s.key = p ->> 'template' AND s.status = 'active' ORDER BY s.version DESC LIMIT 1;
  IF t.key IS NULL OR NOT EXISTS (SELECT 1 FROM app.activities x WHERE x.company_id = c AND x.id = (p ->> 'activity')::uuid) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  FOR a IN SELECT * FROM app.template_attributes x WHERE x.template_key = t.key AND x.version = t.version ORDER BY x.position LOOP
    SELECT x.id INTO d FROM app.attribute_definitions x WHERE x.company_id = c AND x.key = a.key FOR UPDATE;
    IF d IS NULL THEN
      d := app_private.new_id();
      INSERT INTO app.attribute_definitions (company_id, id, key, name, position) VALUES (c, d, a.key, a.name, a.position);
    END IF;
    -- ترتيب القالب ثابت (بعد قيم التاجر)، لا بترتيب المعرّفات داخل الملي ثانية نفسها
    FOR i IN 1 .. coalesce(cardinality(a."values"), 0) LOOP
      INSERT INTO app.attribute_values (company_id, id, definition_id, value, position)
      VALUES (c, app_private.new_id(), d, a."values"[i], 100 + i) ON CONFLICT (company_id, definition_id, normalized) DO NOTHING;
    END LOOP;
  END LOOP;
  INSERT INTO app.template_applications AS x (company_id, id, activity_id, template_key, version, applied_by)
  VALUES (c, app_private.new_id(), (p ->> 'activity')::uuid, t.key, t.version, app.user_id())
  ON CONFLICT (company_id, activity_id, template_key) DO UPDATE SET version = EXCLUDED.version, applied_by = EXCLUDED.applied_by, applied_at = now()
  RETURNING x.id INTO v;
  PERFORM app_private.record_company_event(c, app.user_id(), 'template_applied', v);
  RETURN app_private.res('template_application', v);
END $$;

-- القراءة: الكتالوج بيانات شركة يراها كل صاحب catalog.view بأي نطاق (كالأنشطة K10)؛ التكلفة لصاحب catalog.manage على النشاط.
CREATE FUNCTION app.list_products(p_after uuid) RETURNS TABLE (id uuid, name text, kind text, category_id uuid, activity_id uuid, price numeric, status text, variants integer, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT p.id, p.name, p.kind, p.category_id, p.activity_id, p.price, p.status,
    (SELECT count(*)::integer FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id AND v.status = 'active'), p.version
  FROM app.products p WHERE p.company_id = c AND (p_after IS NULL OR p.id > p_after) ORDER BY p.id LIMIT 101;
END $$;

CREATE FUNCTION app.read_product(p_product uuid) RETURNS TABLE (id uuid, name text, kind text, category_id uuid, activity_id uuid, base_unit text, price numeric, status text, version integer, options jsonb, variants jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  costs boolean;
BEGIN
  PERFORM app_private.require_any('catalog.view');
  SELECT app_private.can('catalog.manage', NULL, NULL, NULL, app_private.activity_list(p.activity_id)) INTO costs FROM app.products p WHERE p.company_id = c AND p.id = p_product;
  RETURN QUERY SELECT p.id, p.name, p.kind, p.category_id, p.activity_id, p.base_unit, p.price, p.status, p.version,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('definition', d.id, 'key', d.key, 'name', d.name) ORDER BY o.position), '[]')
       FROM app.product_options o JOIN app.attribute_definitions d ON d.company_id = o.company_id AND d.id = o.definition_id WHERE o.company_id = c AND o.product_id = p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'sku', v.sku, 'label', v.label, 'status', v.status, 'version', v.version,
        'price', coalesce(v.price, p.price), 'priceSource', CASE WHEN v.price IS NOT NULL THEN 'variant' WHEN p.price IS NOT NULL THEN 'product' END,
        'values', (SELECT coalesce(jsonb_agg(jsonb_build_object('definition', x.definition_id, 'value', x.value_id, 'name', av.value) ORDER BY o.position), '[]')
          FROM app.variant_values x JOIN app.attribute_values av ON av.company_id = x.company_id AND av.id = x.value_id
          JOIN app.product_options o ON o.company_id = x.company_id AND o.product_id = x.product_id AND o.definition_id = x.definition_id
          WHERE x.company_id = c AND x.variant_id = v.id),
        'barcodes', (SELECT coalesce(jsonb_agg(jsonb_build_object('barcode', b.barcode, 'unit', b.unit_id) ORDER BY b.barcode), '[]') FROM app.variant_barcodes b WHERE b.company_id = c AND b.variant_id = v.id),
        'units', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'unit', u.unit, 'factor', u.factor, 'price', u.price) ORDER BY u.factor), '[]') FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = v.id))
        || CASE WHEN costs THEN jsonb_build_object('referenceCost', (SELECT r.cost FROM app.variant_reference_costs r WHERE r.company_id = c AND r.variant_id = v.id ORDER BY r.set_at DESC, r.id DESC LIMIT 1)) ELSE '{}' END
        ORDER BY v.id), '[]') FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id)
  FROM app.products p WHERE p.company_id = c AND p.id = p_product;
END $$;

-- باركود POS: مفتاح واحد ثم المتغير؛ السعر من الوحدة ثم المتغير ثم المنتج، ومصدره معلن.
CREATE FUNCTION app.find_barcode(p_code text) RETURNS TABLE (variant_id uuid, product_id uuid, product_name text, label text, kind text, unit_id uuid, unit text, factor numeric, price numeric, price_source text, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT v.id, p.id, p.name, v.label, p.kind, u.id, coalesce(u.unit, p.base_unit), coalesce(u.factor, 1::numeric),
    coalesce(u.price, v.price * coalesce(u.factor, 1), p.price * coalesce(u.factor, 1)),
    CASE WHEN u.price IS NOT NULL THEN 'unit' WHEN v.price IS NOT NULL THEN 'variant' WHEN p.price IS NOT NULL THEN 'product' END,
    CASE WHEN v.status = 'active' AND p.status = 'active' THEN 'active' ELSE 'inactive' END
  FROM app.variant_barcodes b
  JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
  JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
  LEFT JOIN app.variant_units u ON u.company_id = b.company_id AND u.variant_id = b.variant_id AND u.id = b.unit_id
  WHERE b.company_id = c AND b.barcode = app_private.norm_code(p_code);
END $$;

CREATE FUNCTION app.list_attributes(p_after uuid) RETURNS TABLE (id uuid, key text, name text, "position" smallint, "values" jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT d.id, d.key, d.name, d.position,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'value', v.value) ORDER BY v.position, v.id), '[]') FROM app.attribute_values v WHERE v.company_id = c AND v.definition_id = d.id), d.version
  FROM app.attribute_definitions d WHERE d.company_id = c AND (p_after IS NULL OR d.id > p_after) ORDER BY d.id LIMIT 101;
END $$;

CREATE FUNCTION app.list_categories(p_after uuid) RETURNS TABLE (id uuid, parent_id uuid, name text, depth smallint, status text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT x.id, x.parent_id, x.name, x.depth, x.status, x.version FROM app.categories x
  WHERE x.company_id = c AND (p_after IS NULL OR x.id > p_after) ORDER BY x.id LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_products(uuid), app.read_product(uuid), app.find_barcode(text), app.list_attributes(uuid), app.list_categories(uuid) TO qayd_app;

-- عيب من R3-3 كشفه R4-1: منح محصور بنشاط (R2-01 §5) لا يكفي «يملك المفتاح بأي نطاق»، فمدير قسم الصيدلية
-- يُرفض في كل أمر وقراءة. الحل في البوابة نفسها: عند «لا منح» لمفتاح بالنشاط تُجرَّب أنشطة الشركة؛ ثم الأمر يفحص النشاط بدقة.
SET LOCAL ROLE qayd_authz;
CREATE OR REPLACE FUNCTION app_private.require_any(p_permission text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  v text;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  SELECT s.reason INTO v FROM app_private.scope_of(c.company, c.usr, c.session, p_permission, NULL) s;
  IF v = 'no_grant' AND (SELECT p.by_activity FROM app.permissions p WHERE p.key = p_permission)
     AND EXISTS (SELECT 1 FROM app.activities a WHERE a.company_id = c.company
       AND (SELECT s.reason FROM app_private.scope_of(c.company, c.usr, c.session, p_permission, ARRAY[a.id]) s) IS NULL) THEN
    v := NULL;
  END IF;
  IF v IS NOT NULL OR c.company IS NULL THEN
    PERFORM app_private.refuse(v);
  END IF;
END $$;
