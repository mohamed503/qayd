-- R6-1 T1: نقطة الترقيم الواحدة (R6-01-PLAN §4.1، §4.2؛ E4).
-- كل رقم يعطيه النظام يخرج من app_private.next_code وحدها: عدّاد صف يُقفل في المعاملة نفسها (UPDATE … RETURNING)،
-- فلا فجوة (التراجع يُرجع العدّاد مع الصف) ولا تكرار (القفل يسلسل المتزامنين). لا SEQUENCE: لا يتراجع ويترك فجوات.
-- يستدعيها مشغّل BEFORE INSERT على كل جدول مرقّم، فلا طريق إدراج يتجاوزها (أمر أو قالب أو بذرة).
SET LOCAL ROLE qayd_owner;

-- العروض الافتراضية للمنصة: تُنسخ لكل شركة عند إنشائها. --------------------------
CREATE TABLE app.numbering_defaults (
  entity text NOT NULL CHECK (entity ~ '^[a-z][a-z_]{1,29}$'),
  level  smallint NOT NULL CHECK (level BETWEEN 1 AND 6),
  width  smallint NOT NULL CHECK (width BETWEEN 1 AND 9),
  PRIMARY KEY (entity, level)
);
INSERT INTO app.numbering_defaults (entity, level, width) VALUES
  ('account', 1, 1), ('account', 2, 1), ('account', 3, 2), ('account', 4, 3),
  ('category', 1, 2), ('category', 2, 2), ('category', 3, 2),
  ('cost_center', 1, 2), ('cost_center', 2, 2), ('cost_center', 3, 2),
  ('party', 1, 6), ('product', 1, 6), ('branch', 1, 2), ('warehouse', 1, 3), ('register', 1, 3),
  ('treasury', 1, 3), ('activity', 1, 2), ('dimension_value', 1, 3);
ALTER TABLE app.numbering_defaults ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.numbering_defaults FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_read ON app.numbering_defaults FOR SELECT TO qayd_owner USING (true);

-- عرض كل مستوى لكل كيان في الشركة. للعرض فقط في R6-1 (لا أمر يعدّله).
CREATE TABLE app.numbering_schemes (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entity     text NOT NULL,
  level      smallint NOT NULL,
  width      smallint NOT NULL CHECK (width BETWEEN 1 AND 9),
  PRIMARY KEY (company_id, entity, level),
  FOREIGN KEY (entity, level) REFERENCES app.numbering_defaults (entity, level) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX numbering_schemes_default_idx ON app.numbering_schemes (entity, level);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.numbering_schemes FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'entity', 'level');
ALTER TABLE app.numbering_schemes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.numbering_schemes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.numbering_schemes FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- العدّاد: لكل كيان ونطاق (الأب للشجري، والبعد لقيمه، وصفر-UUID للمسطح). يبدأ صفراً ويتحرك بواحد، لا يرجع ولا يُحذف.
CREATE TABLE app.code_counters (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entity     text NOT NULL CHECK (entity ~ '^[a-z][a-z_]{1,29}$'),
  scope_id   uuid NOT NULL,
  last_no    bigint NOT NULL CHECK (last_no >= 0),
  PRIMARY KEY (company_id, entity, scope_id)
) WITH (fillfactor = 50);

CREATE FUNCTION app_private.guard_code_counter() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.last_no <> (CASE TG_OP WHEN 'INSERT' THEN 0 ELSE OLD.last_no + 1 END) THEN
    RAISE EXCEPTION 'code counter moves by one' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.code_counters FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'entity', 'scope_id');
CREATE TRIGGER t30_step BEFORE INSERT OR UPDATE ON app.code_counters FOR EACH ROW EXECUTE FUNCTION app_private.guard_code_counter();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.code_counters FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.code_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.code_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.code_counters FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- كل شركة جديدة تأخذ العروض الافتراضية (أي طريق إنشاء: الأمر أو البذور).
CREATE FUNCTION app_private.copy_numbering_schemes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  INSERT INTO app.numbering_schemes (company_id, entity, level, width)
  SELECT NEW.id, d.entity, d.level, d.width FROM app.numbering_defaults d ORDER BY d.entity, d.level;
  RETURN NULL;
END $$;
CREATE TRIGGER t92_numbering AFTER INSERT ON app.companies FOR EACH ROW EXECUTE FUNCTION app_private.copy_numbering_schemes();

