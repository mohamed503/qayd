-- الكتالوج الاحترافي (R6-4، K14–K17): الاستيراد الذكي. المتصفح يقرأ الملف ويطابق الأعمدة، ويرسل صفوفاً مطبّعة؛
-- catalog.import_preview يفحصها بلا كتابة ويعيد العدّادات والأخطاء برقم الصف والبصمة، وcatalog.import يعيد الفحص ويكتب كل شيء أو لا شيء.
SET LOCAL ROLE qayd_owner;

-- 1. حد القوائم في الأمر: 5,000 صف للاستيراد (كان 500 لكل الأوامر) ------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.command_types DROP CONSTRAINT command_types_max_lines_check;
ALTER TABLE app.command_types ADD CONSTRAINT command_types_max_lines_check CHECK (max_lines BETWEEN 1 AND 5000);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 2. آخر مطابقة أعمدة للشركة (K15) ---------------------------------------------------------------------------
CREATE TABLE app.catalog_import_mappings (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  mapping    jsonb NOT NULL CHECK (jsonb_typeof(mapping) = 'object' AND pg_column_size(mapping) <= 16384),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id)
);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.catalog_import_mappings FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.catalog_import_mappings FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.catalog_import_mappings FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.catalog_import_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.catalog_import_mappings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.catalog_import_mappings FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE FUNCTION app.read_import_mapping()
RETURNS TABLE (id uuid, mapping jsonb, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  -- صف واحد دائماً: بلا مطابقة محفوظة يعود mapping فارغاً (المعرّف = الشركة)
  RETURN QUERY SELECT coalesce(m.id, app.company_id()), coalesce(m.mapping, '{}'::jsonb), m.updated_at
  FROM (SELECT 1) o LEFT JOIN app.catalog_import_mappings m ON m.company_id = app.company_id();
END $$;
GRANT EXECUTE ON FUNCTION app.read_import_mapping() TO qayd_app;

-- 3. قيمة الحقل بلا رمي (للمعاينة): NULL = سليمة أو فارغة، وإلا سبب الخطأ -----------------------------------------
CREATE FUNCTION app_private.field_value_problem(p_company uuid, d app.item_field_definitions, p jsonb) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.field_value_row(p_company, NULL, d, p);
  RETURN NULL;
EXCEPTION WHEN SQLSTATE 'QDVAL' THEN
  RETURN 'FIELD_TYPE';
END $$;

-- 4. المحرك الواحد للمعاينة والحفظ ------------------------------------------------------------------------------
-- الصف: {row, name, barcode, sku, unit, price, cost, attrs {اسم السمة: القيمة}, packs [{unit, contains, barcode, price}], fields {المفتاح: القيمة}}.
-- الصفوف بالاسم نفسه (مطبّعاً) صنف واحد بمتغيراته (السمات)، والتعبئة والحقول والوحدة الأساسية من أول صف فيه.
-- الموجود (باركود أو SKU أو اسم صنف قائم) يُتجاهل كله ويُعرض «موجود» (K17)؛ ولا كميات؛ والتكلفة مرجعية بمصدر «استيراد ملف».
-- jit = off: تقديرات دوال jsonb المرتفعة تُشغّل ترجمة JIT تكلّف ثانية في كل استدعاء ولا تفيد هنا.
CREATE FUNCTION app_private.catalog_import(p jsonb, p_write boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp SET jit = off AS $$
DECLARE
  c uuid := app.company_id();
  rows jsonb := p -> 'rows';
  nf jsonb := coalesce(p -> 'new_fields', '[]');
  kind text := coalesce(p ->> 'kind', 'goods');
  act uuid := (p ->> 'activity')::uuid;
  nr jsonb;
  errs jsonb;
  ex jsonb;
  exk jsonb;
  groups jsonb;
  fp text;
  defs jsonb;
  x jsonb;
  g record;
  rc record;
  k integer;
  prod uuid;
  var uuid;
  u uuid;
  vals uuid[];
  dfn uuid;
  fdef app.item_field_definitions;
  fr app.product_field_values;
  n_products integer := 0;
  n_variants integer := 0;
  n_packs integer := 0;
  n_attrs integer;
  n_values integer;
BEGIN
  PERFORM app_private.require('catalog.manage', NULL, NULL, NULL, app_private.activity_list(act));
  IF kind NOT IN ('goods', 'material', 'service') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF jsonb_typeof(rows) IS DISTINCT FROM 'array' OR jsonb_array_length(rows) NOT BETWEEN 1 AND 5000
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(rows) e WHERE jsonb_typeof(e) <> 'object'
       OR (e - '{row,name,barcode,sku,unit,price,cost,attrs,packs,fields}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(e -> 'row') <> 'number'
       OR jsonb_typeof(coalesce(e -> 'attrs', '{}')) <> 'object' OR jsonb_typeof(coalesce(e -> 'fields', '{}')) <> 'object'
       OR jsonb_typeof(coalesce(e -> 'packs', '[]')) <> 'array' OR jsonb_array_length(coalesce(e -> 'packs', '[]')) > 5
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(e -> 'packs', '[]')) k2 WHERE jsonb_typeof(k2) <> 'object' OR (k2 - '{unit,contains,barcode,price}'::text[]) <> '{}'::jsonb)) THEN
    PERFORM app_private.invalid('rows');
  END IF;
  IF jsonb_typeof(nf) <> 'array' OR jsonb_array_length(nf) > 30
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(nf) e WHERE jsonb_typeof(e) <> 'object' OR (e - '{key,name,type,options}'::text[]) <> '{}'::jsonb
       OR coalesce(e ->> 'key', '') !~ '^[a-z][a-z0-9_]{1,25}$' OR coalesce(e ->> 'type', '') NOT IN ('text', 'number', 'list', 'date', 'bool')
       OR char_length(btrim(coalesce(e ->> 'name', ''))) NOT BETWEEN 1 AND 60) THEN
    PERFORM app_private.invalid('new_fields');
  END IF;

  -- تعريفات الحقول المتاحة: القائمة الفعّالة + الجديدة (بلا معرّف بعد)
  SELECT coalesce(jsonb_object_agg(z.key, z.d), '{}') INTO defs FROM (
    SELECT d.key, to_jsonb(d) AS d FROM app.item_field_definitions d WHERE d.company_id = c AND d.status = 'active'
    UNION ALL
    SELECT e ->> 'key', jsonb_build_object('key', e ->> 'key', 'name', btrim(e ->> 'name'), 'type', e ->> 'type', 'options', app_private.field_options(e -> 'options', e ->> 'type'), 'company_id', c)
    FROM jsonb_array_elements(nf) e
    WHERE NOT EXISTS (SELECT 1 FROM app.item_field_definitions d WHERE d.company_id = c AND d.key = e ->> 'key')) z;

  -- الصفوف مطبّعة
  SELECT jsonb_agg(jsonb_build_object(
      'n', (e ->> 'row')::integer, 'i', i,
      'name', nullif(btrim(e ->> 'name'), ''), 'key', app_private.norm_value(nullif(btrim(e ->> 'name'), '')),
      'barcode_raw', nullif(btrim(e ->> 'barcode'), ''), 'barcode', app_private.norm_code(nullif(btrim(e ->> 'barcode'), '')),
      'sku_raw', nullif(btrim(e ->> 'sku'), ''), 'sku', app_private.norm_code(nullif(btrim(e ->> 'sku'), '')),
      'unit_raw', nullif(btrim(e ->> 'unit'), ''), 'unit', app_private.unit_in_dictionary(coalesce(nullif(btrim(e ->> 'unit'), ''), 'قطعة')),
      'price', e -> 'price', 'cost', e -> 'cost',
      'attrs', (SELECT coalesce(jsonb_object_agg(btrim(a.key), btrim(a.value #>> '{}')), '{}') FROM jsonb_each(coalesce(e -> 'attrs', '{}')) a
                WHERE nullif(btrim(a.value #>> '{}'), '') IS NOT NULL AND jsonb_typeof(a.value) IN ('string', 'number')),
      'combo', (SELECT coalesce(string_agg(app_private.norm_value(a.key) || '=' || app_private.norm_value(a.value #>> '{}'), '|' ORDER BY app_private.norm_value(a.key)), '')
                FROM jsonb_each(coalesce(e -> 'attrs', '{}')) a WHERE nullif(btrim(a.value #>> '{}'), '') IS NOT NULL AND jsonb_typeof(a.value) IN ('string', 'number')),
      'packs', (SELECT coalesce(jsonb_agg(jsonb_build_object('unit_raw', btrim(k2 ->> 'unit'), 'unit', app_private.unit_in_dictionary(btrim(k2 ->> 'unit')),
                  'contains', k2 -> 'contains', 'barcode_raw', nullif(btrim(k2 ->> 'barcode'), ''), 'barcode', app_private.norm_code(nullif(btrim(k2 ->> 'barcode'), '')),
                  'price', k2 -> 'price') ORDER BY j), '[]') FROM jsonb_array_elements(coalesce(e -> 'packs', '[]')) WITH ORDINALITY AS pk (k2, j)),
      'ps', (SELECT coalesce(jsonb_agg(jsonb_build_array(app_private.norm_value(btrim(k2 ->> 'unit')), k2 -> 'contains') ORDER BY j), '[]')
             FROM jsonb_array_elements(coalesce(e -> 'packs', '[]')) WITH ORDINALITY AS pk (k2, j)),
      'fields', coalesce(e -> 'fields', '{}')) ORDER BY i)
  INTO nr FROM jsonb_array_elements(rows) WITH ORDINALITY AS t (e, i);

  -- الأخطاء برقم الصف
  WITH rw AS (SELECT e AS r FROM jsonb_array_elements(nr) e),
  bc AS (
    SELECT (r ->> 'n')::int AS n, (r ->> 'i')::int AS i, 0 AS j, r ->> 'barcode' AS b FROM rw WHERE r ->> 'barcode' IS NOT NULL
    UNION ALL
    SELECT (r ->> 'n')::int, (r ->> 'i')::int, j::int, k2 ->> 'barcode' FROM rw, jsonb_array_elements(r -> 'packs') WITH ORDINALITY AS pk (k2, j) WHERE k2 ->> 'barcode' IS NOT NULL),
  grp AS (SELECT r ->> 'key' AS key, min((r ->> 'i')::int) AS first, count(*) AS cnt FROM rw WHERE r ->> 'key' IS NOT NULL GROUP BY 1),
  ak AS (SELECT DISTINCT r ->> 'key' AS key, a.key AS attr FROM rw, jsonb_object_keys(r -> 'attrs') a (key) WHERE r ->> 'key' IS NOT NULL),
  firstp AS (SELECT grp.key, rw.r -> 'ps' AS ps FROM grp JOIN rw ON (rw.r ->> 'i')::int = grp.first),
  e AS (
    SELECT (r ->> 'n')::int AS n, 'EMPTY_NAME' AS reason, NULL::text AS detail FROM rw WHERE r ->> 'name' IS NULL OR char_length(r ->> 'name') > 160
    UNION ALL SELECT (r ->> 'n')::int, 'BAD_BARCODE', r ->> 'barcode_raw' FROM rw WHERE r ->> 'barcode_raw' IS NOT NULL AND r ->> 'barcode' IS NULL
    UNION ALL SELECT (r ->> 'n')::int, 'BAD_BARCODE', k2 ->> 'barcode_raw' FROM rw, jsonb_array_elements(r -> 'packs') k2 WHERE k2 ->> 'barcode_raw' IS NOT NULL AND k2 ->> 'barcode' IS NULL
    UNION ALL SELECT (r ->> 'n')::int, 'BAD_SKU', r ->> 'sku_raw' FROM rw WHERE r ->> 'sku_raw' IS NOT NULL AND r ->> 'sku' IS NULL
    UNION ALL SELECT (r ->> 'n')::int, 'BAD_PRICE', r ->> 'price' FROM rw
      WHERE jsonb_typeof(r -> 'price') IS NOT NULL AND jsonb_typeof(r -> 'price') <> 'null'
        AND (jsonb_typeof(r -> 'price') <> 'number' OR (r ->> 'price')::numeric < 0 OR (r ->> 'price')::numeric > 99999999999.999 OR round((r ->> 'price')::numeric, 3) <> (r ->> 'price')::numeric)
    UNION ALL SELECT (r ->> 'n')::int, 'BAD_COST', r ->> 'cost' FROM rw
      WHERE jsonb_typeof(r -> 'cost') IS NOT NULL AND jsonb_typeof(r -> 'cost') <> 'null'
        AND (jsonb_typeof(r -> 'cost') <> 'number' OR (r ->> 'cost')::numeric < 0 OR (r ->> 'cost')::numeric > 99999999999.999 OR round((r ->> 'cost')::numeric, 3) <> (r ->> 'cost')::numeric)
    UNION ALL SELECT (r ->> 'n')::int, 'UNKNOWN_UNIT', r ->> 'unit_raw' FROM rw WHERE r ->> 'unit' IS NULL
    UNION ALL SELECT (r ->> 'n')::int, 'UNKNOWN_UNIT', k2 ->> 'unit_raw' FROM rw, jsonb_array_elements(r -> 'packs') k2 WHERE k2 ->> 'unit' IS NULL
    UNION ALL SELECT (r ->> 'n')::int, 'BAD_PACK', k2 ->> 'unit' FROM rw, jsonb_array_elements(r -> 'packs') k2
      WHERE k2 ->> 'unit' IS NOT NULL AND (app_private.norm_value(k2 ->> 'unit') = app_private.norm_value(r ->> 'unit')
        OR (SELECT count(*) FROM jsonb_array_elements(r -> 'packs') k3 WHERE app_private.norm_value(k3 ->> 'unit') = app_private.norm_value(k2 ->> 'unit')) > 1)
    UNION ALL SELECT (r ->> 'n')::int, 'BAD_FACTOR', k2 ->> 'unit' FROM rw, jsonb_array_elements(r -> 'packs') k2
      WHERE jsonb_typeof(k2 -> 'contains') IS DISTINCT FROM 'number' OR (k2 ->> 'contains')::numeric <= 0 OR (k2 ->> 'contains')::numeric = 1
        OR (k2 ->> 'contains')::numeric > 99999999999.999 OR round((k2 ->> 'contains')::numeric, 3) <> (k2 ->> 'contains')::numeric
    UNION ALL SELECT (r ->> 'n')::int, 'BAD_PRICE', k2 ->> 'price' FROM rw, jsonb_array_elements(r -> 'packs') k2
      WHERE jsonb_typeof(k2 -> 'price') IS NOT NULL AND jsonb_typeof(k2 -> 'price') <> 'null'
        AND (jsonb_typeof(k2 -> 'price') <> 'number' OR (k2 ->> 'price')::numeric < 0 OR (k2 ->> 'price')::numeric > 99999999999.999 OR round((k2 ->> 'price')::numeric, 3) <> (k2 ->> 'price')::numeric)
    UNION ALL SELECT x2.n, 'DUPLICATE_BARCODE', x2.b FROM (SELECT bc.*, row_number() OVER (PARTITION BY bc.b ORDER BY bc.i, bc.j) AS k FROM bc) x2 WHERE x2.k > 1
    UNION ALL SELECT x2.n, 'DUPLICATE_SKU', x2.s FROM (SELECT (r ->> 'n')::int AS n, lower(r ->> 'sku') AS s, row_number() OVER (PARTITION BY lower(r ->> 'sku') ORDER BY (r ->> 'i')::int) AS k
      FROM rw WHERE r ->> 'sku' IS NOT NULL) x2 WHERE x2.k > 1
    UNION ALL SELECT (r ->> 'n')::int, 'ATTRIBUTE_TOO_LONG', a.key FROM rw, jsonb_each_text(r -> 'attrs') a WHERE char_length(a.value) > 60 OR char_length(a.key) > 60
    UNION ALL SELECT x2.n, 'DUPLICATE_ROW', x2.name FROM (SELECT (r ->> 'n')::int AS n, r ->> 'name' AS name,
      row_number() OVER (PARTITION BY r ->> 'key', r ->> 'combo' ORDER BY (r ->> 'i')::int) AS k FROM rw WHERE r ->> 'key' IS NOT NULL) x2 WHERE x2.k > 1
    UNION ALL SELECT (rw.r ->> 'n')::int, 'MISSING_ATTRIBUTE', ak.attr FROM rw JOIN ak ON ak.key = rw.r ->> 'key' WHERE NOT (rw.r -> 'attrs') ? ak.attr
    UNION ALL SELECT (rw.r ->> 'n')::int, 'TOO_MANY_VARIANTS', grp.cnt::text FROM rw JOIN grp ON grp.key = rw.r ->> 'key' WHERE grp.cnt > 200 AND (rw.r ->> 'i')::int = grp.first
    UNION ALL SELECT (rw.r ->> 'n')::int, 'PACK_MISMATCH', NULL FROM rw JOIN firstp ON firstp.key = rw.r ->> 'key' WHERE rw.r -> 'ps' <> firstp.ps
    UNION ALL SELECT (r ->> 'n')::int, 'UNKNOWN_FIELD', fk.key FROM rw, jsonb_each(r -> 'fields') fk WHERE NOT defs ? fk.key
    UNION ALL SELECT (r ->> 'n')::int, pr.problem, fk.key FROM rw, jsonb_each(r -> 'fields') fk,
      LATERAL (SELECT app_private.field_value_problem(c, jsonb_populate_record(NULL::app.item_field_definitions, defs -> fk.key), fk.value) AS problem) pr
      WHERE defs ? fk.key AND pr.problem IS NOT NULL)
  SELECT coalesce(jsonb_agg(jsonb_build_object('row', e.n, 'reason', e.reason, 'detail', e.detail) ORDER BY e.n, e.reason, e.detail), '[]') INTO errs FROM e;

  -- الموجود: كل صنف (مجموعة) فيه باركود أو SKU أو اسم قائم يُتجاهل كله (ربط بالجملة لا بحث لكل صف)
  WITH rw AS (SELECT e AS r FROM jsonb_array_elements(nr) e WHERE e ->> 'key' IS NOT NULL),
  codes AS (
    SELECT rw.r ->> 'key' AS key, rw.r ->> 'barcode' AS b FROM rw WHERE rw.r ->> 'barcode' IS NOT NULL
    UNION ALL SELECT rw.r ->> 'key', k2 ->> 'barcode' FROM rw, jsonb_array_elements(rw.r -> 'packs') k2 WHERE k2 ->> 'barcode' IS NOT NULL),
  names AS (SELECT DISTINCT app_private.norm_value(p2.name) AS key FROM app.products p2 WHERE p2.company_id = c),
  hit AS (
    SELECT codes.key FROM codes JOIN app.variant_barcodes b ON b.company_id = c AND b.barcode = codes.b
    UNION SELECT rw.r ->> 'key' FROM rw JOIN app.product_variants v ON v.company_id = c AND v.sku IS NOT NULL AND lower(v.sku) = lower(rw.r ->> 'sku')
    UNION SELECT rw.r ->> 'key' FROM rw JOIN names ON names.key = rw.r ->> 'key')
  SELECT coalesce(jsonb_object_agg(hit.key, true), '{}') INTO exk FROM hit;
  SELECT coalesce(jsonb_agg((e ->> 'n')::int ORDER BY (e ->> 'i')::int), '[]') INTO ex FROM jsonb_array_elements(nr) e WHERE exk ? (e ->> 'key');

  -- العدّادات لما سيُكتب
  SELECT coalesce(jsonb_agg(jsonb_build_object('key', z.key, 'rows', z.rows) ORDER BY z.first), '[]') INTO groups FROM (
    SELECT e ->> 'key' AS key, min((e ->> 'i')::int) AS first, jsonb_agg(e ORDER BY (e ->> 'i')::int) AS rows
    FROM jsonb_array_elements(nr) e WHERE e ->> 'key' IS NOT NULL AND NOT exk ? (e ->> 'key') GROUP BY 1) z;
  SELECT count(DISTINCT app_private.norm_value(a.key)) INTO n_attrs FROM jsonb_array_elements(groups) gq, jsonb_array_elements(gq -> 'rows') e, jsonb_each(e -> 'attrs') a
  WHERE NOT EXISTS (SELECT 1 FROM app.attribute_definitions d WHERE d.company_id = c AND app_private.norm_value(d.name) = app_private.norm_value(a.key));
  SELECT count(DISTINCT app_private.norm_value(a.key) || '=' || app_private.norm_value(a.value #>> '{}')) INTO n_values
  FROM jsonb_array_elements(groups) gq, jsonb_array_elements(gq -> 'rows') e, jsonb_each(e -> 'attrs') a
  WHERE NOT EXISTS (SELECT 1 FROM app.attribute_definitions d JOIN app.attribute_values av ON av.company_id = d.company_id AND av.definition_id = d.id
    WHERE d.company_id = c AND app_private.norm_value(d.name) = app_private.norm_value(a.key) AND av.normalized = app_private.norm_value(a.value #>> '{}'));
  SELECT count(*), coalesce(sum(jsonb_array_length(gq -> 'rows')), 0), coalesce(sum(jsonb_array_length(gq -> 'rows' -> 0 -> 'packs')), 0)
  INTO n_products, n_variants, n_packs FROM jsonb_array_elements(groups) gq;

  fp := md5((p - '{fingerprint,mapping}'::text[])::text);

  IF NOT p_write THEN
    RETURN jsonb_build_object('fingerprint', fp, 'errors', errs, 'exists', ex,
      'counts', jsonb_build_object('rows', jsonb_array_length(rows), 'products', n_products, 'variants', n_variants, 'packs', n_packs,
        'new_fields', (SELECT count(*) FROM jsonb_array_elements(nf) e WHERE NOT EXISTS (SELECT 1 FROM app.item_field_definitions d WHERE d.company_id = c AND d.key = e ->> 'key')),
        'new_attributes', n_attrs, 'new_values', n_values, 'exists', jsonb_array_length(ex), 'errors', jsonb_array_length(errs)));
  END IF;

  -- الحفظ: البصمة نفسها وبلا أخطاء، ثم كل شيء في المعاملة الواحدة
  IF p ->> 'fingerprint' IS DISTINCT FROM fp THEN
    RAISE EXCEPTION 'import changed' USING ERRCODE = 'QDSTA', DETAIL = 'IMPORT_CHANGED';
  END IF;
  IF jsonb_array_length(errs) > 0 THEN
    RAISE EXCEPTION 'import has errors' USING ERRCODE = 'QDSTA', DETAIL = 'IMPORT_HAS_ERRORS';
  END IF;
  FOR x IN SELECT e FROM jsonb_array_elements(nf) e WHERE NOT EXISTS (SELECT 1 FROM app.item_field_definitions d WHERE d.company_id = c AND d.key = e ->> 'key') LOOP
    PERFORM app_private.define_item_field(x);
  END LOOP;
  -- السمات والقيم الجديدة (المفتاح من بصمة الاسم)
  FOR rc IN SELECT DISTINCT ON (app_private.norm_value(a.key)) a.key AS name, app_private.norm_value(a.key) AS nk
    FROM jsonb_array_elements(groups) gq, jsonb_array_elements(gq -> 'rows') e, jsonb_each(e -> 'attrs') a ORDER BY app_private.norm_value(a.key), a.key LOOP
    IF NOT EXISTS (SELECT 1 FROM app.attribute_definitions d WHERE d.company_id = c AND app_private.norm_value(d.name) = rc.nk) THEN
      INSERT INTO app.attribute_definitions (company_id, id, key, name) VALUES (c, app_private.new_id(), 'attr_' || left(md5(rc.nk), 12), rc.name);
    END IF;
  END LOOP;
  FOR rc IN SELECT DISTINCT ON (app_private.norm_value(a.key), app_private.norm_value(a.value #>> '{}')) app_private.norm_value(a.key) AS nk, a.value #>> '{}' AS val
    FROM jsonb_array_elements(groups) gq, jsonb_array_elements(gq -> 'rows') e, jsonb_each(e -> 'attrs') a
    ORDER BY app_private.norm_value(a.key), app_private.norm_value(a.value #>> '{}'), a.value #>> '{}' LOOP
    SELECT d.id INTO dfn FROM app.attribute_definitions d WHERE d.company_id = c AND app_private.norm_value(d.name) = rc.nk ORDER BY d.id LIMIT 1;
    IF NOT EXISTS (SELECT 1 FROM app.attribute_values av WHERE av.company_id = c AND av.definition_id = dfn AND av.normalized = app_private.norm_value(rc.val)) THEN
      INSERT INTO app.attribute_values (company_id, id, definition_id, value) VALUES (c, app_private.new_id(), dfn, rc.val);
    END IF;
  END LOOP;

  FOR g IN SELECT gq AS v FROM jsonb_array_elements(groups) gq LOOP
    x := g.v -> 'rows' -> 0;
    prod := app_private.new_id();
    INSERT INTO app.products (company_id, id, kind, name, activity_id, base_unit, price)
    VALUES (c, prod, kind, x ->> 'name', act, x ->> 'unit', (x ->> 'price')::numeric);
    k := 0;
    FOR rc IN SELECT DISTINCT ON (app_private.norm_value(a.key)) d.id FROM jsonb_each(x -> 'attrs') a
      JOIN app.attribute_definitions d ON d.company_id = c AND app_private.norm_value(d.name) = app_private.norm_value(a.key)
      ORDER BY app_private.norm_value(a.key), d.id LOOP
      k := k + 1;
      INSERT INTO app.product_options (company_id, product_id, definition_id, position) VALUES (c, prod, rc.id, k);
    END LOOP;
    FOR rc IN SELECT e AS v FROM jsonb_array_elements(g.v -> 'rows') e LOOP
      SELECT coalesce(array_agg(av.id), '{}') INTO vals FROM jsonb_each(rc.v -> 'attrs') a
      JOIN app.attribute_definitions d ON d.company_id = c AND app_private.norm_value(d.name) = app_private.norm_value(a.key)
      JOIN app.attribute_values av ON av.company_id = c AND av.definition_id = d.id AND av.normalized = app_private.norm_value(a.value #>> '{}');
      var := app_private.add_variant(prod, jsonb_strip_nulls(jsonb_build_object('values', to_jsonb(vals), 'sku', rc.v ->> 'sku', 'price', rc.v -> 'price',
        'barcodes', CASE WHEN rc.v ->> 'barcode' IS NOT NULL THEN jsonb_build_array(rc.v ->> 'barcode') END)));
      k := 0;
      FOR x IN SELECT e2 FROM jsonb_array_elements(g.v -> 'rows' -> 0 -> 'packs') e2 LOOP
        k := k + 1;
        u := app_private.new_id();
        INSERT INTO app.variant_units (company_id, id, variant_id, unit, factor, price, contains, position)
        VALUES (c, u, var, x ->> 'unit', (x ->> 'contains')::numeric, (x ->> 'price')::numeric, (x ->> 'contains')::numeric, k);
        IF kind <> 'service' THEN
          INSERT INTO app.variant_barcodes (company_id, barcode, variant_id, unit_id)
          VALUES (c, coalesce(rc.v -> 'packs' -> (k - 1) ->> 'barcode', app_private.internal_barcode()), var, u);
        END IF;
      END LOOP;
      IF jsonb_typeof(rc.v -> 'cost') = 'number' THEN
        INSERT INTO app.variant_reference_costs (company_id, id, variant_id, cost, source, set_by)
        VALUES (c, app_private.new_id(), var, (rc.v ->> 'cost')::numeric, 'استيراد ملف', app.user_id());
      END IF;
    END LOOP;
    FOR rc IN SELECT f.key, f.value FROM jsonb_each(g.v -> 'rows' -> 0 -> 'fields') f LOOP
      SELECT * INTO fdef FROM app.item_field_definitions d WHERE d.company_id = c AND d.key = rc.key;
      fr := app_private.field_value_row(c, prod, fdef, rc.value);
      IF fr.field_id IS NOT NULL THEN
        INSERT INTO app.product_field_values (company_id, product_id, field_id, value_text, value_number, value_date, value_bool)
        VALUES (c, prod, fdef.id, fr.value_text, fr.value_number, fr.value_date, fr.value_bool);
      END IF;
    END LOOP;
    PERFORM app_private.record_company_event(c, app.user_id(), 'product_imported', prod);
  END LOOP;
  IF jsonb_typeof(p -> 'mapping') = 'object' THEN
    INSERT INTO app.catalog_import_mappings (company_id, id, mapping) VALUES (c, app_private.new_id(), p -> 'mapping')
    ON CONFLICT (company_id) DO UPDATE SET mapping = EXCLUDED.mapping;
  END IF;
  RETURN jsonb_build_object('products', n_products, 'variants', n_variants, 'packs', n_packs, 'exists', jsonb_array_length(ex));
END $$;

CREATE FUNCTION app_private.do_catalog_import_preview(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN app_private.res('catalog_import_preview', p_op) || jsonb_build_object('preview', app_private.catalog_import(p, false));
END $$;

CREATE FUNCTION app_private.do_catalog_import(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE out jsonb := app_private.catalog_import(p, true);
BEGIN
  -- حدث واحد للأمر نفسه (الأصناف لكل منها حدثها)
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'product_import_done', p_op);
  RETURN app_private.res('catalog_import', p_op) || jsonb_build_object('imported', out);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('catalog.import_preview', 1, 'company', 'do_catalog_import_preview', 'catalog.manage', 'payload', 'normal', false, false, false, 5000, '{rows,new_fields,kind,activity,mapping,fingerprint}', false, NULL, NULL, '{}'),
  ('catalog.import', 1, 'company', 'do_catalog_import', 'catalog.manage', 'payload', 'normal', false, false, false, 5000, '{rows,new_fields,kind,activity,mapping,fingerprint}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
