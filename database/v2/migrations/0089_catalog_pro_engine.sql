-- الكتالوج الاحترافي (R6-4، K2 وK6 وK7 وK8 وK9): قاموس الوحدات، وسلسلة التعبئة على variant_units، وقفل الوحدة الأساسية، وفروق أسعار القيم.
-- إضافة فقط: الأعمدة النصية القديمة (products.base_unit وvariant_units.unit) تبقى كما هي، و`factor` يبقى الحقيقة المخزَّنة.
SET LOCAL ROLE qayd_owner;

-- 1. قاموس الوحدات (K8) ------------------------------------------------------------------------------
CREATE TABLE app.unit_names (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 20),
  kind       text NOT NULL CHECK (kind IN ('count', 'weight', 'length', 'volume')),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE UNIQUE INDEX unit_names_key ON app.unit_names (company_id, app_private.norm_value(name));
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.unit_names FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.unit_names FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'name', 'kind', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.unit_names FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.unit_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.unit_names FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.unit_names FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- البذور الثلاث عشرة: كل شركة جديدة تأخذها (أي طريق إنشاء)، كما في الترقيم.
CREATE FUNCTION app_private.unit_seeds() RETURNS TABLE (name text, kind text, pos integer)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT x.n, x.k, x.i::integer FROM unnest(
    ARRAY['قطعة','حبة','زوج','علبة','دستة','كرتونة','صندوق','ربطة','باليت','كجم','جرام','متر','لتر'],
    ARRAY['count','count','count','count','count','count','count','count','count','weight','weight','length','volume']) WITH ORDINALITY AS x (n, k, i)
$$;

CREATE FUNCTION app_private.copy_unit_seeds() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  INSERT INTO app.unit_names (company_id, id, name, kind)
  SELECT NEW.id, app_private.new_id(), s.name, s.kind FROM app_private.unit_seeds() s ORDER BY s.pos;
  RETURN NULL;
END $$;
CREATE TRIGGER t93_units AFTER INSERT ON app.companies FOR EACH ROW EXECUTE FUNCTION app_private.copy_unit_seeds();