-- مستوى الابن في كيان شجري من طول رقم أبيه: الأب في المستوى L إن كان طوله مجموع عروض 1..L. غير ذلك NULL.
CREATE FUNCTION app_private.code_level(p_company uuid, p_entity text, p_parent_code text) RETURNS smallint
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN p_parent_code IS NULL THEN 1::smallint ELSE (
    SELECT s.level + 1 FROM app.numbering_schemes s
    WHERE s.company_id = p_company AND s.entity = p_entity
      AND (SELECT sum(x.width) FROM app.numbering_schemes x WHERE x.company_id = p_company AND x.entity = p_entity AND x.level <= s.level) = char_length(p_parent_code))::smallint END
$$;

-- الوحيدة التي تعطي رقماً. القفل على صف العدّاد يبقى إلى نهاية المعاملة؛ لذلك يُطلب الرقم عند الإدراج (آخر خطوة مكلفة).
-- مستوى بلا عرض (أعمق من المسموح) ⇒ VALIDATION على parent؛ امتلاء المستوى ⇒ QDFUL ولا يتحرك العدّاد.
CREATE FUNCTION app_private.next_code(p_company uuid, p_entity text, p_scope uuid, p_parent_code text, p_level smallint) RETURNS text
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  w smallint;
  v bigint;
BEGIN
  SELECT s.width INTO w FROM app.numbering_schemes s WHERE s.company_id = p_company AND s.entity = p_entity AND s.level = p_level;
  IF w IS NULL THEN
    RAISE EXCEPTION 'invalid parent' USING ERRCODE = 'QDVAL', DETAIL = 'parent';
  END IF;
  UPDATE app.code_counters c SET last_no = c.last_no + 1
  WHERE c.company_id = p_company AND c.entity = p_entity AND c.scope_id = p_scope AND c.last_no < (10::bigint ^ w)::bigint - 1
  RETURNING c.last_no INTO v;
  IF v IS NULL THEN
    INSERT INTO app.code_counters (company_id, entity, scope_id, last_no) VALUES (p_company, p_entity, p_scope, 0)
    ON CONFLICT (company_id, entity, scope_id) DO NOTHING;
    UPDATE app.code_counters c SET last_no = c.last_no + 1
    WHERE c.company_id = p_company AND c.entity = p_entity AND c.scope_id = p_scope AND c.last_no < (10::bigint ^ w)::bigint - 1
    RETURNING c.last_no INTO v;
    IF v IS NULL THEN
      RAISE EXCEPTION 'code level full' USING ERRCODE = 'QDFUL', DETAIL = p_entity;
    END IF;
  END IF;
  RETURN coalesce(p_parent_code, '') || lpad(v::text, w, '0');
END $$;

-- المشغّل: الكيان في TG_ARGV[0]، والنطاق والمستوى من الجدول.
CREATE FUNCTION app_private.assign_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  e text := TG_ARGV[0];
  zero constant uuid := '00000000-0000-0000-0000-000000000000';
  pid uuid;
  pcode text;
  scope uuid := zero;
  lvl smallint := 1;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.numbering_schemes s WHERE s.company_id = NEW.company_id AND s.entity = e) THEN
    RETURN NEW; -- شركة غير موجودة: المفتاح الأجنبي يرفضه
  END IF;
  IF TG_TABLE_NAME IN ('accounts', 'cost_centers', 'categories') THEN
    pid := (to_jsonb(NEW) ->> 'parent_id')::uuid;
    IF pid IS NOT NULL THEN
      EXECUTE format('SELECT x.code FROM app.%I x WHERE x.company_id = $1 AND x.id = $2', TG_TABLE_NAME) INTO pcode USING NEW.company_id, pid;
      IF pcode IS NULL THEN
        RETURN NEW; -- أب من شركة أخرى أو غير موجود: المفتاح الأجنبي يرفضه
      END IF;
      scope := pid;
    END IF;
    lvl := CASE WHEN TG_TABLE_NAME = 'categories' THEN (to_jsonb(NEW) ->> 'depth')::smallint ELSE app_private.code_level(NEW.company_id, e, pcode) END;
  ELSIF TG_TABLE_NAME = 'dimension_values' THEN
    scope := (to_jsonb(NEW) ->> 'definition_id')::uuid;
  END IF;
  IF NEW.code IS NOT NULL THEN
    RETURN NEW; -- مرحلة انتقالية: الأوامر القديمة تكتب رقمها حتى T3 (0055 يجعل الرقم من العدّاد وحده)
  END IF;
  NEW.code := app_private.next_code(NEW.company_id, e, scope, pcode, lvl);
  RETURN NEW;
END $$;

-- الرقم ثابت بعد الإدراج.
CREATE FUNCTION app_private.guard_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'code is immutable' USING ERRCODE = 'QDVAL', DETAIL = 'code';
  END IF;
  RETURN NEW;
