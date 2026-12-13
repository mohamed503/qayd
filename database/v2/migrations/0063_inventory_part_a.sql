-- R6-2 الجزء أ (R6-02-PLAN A1–A4): الباركود الداخلي، وإنشاء الصنف بوحداته، وقراءات تبويب المخزون، ومسودات بضاعة أول المدة.
SET LOCAL ROLE qayd_owner;

-- A1: الباركود الداخلي ------------------------------------------------------------------------------
-- كيان ترقيم مسطح بعرض 9: الرمز EAN-13 = 200 + الرقم + رقم التحقق. العدّاد نفسه فلا فجوة ولا تكرار.
DO $$
BEGIN
  CREATE POLICY migrate_0063 ON app.numbering_defaults FOR ALL TO qayd_owner USING (true) WITH CHECK (true);
  CREATE POLICY migrate_0063 ON app.numbering_schemes FOR ALL TO qayd_owner USING (true) WITH CHECK (true);
  INSERT INTO app.numbering_defaults (entity, level, width) VALUES ('barcode', 1, 9);
  INSERT INTO app.numbering_schemes (company_id, entity, level, width) SELECT c.id, 'barcode', 1, 9 FROM app.companies c ORDER BY c.id;
  DROP POLICY migrate_0063 ON app.numbering_defaults;
  DROP POLICY migrate_0063 ON app.numbering_schemes;
END $$;

CREATE FUNCTION app_private.ean13(p_body text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT p_body || ((10 - (SELECT sum(substr(p_body, i, 1)::integer * CASE WHEN i % 2 = 0 THEN 3 ELSE 1 END) FROM generate_series(1, 12) i) % 10) % 10)::text
$$;

-- رمز لم يُستعمل في الشركة (باركود مكتوب يدوياً قد يطابق رمزاً قادماً، فيُتخطّى).
CREATE FUNCTION app_private.internal_barcode() RETURNS text
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  b text;
BEGIN
  LOOP
    b := app_private.ean13('200' || app_private.next_code(c, 'barcode', '00000000-0000-0000-0000-000000000000', NULL, 1::smallint));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM app.variant_barcodes x WHERE x.company_id = c AND x.barcode = b);
  END LOOP;
  RETURN b;
END $$;

-- المتغير بلا باركود يأخذ رمزاً داخلياً، إلا متغير الخدمة.
CREATE OR REPLACE FUNCTION app_private.add_variant(p_product uuid, p jsonb) RETURNS uuid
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
  IF jsonb_array_length(coalesce(p -> 'barcodes', '[]')) = 0
     AND (SELECT x.kind FROM app.products x WHERE x.company_id = c AND x.id = p_product) <> 'service' THEN
    INSERT INTO app.variant_barcodes (company_id, barcode, variant_id) VALUES (c, app_private.internal_barcode(), v);
  END IF;
  RETURN v;
END $$;

-- A2: الصنف بوحداته في أمر واحد. كل وحدة لكل متغير، ولها رمز داخلي (عدا الخدمة).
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

  INSERT INTO app.products (company_id, id, kind, name, category_id, activity_id, base_unit, price, track_lot, track_expiry, track_serial, valuation, condition, min_shelf_days)
  VALUES (c, v, p ->> 'kind', p ->> 'name', (p ->> 'category')::uuid, a, p ->> 'unit', app_private.money_arg(p -> 'price', 'price'),
    t_lot, t_exp, t_ser, t_val, t_cond, t_min);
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

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET payload_keys = '{kind,name,category,activity,unit,price,options,variants,tracking,units}' WHERE type = 'catalog.create_product';
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- A4: مسودات المخزون (أول المدة الآن). السطور كما أدخلها المستخدم بوحدتها؛ التحويل للأساس عند الترحيل.
CREATE TABLE app.stock_drafts (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('opening')),
  status       text NOT NULL CHECK (status IN ('draft', 'posted')),
  warehouse_id uuid NOT NULL,
  doc_date     date NOT NULL,
  note         text CHECK (char_length(note) BETWEEN 1 AND 300),
  lines        jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) <= 500),
  document_id  uuid,
  created_by   uuid NOT NULL,
  updated_by   uuid NOT NULL,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((status = 'posted') = (document_id IS NOT NULL)),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX stock_drafts_warehouse_idx ON app.stock_drafts (company_id, warehouse_id, id);
