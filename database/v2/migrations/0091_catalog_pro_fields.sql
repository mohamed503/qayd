-- الكتالوج الاحترافي (R6-4، K10–K12): الحقول المخصصة للصنف، وربطها بعمود اختياري في فاتورة الشراء (cf_<key>) وبالطباعة.
SET LOCAL ROLE qayd_owner;

-- 1. التعريفات على مستوى الشركة (حد 30)، والنوع ثابت بعد التعريف ------------------------------------------
CREATE TABLE app.item_field_definitions (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  key            text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,25}$'),
  name           text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  type           text NOT NULL CHECK (type IN ('text', 'number', 'list', 'date', 'bool')),
  options        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) <= 100),
  invoice_column boolean NOT NULL DEFAULT false,
  print          boolean NOT NULL DEFAULT false,
  position       smallint NOT NULL DEFAULT 100 CHECK (position BETWEEN 0 AND 1000),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version        integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((type = 'list') = (jsonb_array_length(options) > 0))
);
CREATE UNIQUE INDEX item_field_definitions_key ON app.item_field_definitions (company_id, key);
CREATE UNIQUE INDEX item_field_definitions_name ON app.item_field_definitions (company_id, app_private.norm_value(name));
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.item_field_definitions FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.item_field_definitions FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'key', 'type', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.item_field_definitions FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.item_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.item_field_definitions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.item_field_definitions FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 2. القيم على مستوى الصنف: عمود لكل نوع، والمشغّل يفرض أن المملوء عمود النوع وحده، والقائمة من خياراتها -------
CREATE TABLE app.product_field_values (
  company_id   uuid NOT NULL,
  product_id   uuid NOT NULL,
  field_id     uuid NOT NULL,
  value_text   text CHECK (value_text = btrim(value_text) AND char_length(value_text) BETWEEN 1 AND 200),
  value_number numeric(18,6),
  value_date   date,
  value_bool   boolean,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, product_id, field_id),
  FOREIGN KEY (company_id, product_id) REFERENCES app.products (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, field_id) REFERENCES app.item_field_definitions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (num_nonnulls(value_text, value_number, value_date, value_bool) = 1)
);
CREATE INDEX product_field_values_field_idx ON app.product_field_values (company_id, field_id);

CREATE FUNCTION app_private.check_field_value() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.item_field_definitions;
BEGIN
  SELECT * INTO d FROM app.item_field_definitions x WHERE x.company_id = NEW.company_id AND x.id = NEW.field_id;
  IF (CASE d.type WHEN 'number' THEN NEW.value_number IS NULL WHEN 'date' THEN NEW.value_date IS NULL WHEN 'bool' THEN NEW.value_bool IS NULL
       ELSE NEW.value_text IS NULL OR (d.type = 'list' AND NOT d.options ? NEW.value_text) END) THEN
    PERFORM app_private.invalid('value');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.product_field_values FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.product_field_values FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'product_id', 'field_id', 'created_at');
CREATE TRIGGER t30_type BEFORE INSERT OR UPDATE ON app.product_field_values FOR EACH ROW EXECUTE FUNCTION app_private.check_field_value();
ALTER TABLE app.product_field_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.product_field_values FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.product_field_values FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- القيمة للعرض (نص موحّد لكل الأنواع)
CREATE FUNCTION app_private.field_text(v app.product_field_values) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(v.value_text, trim_scale(v.value_number)::text, v.value_date::text, CASE v.value_bool WHEN true THEN 'نعم' WHEN false THEN 'لا' END)
$$;

-- حقول الصنف الفعّالة التي عليها «عمود في الفاتورة» أو «يظهر في الطباعة»: {key: النص}
CREATE FUNCTION app_private.item_cf(p_product uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(d.key, app_private.field_text(v)), '{}')
  FROM app.product_field_values v JOIN app.item_field_definitions d ON d.company_id = v.company_id AND d.id = v.field_id
  WHERE v.company_id = app.company_id() AND v.product_id = p_product AND d.status = 'active' AND (d.invoice_column OR d.print)
$$;

