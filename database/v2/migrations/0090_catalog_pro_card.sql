-- الكتالوج الاحترافي (R6-4، K1–K9): أوامر بطاقة الصنف — سلسلة التعبئة، وتغيير الوحدة الأساسية، والقاموس، وفروق القيم،
-- ووراثة التعبئة للمتغير المضاف لاحقاً، وقراءة البطاقة بالقفل والتعبئة، وبطاقة السطر بالوحدات الفعّالة.
SET LOCAL ROLE qayd_owner;

-- 1. نسخ التعبئة الفعّالة من متغير إلى آخر (الأب قبل الابن)، برمز داخلي لكل مستوى عدا الخدمة ---------------
CREATE FUNCTION app_private.copy_packaging(p_from uuid, p_to uuid, p_service boolean) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r record;
  ids jsonb := '{}';
  u uuid;
  n integer := 0;
BEGIN
  FOR r IN
    WITH RECURSIVE t AS (
      SELECT x.*, 0 AS depth FROM app.variant_units x WHERE x.company_id = c AND x.variant_id = p_from AND x.status = 'active' AND x.parent_unit_id IS NULL
      UNION ALL
      SELECT x.*, t.depth + 1 FROM app.variant_units x JOIN t ON x.company_id = c AND x.parent_unit_id = t.id AND x.status = 'active')
    SELECT * FROM t ORDER BY depth, position, factor, id
  LOOP
    u := app_private.new_id();
    INSERT INTO app.variant_units (company_id, id, variant_id, unit, factor, price, parent_unit_id, contains, buy_default, sell_default, can_buy, can_sell, position)
    VALUES (c, u, p_to, r.unit, r.factor, r.price, (ids ->> r.parent_unit_id::text)::uuid, r.contains, r.buy_default, r.sell_default, r.can_buy, r.can_sell, r.position);
    ids := ids || jsonb_build_object(r.id::text, u);
    IF NOT p_service THEN
      INSERT INTO app.variant_barcodes (company_id, barcode, variant_id, unit_id) VALUES (c, app_private.internal_barcode(), p_to, u);
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- 2. add_variants: نسخة 0025 + وراثة التعبئة الفعّالة من أقدم متغير فعّال (تثبيت المالك K9) -------------------
CREATE OR REPLACE FUNCTION app_private.do_catalog_add_variants(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := (p ->> 'product')::uuid;
  c uuid := app.company_id();
  x jsonb;
  src uuid;
  var uuid;
  svc boolean;
BEGIN
  PERFORM app_private.guard_product(v, NULL);
  IF jsonb_typeof(p -> 'variants') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'variants') = 0 THEN
    PERFORM app_private.invalid('variants');
  END IF;
  SELECT pv.id INTO src FROM app.product_variants pv
  WHERE pv.company_id = c AND pv.product_id = v AND pv.status = 'active'
    AND EXISTS (SELECT 1 FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = pv.id AND u.status = 'active')
  ORDER BY pv.created_at, pv.id LIMIT 1;
  SELECT pr.kind = 'service' INTO svc FROM app.products pr WHERE pr.company_id = c AND pr.id = v;
  FOR x IN SELECT jsonb_array_elements(p -> 'variants') LOOP
    var := app_private.add_variant(v, x);
    IF src IS NOT NULL THEN
      PERFORM app_private.copy_packaging(src, var, svc);
    END IF;
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'product_variants_added', v);
  RETURN app_private.res('product', v);
END $$;

-- 3. catalog.set_packaging (K7، K9): السلسلة تُعرَّف على الصنف وتُطبَّق على كل متغير فعّال.
-- المستوى بالاسم نفسه والعامل والأب والعدد نفسه يُحدَّث (سعر، افتراضيات، إتاحة، ترتيب)؛ غير ذلك يُوقف القديم ويُضاف بديل
-- برمز داخلي جديد (رموز القديم تبقى عليه لأن كرتونته القديمة بحجمها القديم)؛ والمحذوف يُوقف. الاسم من القاموس.
CREATE FUNCTION app_private.do_catalog_set_packaging(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'product')::uuid;
  lv jsonb := p -> 'levels';
  pr record;
  var record;
  x jsonb;
  i integer;
  n integer;
  nm text;
  par integer;
  cnt numeric;
  pf numeric;
  f numeric;
  ids uuid[];
  facs numeric[];
  old app.variant_units;
  u uuid;
  keep uuid[];
  buys integer := 0;
  sells integer := 0;