CREATE UNIQUE INDEX stock_drafts_document_key ON app.stock_drafts (company_id, document_id) WHERE document_id IS NOT NULL;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.stock_drafts FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_drafts FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'kind', 'created_by', 'created_at');
ALTER TABLE app.stock_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.stock_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.stock_drafts FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- سطور المسودة: الشكل والمراجع فقط. التتبع الناقص والتكلفة الغائبة مسموحان في المسودة، ويُرفضان عند الترحيل.
CREATE FUNCTION app_private.opening_lines(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  x jsonb;
  l jsonb;
  res jsonb := '[]';
  lots jsonb;
  ser jsonb;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,unit,qty,cost,lots,serials}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string'
       OR jsonb_typeof(coalesce(x -> 'lots', '[]')) <> 'array' OR jsonb_typeof(coalesce(x -> 'serials', '[]')) <> 'array'
       OR jsonb_array_length(coalesce(x -> 'serials', '[]')) > 1000 OR jsonb_array_length(coalesce(x -> 'lots', '[]')) > 200
       OR NOT EXISTS (SELECT 1 FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
                      WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid AND pr.kind <> 'service')
       OR (x ->> 'unit' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = (x ->> 'variant')::uuid AND u.id = (x ->> 'unit')::uuid)) THEN
      PERFORM app_private.invalid('lines');
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('lot_no', btrim(e ->> 'lot_no'), 'expiry', (e ->> 'expiry')::date, 'qty', app_private.qty_arg(e -> 'qty', false))), '[]')
    INTO lots FROM jsonb_array_elements(coalesce(x -> 'lots', '[]')) e;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(lots) e WHERE nullif(e ->> 'lot_no', '') IS NULL OR char_length(e ->> 'lot_no') > 64) THEN
      PERFORM app_private.invalid('lots');
    END IF;
    SELECT coalesce(jsonb_agg(btrim(e #>> '{}')), '[]') INTO ser FROM jsonb_array_elements(coalesce(x -> 'serials', '[]')) e;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(x -> 'serials', '[]')) e WHERE jsonb_typeof(e) <> 'string' OR btrim(e #>> '{}') = '' OR char_length(e #>> '{}') > 64) THEN
      PERFORM app_private.invalid('serials');
    END IF;
    l := jsonb_build_object('variant', (x ->> 'variant')::uuid, 'unit', (x ->> 'unit')::uuid, 'qty', app_private.qty_arg(x -> 'qty', false),
      'cost', app_private.money_arg(x -> 'cost', 'lines'), 'lots', lots, 'serials', ser);
    res := res || jsonb_build_array(l);
  END LOOP;
  RETURN res;
END $$;

-- المسودة للتعديل: مسودة أول مدة، بنسختها، ويراها من يعدّل مخزنها.
CREATE FUNCTION app_private.guard_draft(p_draft uuid, p_version jsonb) RETURNS app.stock_drafts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.stock_drafts;
BEGIN
  SELECT * INTO d FROM app.stock_drafts x WHERE x.company_id = app.company_id() AND x.id = p_draft FOR UPDATE;
  IF d.id IS NULL OR NOT app_private.can('inventory.adjust', NULL, d.warehouse_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'draft already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  RETURN d;
END $$;

CREATE FUNCTION app_private.do_stock_draft_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  w uuid := (p ->> 'warehouse')::uuid;
  l jsonb := app_private.opening_lines(coalesce(p -> 'lines', '[]'));
  d app.stock_drafts;
  v_id uuid;
  ver integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.warehouses x WHERE x.company_id = c AND x.id = w) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_stock('inventory.adjust', w, l);
  IF NOT (SELECT x.is_sellable AND x.status = 'active' FROM app.warehouses x WHERE x.company_id = c AND x.id = w) THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  IF p ->> 'draft' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.stock_drafts (company_id, id, kind, status, warehouse_id, doc_date, note, lines, created_by, updated_by)
    VALUES (c, v_id, 'opening', 'draft', w, (p ->> 'date')::date, nullif(btrim(p ->> 'note'), ''), l, app.user_id(), app.user_id())
    RETURNING version INTO ver;
  ELSE
    d := app_private.guard_draft((p ->> 'draft')::uuid, p -> 'version');
    v_id := d.id;
    UPDATE app.stock_drafts x SET warehouse_id = w, doc_date = (p ->> 'date')::date, note = nullif(btrim(p ->> 'note'), ''), lines = l, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_draft_saved', v_id);
  RETURN app_private.res('stock_draft', v_id, ver);
END $$;

CREATE FUNCTION app_private.do_stock_draft_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.stock_drafts;
BEGIN
  d := app_private.guard_draft((p ->> 'draft')::uuid, p -> 'version');
  DELETE FROM app.stock_drafts x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'stock_draft_deleted', d.id);
  RETURN app_private.res('stock_draft', d.id);
END $$;

-- الترحيل: سطور المتغير الواحد تُجمع (دفتر المخزون يقبل سطراً واحداً لكل متغير)، والكمية بالأساس = الكمية × معامل الوحدة،
-- والقيمة = Σ round(الكمية × التكلفة، 3) بلا متوسط مقرّب. تاريخ العملية (occurredAt) يساوي تاريخ المسودة بتوقيت الشركة.
CREATE FUNCTION app_private.do_stock_draft_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.stock_drafts;
  doc uuid := app_private.new_id();
  x jsonb;
  f numeric;
  bq numeric;
  spec boolean;
  acc jsonb := '{}';
  cur jsonb;
  lot jsonb;
  lots jsonb;
  ser jsonb;
  l jsonb := '[]';
  k text;
  op_date date;
  ver integer;
BEGIN
  d := app_private.guard_draft((p ->> 'draft')::uuid, p -> 'version');
  l := app_private.opening_lines(d.lines); -- السطور كما هي اليوم: وحدة حُذفت أو متغير لم يعد صالحاً يُرفض
  IF jsonb_array_length(l) = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  SELECT ((coalesce(o.occurred_at, now())) AT TIME ZONE co.timezone)::date INTO op_date
  FROM app.companies co LEFT JOIN app.operations o ON o.company_id = co.id AND o.operation_id = p_op WHERE co.id = c;
  IF op_date IS DISTINCT FROM d.doc_date THEN
    PERFORM app_private.invalid('date');
  END IF;
  FOR x IN SELECT jsonb_array_elements(l) LOOP
    IF x -> 'cost' = 'null'::jsonb THEN
      PERFORM app_private.invalid('cost');
    END IF;
    f := coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (x ->> 'unit')::uuid), 1);
    bq := (x ->> 'qty')::numeric * f;
    IF round(bq, 3) <> bq THEN
      PERFORM app_private.invalid('lines');
    END IF;
    SELECT pr.track_serial AND pr.valuation = 'specific' INTO spec FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
    WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid;
    k := x ->> 'variant';
    cur := coalesce(acc -> k, jsonb_build_object('qty', 0, 'value', 0, 'lots', '{}'::jsonb, 'serials', '[]'::jsonb));
    lots := cur -> 'lots';
    FOR lot IN SELECT jsonb_array_elements(x -> 'lots') LOOP
      lots := jsonb_set(lots, ARRAY[app_private.norm_lot_no(lot ->> 'lot_no')], jsonb_build_object('lot_no', lot ->> 'lot_no',
        'expiry', coalesce(lots -> app_private.norm_lot_no(lot ->> 'lot_no') -> 'expiry', lot -> 'expiry'),
        'qty', coalesce((lots -> app_private.norm_lot_no(lot ->> 'lot_no') ->> 'qty')::numeric, 0) + (lot ->> 'qty')::numeric));
    END LOOP;
    SELECT coalesce(jsonb_agg(jsonb_build_object('sn', s #>> '{}') || CASE WHEN spec THEN jsonb_build_object('unit_cost', round((x ->> 'cost')::numeric / f, 3)) ELSE '{}' END), '[]')
    INTO ser FROM jsonb_array_elements(x -> 'serials') s;
    acc := jsonb_set(acc, ARRAY[k], jsonb_build_object('qty', (cur ->> 'qty')::numeric + bq,
      'value', (cur ->> 'value')::numeric + round((x ->> 'qty')::numeric * (x ->> 'cost')::numeric, 3),
      'lots', lots, 'serials', (cur -> 'serials') || ser));
  END LOOP;
  l := '[]';
  FOR k, cur IN SELECT e.key, e.value FROM jsonb_each(acc) e ORDER BY e.key LOOP
    l := l || jsonb_build_array(jsonb_build_object('warehouse', d.warehouse_id, 'variant', k, 'qty', cur -> 'qty', 'value', cur -> 'value')
      || CASE WHEN cur -> 'lots' <> '{}'::jsonb THEN jsonb_build_object('lots', (SELECT jsonb_agg(CASE WHEN e.value -> 'expiry' = 'null'::jsonb THEN e.value - 'expiry' ELSE e.value END ORDER BY e.key) FROM jsonb_each(cur -> 'lots') e)) ELSE '{}' END
      || CASE WHEN jsonb_array_length(cur -> 'serials') > 0 THEN jsonb_build_object('serials', cur -> 'serials') ELSE '{}' END);
  END LOOP;
  PERFORM app_private.require_stock('inventory.adjust', d.warehouse_id, l);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(app_private.stock_apply(doc, 'opening', false, l)) r WHERE (r ->> 'seq')::bigint > 1) THEN
    RAISE EXCEPTION 'stock already has movements' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_OPENED';
  END IF;
  PERFORM app_private.stock_document(doc, 'opening', (SELECT w.home_branch_id FROM app.warehouses w WHERE w.company_id = c AND w.id = d.warehouse_id), p_op, NULL);
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_opened', doc);
  UPDATE app.stock_drafts x SET status = 'posted', document_id = doc, updated_by = app.user_id() WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_draft_posted', d.id);
  RETURN app_private.res('stock_draft', d.id, ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('opening_stock.save', 1, 'company', 'do_stock_draft_save', 'inventory.adjust', 'payload', 'normal', false, false, false, 500, '{draft,version,warehouse,date,note,lines}', true, NULL, NULL, '{}'),
  ('opening_stock.delete', 1, 'company', 'do_stock_draft_delete', 'inventory.adjust', 'payload', 'normal', false, false, false, 1, '{draft,version}', true, NULL, NULL, '{}'),
  ('opening_stock.post', 1, 'company', 'do_stock_draft_post', 'inventory.adjust', 'payload', 'normal', false, false, false, 500, '{draft,version,reason}', true, NULL, NULL, '{}');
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
    WHEN p_action IN ('branch_created', 'warehouse_created', 'register_created') THEN left(p_action, -8)
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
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

-- A3: قراءات التبويب -----------------------------------------------------------------------------------
-- نوع التتبع للعرض والفلتر: serial ثم lot ثم none.
CREATE FUNCTION app_private.tracking_of(p app.products) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN p.track_serial THEN 'serial' WHEN p.track_lot THEN 'lot' ELSE 'none' END
$$;

-- الأصناف: بحث بالاسم أو الرقم أو الباركود أو SKU؛ الرصيد مجموع المخازن التي يراها السائل فقط.
CREATE FUNCTION app.list_items(p_q text, p_tracking text, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, base_unit text, price numeric, status text, tracking text,
  variants integer, barcode text, on_hand numeric, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  q text := nullif(lower(btrim(p_q)), '');
  qc text := app_private.norm_code(nullif(btrim(p_q), ''));
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name, p.base_unit, p.price, p.status, app_private.tracking_of(p),
    (SELECT count(*)::integer FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id),
    (SELECT b.barcode FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      WHERE b.company_id = c AND v.product_id = p.id ORDER BY b.unit_id NULLS FIRST, v.id, b.created_at, b.barcode LIMIT 1),
    CASE WHEN p.kind <> 'service' THEN (SELECT coalesce(sum(s.on_hand), 0) FROM app.stock_balances s JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
      WHERE s.company_id = c AND v.product_id = p.id AND app_private.can('inventory.view', NULL, s.warehouse_id, NULL, app_private.activity_list(p.activity_id))) END,
    p.version
  FROM app.products p
  LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
  WHERE p.company_id = c AND (p_after IS NULL OR p.id > p_after)
    AND (p_tracking IS NULL OR app_private.tracking_of(p) = p_tracking)
    AND (q IS NULL OR lower(p.name) LIKE '%' || q || '%' OR p.code = btrim(p_q)
      OR EXISTS (SELECT 1 FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
                 WHERE b.company_id = c AND b.barcode = qc AND v.product_id = p.id)
      OR EXISTS (SELECT 1 FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id AND v.sku = qc))
  ORDER BY p.id LIMIT 101;
END $$;

-- بطاقة الصنف: المتغيرات بوحداتها وباركوداتها، والرصيد لكل مخزن يراه السائل (والقيمة لمن يعدّل المخزن).
CREATE FUNCTION app.read_item(p_product uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, base_unit text, price numeric, status text, tracking jsonb,
  variants jsonb, balances jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name, p.base_unit, p.price, p.status,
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
  WHERE p.company_id = c AND p.id = p_product;
END $$;

-- الأرصدة: صف لكل متغير له رصيد في مخزن يراه السائل، وعمود لكل مخزن مرئي (warehouses).
CREATE FUNCTION app.list_balances(p_q text, p_warehouse uuid, p_after uuid)
RETURNS TABLE (id uuid, product_id uuid, code text, name text, label text, base_unit text, total numeric, warehouses jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  q text := nullif(lower(btrim(p_q)), '');
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT v.id, p.id, p.code, p.name, v.label, p.base_unit, x.total, x.ws
  FROM app.product_variants v
  JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
  CROSS JOIN LATERAL (
    SELECT sum(s.on_hand) AS total, jsonb_agg(jsonb_build_object('warehouse', s.warehouse_id, 'onHand', s.on_hand) ORDER BY s.warehouse_id) AS ws
    FROM app.stock_balances s
    WHERE s.company_id = c AND s.variant_id = v.id AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)
      AND app_private.can('inventory.view', NULL, s.warehouse_id, NULL, app_private.activity_list(p.activity_id))) x
  WHERE v.company_id = c AND x.ws IS NOT NULL AND (p_after IS NULL OR v.id > p_after)
    AND (q IS NULL OR lower(p.name) LIKE '%' || q || '%' OR p.code = btrim(p_q))
  ORDER BY v.id LIMIT 101;
END $$;

-- حركة الأصناف: الأحدث أولاً. المعرّف معرّف المستند وآخر 4 خانات منه رقم السطر (فريد ومرتب زمنياً).
CREATE FUNCTION app_private.movement_key(p_document uuid, p_line smallint) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT overlay(p_document::text PLACING lpad(to_hex(p_line::integer), 4, '0') FROM 33 FOR 4)::uuid
$$;

CREATE FUNCTION app.list_movements(p_variant uuid, p_warehouse uuid, p_type text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, at timestamptz, document_id uuid, number text, type text, type_name text, warehouse_id uuid, warehouse text,
  variant_id uuid, product_id uuid, code text, name text, label text, base_unit text, qty numeric, on_hand_after numeric, value numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tz text := (SELECT x.timezone FROM app.companies x WHERE x.id = c);
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT app_private.movement_key(m.document_id, m.line_no), d.occurred_at, d.id,
    app_private.document_number(d.branch_id, 'stock', d.year, d.no), d.type, t.name, w.id, w.name,
    v.id, p.id, p.code, p.name, v.label, p.base_unit, m.qty_delta, m.on_hand_after,
    CASE WHEN app_private.can('inventory.adjust', NULL, m.warehouse_id, NULL, app_private.activity_list(p.activity_id)) THEN m.value_delta END
  FROM app.stock_movements m
  JOIN app.stock_documents d ON d.company_id = m.company_id AND d.id = m.document_id
  JOIN app.stock_movement_types t ON t.key = d.type
  JOIN app.warehouses w ON w.company_id = m.company_id AND w.id = m.warehouse_id
  JOIN app.product_variants v ON v.company_id = m.company_id AND v.id = m.variant_id
  JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
  WHERE m.company_id = c
    AND (p_variant IS NULL OR m.variant_id = p_variant) AND (p_warehouse IS NULL OR m.warehouse_id = p_warehouse) AND (p_type IS NULL OR d.type = p_type)
    AND (p_from IS NULL OR (d.occurred_at AT TIME ZONE tz)::date >= p_from) AND (p_to IS NULL OR (d.occurred_at AT TIME ZONE tz)::date <= p_to)
    AND (p_after IS NULL OR app_private.movement_key(m.document_id, m.line_no) < p_after)
    AND app_private.can('inventory.view', NULL, m.warehouse_id, NULL, app_private.activity_list(p.activity_id))
  ORDER BY 1 DESC LIMIT 101;
END $$;

-- فواتير أول المدة: المسودات والمرحّلة، الأحدث أولاً، لمن يعدّل مخزنها.
CREATE FUNCTION app.list_opening(p_status text, p_after uuid)
RETURNS TABLE (id uuid, status text, warehouse_id uuid, warehouse text, doc_date date, number text, lines integer, total numeric, note text,
  updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.adjust');
  RETURN QUERY SELECT x.id, x.status, w.id, w.name, x.doc_date,
    CASE WHEN d.id IS NOT NULL THEN app_private.document_number(d.branch_id, 'stock', d.year, d.no) END,
    jsonb_array_length(x.lines),
    (SELECT sum(round((e ->> 'qty')::numeric * (e ->> 'cost')::numeric, 3)) FROM jsonb_array_elements(x.lines) e),
    x.note, x.updated_at, x.version
  FROM app.stock_drafts x
  JOIN app.warehouses w ON w.company_id = x.company_id AND w.id = x.warehouse_id
  LEFT JOIN app.stock_documents d ON d.company_id = x.company_id AND d.id = x.document_id
  WHERE x.company_id = c AND x.kind = 'opening' AND (p_status IS NULL OR x.status = p_status) AND (p_after IS NULL OR x.id < p_after)
    AND app_private.can('inventory.adjust', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

-- الفاتورة بسطورها (اسم الصنف ورقمه ووحدته وتتبعه) وقيدها إن رُحّلت.
CREATE FUNCTION app.read_opening(p_draft uuid)
RETURNS TABLE (id uuid, status text, warehouse_id uuid, warehouse text, doc_date date, note text, number text, document_id uuid, lines jsonb, journal jsonb,
  updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.adjust');
  RETURN QUERY SELECT x.id, x.status, w.id, w.name, x.doc_date, x.note,
    CASE WHEN d.id IS NOT NULL THEN app_private.document_number(d.branch_id, 'stock', d.year, d.no) END, x.document_id,
    (SELECT coalesce(jsonb_agg(e.v || jsonb_build_object('product', p.id, 'code', p.code, 'name', p.name, 'label', v.label, 'baseUnit', p.base_unit,
        'unitName', coalesce(u.unit, p.base_unit), 'factor', coalesce(u.factor, 1), 'tracking', app_private.tracking_of(p), 'expiry', p.track_expiry,
        'units', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', uu.id, 'unit', uu.unit, 'factor', uu.factor) ORDER BY uu.factor), '[]') FROM app.variant_units uu WHERE uu.company_id = c AND uu.variant_id = v.id))
        ORDER BY e.n), '[]')
     FROM jsonb_array_elements(x.lines) WITH ORDINALITY e (v, n)
     JOIN app.product_variants v ON v.company_id = c AND v.id = (e.v ->> 'variant')::uuid
     JOIN app.products p ON p.company_id = c AND p.id = v.product_id
     LEFT JOIN app.variant_units u ON u.company_id = c AND u.id = (e.v ->> 'unit')::uuid),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('number', app_private.document_number(je.branch_id, CASE je.book WHEN 'tax' THEN 'journal_tax' ELSE 'journal' END, je.year, je.no),
        'date', je.entry_date, 'lines', (SELECT jsonb_agg(jsonb_build_object('code', a.code, 'account', a.name, 'amount', jl.amount) ORDER BY jl.line_no)
          FROM app.journal_lines jl JOIN app.accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id WHERE jl.company_id = c AND jl.entry_id = je.id))
        ORDER BY je.entry_seq, je.id), '[]')
     FROM app.journal_entries je WHERE je.company_id = c AND je.source_type = 'stock_document' AND je.source_id = x.document_id),
    x.updated_at, x.version
  FROM app.stock_drafts x
  JOIN app.warehouses w ON w.company_id = x.company_id AND w.id = x.warehouse_id
  LEFT JOIN app.stock_documents d ON d.company_id = x.company_id AND d.id = x.document_id
  WHERE x.company_id = c AND x.id = p_draft AND app_private.can('inventory.adjust', NULL, x.warehouse_id);
END $$;

GRANT EXECUTE ON FUNCTION app.list_items(text, text, uuid), app.read_item(uuid), app.list_balances(text, uuid, uuid),
  app.list_movements(uuid, uuid, text, date, date, uuid), app.list_opening(text, uuid), app.read_opening(uuid) TO qayd_app;