END $$;

-- أعمدة code الجديدة (الفئات والأطراف والأصناف والخزائن): تُعبّأ للموجود بترتيب الإنشاء ثم NOT NULL وفهرس فريد.
ALTER TABLE app.categories ADD COLUMN code text CHECK (code ~ '^[0-9]{1,20}$');
ALTER TABLE app.parties    ADD COLUMN code text CHECK (code ~ '^[0-9]{1,20}$');
ALTER TABLE app.products   ADD COLUMN code text CHECK (code ~ '^[0-9]{1,20}$');
ALTER TABLE app.treasuries ADD COLUMN code text CHECK (code ~ '^[0-9]{1,20}$');

-- تعبئة الموجود: سياسة مؤقتة لهذه المعاملة وحدها (لا سياق شركة في الترحيل)، تُحذف في آخره.
DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories', 'parties', 'products', 'treasuries', 'numbering_schemes', 'code_counters'] LOOP
    EXECUTE format('CREATE POLICY migrate_0053 ON app.%I FOR ALL TO qayd_owner USING (true) WITH CHECK (true)', t);
  END LOOP;
  INSERT INTO app.numbering_schemes (company_id, entity, level, width)
  SELECT c.id, d.entity, d.level, d.width FROM app.companies c CROSS JOIN app.numbering_defaults d ORDER BY c.id, d.entity, d.level;
  FOR r IN SELECT x.company_id, x.id, x.parent_id, x.depth FROM app.categories x ORDER BY x.company_id, x.depth, x.created_at, x.id LOOP
    UPDATE app.categories x SET code = app_private.next_code(r.company_id, 'category', coalesce(r.parent_id, '00000000-0000-0000-0000-000000000000'),
      (SELECT p.code FROM app.categories p WHERE p.company_id = r.company_id AND p.id = r.parent_id), r.depth)
    WHERE x.company_id = r.company_id AND x.id = r.id;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['parties', 'products', 'treasuries'] LOOP
    FOR r IN EXECUTE format('SELECT x.company_id, x.id FROM app.%I x ORDER BY x.company_id, x.created_at, x.id', t) LOOP
      EXECUTE format('UPDATE app.%I x SET code = app_private.next_code($1, $2, ''00000000-0000-0000-0000-000000000000'', NULL, 1::smallint) WHERE x.company_id = $1 AND x.id = $3', t)
      USING r.company_id, CASE t WHEN 'parties' THEN 'party' WHEN 'products' THEN 'product' ELSE 'treasury' END, r.id;
    END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['categories', 'parties', 'products', 'treasuries', 'numbering_schemes', 'code_counters'] LOOP
    EXECUTE format('DROP POLICY migrate_0053 ON app.%I', t);
  END LOOP;
END $$;

ALTER TABLE app.categories ALTER COLUMN code SET NOT NULL;
ALTER TABLE app.parties    ALTER COLUMN code SET NOT NULL;
ALTER TABLE app.products   ALTER COLUMN code SET NOT NULL;
ALTER TABLE app.treasuries ALTER COLUMN code SET NOT NULL;
CREATE UNIQUE INDEX categories_code_key ON app.categories (company_id, code);
CREATE UNIQUE INDEX parties_code_key    ON app.parties (company_id, code);
CREATE UNIQUE INDEX products_code_key   ON app.products (company_id, code);
CREATE UNIQUE INDEX treasuries_code_key ON app.treasuries (company_id, code);

-- المشغّلات: t05 قبل كل مشغّل إدراج آخر (الترتيب أبجدي). القيمة الفارغة تُملأ؛ المكتوبة تُقبل فقط إن طابقت (T3 يحذفها من الأوامر).
DO $$
DECLARE
  x record;
BEGIN
  FOR x IN SELECT * FROM (VALUES ('accounts', 'account'), ('cost_centers', 'cost_center'), ('categories', 'category'), ('parties', 'party'),
      ('products', 'product'), ('treasuries', 'treasury'), ('activities', 'activity'), ('branches', 'branch'), ('warehouses', 'warehouse'),
      ('pos_registers', 'register'), ('dimension_values', 'dimension_value')) AS v (tbl, entity) LOOP
    EXECUTE format('CREATE TRIGGER t05_code BEFORE INSERT ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.assign_code(%L)', x.tbl, x.entity);
    EXECUTE format('CREATE TRIGGER t21_code BEFORE UPDATE OF code ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.guard_code()', x.tbl);
  END LOOP;
END $$;