-- الاسم في القاموس الفعّال للشركة (مطبَّعاً)؟ يعيد الاسم كما في القاموس.
CREATE FUNCTION app_private.unit_in_dictionary(p_name text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT u.name FROM app.unit_names u
  WHERE u.company_id = app.company_id() AND u.status = 'active' AND app_private.norm_value(u.name) = app_private.norm_value(p_name)
$$;

-- 2. سلسلة التعبئة على variant_units (K7، K9) --------------------------------------------------------
ALTER TABLE app.variant_units NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.variant_units
  ADD COLUMN parent_unit_id uuid,
  ADD COLUMN contains numeric(14,3) CHECK (contains > 0),
  ADD COLUMN buy_default boolean NOT NULL DEFAULT false,
  ADD COLUMN sell_default boolean NOT NULL DEFAULT false,
  ADD COLUMN can_buy boolean NOT NULL DEFAULT true,
  ADD COLUMN can_sell boolean NOT NULL DEFAULT true,
  ADD COLUMN position smallint NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100),
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  ADD CONSTRAINT variant_units_parent_fk FOREIGN KEY (company_id, variant_id, parent_unit_id) REFERENCES app.variant_units (company_id, variant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT variant_units_parent_self CHECK (parent_unit_id IS DISTINCT FROM id),
  ADD CONSTRAINT variant_units_defaults CHECK ((NOT buy_default OR can_buy) AND (NOT sell_default OR can_sell) AND (status = 'active' OR NOT (buy_default OR sell_default)));
-- الوحدات القائمة كلها مسطّحة: تحتوي عاملها من الأساسية
UPDATE app.variant_units SET contains = factor WHERE contains IS NULL;
ALTER TABLE app.variant_units ALTER COLUMN contains SET NOT NULL;
ALTER TABLE app.variant_units FORCE ROW LEVEL SECURITY;
CREATE INDEX variant_units_parent_idx ON app.variant_units (company_id, variant_id, parent_unit_id) WHERE parent_unit_id IS NOT NULL;
-- الاسم فريد بين الفعّالة فقط: المستوى الموقوف يُستبدل بمستوى جديد بالاسم نفسه
DROP INDEX app.variant_units_name_key;
CREATE UNIQUE INDEX variant_units_name_key ON app.variant_units (company_id, variant_id, app_private.norm_value(unit)) WHERE status = 'active';
-- افتراضي شراء واحد وافتراضي بيع واحد لكل متغير (بدونهما الأساسية)
CREATE UNIQUE INDEX variant_units_buy_default ON app.variant_units (company_id, variant_id) WHERE buy_default;
CREATE UNIQUE INDEX variant_units_sell_default ON app.variant_units (company_id, variant_id) WHERE sell_default;

-- العامل = يحتوي × عامل الأب (أو يحتوي للمسطّح). المستوى المستعمل لا يتغير عامله ولا أبوه ولا عدده: يُوقف ويُضاف بديل.
CREATE FUNCTION app_private.check_unit_chain() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE pf numeric;
BEGIN
  IF NEW.parent_unit_id IS NULL THEN
    NEW.contains := coalesce(NEW.contains, NEW.factor);
    IF NEW.factor IS DISTINCT FROM NEW.contains THEN
      PERFORM app_private.invalid('factor');
    END IF;
  ELSE
    SELECT u.factor INTO pf FROM app.variant_units u
    WHERE u.company_id = NEW.company_id AND u.variant_id = NEW.variant_id AND u.id = NEW.parent_unit_id AND u.status = 'active';
    IF pf IS NULL OR NEW.contains IS NULL OR NEW.factor IS DISTINCT FROM round(NEW.contains * pf, 3) THEN
      PERFORM app_private.invalid('factor');
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_chain BEFORE INSERT ON app.variant_units FOR EACH ROW EXECUTE FUNCTION app_private.check_unit_chain();
DROP TRIGGER t20_identity ON app.variant_units;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.variant_units FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'variant_id', 'unit', 'factor', 'parent_unit_id', 'contains', 'created_at');

-- 3. قفل الوحدة الأساسية (K2) --------------------------------------------------------------------------
-- الشرط الواحد للقاعدة والواجهة: أي حركة مخزون، أو أي سطر مستند (مسودة أو مرحّل، بما فيها التركيبة والحجز والجرد)، أو وحدة تعبئة.
-- يعيد السبب (movement | packaging | document) أو NULL. الجداول تُكتشف من عمود المتغير، فمستند جديد لاحقاً يدخل تلقائياً.
CREATE FUNCTION app_private.base_unit_lock(p_company uuid, p_product uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  vs uuid[];
  vt text[];
  t record;
  hit boolean;
BEGIN
  SELECT coalesce(array_agg(v.id), '{}') INTO vs FROM app.product_variants v WHERE v.company_id = p_company AND v.product_id = p_product;
  vt := vs::text[];
  IF EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = p_company AND m.variant_id = ANY (vs)) THEN
    RETURN 'movement';
  END IF;
  IF EXISTS (SELECT 1 FROM app.variant_units u WHERE u.company_id = p_company AND u.variant_id = ANY (vs)) THEN
    RETURN 'packaging';
  END IF;
  FOR t IN
    SELECT c.relname AS tbl, a.attname AS col
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relkind = 'r' AND NOT a.attisdropped AND (a.attname = 'variant_id' OR a.attname LIKE '%\_variant\_id')
      AND c.relname NOT IN ('variant_values', 'variant_units', 'variant_barcodes', 'variant_reference_costs', 'stock_movements')
      AND EXISTS (SELECT 1 FROM pg_attribute k WHERE k.attrelid = c.oid AND k.attname = 'company_id' AND NOT k.attisdropped)
    ORDER BY 1, 2
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM app.%I x WHERE x.company_id = $1 AND x.%I = ANY ($2))', t.tbl, t.col) INTO hit USING p_company, vs;
    IF hit THEN
      RETURN 'document';
    END IF;
  END LOOP;
  -- المسودات التي تحفظ أسطرها في jsonb
  FOR t IN SELECT x.tbl, x.expr FROM (VALUES ('purchase_invoices', 'd.body -> ''lines'''), ('purchase_orders', 'd.body -> ''lines'''),
      ('purchase_receipts', 'd.body -> ''lines'''), ('purchase_returns', 'd.body -> ''lines'''), ('stock_drafts', 'd.lines')) x (tbl, expr)
    WHERE to_regclass('app.' || x.tbl) IS NOT NULL
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM app.%I d CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(%s) = ''array'' THEN %s ELSE ''[]'' END) e '
      || 'WHERE d.company_id = $1 AND e ->> ''variant'' = ANY ($2))', t.tbl, t.expr, t.expr) INTO hit USING p_company, vt;
    IF hit THEN
      RETURN 'document';
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION app_private.guard_base_unit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.base_unit IS DISTINCT FROM OLD.base_unit AND app_private.base_unit_lock(NEW.company_id, NEW.id) IS NOT NULL THEN
    RAISE EXCEPTION 'base unit locked' USING ERRCODE = 'QDSTA', DETAIL = 'BASE_UNIT_LOCKED';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER t20_identity ON app.products;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.products FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'kind', 'activity_id', 'created_at');