BEGIN
  PERFORM app_private.guard_product(v, NULL);
  SELECT x2.kind, x2.base_unit INTO pr FROM app.products x2 WHERE x2.company_id = c AND x2.id = v;
  IF jsonb_typeof(lv) IS DISTINCT FROM 'array' OR jsonb_array_length(lv) > 10 THEN
    PERFORM app_private.invalid('levels');
  END IF;
  n := jsonb_array_length(lv);
  -- فحص الشكل مرة واحدة قبل أي كتابة
  FOR i IN 0 .. n - 1 LOOP
    x := lv -> i;
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{unit,contains,parent,price,buy_default,sell_default,can_buy,can_sell}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid('levels');
    END IF;
    nm := app_private.unit_in_dictionary(x ->> 'unit');
    IF nm IS NULL OR app_private.norm_value(nm) = app_private.norm_value(pr.base_unit)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(lv) WITH ORDINALITY y (e, k) WHERE k - 1 < i AND app_private.norm_value(y.e ->> 'unit') = app_private.norm_value(nm)) THEN
      PERFORM app_private.invalid('unit');
    END IF;
    IF coalesce(app_private.money_arg(x -> 'contains', 'contains'), 0) IN (0, 1) THEN
      PERFORM app_private.invalid('contains');
    END IF;
    IF x ? 'parent' AND jsonb_typeof(x -> 'parent') <> 'null' AND (jsonb_typeof(x -> 'parent') <> 'number' OR (x ->> 'parent')::numeric NOT IN (SELECT generate_series(0, i - 1))) THEN
      PERFORM app_private.invalid('parent');
    END IF;
    PERFORM app_private.money_arg(x -> 'price', 'price');
    IF coalesce((x ->> 'buy_default')::boolean, false) THEN buys := buys + 1; END IF;
    IF coalesce((x ->> 'sell_default')::boolean, false) THEN sells := sells + 1; END IF;
    IF (coalesce((x ->> 'buy_default')::boolean, false) AND NOT coalesce((x ->> 'can_buy')::boolean, true))
       OR (coalesce((x ->> 'sell_default')::boolean, false) AND NOT coalesce((x ->> 'can_sell')::boolean, true)) THEN
      PERFORM app_private.invalid('defaults');
    END IF;
  END LOOP;
  IF buys > 1 OR sells > 1 THEN
    PERFORM app_private.invalid('defaults');
  END IF;

  FOR var IN SELECT pv.id FROM app.product_variants pv WHERE pv.company_id = c AND pv.product_id = v AND pv.status = 'active' ORDER BY pv.created_at, pv.id LOOP
    UPDATE app.variant_units SET buy_default = false, sell_default = false WHERE company_id = c AND variant_id = var.id AND (buy_default OR sell_default);
    ids := '{}';
    facs := '{}';
    keep := '{}';
    FOR i IN 0 .. n - 1 LOOP
      x := lv -> i;
      nm := app_private.unit_in_dictionary(x ->> 'unit');
      cnt := (x ->> 'contains')::numeric;
      par := CASE WHEN jsonb_typeof(x -> 'parent') = 'number' THEN (x ->> 'parent')::integer END;
      pf := CASE WHEN par IS NULL THEN 1 ELSE facs[par + 1] END;
      f := round(cnt * pf, 3);
      IF f <= 0 OR f = 1 OR f > 99999999999.999 THEN
        PERFORM app_private.invalid('contains');
      END IF;
      SELECT * INTO old FROM app.variant_units o
      WHERE o.company_id = c AND o.variant_id = var.id AND o.status = 'active' AND app_private.norm_value(o.unit) = app_private.norm_value(nm);
      IF old.id IS NOT NULL AND old.factor = f AND old.contains = cnt
         AND old.parent_unit_id IS NOT DISTINCT FROM (CASE WHEN par IS NULL THEN NULL ELSE ids[par + 1] END) THEN
        UPDATE app.variant_units SET price = app_private.money_arg(x -> 'price', 'price'),
          buy_default = coalesce((x ->> 'buy_default')::boolean, false), sell_default = coalesce((x ->> 'sell_default')::boolean, false),
          can_buy = coalesce((x ->> 'can_buy')::boolean, true), can_sell = coalesce((x ->> 'can_sell')::boolean, true), position = i + 1
        WHERE company_id = c AND id = old.id;
        u := old.id;
      ELSE
        IF old.id IS NOT NULL THEN
          UPDATE app.variant_units SET status = 'inactive' WHERE company_id = c AND id = old.id;
        END IF;
        u := app_private.new_id();
        INSERT INTO app.variant_units (company_id, id, variant_id, unit, factor, price, parent_unit_id, contains, buy_default, sell_default, can_buy, can_sell, position)
        VALUES (c, u, var.id, nm, f, app_private.money_arg(x -> 'price', 'price'), CASE WHEN par IS NULL THEN NULL ELSE ids[par + 1] END, cnt,
          coalesce((x ->> 'buy_default')::boolean, false), coalesce((x ->> 'sell_default')::boolean, false),
          coalesce((x ->> 'can_buy')::boolean, true), coalesce((x ->> 'can_sell')::boolean, true), i + 1);
        IF pr.kind <> 'service' THEN
          INSERT INTO app.variant_barcodes (company_id, barcode, variant_id, unit_id) VALUES (c, app_private.internal_barcode(), var.id, u);
        END IF;
      END IF;
      ids := ids || u;
      facs := facs || f;
      keep := keep || u;
      old := NULL;
    END LOOP;
    -- ما لم يرد في السلسلة يُوقف (الأبناء قبل الآباء لا يلزم: الإيقاف لا يمس المفتاح)
    UPDATE app.variant_units SET status = 'inactive' WHERE company_id = c AND variant_id = var.id AND status = 'active' AND NOT (id = ANY (keep));
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'product_packaging_set', v);
  RETURN app_private.res('product', v);