-- قيمة من JSON بنوع الحقل (للأمر والاستيراد): NULL = حذف القيمة. خطأ النوع ⇒ VALIDATION بسبب FIELD_TYPE.
CREATE FUNCTION app_private.field_value_row(p_company uuid, p_product uuid, d app.item_field_definitions, p jsonb) RETURNS app.product_field_values
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.product_field_values;
  t text := CASE WHEN jsonb_typeof(p) = 'string' THEN translate(btrim(p #>> '{}'), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹٫', '01234567890123456789.') WHEN jsonb_typeof(p) IN ('number', 'boolean') THEN p::text END;
BEGIN
  r.company_id := p_company; r.product_id := p_product; r.field_id := d.id;
  IF p IS NULL OR jsonb_typeof(p) = 'null' OR t = '' THEN
    RETURN NULL;
  END IF;
  BEGIN
    CASE d.type
      WHEN 'number' THEN r.value_number := t::numeric;
      WHEN 'date' THEN r.value_date := CASE WHEN t ~ '^\d{4}-\d{2}-\d{2}$' THEN t::date END;
      WHEN 'bool' THEN r.value_bool := CASE WHEN lower(t) IN ('true', '1', 'yes', 'نعم') THEN true WHEN lower(t) IN ('false', '0', 'no', 'لا') THEN false END;
      ELSE r.value_text := CASE WHEN char_length(btrim(p #>> '{}')) <= 200 THEN btrim(p #>> '{}') END;
    END CASE;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format OR numeric_value_out_of_range THEN
    r.value_text := NULL;
  END;
  IF num_nonnulls(r.value_text, r.value_number, r.value_date, r.value_bool) <> 1 OR (d.type = 'list' AND NOT d.options ? r.value_text) THEN
    RAISE EXCEPTION 'invalid value' USING ERRCODE = 'QDVAL', DETAIL = 'value', HINT = 'FIELD_TYPE';
  END IF;
  RETURN r;
END $$;

-- 3. الأوامر --------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.field_options(p jsonb, p_type text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE o jsonb := coalesce(p, '[]');
BEGIN
  IF jsonb_typeof(o) <> 'array' OR jsonb_array_length(o) > 100
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(o) e WHERE jsonb_typeof(e) <> 'string' OR char_length(btrim(e #>> '{}')) NOT BETWEEN 1 AND 60)
     OR (SELECT count(DISTINCT btrim(e #>> '{}')) FROM jsonb_array_elements(o) e) <> jsonb_array_length(o)
     OR (p_type = 'list') <> (jsonb_array_length(o) > 0) THEN
    PERFORM app_private.invalid('options');
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(btrim(e #>> '{}') ORDER BY n), '[]') FROM jsonb_array_elements(o) WITH ORDINALITY AS x (e, n));
END $$;

CREATE FUNCTION app_private.define_item_field(p jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  f uuid := app_private.new_id();
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('item_fields:' || c::text, 0));
  IF (SELECT count(*) FROM app.item_field_definitions d WHERE d.company_id = c) >= 30 THEN
    RAISE EXCEPTION 'field limit' USING ERRCODE = 'QDSTA', DETAIL = 'FIELD_LIMIT';
  END IF;
  IF p ->> 'type' IS NULL OR p ->> 'type' NOT IN ('text', 'number', 'list', 'date', 'bool') THEN
    PERFORM app_private.invalid('type');
  END IF;
  IF EXISTS (SELECT 1 FROM app.item_field_definitions d WHERE d.company_id = c AND (d.key = p ->> 'key' OR app_private.norm_value(d.name) = app_private.norm_value(p ->> 'name'))) THEN
    RAISE EXCEPTION 'field exists' USING ERRCODE = 'QDSTA', DETAIL = 'DUPLICATE_NAME';
  END IF;
  INSERT INTO app.item_field_definitions (company_id, id, key, name, type, options, invoice_column, print, position)
  VALUES (c, f, p ->> 'key', btrim(p ->> 'name'), p ->> 'type', app_private.field_options(p -> 'options', p ->> 'type'),
    coalesce((p ->> 'invoice_column')::boolean, false), coalesce((p ->> 'print')::boolean, false),
    coalesce((SELECT max(d.position) + 1 FROM app.item_field_definitions d WHERE d.company_id = c), 1));
  PERFORM app_private.record_company_event(c, app.user_id(), 'item_field_defined', f);
  RETURN f;
END $$;

CREATE FUNCTION app_private.do_catalog_define_field(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  RETURN app_private.res('item_field', app_private.define_item_field(p), 1);
END $$;

-- الاسم والخيارات (لا يُحذف خيار عليه قيم) والعمود والطباعة والترتيب والحالة؛ الإيقاف يخفي ويُبقي القيم (K12).
CREATE FUNCTION app_private.do_catalog_update_field(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  f uuid := (p ->> 'field')::uuid;
  d app.item_field_definitions;
  o jsonb;
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  SELECT * INTO d FROM app.item_field_definitions x WHERE x.company_id = c AND x.id = f FOR UPDATE;
  IF d.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF d.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  o := CASE WHEN p ? 'options' THEN app_private.field_options(p -> 'options', d.type) ELSE d.options END;
  IF d.type = 'list' AND EXISTS (SELECT 1 FROM app.product_field_values v WHERE v.company_id = c AND v.field_id = f AND NOT o ? v.value_text) THEN
    RAISE EXCEPTION 'option in use' USING ERRCODE = 'QDVAL', DETAIL = 'options', HINT = 'OPTION_IN_USE';
  END IF;
  IF p ? 'name' AND EXISTS (SELECT 1 FROM app.item_field_definitions x WHERE x.company_id = c AND x.id <> f AND app_private.norm_value(x.name) = app_private.norm_value(p ->> 'name')) THEN
    RAISE EXCEPTION 'field exists' USING ERRCODE = 'QDSTA', DETAIL = 'DUPLICATE_NAME';
  END IF;
  UPDATE app.item_field_definitions SET name = coalesce(btrim(p ->> 'name'), name), options = o,
    invoice_column = coalesce((p ->> 'invoice_column')::boolean, invoice_column), print = coalesce((p ->> 'print')::boolean, print),
    position = coalesce((p ->> 'position')::smallint, position), status = coalesce(p ->> 'status', status)
  WHERE company_id = c AND id = f;
  PERFORM app_private.record_company_event(c, app.user_id(), 'item_field_updated', f);
  RETURN app_private.res('item_field', f, d.version + 1);
END $$;

CREATE FUNCTION app_private.do_catalog_set_field_values(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'product')::uuid;
  x jsonb;
  d app.item_field_definitions;
  r app.product_field_values;
BEGIN
  PERFORM app_private.guard_product(v, NULL);
  IF jsonb_typeof(p -> 'values') IS DISTINCT FROM 'array' THEN
    PERFORM app_private.invalid('values');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p -> 'values') LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{field,value}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid('values');
    END IF;
    SELECT * INTO d FROM app.item_field_definitions y WHERE y.company_id = c AND y.id = (x ->> 'field')::uuid;
    IF d.id IS NULL OR d.status <> 'active' THEN
      PERFORM app_private.invalid('field');
    END IF;
    r := app_private.field_value_row(c, v, d, x -> 'value');
    IF r.field_id IS NULL THEN
      DELETE FROM app.product_field_values z WHERE z.company_id = c AND z.product_id = v AND z.field_id = d.id;
    ELSE
      INSERT INTO app.product_field_values (company_id, product_id, field_id, value_text, value_number, value_date, value_bool)
      VALUES (c, v, d.id, r.value_text, r.value_number, r.value_date, r.value_bool)
      ON CONFLICT (company_id, product_id, field_id) DO UPDATE SET value_text = EXCLUDED.value_text, value_number = EXCLUDED.value_number,
        value_date = EXCLUDED.value_date, value_bool = EXCLUDED.value_bool;
    END IF;
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'product_fields_set', v);
  RETURN app_private.res('product', v);
END $$;

-- 4. قراءة التعريفات: الكتالوج أو المشتريات (منتقي الأعمدة ⚙ في الفاتورة) ----------------------------------
CREATE FUNCTION app.list_item_fields(p_after uuid)
RETURNS TABLE (id uuid, key text, name text, type text, options jsonb, invoice_column boolean, print boolean, "position" smallint, status text, uses integer, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{catalog.view,procurement.view,procurement.invoice}') THEN
    PERFORM app_private.require_any('catalog.view');
  END IF;
  RETURN QUERY SELECT d.id, d.key, d.name, d.type, d.options, d.invoice_column, d.print, d.position, d.status,
    (SELECT count(*)::integer FROM app.product_field_values v WHERE v.company_id = c AND v.field_id = d.id), d.version
  FROM app.item_field_definitions d WHERE d.company_id = c AND (p_after IS NULL OR d.id > p_after)
  ORDER BY d.id LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.list_item_fields(uuid) TO qayd_app;

-- 5. قراءة البطاقة: نسخة 0090 + قيم الحقول (كلها، والواجهة تُخفي الموقوف) ------------------------------
DROP FUNCTION app.read_item(uuid);
CREATE FUNCTION app.read_item(p_product uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, category_code text, brand_id uuid, brand text, base_unit text, price numeric, status text, tracking jsonb,
  variants jsonb, balances jsonb, version integer, base_unit_lock text, options jsonb, extras jsonb, fields jsonb)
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
     FROM app.product_value_extras e WHERE e.company_id = c AND e.product_id = p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('field', fv.field_id, 'value', coalesce(to_jsonb(fv.value_text), to_jsonb(fv.value_number), to_jsonb(fv.value_date), to_jsonb(fv.value_bool)),
        'text', app_private.field_text(fv)) ORDER BY fv.field_id), '[]')
     FROM app.product_field_values fv WHERE fv.company_id = c AND fv.product_id = p.id)
  FROM app.products p
  LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
  LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
  WHERE p.company_id = c AND p.id = p_product;
END $$;
GRANT EXECUTE ON FUNCTION app.read_item(uuid) TO qayd_app;

-- 6. قراءة فاتورة الشراء: نسخة 0088 + قيم الحقول المعلَّمة لكل سطر (cf: {المفتاح: النص}) من بطاقة الصنف (K11) ---
CREATE OR REPLACE FUNCTION app.read_purchase_invoice(p_invoice uuid)
RETURNS TABLE (id uuid, status text, number text, branch_id uuid, warehouse_id uuid, supplier_id uuid, supplier_name text, doc_date date, due_date date,
  currency text, rate_basis text, rate numeric, rate_reference text, ref_rate numeric, ref_rate_type text, deviation_pct numeric, supplier_no text,
  settlement text, treasury_id uuid, note text, advances jsonb, draft_rate numeric, lines jsonb, goods_tx numeric, tax_tx numeric, total_tx numeric,
  goods_base numeric, total_base numeric, advance_tx numeric, links jsonb, prev_id uuid, next_id uuid, posted_at timestamptz, reversed_at timestamptz,
  reversal_reason text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_invoices;
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
  SELECT * INTO d FROM app.purchase_invoices x WHERE x.company_id = c AND x.id = p_invoice;
  IF d.id IS NULL OR NOT app_private.can_any('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}', NULL, d.warehouse_id) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT d.id, d.status, CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'purchase_invoice', d.year, d.no) END,
    d.branch_id, d.warehouse_id, d.supplier_id, (SELECT pt.name FROM app.parties pt WHERE pt.company_id = c AND pt.id = d.supplier_id), d.doc_date, d.due_date,
    d.currency, d.rate_basis, d.rate, d.rate_reference, d.ref_rate, d.ref_rate_type, d.deviation_pct, d.supplier_no, d.settlement, d.treasury_id, d.note,
    coalesce(d.body -> 'advances', '[]'), (d.body ->> 'rate')::numeric,
    CASE WHEN d.status = 'draft' THEN
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('product_name', pr.name, 'cf', app_private.item_cf(pr.id), 'label', v.label, 'unit_name', u.unit,
         'factor', coalesce(u.factor, 1), 'base_unit', pr.base_unit, 'track_lot', pr.track_lot, 'track_serial', pr.track_serial) ORDER BY g.n), '[]')
       FROM jsonb_array_elements(coalesce(d.body -> 'lines', '[]')) WITH ORDINALITY AS g (e, n)
       LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = (g.e ->> 'variant')::uuid
       LEFT JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = c AND u.id = (g.e ->> 'unit')::uuid)
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'variant', l.variant_id, 'unit', l.unit_id, 'qty', l.qty, 'bonus', l.bonus_qty,
         'price', l.price, 'discount', l.discount, 'tax', l.tax, 'net', l.net_tx, 'value_base', l.value_base, 'warehouse', l.warehouse_id, 'note', l.note,
         'receipt', l.receipt_id, 'receipt_line', l.receipt_line_no, 'price_deviation_pct', l.price_deviation_pct, 'match_override_reason', l.match_override_reason,
         'returned_qty', coalesce((SELECT sum(rl.qty) FROM app.purchase_return_lines rl JOIN app.purchase_returns pr2 ON pr2.company_id = rl.company_id AND pr2.id = rl.return_id
            WHERE rl.company_id = c AND rl.invoice_id = d.id AND rl.invoice_line_no = l.line_no AND pr2.status = 'posted'), 0),
         'product_name', pr.name, 'cf', app_private.item_cf(pr.id), 'label', v.label, 'unit_name', u.unit, 'factor', l.factor, 'base_unit', pr.base_unit,
         'track_lot', pr.track_lot, 'track_serial', pr.track_serial) ORDER BY l.line_no), '[]')
       FROM app.purchase_invoice_lines l
       JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
       JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = l.company_id AND u.id = l.unit_id
       WHERE l.company_id = c AND l.invoice_id = d.id)
    END,
    d.goods_tx, d.tax_tx, d.total_tx, d.goods_base, d.total_base, d.advance_tx,
    jsonb_build_object(
      'entries', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'kind', j.kind, 'event', j.event_key) ORDER BY j.entry_seq), '[]')
                  FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = d.id),
      'payment', d.payment_id,
      'stock_document', d.stock_document_id,
      'reversal_stock_document', d.reversal_stock_document_id,
      'variance_stock_document', d.variance_stock_document_id,
      'receipts', (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('id', gr.id, 'number', app_private.document_number(gr.branch_id, 'purchase_receipt', gr.year, gr.no), 'status', gr.status)), '[]')
                   FROM app.purchase_invoice_lines il JOIN app.purchase_receipts gr ON gr.company_id = il.company_id AND gr.id = il.receipt_id
                   WHERE il.company_id = c AND il.invoice_id = d.id AND il.receipt_id IS NOT NULL),
      'landed_costs', (SELECT count(*)::int FROM app.landed_cost_invoices lci JOIN app.landed_costs lc ON lc.company_id = lci.company_id AND lc.id = lci.landed_cost_id
                       WHERE lci.company_id = c AND lci.invoice_id = d.id AND lc.status <> 'reversed'),
      'landed_cost_list', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', lc.id, 'number', CASE WHEN lc.no IS NOT NULL THEN app_private.document_number(lc.branch_id, 'landed_cost', lc.year, lc.no) END, 'status', lc.status, 'total_base', lc.total_base) ORDER BY lc.id DESC), '[]')
                           FROM app.landed_cost_invoices lci JOIN app.landed_costs lc ON lc.company_id = lci.company_id AND lc.id = lci.landed_cost_id
                           WHERE lci.company_id = c AND lci.invoice_id = d.id),
      'returns', (SELECT count(*)::int FROM app.purchase_returns pr WHERE pr.company_id = c AND pr.invoice_id = d.id AND pr.status <> 'reversed'),
      'return_list', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'number', CASE WHEN pr.no IS NOT NULL THEN app_private.document_number(pr.branch_id, 'purchase_return', pr.year, pr.no) END, 'status', pr.status, 'total_tx', pr.total_tx) ORDER BY pr.id DESC), '[]')
                      FROM app.purchase_returns pr WHERE pr.company_id = c AND pr.invoice_id = d.id)),
    (SELECT x.id FROM app.purchase_invoices x WHERE x.company_id = c AND x.id > d.id AND app_private.can_any('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_invoices x WHERE x.company_id = c AND x.id < d.id AND app_private.can_any('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

-- 7. الأوامر ---------------------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('catalog.define_field', 1, 'company', 'do_catalog_define_field', 'catalog.manage', 'company', 'normal', false, false, false, 100, '{key,name,type,options,invoice_column,print}', true, NULL, NULL, '{}'),
  ('catalog.update_field', 1, 'company', 'do_catalog_update_field', 'catalog.manage', 'company', 'normal', false, true, false, 100, '{field,name,options,invoice_column,print,position,status}', true, NULL, NULL, '{}'),
  ('catalog.set_field_values', 1, 'company', 'do_catalog_set_field_values', 'catalog.manage', 'entity', 'normal', false, false, false, 30, '{product,values}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