CREATE TRIGGER t22_base_unit BEFORE UPDATE OF base_unit ON app.products FOR EACH ROW EXECUTE FUNCTION app_private.guard_base_unit();

-- 4. فرق سعر القيمة لكل صنف (K6): اختياري، يُستعمل لتسعير التوليفات الجديدة، والحقيقة في product_variants.price ---
CREATE TABLE app.product_value_extras (
  company_id    uuid NOT NULL,
  product_id    uuid NOT NULL,
  definition_id uuid NOT NULL,
  value_id      uuid NOT NULL,
  price_extra   numeric(14,3) NOT NULL CHECK (price_extra >= 0),
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, product_id, value_id),
  FOREIGN KEY (company_id, product_id, definition_id) REFERENCES app.product_options (company_id, product_id, definition_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, definition_id, value_id) REFERENCES app.attribute_values (company_id, definition_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX product_value_extras_value_idx ON app.product_value_extras (company_id, definition_id, value_id);
CREATE INDEX product_value_extras_option_idx ON app.product_value_extras (company_id, product_id, definition_id);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.product_value_extras FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.product_value_extras FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'product_id', 'definition_id', 'value_id', 'created_at');
ALTER TABLE app.product_value_extras ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.product_value_extras FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.product_value_extras FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 5. تعبئة القاموس: البذور لكل شركة قائمة، ثم الأسماء المستعملة فعلاً (عدّاً) ----------------------------
CREATE POLICY migrate_0089 ON app.unit_names FOR ALL TO qayd_owner USING (true) WITH CHECK (true);
CREATE POLICY migrate_0089 ON app.products FOR SELECT TO qayd_owner USING (true);
CREATE POLICY migrate_0089 ON app.variant_units FOR SELECT TO qayd_owner USING (true);
INSERT INTO app.unit_names (company_id, id, name, kind)
SELECT co.id, app_private.new_id(), s.name, s.kind FROM app.companies co CROSS JOIN app_private.unit_seeds() s ORDER BY co.id, s.pos;
INSERT INTO app.unit_names (company_id, id, name, kind)
SELECT DISTINCT ON (x.company_id, app_private.norm_value(x.name)) x.company_id, app_private.new_id(), x.name, 'count'
FROM (SELECT p.company_id, p.base_unit AS name FROM app.products p UNION ALL SELECT u.company_id, u.unit FROM app.variant_units u) x
WHERE NOT EXISTS (SELECT 1 FROM app.unit_names n WHERE n.company_id = x.company_id AND app_private.norm_value(n.name) = app_private.norm_value(x.name))
ORDER BY x.company_id, app_private.norm_value(x.name), x.name;
DROP POLICY migrate_0089 ON app.unit_names;
DROP POLICY migrate_0089 ON app.products;
DROP POLICY migrate_0089 ON app.variant_units;
