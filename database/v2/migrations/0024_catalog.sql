-- الكتالوج (R2-02 §4 و§5.2، R4-01): كل ما يُخزَّن متغيّر، السمات جداول لا JSON، والقالب بيانات لا كود.
-- التتبع (دفعة، صلاحية، سيريال) والتقييم مع R4-5؛ والصور مع قرار التخزين؛ ولا عمود بلا مستعمل.
SET LOCAL ROLE qayd_owner;

-- تطبيع واحد للباركود وSKU: قص، وأرقام عربية وفارسية ← لاتينية، والحالة محفوظة. غير ذلك NULL (يُرفض).
CREATE FUNCTION app_private.norm_code(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN v ~ '^[A-Za-z0-9][A-Za-z0-9./_-]{0,63}$' THEN v END
  FROM (SELECT translate(btrim(p), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789') AS v) x
$$;
-- قيمة سمة للمقارنة: NFKC، مسافات مطوية، أرقام لاتينية، حروف صغيرة.
CREATE FUNCTION app_private.norm_value(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT lower(regexp_replace(translate(btrim(normalize(p, NFKC)), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', ' ', 'g'))
$$;

CREATE TABLE app.categories (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  parent_id  uuid,
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  depth      smallint NOT NULL CHECK (depth BETWEEN 1 AND 3),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, parent_id) REFERENCES app.categories (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX categories_name_key ON app.categories (company_id, parent_id, app_private.norm_value(name)) NULLS NOT DISTINCT;
CREATE INDEX categories_parent_idx ON app.categories (company_id, parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE app.attribute_definitions (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  position   smallint NOT NULL DEFAULT 100 CHECK (position BETWEEN 0 AND 1000),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE UNIQUE INDEX attribute_definitions_key ON app.attribute_definitions (company_id, key);

CREATE TABLE app.attribute_values (
  company_id    uuid NOT NULL,
  id            uuid NOT NULL,
  definition_id uuid NOT NULL,
  value         text NOT NULL CHECK (value = btrim(value) AND char_length(value) BETWEEN 1 AND 60),
  normalized    text NOT NULL GENERATED ALWAYS AS (app_private.norm_value(value)) STORED,
  position      smallint NOT NULL DEFAULT 100 CHECK (position BETWEEN 0 AND 1000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, definition_id, id),
  FOREIGN KEY (company_id, definition_id) REFERENCES app.attribute_definitions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX attribute_values_normalized_key ON app.attribute_values (company_id, definition_id, normalized);

-- المنتج: نوعه ووحدته الأساسية وسعره؛ النشاط ثابت بعد الإنشاء (النطاق يتبعه).
CREATE TABLE app.products (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id          uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('goods', 'material', 'service')),
  name        text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 160),
  category_id uuid,
  activity_id uuid,
  base_unit   text NOT NULL CHECK (base_unit = btrim(base_unit) AND char_length(base_unit) BETWEEN 1 AND 20),
  price       numeric(14,3) CHECK (price >= 0),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, category_id) REFERENCES app.categories (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, activity_id) REFERENCES app.activities (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX products_list_idx ON app.products (company_id, status, id);
CREATE INDEX products_category_idx ON app.products (company_id, category_id) WHERE category_id IS NOT NULL;
CREATE INDEX products_activity_idx ON app.products (company_id, activity_id) WHERE activity_id IS NOT NULL;

-- سمات المنتج: تُعلن مع إنشائه ولا تتغير (توليفاته مبنية عليها).
CREATE TABLE app.product_options (
  company_id    uuid NOT NULL,
  product_id    uuid NOT NULL,
  definition_id uuid NOT NULL,
  position      smallint NOT NULL CHECK (position BETWEEN 1 AND 10),
  PRIMARY KEY (company_id, product_id, definition_id),
  UNIQUE (company_id, product_id, position),
  FOREIGN KEY (company_id, product_id) REFERENCES app.products (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, definition_id) REFERENCES app.attribute_definitions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX product_options_definition_idx ON app.product_options (company_id, definition_id);

-- لا تكلفة ولا كمية هنا: التكلفة من الرصيد (R4-2) أو مرجعية بتاريخ، والكمية في الرصيد.
CREATE TABLE app.product_variants (
  company_id uuid NOT NULL,
  id         uuid NOT NULL,
  product_id uuid NOT NULL,
  sku        text CHECK (sku = app_private.norm_code(sku)),
  label      text CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 120),
  price      numeric(14,3) CHECK (price >= 0),
  combo_key  text NOT NULL CHECK (combo_key ~ '^([0-9a-f-]{36}(,[0-9a-f-]{36}){0,9})?$'),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, product_id, id),
  FOREIGN KEY (company_id, product_id) REFERENCES app.products (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX product_variants_combo_key ON app.product_variants (company_id, product_id, combo_key) WHERE status = 'active';
CREATE UNIQUE INDEX product_variants_sku_key ON app.product_variants (company_id, lower(sku)) WHERE sku IS NOT NULL;
CREATE INDEX product_variants_product_idx ON app.product_variants (company_id, product_id, status);

-- قيمة واحدة لكل سمة: السمة من سمات المنتج، والقيمة من السمة نفسها (مفاتيح مركبة).
CREATE TABLE app.variant_values (
  company_id    uuid NOT NULL,
  product_id    uuid NOT NULL,
  variant_id    uuid NOT NULL,
  definition_id uuid NOT NULL,
  value_id      uuid NOT NULL,
  PRIMARY KEY (company_id, variant_id, definition_id),
  FOREIGN KEY (company_id, product_id, variant_id) REFERENCES app.product_variants (company_id, product_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, product_id, definition_id) REFERENCES app.product_options (company_id, product_id, definition_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, definition_id, value_id) REFERENCES app.attribute_values (company_id, definition_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX variant_values_product_idx ON app.variant_values (company_id, product_id, variant_id);
CREATE INDEX variant_values_option_idx ON app.variant_values (company_id, product_id, definition_id);
CREATE INDEX variant_values_value_idx ON app.variant_values (company_id, definition_id, value_id);

-- وحدات إضافية بعامل تحويل إلى الأساسية (كرتونة = 12).
CREATE TABLE app.variant_units (
  company_id uuid NOT NULL,
  id         uuid NOT NULL,
  variant_id uuid NOT NULL,
  unit       text NOT NULL CHECK (unit = btrim(unit) AND char_length(unit) BETWEEN 1 AND 20),
  factor     numeric(14,3) NOT NULL CHECK (factor > 0 AND factor <> 1),
  price      numeric(14,3) CHECK (price >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, variant_id, id),
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX variant_units_name_key ON app.variant_units (company_id, variant_id, app_private.norm_value(unit));

-- باركود واحد لمتغير واحد في الشركة (يغلق F41)، وعدة باركود للمتغير؛ الوحدة اختيارية.
CREATE TABLE app.variant_barcodes (
  company_id uuid NOT NULL,
  barcode    text NOT NULL CHECK (barcode = app_private.norm_code(barcode)),
  variant_id uuid NOT NULL,
  unit_id    uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, barcode),
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id, unit_id) REFERENCES app.variant_units (company_id, variant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX variant_barcodes_variant_idx ON app.variant_barcodes (company_id, variant_id, unit_id);

-- تكلفة مرجعية بتاريخ ومصدر، تُستعمل حين لا رصيد (R2-02 §4)؛ سجل لا يُعدَّل.
CREATE TABLE app.variant_reference_costs (
  company_id uuid NOT NULL,
  id         uuid NOT NULL,
  variant_id uuid NOT NULL,
  cost       numeric(14,3) NOT NULL CHECK (cost >= 0),
  source     text NOT NULL CHECK (source = btrim(source) AND char_length(source) BETWEEN 3 AND 120),
  set_by     uuid NOT NULL,
  set_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX variant_reference_costs_latest_idx ON app.variant_reference_costs (company_id, variant_id, set_at DESC, id DESC);

-- التركيبة (طقم، مواد): بلا دورات؛ الاستهلاك والإنتاج مع التصنيع (R7).
CREATE TABLE app.recipes (
  company_id           uuid NOT NULL,
  output_variant_id    uuid NOT NULL,
  component_variant_id uuid NOT NULL,
  qty                  numeric(14,3) NOT NULL CHECK (qty > 0),
  waste_pct            numeric(5,2) NOT NULL DEFAULT 0 CHECK (waste_pct >= 0 AND waste_pct < 100),
  PRIMARY KEY (company_id, output_variant_id, component_variant_id),
  CHECK (output_variant_id <> component_variant_id),
  FOREIGN KEY (company_id, output_variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, component_variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX recipes_component_idx ON app.recipes (company_id, component_variant_id);

-- القوالب: منصة بإصدار، والتطبيق نسخ إلى الشركة (R2-02 §5.2).
CREATE TABLE app.sector_templates (
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  version    smallint NOT NULL CHECK (version > 0),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  PRIMARY KEY (key, version)
);
CREATE TABLE app.template_attributes (
  template_key text NOT NULL,
  version      smallint NOT NULL,
  key          text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  position     smallint NOT NULL,
  "values"     text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (template_key, version, key),
  FOREIGN KEY (template_key, version) REFERENCES app.sector_templates (key, version) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TABLE app.template_applications (
  company_id   uuid NOT NULL,
  id           uuid NOT NULL,
  activity_id  uuid NOT NULL,
  template_key text NOT NULL,
  version      smallint NOT NULL,
  applied_by   uuid NOT NULL,
  applied_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, activity_id) REFERENCES app.activities (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (template_key, version) REFERENCES app.sector_templates (key, version) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX template_applications_once ON app.template_applications (company_id, activity_id, template_key);
CREATE INDEX template_applications_template_idx ON app.template_applications (template_key, version);

INSERT INTO app.sector_templates (key, version, name) VALUES
  ('general', 1, 'عام'), ('clothing', 1, 'ملابس'), ('shoes', 1, 'أحذية'), ('bags', 1, 'حقائب');
INSERT INTO app.template_attributes (template_key, version, key, name, position, "values") VALUES
  ('clothing', 1, 'size', 'المقاس', 1, '{XS,S,M,L,XL,XXL}'),
  ('clothing', 1, 'color', 'اللون', 2, '{أسود,أبيض,أزرق,أحمر,أخضر,رمادي,بيج}'),
  ('clothing', 1, 'material', 'الخامة', 3, '{قطن,بوليستر,صوف,كتان}'),
  ('clothing', 1, 'model', 'الموديل', 4, '{}'),
  ('clothing', 1, 'season', 'الموسم', 5, '{صيفي,شتوي,كل المواسم}'),
  ('shoes', 1, 'size_system', 'نظام المقاس', 1, '{EU,US,UK}'),
  ('shoes', 1, 'shoe_size', 'المقاس', 2, '{36,37,38,39,40,41,42,43,44,45}'),
  ('shoes', 1, 'color', 'اللون', 3, '{أسود,أبيض,بني,بيج}'),
  ('shoes', 1, 'material', 'الخامة', 4, '{جلد,قماش,صناعي}'),
  ('shoes', 1, 'model', 'الموديل', 5, '{}'),
  ('bags', 1, 'bag_type', 'النوع', 1, '{يد,ظهر,كتف,سفر}'),
  ('bags', 1, 'model', 'الموديل', 2, '{}'),
  ('bags', 1, 'color', 'اللون', 3, '{أسود,بني,بيج,أحمر}'),
  ('bags', 1, 'material', 'الخامة', 4, '{جلد,قماش,صناعي}'),
  ('bags', 1, 'bag_size', 'الحجم', 5, '{صغير,وسط,كبير}'),
  ('bags', 1, 'capacity', 'السعة', 6, '{}');

-- الثوابت عند COMMIT (بهوية المالك: صاحب COMMIT هو qayd_app، وRLS بالسياق الموقّع نفسه): متغير بقيمة واحدة لكل سمة ومفتاح توليفته صحيح، ومنتج نشط له متغير نشط.
CREATE FUNCTION app_private.check_variant_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := NEW.company_id;
  -- جدولان بأعمدة مختلفة: القراءة من الصف كله (CASE يحلّ الفرعين معاً)
  v_variant uuid := (to_jsonb(NEW) ->> CASE TG_TABLE_NAME WHEN 'product_variants' THEN 'id' ELSE 'variant_id' END)::uuid;
  v record;
BEGIN
  SELECT pv.product_id, pv.combo_key,
    (SELECT count(*) FROM app.product_options o WHERE o.company_id = pv.company_id AND o.product_id = pv.product_id) AS options,
    (SELECT count(*) FROM app.variant_values x WHERE x.company_id = pv.company_id AND x.variant_id = pv.id) AS vals,
    (SELECT coalesce(string_agg(x.value_id::text, ',' ORDER BY o.position), '') FROM app.variant_values x
       JOIN app.product_options o ON o.company_id = x.company_id AND o.product_id = x.product_id AND o.definition_id = x.definition_id
      WHERE x.company_id = pv.company_id AND x.variant_id = pv.id) AS combo
  INTO v FROM app.product_variants pv WHERE pv.company_id = v_company AND pv.id = v_variant;
  IF v.product_id IS NOT NULL AND (v.options <> v.vals OR v.combo <> v.combo_key) THEN
    RAISE EXCEPTION 'variant % does not match its product options', v_variant USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION app_private.check_product_variants() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_product uuid := (to_jsonb(NEW) ->> CASE TG_TABLE_NAME WHEN 'products' THEN 'id' ELSE 'product_id' END)::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM app.products p WHERE p.company_id = NEW.company_id AND p.id = v_product AND p.status = 'active')
     AND NOT EXISTS (SELECT 1 FROM app.product_variants pv WHERE pv.company_id = NEW.company_id AND pv.product_id = v_product AND pv.status = 'active') THEN
    RAISE EXCEPTION 'active product % has no active variant', v_product USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

-- عمق التصنيف من أبيه، ولا دورة (الأب أقدم وعمقه أقل).
CREATE FUNCTION app_private.set_category_depth() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  NEW.depth := CASE WHEN NEW.parent_id IS NULL THEN 1
    ELSE (SELECT c.depth + 1 FROM app.categories c WHERE c.company_id = NEW.company_id AND c.id = NEW.parent_id) END;
  IF NEW.depth IS NULL OR NEW.depth > 3 THEN
    RAISE EXCEPTION 'category depth' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER t05_depth BEFORE INSERT ON app.categories FOR EACH ROW EXECUTE FUNCTION app_private.set_category_depth();
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.categories FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.categories FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'parent_id', 'depth', 'created_at');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.attribute_definitions FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.attribute_definitions FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'key', 'created_at');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.attribute_values FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'definition_id', 'created_at');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.products FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.products FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'kind', 'activity_id', 'base_unit', 'created_at');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.product_variants FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.product_variants FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'product_id', 'combo_key', 'created_at');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.variant_units FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'variant_id', 'unit', 'factor', 'created_at');
CREATE CONSTRAINT TRIGGER t80_shape AFTER INSERT OR UPDATE ON app.product_variants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_variant_shape();
CREATE CONSTRAINT TRIGGER t80_shape AFTER INSERT ON app.variant_values DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_variant_shape();
CREATE CONSTRAINT TRIGGER t81_has_variant AFTER INSERT OR UPDATE OF status ON app.products DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_product_variants();
CREATE CONSTRAINT TRIGGER t81_has_variant AFTER UPDATE OF status ON app.product_variants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_product_variants();
DO $$
DECLARE t text;
BEGIN
  -- لا تعديل ولا حذف لقيمة توليفة أو سمة منتج: التوليفة تتغير بمتغير جديد
  FOREACH t IN ARRAY ARRAY['product_options','variant_values','variant_reference_costs'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['categories','attribute_definitions','attribute_values','products','product_variants','variant_units'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories','attribute_definitions','attribute_values','products','product_options','product_variants','variant_values',
      'variant_units','variant_barcodes','variant_reference_costs','recipes','template_applications'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
  -- القوالب بيانات منصة: قراءة للمالك، والكتابة بترحيل فقط
  FOREACH t IN ARRAY ARRAY['sector_templates','template_attributes'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY catalog_read ON app.%I FOR SELECT TO qayd_owner USING (true)', t);
  END LOOP;
END $$;