END $$;

-- 4. catalog.change_base_unit (K2): الاسم من القاموس، والقفل في مشغّل الجدول (الشرط الواحد) ------------------
CREATE FUNCTION app_private.do_catalog_change_base_unit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'product')::uuid;
  nm text := app_private.unit_in_dictionary(p ->> 'unit');
BEGIN
  PERFORM app_private.guard_product(v, p_expected);
  IF nm IS NULL THEN
    PERFORM app_private.invalid('unit');
  END IF;
  UPDATE app.products SET base_unit = nm WHERE company_id = c AND id = v;
  PERFORM app_private.record_company_event(c, app.user_id(), 'product_base_unit_changed', v);
  RETURN app_private.res('product', v, p_expected + 1);
END $$;

-- 5. القاموس (K8): إضافة اسم، وإيقافه أو إعادته --------------------------------------------------------
CREATE FUNCTION app_private.do_catalog_add_unit_name(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  IF p ->> 'kind' IS NULL OR p ->> 'kind' NOT IN ('count', 'weight', 'length', 'volume') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF EXISTS (SELECT 1 FROM app.unit_names n WHERE n.company_id = c AND app_private.norm_value(n.name) = app_private.norm_value(p ->> 'name')) THEN
    RAISE EXCEPTION 'unit name exists' USING ERRCODE = 'QDSTA', DETAIL = 'DUPLICATE_NAME';
  END IF;
  INSERT INTO app.unit_names (company_id, id, name, kind) VALUES (c, u, btrim(p ->> 'name'), p ->> 'kind');
  PERFORM app_private.record_company_event(c, app.user_id(), 'unit_name_added', u);
  RETURN app_private.res('unit_name', u, 1);
END $$;

CREATE FUNCTION app_private.do_catalog_set_unit_name_status(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := (p ->> 'unit_name')::uuid;
  cur integer;
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  SELECT n.version INTO cur FROM app.unit_names n WHERE n.company_id = c AND n.id = u FOR UPDATE;
  IF cur IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF cur <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = cur::text;
  END IF;
  UPDATE app.unit_names SET status = p ->> 'status' WHERE company_id = c AND id = u;
  PERFORM app_private.record_company_event(c, app.user_id(), 'unit_name_updated', u);
  RETURN app_private.res('unit_name', u, cur + 1);
END $$;

-- 6. فروق أسعار القيم (K6): تُستبدل كلها للصنف ------------------------------------------------------------
CREATE FUNCTION app_private.do_catalog_set_value_extras(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'product')::uuid;
  x jsonb;
  d uuid;
BEGIN
  PERFORM app_private.guard_product(v, NULL);
  IF jsonb_typeof(p -> 'extras') IS DISTINCT FROM 'array' THEN
    PERFORM app_private.invalid('extras');
  END IF;
  DELETE FROM app.product_value_extras e WHERE e.company_id = c AND e.product_id = v;
  FOR x IN SELECT jsonb_array_elements(p -> 'extras') LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{value,extra}'::text[]) <> '{}'::jsonb OR app_private.money_arg(x -> 'extra', 'extras') IS NULL THEN
      PERFORM app_private.invalid('extras');
    END IF;
    SELECT av.definition_id INTO d FROM app.attribute_values av
    JOIN app.product_options o ON o.company_id = av.company_id AND o.product_id = v AND o.definition_id = av.definition_id
    WHERE av.company_id = c AND av.id = (x ->> 'value')::uuid;
    IF d IS NULL THEN
      PERFORM app_private.invalid('extras');
    END IF;
    IF app_private.money_arg(x -> 'extra', 'extras') > 0 THEN
      INSERT INTO app.product_value_extras (company_id, product_id, definition_id, value_id, price_extra)
      VALUES (c, v, d, (x ->> 'value')::uuid, app_private.money_arg(x -> 'extra', 'extras'));
    END IF;
    d := NULL;
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'product_value_extras_set', v);
  RETURN app_private.res('product', v);
END $$;

-- 7. خريطة الكيانات للتدقيق: نسخة 0085 كاملة + unit_name وitem_field (الثاني لـ0091) ---------------------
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
    WHEN p_action LIKE 'brand\_%' THEN 'brand'
    WHEN p_action IN ('variant_updated', 'variant_measures_set', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_request\_%' THEN 'stock_request'
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
    WHEN p_action LIKE 'stock\_writedown\_%' THEN 'stock_writedown'
    WHEN p_action LIKE 'stock\_draft\_%' THEN 'stock_draft'
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'count\_%' THEN 'count'
    WHEN p_action LIKE 'lot\_%' THEN 'lot'
    WHEN p_action LIKE 'substitution\_%' THEN 'substitution_group'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    WHEN p_action LIKE 'account\_voucher\_%' THEN 'account_voucher'
    WHEN p_action LIKE 'account\_%' THEN 'account'
    WHEN p_action LIKE 'cost\_center\_%' THEN 'cost_center'
    WHEN p_action LIKE 'dimension\_%' THEN 'dimension_definition'
    WHEN p_action LIKE 'accounting\_%' THEN 'accounting_profile'
    WHEN p_action = 'determination_set' THEN 'account_determination'
    WHEN p_action LIKE 'rule\_set\_%' THEN 'posting_rule_set'
    WHEN p_action LIKE 'journal\_draft\_%' THEN 'journal_draft'
    WHEN p_action LIKE 'opening\_draft\_%' THEN 'opening_draft'
    WHEN p_action LIKE 'finance\_draft\_%' THEN 'finance_draft'
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action LIKE 'fiscal\_year\_%' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    WHEN p_action LIKE 'party\_%' THEN 'party'
    WHEN p_action LIKE 'treasury\_transfer\_%' THEN 'treasury_transfer'
    WHEN p_action LIKE 'treasury\_exchange\_%' THEN 'treasury_exchange'
    WHEN p_action LIKE 'treasury\_%' THEN 'treasury'
    WHEN p_action LIKE 'payment\_%' THEN 'payment'
    WHEN p_action IN ('allocation_recorded', 'allocation_undone') THEN 'allocation'
    WHEN p_action = 'receivable_written_off' THEN 'open_item'
    WHEN p_action = 'credit_allowance_set' THEN 'credit_allowance'
    WHEN p_action = 'fx_feed_settings_set' THEN 'fx_feed_settings'
    WHEN p_action = 'fx_policy_set' THEN 'fx_rate_policy'
    WHEN p_action = 'fx_revalued' THEN 'fx_revaluation'
    WHEN p_action LIKE 'fx\_rate\_%' THEN 'fx_rate'
    WHEN p_action LIKE 'approval\_policy\_%' THEN 'approval_policy'
    WHEN p_action LIKE 'approval\_%' THEN 'approval_request'
    WHEN p_action LIKE 'expense\_%' THEN 'expense'
    WHEN p_action LIKE 'payroll\_%' THEN 'payroll_run'
    WHEN p_action = 'advance_granted' THEN 'employee_advance'
    WHEN p_action = 'advance_repaid' THEN 'advance_repayment'
    WHEN p_action LIKE 'bank\_rec\_%' THEN 'bank_reconciliation'
    WHEN p_action LIKE 'purchase\_order\_%' THEN 'purchase_order'
    WHEN p_action LIKE 'purchase\_receipt\_%' THEN 'purchase_receipt'
    WHEN p_action LIKE 'purchase\_return\_%' THEN 'purchase_return'
    WHEN p_action LIKE 'landed\_cost\_%' THEN 'landed_cost'
    WHEN p_action LIKE 'purchase\_%' THEN 'purchase_invoice'
    WHEN p_action = 'supplier_profile_set' THEN 'supplier_profile'
    WHEN p_action = 'invoice_settings_set' THEN 'document_ui_settings'
    WHEN p_action = 'ui_prefs_saved' THEN 'user_ui_prefs'
    WHEN p_action LIKE 'period\_%' THEN 'period'
    WHEN p_action LIKE 'unit\_name\_%' THEN 'unit_name'
    WHEN p_action LIKE 'item\_field\_%' THEN 'item_field'
    ELSE 'membership' END
$$;
-- 8. قراءة البطاقة: نسخة 0064 + سبب قفل الوحدة الأساسية (الشرط نفسه في القاعدة) + الوحدات الفعّالة بسلسلتها وأعلامها + فروق القيم ---
DROP FUNCTION app.read_item(uuid);
CREATE FUNCTION app.read_item(p_product uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, category_code text, brand_id uuid, brand text, base_unit text, price numeric, status text, tracking jsonb,
  variants jsonb, balances jsonb, version integer, base_unit_lock text, options jsonb, extras jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name, cat.code, p.brand_id, br.name, p.base_unit, p.price, p.status,
    jsonb_build_object('kind', app_private.tracking_of(p), 'lot', p.track_lot, 'expiry', p.track_expiry, 'serial', p.track_serial, 'valuation', p.valuation),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'label', v.label, 'sku', v.sku, 'price', coalesce(v.price, p.price), 'status', v.status,
        'values', (SELECT coalesce(jsonb_agg(vv.value_id ORDER BY o.position), '[]') FROM app.variant_values vv
          JOIN app.product_options o ON o.company_id = vv.company_id AND o.product_id = vv.product_id AND o.definition_id = vv.definition_id
          WHERE vv.company_id = c AND vv.variant_id = v.id),
        'units', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'unit', u.unit, 'factor', u.factor, 'price', u.price, 'parent', u.parent_unit_id,
            'contains', u.contains, 'buyDefault', u.buy_default, 'sellDefault', u.sell_default, 'canBuy', u.can_buy, 'canSell', u.can_sell) ORDER BY u.factor, u.position), '[]')
          FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = v.id AND u.status = 'active'),
        'barcodes', (SELECT coalesce(jsonb_agg(jsonb_build_object('barcode', b.barcode, 'unit', b.unit_id, 'unitName', coalesce(u.unit, p.base_unit),
            'internal', b.barcode ~ '^200[0-9]{10}$') ORDER BY b.unit_id NULLS FIRST, b.created_at, b.barcode), '[]')
          FROM app.variant_barcodes b LEFT JOIN app.variant_units u ON u.company_id = b.company_id AND u.id = b.unit_id
          WHERE b.company_id = c AND b.variant_id = v.id AND (u.id IS NULL OR u.status = 'active'))) ORDER BY v.created_at, v.id), '[]')
     FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', w.id, 'name', w.name, 'variant', s.variant_id, 'onHand', s.on_hand)
        || CASE WHEN app_private.can('inventory.adjust', NULL, w.id, NULL, app_private.activity_list(p.activity_id)) THEN jsonb_build_object('value', s.value) ELSE '{}' END
        ORDER BY w.code, s.variant_id), '[]')
     FROM app.stock_balances s JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
     JOIN app.warehouses w ON w.company_id = s.company_id AND w.id = s.warehouse_id
     WHERE s.company_id = c AND v.product_id = p.id AND app_private.can('inventory.view', NULL, w.id, NULL, app_private.activity_list(p.activity_id))),
    p.version,
    app_private.base_unit_lock(c, p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('definition', d.id, 'name', d.name,
        'values', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', av.id, 'value', av.value) ORDER BY av.position, av.value), '[]')
          FROM app.attribute_values av WHERE av.company_id = c AND av.definition_id = d.id)) ORDER BY o.position), '[]')
     FROM app.product_options o JOIN app.attribute_definitions d ON d.company_id = o.company_id AND d.id = o.definition_id
     WHERE o.company_id = c AND o.product_id = p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('value', e.value_id, 'extra', e.price_extra) ORDER BY e.value_id), '[]')
     FROM app.product_value_extras e WHERE e.company_id = c AND e.product_id = p.id)
  FROM app.products p
  LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
  LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
  WHERE p.company_id = c AND p.id = p_product;
END $$;
GRANT EXECUTE ON FUNCTION app.read_item(uuid) TO qayd_app;

-- 9. بطاقة السطر (نسخة 0065): الوحدات الفعّالة فقط (والوحدة المختارة إن أُوقفت بعد ذلك)، بأعلام الشراء والبيع ---
CREATE OR REPLACE FUNCTION app_private.variant_card(p_variant uuid, p_unit uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object('product', p.id, 'code', p.code, 'name', p.name, 'label', v.label, 'baseUnit', p.base_unit,
    'unitName', coalesce(u.unit, p.base_unit), 'factor', coalesce(u.factor, 1), 'tracking', app_private.tracking_of(p), 'expiry', p.track_expiry,
    'units', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', uu.id, 'unit', uu.unit, 'factor', uu.factor, 'buyDefault', uu.buy_default, 'sellDefault', uu.sell_default,
        'canBuy', uu.can_buy, 'canSell', uu.can_sell) ORDER BY uu.factor), '[]')
      FROM app.variant_units uu WHERE uu.company_id = v.company_id AND uu.variant_id = v.id AND (uu.status = 'active' OR uu.id = p_unit)))
  FROM app.product_variants v
  JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
  LEFT JOIN app.variant_units u ON u.company_id = v.company_id AND u.id = p_unit
  WHERE v.company_id = app.company_id() AND v.id = p_variant
$$;

-- 10. قراءة القاموس -----------------------------------------------------------------------------------------
CREATE FUNCTION app.list_unit_names(p_after uuid)
RETURNS TABLE (id uuid, name text, kind text, status text, version integer, uses integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT n.id, n.name, n.kind, n.status, n.version,
    ((SELECT count(*) FROM app.products p WHERE p.company_id = c AND app_private.norm_value(p.base_unit) = app_private.norm_value(n.name))
     + (SELECT count(*) FROM app.variant_units u WHERE u.company_id = c AND u.status = 'active' AND app_private.norm_value(u.unit) = app_private.norm_value(n.name)))::integer
  FROM app.unit_names n WHERE n.company_id = c AND (p_after IS NULL OR n.id > p_after)
  ORDER BY n.id LIMIT 501;
END $$;
GRANT EXECUTE ON FUNCTION app.list_unit_names(uuid) TO qayd_app;

-- 11. الأوامر -----------------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('catalog.set_packaging', 1, 'company', 'do_catalog_set_packaging', 'catalog.manage', 'entity', 'normal', false, false, false, 10, '{product,levels}', true, NULL, NULL, '{}'),
  ('catalog.change_base_unit', 1, 'company', 'do_catalog_change_base_unit', 'catalog.manage', 'entity', 'normal', false, true, false, 1, '{product,unit}', true, NULL, NULL, '{}'),
  ('catalog.add_unit_name', 1, 'company', 'do_catalog_add_unit_name', 'catalog.manage', 'company', 'normal', false, false, false, 1, '{name,kind}', true, NULL, NULL, '{}'),
  ('catalog.set_unit_name_status', 1, 'company', 'do_catalog_set_unit_name_status', 'catalog.manage', 'company', 'normal', false, true, false, 1, '{unit_name,status}', true, NULL, NULL, '{}'),
  ('catalog.set_value_extras', 1, 'company', 'do_catalog_set_value_extras', 'catalog.manage', 'entity', 'normal', false, false, false, 200, '{product,extras}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
