-- R6-4 الجزء أ: ملف المورد (D9)، فاتورة الشراء المباشرة بمسودتها ورقمها وسعرها المجمَّد ومنع تكرار رقم المورد (D8–D16، D20)،
-- وتفضيلات أعمدة المستخدم والإعدادات العامة لمنصة الفواتير (D3–D6). الصلاحيات من الكتالوج القائم (R6-04-PLAN: قرارات تنفيذ الجزء أ).
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.document_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.document_types (doc_type, prefix, name) VALUES ('purchase_invoice', 'PI', 'فاتورة شراء');
ALTER TABLE app.document_types FORCE ROW LEVEL SECURITY;

-- 1. ملف المورد: شروط الدفع وعملته ونوع سعره الافتراضي، وهل يعيد ترقيم فواتيره كل سنة (D10) -------------------------
CREATE TABLE app.supplier_profiles (
  company_id         uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id           uuid NOT NULL,
  payment_terms_days smallint NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  currency           text CHECK (currency ~ '^[A-Z]{3}$'),
  rate_basis         text NOT NULL DEFAULT 'official' CHECK (rate_basis IN ('official', 'market', 'actual')),
  renumbers_yearly   boolean NOT NULL DEFAULT false,
  note               text CHECK (note IS NULL OR char_length(note) <= 300),
  updated_by         uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version            integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, party_id),
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX supplier_profiles_updated_by_idx ON app.supplier_profiles (updated_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.supplier_profiles FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.supplier_profiles FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'party_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.supplier_profiles FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.supplier_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.supplier_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.supplier_profiles FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 2. فاتورة الشراء: مسودة بلا رقم (D8) ثم مرحَّلة برقمها وسعرها المجمَّد (D14)، ثم معكوسة. سطور المسودة في body، وسطور المرحَّلة في جدولها.
CREATE TABLE app.purchase_invoices (
  company_id      uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id              uuid NOT NULL,
  status          text NOT NULL CHECK (status IN ('draft', 'posted', 'reversed')),
  branch_id       uuid NOT NULL,
  warehouse_id    uuid NOT NULL,
  supplier_id     uuid,
  doc_date        date NOT NULL,
  due_date        date,
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_basis      text CHECK (rate_basis IN ('official', 'market', 'actual')),
  rate            numeric(20,10) CHECK (rate > 0),
  rate_reference  text CHECK (rate_reference IS NULL OR char_length(rate_reference) <= 120),
  ref_rate        numeric(20,10) CHECK (ref_rate > 0),
  ref_rate_type   text CHECK (ref_rate_type IN ('official', 'market')),
  deviation_pct   numeric(9,3),
  supplier_no     text CHECK (supplier_no IS NULL OR char_length(supplier_no) BETWEEN 1 AND 60),
  supplier_no_key text,
  no_year         smallint NOT NULL DEFAULT 0,
  settlement      text NOT NULL DEFAULT 'credit' CHECK (settlement IN ('credit', 'cash')),
  treasury_id     uuid,
  note            text CHECK (note IS NULL OR char_length(note) <= 1000),
  body            jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(body) = 'object' AND pg_column_size(body) <= 262144),
  goods_tx        numeric(18,3),
  tax_tx          numeric(18,3),
  total_tx        numeric(18,3),
  goods_base      numeric(18,3),
  total_base      numeric(18,3),
  advance_tx      numeric(18,3),
  year            smallint,
  no              bigint,
  stock_document_id uuid,
  payment_id      uuid,
  posted_by       uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at       timestamptz,
  post_reason     text CHECK (post_reason IS NULL OR char_length(post_reason) <= 300),
  reversed_by     uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reversed_at     timestamptz,
  reversal_reason text CHECK (reversal_reason IS NULL OR char_length(reversal_reason) <= 300),
  reversal_stock_document_id uuid,
  created_by      uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_by      uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version         integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((status = 'draft') = (no IS NULL)),
  CHECK (status = 'draft' OR (supplier_id IS NOT NULL AND rate IS NOT NULL AND total_tx > 0 AND goods_base IS NOT NULL AND year IS NOT NULL AND stock_document_id IS NOT NULL AND posted_at IS NOT NULL)),
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL)),
  CHECK (settlement = 'credit' OR treasury_id IS NOT NULL OR status = 'draft'),
  CHECK ((supplier_no IS NULL) = (supplier_no_key IS NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, supplier_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reversal_stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, payment_id) REFERENCES app.payments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- D10: رقم فاتورة المورد لا يتكرر للمورد نفسه (وفي السنة نفسها لمن يعيد الترقيم سنوياً)؛ المسودة والمعكوسة لا تحجزان الرقم.
CREATE UNIQUE INDEX purchase_invoices_supplier_no_key ON app.purchase_invoices (company_id, supplier_id, supplier_no_key, no_year)
  WHERE status = 'posted' AND supplier_no_key IS NOT NULL;
CREATE UNIQUE INDEX purchase_invoices_number_key ON app.purchase_invoices (company_id, branch_id, year, no) WHERE no IS NOT NULL;
CREATE INDEX purchase_invoices_list_idx ON app.purchase_invoices (company_id, id DESC);
CREATE INDEX purchase_invoices_branch_idx ON app.purchase_invoices (company_id, branch_id);
CREATE INDEX purchase_invoices_warehouse_idx ON app.purchase_invoices (company_id, warehouse_id);
CREATE INDEX purchase_invoices_supplier_idx ON app.purchase_invoices (company_id, supplier_id, doc_date) WHERE supplier_id IS NOT NULL;
CREATE INDEX purchase_invoices_treasury_idx ON app.purchase_invoices (company_id, treasury_id) WHERE treasury_id IS NOT NULL;
CREATE INDEX purchase_invoices_stock_idx ON app.purchase_invoices (company_id, stock_document_id) WHERE stock_document_id IS NOT NULL;
CREATE INDEX purchase_invoices_rstock_idx ON app.purchase_invoices (company_id, reversal_stock_document_id) WHERE reversal_stock_document_id IS NOT NULL;
CREATE INDEX purchase_invoices_payment_idx ON app.purchase_invoices (company_id, payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX purchase_invoices_posted_by_idx ON app.purchase_invoices (posted_by);
CREATE INDEX purchase_invoices_reversed_by_idx ON app.purchase_invoices (reversed_by);
CREATE INDEX purchase_invoices_created_by_idx ON app.purchase_invoices (created_by);
CREATE INDEX purchase_invoices_updated_by_idx ON app.purchase_invoices (updated_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.purchase_invoices FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.purchase_invoices FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_by', 'created_at');
ALTER TABLE app.purchase_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.purchase_invoices FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- سطور الفاتورة المرحَّلة (إدراج فقط): الكمية بوحدة الشراء ومعاملها، والبونص، والصافي بعملة الفاتورة، والقيمة بالأساس كما دخلت المخزون.
CREATE TABLE app.purchase_invoice_lines (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_id   uuid NOT NULL,
  line_no      smallint NOT NULL CHECK (line_no BETWEEN 1 AND 500),
  variant_id   uuid NOT NULL,
  unit_id      uuid,
  factor       numeric(14,3) NOT NULL CHECK (factor > 0),
  qty          numeric(18,3) NOT NULL CHECK (qty > 0),
  bonus_qty    numeric(18,3) NOT NULL DEFAULT 0 CHECK (bonus_qty >= 0),
  price        numeric(18,3) NOT NULL CHECK (price >= 0),
  discount     numeric(18,3) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax          numeric(18,3) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  net_tx       numeric(18,3) NOT NULL CHECK (net_tx >= 0),
  value_base   numeric(18,3) NOT NULL CHECK (value_base >= 0),
  warehouse_id uuid NOT NULL,
  note         text CHECK (note IS NULL OR char_length(note) <= 200),
  PRIMARY KEY (company_id, invoice_id, line_no),
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.purchase_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, unit_id) REFERENCES app.variant_units (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX purchase_invoice_lines_variant_idx ON app.purchase_invoice_lines (company_id, variant_id);
CREATE INDEX purchase_invoice_lines_unit_idx ON app.purchase_invoice_lines (company_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX purchase_invoice_lines_warehouse_idx ON app.purchase_invoice_lines (company_id, warehouse_id);
CREATE TRIGGER t40_keep BEFORE DELETE ON app.purchase_invoice_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.purchase_invoice_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
ALTER TABLE app.purchase_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_invoice_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.purchase_invoice_lines FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 3. منصة الفواتير: أعمدة كل مستخدم لكل شاشة (⚙) والإعدادات العامة لكل نوع مستند (D5–D6) ------------------------------
CREATE TABLE app.user_ui_prefs (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  user_id    uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  screen     text NOT NULL CHECK (screen ~ '^[a-z][a-z0-9_.]{2,39}$'),
  prefs      jsonb NOT NULL CHECK (jsonb_typeof(prefs) = 'object' AND pg_column_size(prefs) <= 8192),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id, screen)
);
CREATE INDEX user_ui_prefs_user_idx ON app.user_ui_prefs (user_id);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.user_ui_prefs FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.user_ui_prefs FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'user_id', 'screen', 'created_at');
ALTER TABLE app.user_ui_prefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.user_ui_prefs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.user_ui_prefs FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE TABLE app.document_ui_settings (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  doc_kind   text NOT NULL CHECK (doc_kind IN ('purchase_invoice')),
  settings   jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object' AND pg_column_size(settings) <= 8192),
  updated_by uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, doc_kind)
);
CREATE INDEX document_ui_settings_updated_by_idx ON app.document_ui_settings (updated_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.document_ui_settings FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.document_ui_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'doc_kind', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.document_ui_settings FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.document_ui_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_ui_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.document_ui_settings FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 4. أدوات ------------------------------------------------------------------------------------------
-- رقم فاتورة المورد المطبَّع (D10): قص وطي المسافات، الأرقام العربية والفارسية لاتينية، وأحرف كبيرة.
CREATE FUNCTION app_private.norm_supplier_no(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT nullif(upper(regexp_replace(translate(btrim(coalesce(p, '')), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', ' ', 'g')), '')
$$;

-- سطور الفاتورة: مسودة (ناقصة مسموحة) أو ترحيل (كاملة). الحقول: variant, unit, qty, bonus, price, discount, tax, warehouse, note, lots, serials
CREATE FUNCTION app_private.purchase_lines(p jsonb, p_complete boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  x jsonb;
  res jsonb := '[]';
  i integer := 0;
  lots jsonb;
  ser jsonb;
  q numeric;
  pr numeric;
  dc numeric;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    i := i + 1;
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,unit,qty,bonus,price,discount,tax,warehouse,note,lots,serials}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string'
       OR jsonb_typeof(coalesce(x -> 'lots', '[]')) <> 'array' OR jsonb_typeof(coalesce(x -> 'serials', '[]')) <> 'array'
       OR jsonb_array_length(coalesce(x -> 'serials', '[]')) > 1000 OR jsonb_array_length(coalesce(x -> 'lots', '[]')) > 200
       OR (x ? 'note' AND x -> 'note' <> 'null'::jsonb AND (jsonb_typeof(x -> 'note') <> 'string' OR char_length(x ->> 'note') > 200)) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
                     WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid AND pr.kind <> 'service')
         OR (x ->> 'unit' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = (x ->> 'variant')::uuid AND u.id = (x ->> 'unit')::uuid))
         OR (x ->> 'warehouse' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = (x ->> 'warehouse')::uuid)) THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END;
    q := CASE WHEN x -> 'qty' IS NULL OR x -> 'qty' = 'null'::jsonb THEN NULL ELSE app_private.qty_arg(x -> 'qty', false) END;
    pr := app_private.money_arg(x -> 'price', 'lines');
    dc := coalesce(app_private.money_arg(x -> 'discount', 'lines'), 0);
    IF p_complete AND (q IS NULL OR pr IS NULL) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INCOMPLETE', i);
    END IF;
    IF q IS NOT NULL AND pr IS NOT NULL AND dc > round(q * pr, 3) THEN
      PERFORM app_private.invalid_why('lines', 'DISCOUNT_EXCEEDS', i);
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('lot_no', btrim(e ->> 'lot_no'), 'expiry', (e ->> 'expiry')::date, 'qty', app_private.qty_arg(e -> 'qty', false))), '[]')
    INTO lots FROM jsonb_array_elements(coalesce(x -> 'lots', '[]')) e;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(lots) e WHERE nullif(e ->> 'lot_no', '') IS NULL OR char_length(e ->> 'lot_no') > 64) THEN
      PERFORM app_private.invalid_why('lots', 'LINE_INVALID', i);
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(x -> 'serials', '[]')) e WHERE jsonb_typeof(e) <> 'string' OR btrim(e #>> '{}') = '' OR char_length(e #>> '{}') > 64) THEN
      PERFORM app_private.invalid_why('serials', 'LINE_INVALID', i);
    END IF;
    SELECT coalesce(jsonb_agg(btrim(e #>> '{}')), '[]') INTO ser FROM jsonb_array_elements(coalesce(x -> 'serials', '[]')) e;
    res := res || jsonb_build_array(jsonb_build_object('variant', (x ->> 'variant')::uuid, 'unit', (x ->> 'unit')::uuid, 'qty', q,
      'bonus', coalesce(app_private.money_arg(x -> 'bonus', 'lines'), 0), 'price', pr, 'discount', dc,
      'tax', coalesce(app_private.money_arg(x -> 'tax', 'lines'), 0), 'warehouse', (x ->> 'warehouse')::uuid,
      'note', nullif(btrim(coalesce(x ->> 'note', '')), ''), 'lots', lots, 'serials', ser));
  END LOOP;
  RETURN res;
END $$;

-- المسودة للتعديل: بنسختها، ويراها من يستلم في مخزنها، ولا تُعدّل بعد الترحيل.
CREATE FUNCTION app_private.guard_purchase(p_id text, p_version jsonb) RETURNS app.purchase_invoices
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_invoices;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.purchase_invoices x WHERE x.company_id = app.company_id() AND x.id = p_id::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('invoice');
  END;
  IF d.id IS NULL OR NOT app_private.can('inventory.receive', NULL, d.warehouse_id) THEN
    PERFORM app_private.require_any('inventory.receive');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_version IS NOT NULL AND (jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- 5. ملف المورد ----------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_suppliers_set_profile(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_party uuid;
  s app.supplier_profiles;
  v_cur text := p ->> 'currency';
  v_ver integer;
BEGIN
  PERFORM app_private.require('procurement.manage_suppliers');
  BEGIN
    v_party := (p ->> 'party')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('party');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = v_party AND r.role = 'supplier') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_cur IS NOT NULL AND v_cur <> (SELECT x.base_currency FROM app.companies x WHERE x.id = c)
     AND NOT EXISTS (SELECT 1 FROM app.fx_rate_policies x WHERE x.company_id = c AND x.currency = v_cur) THEN
    PERFORM app_private.invalid_why('currency', 'FX_POLICY_MISSING', NULL);
  END IF;
  SELECT * INTO s FROM app.supplier_profiles x WHERE x.company_id = c AND x.party_id = v_party FOR UPDATE;
  IF s.party_id IS NOT NULL AND (p -> 'version') IS DISTINCT FROM to_jsonb(s.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = s.version::text;
  END IF;
  INSERT INTO app.supplier_profiles AS x (company_id, party_id, payment_terms_days, currency, rate_basis, renumbers_yearly, note, updated_by)
  VALUES (c, v_party, coalesce((p ->> 'payment_terms_days')::smallint, 0), v_cur, coalesce(p ->> 'rate_basis', 'official'),
    coalesce((p ->> 'renumbers_yearly')::boolean, false), nullif(btrim(coalesce(p ->> 'note', '')), ''), app.user_id())
  ON CONFLICT (company_id, party_id) DO UPDATE SET payment_terms_days = EXCLUDED.payment_terms_days, currency = EXCLUDED.currency,
    rate_basis = EXCLUDED.rate_basis, renumbers_yearly = EXCLUDED.renumbers_yearly, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'supplier_profile_set', v_party);
  RETURN app_private.res('supplier_profile', v_party, v_ver);
END $$;

-- 6. المسودة: حفظ (إنشاء أو تعديل) وحذف -------------------------------------------------------------
CREATE FUNCTION app_private.do_purchase_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_invoices;
  v_id uuid;
  v_wh uuid;
  v_branch uuid;
  v_sup uuid;
  v_tr uuid;
  v_date date := app_private.date_arg(p ->> 'date', 'date');
  v_due date := CASE WHEN p ->> 'due_date' IS NULL THEN NULL ELSE app_private.date_arg(p ->> 'due_date', 'due_date') END;
  v_cur text := coalesce(p ->> 'currency', (SELECT x.base_currency FROM app.companies x WHERE x.id = c));
  v_basis text := p ->> 'rate_basis';
  v_rate numeric;
  v_lines jsonb := app_private.purchase_lines(coalesce(p -> 'lines', '[]'), false);
  v_body jsonb;
  v_ver integer;
BEGIN
  BEGIN
    v_wh := (p ->> 'warehouse')::uuid;
    v_branch := (p ->> 'branch')::uuid;
    v_sup := (p ->> 'supplier')::uuid;
    v_tr := (p ->> 'treasury')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('invoice');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.warehouses x WHERE x.company_id = c AND x.id = v_wh) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_stock('inventory.receive', v_wh, v_lines);
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  IF v_sup IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = v_sup AND r.role = 'supplier' AND r.status = 'active') THEN
    PERFORM app_private.invalid('supplier');
  END IF;
  IF v_tr IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.id = v_tr) THEN
    PERFORM app_private.invalid('treasury');
  END IF;
  IF v_cur !~ '^[A-Z]{3}$' THEN
    PERFORM app_private.invalid('currency');
  END IF;
  IF p -> 'rate' IS NOT NULL AND jsonb_typeof(p -> 'rate') <> 'null' THEN
    IF jsonb_typeof(p -> 'rate') <> 'number' OR (p ->> 'rate')::numeric <= 0 OR (p ->> 'rate')::numeric >= 10000000000
       OR round((p ->> 'rate')::numeric, 10) <> (p ->> 'rate')::numeric THEN
      PERFORM app_private.invalid('rate');
    END IF;
    v_rate := (p ->> 'rate')::numeric;
  END IF;
  IF v_basis IS NOT NULL AND v_basis NOT IN ('official', 'market', 'actual') THEN
    PERFORM app_private.invalid('rate_basis');
  END IF;
  IF jsonb_typeof(coalesce(p -> 'advances', '[]')) <> 'array' OR jsonb_array_length(coalesce(p -> 'advances', '[]')) > 10 THEN
    PERFORM app_private.invalid('advances');
  END IF;
  v_body := jsonb_build_object('lines', v_lines, 'advances', coalesce(p -> 'advances', '[]'), 'rate', v_rate);
  IF p ->> 'invoice' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.purchase_invoices (company_id, id, status, branch_id, warehouse_id, supplier_id, doc_date, due_date, currency, rate_basis, rate_reference,
      supplier_no, supplier_no_key, settlement, treasury_id, note, body, created_by, updated_by)
    VALUES (c, v_id, 'draft', v_branch, v_wh, v_sup, v_date, v_due, v_cur, v_basis, nullif(btrim(coalesce(p ->> 'rate_reference', '')), ''),
      nullif(btrim(coalesce(p ->> 'supplier_no', '')), ''), app_private.norm_supplier_no(p ->> 'supplier_no'), coalesce(p ->> 'settlement', 'credit'), v_tr,
      nullif(btrim(coalesce(p ->> 'note', '')), ''), v_body, app.user_id(), app.user_id())
    RETURNING version INTO v_ver;
  ELSE
    d := app_private.guard_purchase(p ->> 'invoice', coalesce(p -> 'version', 'null'::jsonb));
    v_id := d.id;
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
    END IF;
    UPDATE app.purchase_invoices x SET branch_id = v_branch, warehouse_id = v_wh, supplier_id = v_sup, doc_date = v_date, due_date = v_due, currency = v_cur,
      rate_basis = v_basis, rate_reference = nullif(btrim(coalesce(p ->> 'rate_reference', '')), ''), supplier_no = nullif(btrim(coalesce(p ->> 'supplier_no', '')), ''),
      supplier_no_key = app_private.norm_supplier_no(p ->> 'supplier_no'), settlement = coalesce(p ->> 'settlement', 'credit'), treasury_id = v_tr,
      note = nullif(btrim(coalesce(p ->> 'note', '')), ''), body = v_body, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_draft_saved', v_id);
  RETURN app_private.res('purchase_invoice', v_id, v_ver);
END $$;

CREATE FUNCTION app_private.do_purchase_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_invoices;
BEGIN
  d := app_private.guard_purchase(p ->> 'invoice', coalesce(p -> 'version', 'null'::jsonb));
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  DELETE FROM app.purchase_invoices x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'purchase_draft_deleted', d.id);
  RETURN app_private.res('purchase_invoice', d.id);
END $$;

-- 7. الترحيل (D16): المخزون بالأساس لكل مخزن (حدث purchase_receipt: مخزون/grni)، والفاتورة بعملتها وسعرها المجمَّد
-- (حدث purchase_invoice: grni+ضريبة/المورد)، فيُقفل grni بالضبط. الدفعة المقدمة المطبَّقة بسعرها هي (IFRIC 22: D20) والباقي بسعر الفاتورة.
-- السعر: رسمي أو موازٍ = آخر سعر معتمد من نوعه بتاريخ الفاتورة؛ فعلي = سعر الفاتورة، وانحرافه عن المرجع فوق حد السياسة يحتاج سبباً ورمز تحقق (D13).
CREATE FUNCTION app_private.do_purchase_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_invoices;
  pol app.fx_rate_policies;
  v_base_cur text;
  v_rate numeric(20,10);
  v_rate_type text;
  v_ref numeric(20,10);
  v_ref_type text;
  v_dev numeric(9,3);
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_at timestamptz;
  v_lines jsonb;
  v_adv jsonb;
  x jsonb;
  a jsonb;
  it app.open_items;
  v_goods numeric(18,3) := 0;
  v_tax numeric(18,3) := 0;
  v_total numeric(18,3);
  v_adv_total numeric(18,3) := 0;
  v_portions jsonb := '[]';
  pt jsonb;
  v_left_tax numeric(18,3);
  v_ptax numeric(18,3);
  v_gbase numeric(18,3) := 0;
  v_n integer;
  i integer;
  v_vals numeric[];
  v_rem numeric(18,3);
  f numeric;
  bq numeric;
  spec boolean;
  v_wh uuid;
  v_key text;
  acc jsonb := '{}';
  cur jsonb;
  lots jsonb;
  lot jsonb;
  ser jsonb;
  l jsonb := '[]';
  w record;
  v_inv jsonb;
  v_doc uuid := app_private.new_id();
  v_no bigint;
  v_year integer;
  v_entry uuid;
  v_item uuid;
  v_due date;
  v_terms smallint;
  v_desc text;
  v_pay jsonb;
  v_ver integer;
BEGIN
  d := app_private.guard_purchase(p ->> 'invoice', coalesce(p -> 'version', 'null'::jsonb));
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  SELECT x.base_currency INTO v_base_cur FROM app.companies x WHERE x.id = c;
  IF d.supplier_id IS NULL OR NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = d.supplier_id AND r.role = 'supplier' AND r.status = 'active') THEN
    PERFORM app_private.invalid('supplier');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = d.branch_id AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  IF d.doc_date > app_private.op_date(p_op) THEN
    PERFORM app_private.invalid_why('date', 'FUTURE_DATE', NULL);
  END IF;
  IF d.due_date IS NOT NULL AND d.due_date < d.doc_date THEN
    PERFORM app_private.invalid('due_date');
  END IF;
  -- إعداد المدير «رقم فاتورة المورد إلزامي» يُفرض هنا لا في الواجهة وحدها
  IF d.supplier_no IS NULL AND EXISTS (SELECT 1 FROM app.document_ui_settings s WHERE s.company_id = c AND s.doc_kind = 'purchase_invoice'
       AND s.settings -> 'require_supplier_no' = 'true'::jsonb) THEN
    PERFORM app_private.invalid_why('supplier_no', 'SUPPLIER_NO_REQUIRED', NULL);
  END IF;
  v_lines := app_private.purchase_lines(coalesce(d.body -> 'lines', '[]'), true);
  IF jsonb_array_length(v_lines) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;
  v_adv := coalesce(d.body -> 'advances', '[]');

  -- السعر المجمَّد
  v_at := app_private.doc_rate_at(d.doc_date)::timestamptz;
  IF d.currency = v_base_cur THEN
    v_rate := 1;
  ELSE
    SELECT * INTO pol FROM app.fx_rate_policies x WHERE x.company_id = c AND x.currency = d.currency;
    IF pol.id IS NULL THEN
      RAISE EXCEPTION 'no fx policy for %', d.currency USING ERRCODE = 'QDSTA', DETAIL = 'FX_POLICY_MISSING';
    END IF;
    IF coalesce(d.rate_basis, pol.rate_type) IN ('official', 'market') THEN
      v_rate_type := coalesce(d.rate_basis, pol.rate_type);
      v_rate := (app_private.fx_rate_of(c, d.currency, v_at, v_rate_type)).rate;
    ELSE
      v_rate := (d.body ->> 'rate')::numeric;
      IF v_rate IS NULL OR v_rate <= 0 THEN
        PERFORM app_private.invalid('rate');
      END IF;
      -- المرجع: الموازي إن وُجد سعره المعتمد، وإلا نوع السياسة؛ والذمة تُقيَّم لاحقاً بنوع المرجع
      BEGIN
        v_ref := (app_private.fx_rate_of(c, d.currency, v_at, 'market')).rate;
        v_ref_type := 'market';
      EXCEPTION WHEN SQLSTATE 'QDSTA' THEN
        v_ref := (app_private.fx_rate_of(c, d.currency, v_at, pol.rate_type)).rate;
        v_ref_type := pol.rate_type;
      END;
      v_rate_type := v_ref_type;
      v_dev := round(abs(v_rate - v_ref) / v_ref * 100, 3);
      IF v_dev > pol.max_deviation_pct THEN
        IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
          RAISE EXCEPTION 'actual rate deviates % pct', v_dev USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_DEVIATION';
        END IF;
        PERFORM app_private.require_second_factor();
      END IF;
    END IF;
  END IF;

  -- رقم المورد (D10): قفل للمورد والرقم ثم الفحص، فالمتزامنان: واحد يُرحَّل والآخر DUPLICATE_SUPPLIER_INVOICE
  IF d.supplier_no_key IS NOT NULL THEN
    d.no_year := CASE WHEN coalesce((SELECT s.renumbers_yearly FROM app.supplier_profiles s WHERE s.company_id = c AND s.party_id = d.supplier_id), false)
                      THEN extract(year FROM d.doc_date)::smallint ELSE 0 END;
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text || d.supplier_id::text || d.supplier_no_key || d.no_year::text, 0));
    IF EXISTS (SELECT 1 FROM app.purchase_invoices x WHERE x.company_id = c AND x.supplier_id = d.supplier_id AND x.supplier_no_key = d.supplier_no_key
               AND x.no_year = d.no_year AND x.status = 'posted' AND x.id <> d.id) THEN
      RAISE EXCEPTION 'duplicate supplier invoice' USING ERRCODE = 'QDSTA', DETAIL = 'DUPLICATE_SUPPLIER_INVOICE';
    END IF;
  END IF;

  -- المبالغ بعملة الفاتورة
  FOR x IN SELECT jsonb_array_elements(v_lines) LOOP
    v_goods := v_goods + round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3) - (x ->> 'discount')::numeric;
    v_tax := v_tax + (x ->> 'tax')::numeric;
  END LOOP;
  v_total := v_goods + v_tax;
  IF v_total <= 0 THEN
    PERFORM app_private.invalid_why('lines', 'ZERO_TOTAL', NULL);
  END IF;

  -- الدفعات المقدمة المطبَّقة: بنود مدينة للمورد بعملة الفاتورة، والمبلغ ≤ المفتوح، والمجموع ≤ الإجمالي
  FOR a IN SELECT jsonb_array_elements(v_adv) LOOP
    IF jsonb_typeof(a) <> 'object' OR (a - '{item,amount}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid('advances');
    END IF;
    BEGIN
      SELECT * INTO it FROM app.open_items o WHERE o.company_id = c AND o.id = (a ->> 'item')::uuid FOR UPDATE;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('advances');
    END;
    IF it.id IS NULL OR it.party_id <> d.supplier_id OR it.side <> 'debit' OR it.currency <> d.currency OR it.open_tx <= 0
       OR NOT EXISTS (SELECT 1 FROM app.accounts ac WHERE ac.company_id = c AND ac.id = it.account_id AND ac.control_kind = 'payable') THEN
      PERFORM app_private.invalid('advances');
    END IF;
    f := app_private.money_arg(a -> 'amount', 'advances');
    IF f IS NULL OR f <= 0 OR f > it.open_tx THEN
      PERFORM app_private.invalid('advances');
    END IF;
    v_adv_total := v_adv_total + f;
    v_portions := v_portions || jsonb_build_array(jsonb_build_object('item', it.id, 'rate', it.rate, 'total', f, 'account', it.account_id));
  END LOOP;
  IF v_adv_total > v_total THEN
    PERFORM app_private.invalid_why('advances', 'ADVANCE_EXCEEDS', NULL);
  END IF;
  IF v_total - v_adv_total > 0 THEN
    v_portions := v_portions || jsonb_build_array(jsonb_build_object('rate', v_rate, 'total', v_total - v_adv_total));
  END IF;
  -- الضريبة بنسبة كل جزء، والأخير يأخذ الباقي؛ وأساس البضاعة مجموع الأجزاء بأسعارها
  v_left_tax := v_tax;
  v_n := jsonb_array_length(v_portions);
  FOR i IN 0 .. v_n - 1 LOOP
    pt := v_portions -> i;
    v_ptax := CASE WHEN i = v_n - 1 THEN v_left_tax ELSE least(v_left_tax, round(v_tax * (pt ->> 'total')::numeric / v_total, 3)) END;
    v_left_tax := v_left_tax - v_ptax;
    pt := pt || jsonb_build_object('tax', v_ptax, 'goods', (pt ->> 'total')::numeric - v_ptax);
    v_portions := jsonb_set(v_portions, ARRAY[i::text], pt);
    v_gbase := v_gbase + round(((pt ->> 'total')::numeric - v_ptax) * (pt ->> 'rate')::numeric, 3);
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_portions) e WHERE (e ->> 'goods')::numeric < 0) THEN
    PERFORM app_private.invalid_why('advances', 'ADVANCE_EXCEEDS', NULL);
  END IF;

  -- قيمة كل سطر بالأساس: أساس البضاعة موزعاً على صافي السطور بأكبر باقٍ (بالمليم)، فالمجموع = الأساس بالضبط
  v_n := jsonb_array_length(v_lines);
  v_vals := array_fill(0::numeric, ARRAY[v_n]);
  IF v_goods > 0 THEN
    v_rem := v_gbase;
    FOR i IN 1 .. v_n LOOP
      x := v_lines -> (i - 1);
      v_vals[i] := trunc(v_gbase * (round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3) - (x ->> 'discount')::numeric) / v_goods, 3);
      v_rem := v_rem - v_vals[i];
    END LOOP;
    FOR i IN SELECT o.n FROM (SELECT g.n, (v_gbase * (round(((v_lines -> (g.n - 1)) ->> 'qty')::numeric * ((v_lines -> (g.n - 1)) ->> 'price')::numeric, 3)
                 - ((v_lines -> (g.n - 1)) ->> 'discount')::numeric) / v_goods) AS share FROM generate_series(1, v_n) g (n)) o
              ORDER BY o.share - trunc(o.share, 3) DESC, o.n LOOP
      EXIT WHEN v_rem <= 0;
      v_vals[i] := v_vals[i] + 0.001;
      v_rem := v_rem - 0.001;
    END LOOP;
  END IF;

  -- سطور المخزون: لكل (مخزن، متغير) سطر واحد، والكمية بالأساس = (الكمية + البونص) × معامل الوحدة
  FOR i IN 1 .. v_n LOOP
    x := v_lines -> (i - 1);
    v_wh := coalesce((x ->> 'warehouse')::uuid, d.warehouse_id);
    f := coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (x ->> 'unit')::uuid), 1);
    bq := ((x ->> 'qty')::numeric + (x ->> 'bonus')::numeric) * f;
    IF round(bq, 3) <> bq THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    SELECT pr.track_serial AND pr.valuation = 'specific' INTO spec FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
    WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid;
    v_key := v_wh::text || ':' || (x ->> 'variant');
    cur := coalesce(acc -> v_key, jsonb_build_object('warehouse', v_wh, 'variant', x ->> 'variant', 'qty', 0, 'value', 0, 'lots', '{}'::jsonb, 'serials', '[]'::jsonb));
    lots := cur -> 'lots';
    FOR lot IN SELECT jsonb_array_elements(x -> 'lots') LOOP
      lots := jsonb_set(lots, ARRAY[app_private.norm_lot_no(lot ->> 'lot_no')], jsonb_build_object('lot_no', lot ->> 'lot_no',
        'expiry', coalesce(lots -> app_private.norm_lot_no(lot ->> 'lot_no') -> 'expiry', lot -> 'expiry'),
        'qty', coalesce((lots -> app_private.norm_lot_no(lot ->> 'lot_no') ->> 'qty')::numeric, 0) + (lot ->> 'qty')::numeric));
    END LOOP;
    SELECT coalesce(jsonb_agg(jsonb_build_object('sn', s #>> '{}') || CASE WHEN spec THEN jsonb_build_object('unit_cost', round(v_vals[i] / bq, 3)) ELSE '{}' END), '[]')
    INTO ser FROM jsonb_array_elements(x -> 'serials') s;
    acc := jsonb_set(acc, ARRAY[v_key], cur || jsonb_build_object('qty', (cur ->> 'qty')::numeric + bq, 'value', (cur ->> 'value')::numeric + v_vals[i],
      'lots', lots, 'serials', (cur -> 'serials') || ser));
  END LOOP;
  FOR v_key, cur IN SELECT e.key, e.value FROM jsonb_each(acc) e ORDER BY e.key LOOP
    l := l || jsonb_build_array(jsonb_build_object('warehouse', cur -> 'warehouse', 'variant', cur -> 'variant', 'qty', cur -> 'qty', 'value', cur -> 'value')
      || CASE WHEN cur -> 'lots' <> '{}'::jsonb THEN jsonb_build_object('lots', (SELECT jsonb_agg(CASE WHEN e.value -> 'expiry' = 'null'::jsonb THEN e.value - 'expiry' ELSE e.value END ORDER BY e.key) FROM jsonb_each(cur -> 'lots') e)) ELSE '{}' END
      || CASE WHEN jsonb_array_length(cur -> 'serials') > 0 THEN jsonb_build_object('serials', cur -> 'serials') ELSE '{}' END);
  END LOOP;
  FOR v_wh IN SELECT DISTINCT (e ->> 'warehouse')::uuid FROM jsonb_array_elements(l) e LOOP
    PERFORM app_private.require_stock('inventory.receive', v_wh, (SELECT jsonb_agg(e) FROM jsonb_array_elements(l) e WHERE (e ->> 'warehouse')::uuid = v_wh));
  END LOOP;

  -- الرقم ثم المخزون ثم القيود (المستند المالك يرحّل قيده: E7)
  v_year := extract(year FROM d.doc_date)::integer;
  v_no := app_private.next_document_no(d.branch_id, 'purchase_invoice', v_year);
  v_desc := 'فاتورة شراء ' || app_private.document_number(d.branch_id, 'purchase_invoice', v_year, v_no)
    || coalesce(' · رقم المورد ' || d.supplier_no, '');
  PERFORM app_private.stock_apply(v_doc, 'purchase_receipt', false, l);
  PERFORM app_private.stock_document(v_doc, 'purchase_receipt', d.branch_id, p_op, NULL);
  FOR w IN SELECT (e ->> 'warehouse')::uuid AS wh, sum((e ->> 'value')::numeric) AS v FROM jsonb_array_elements(l) e GROUP BY 1 HAVING sum((e ->> 'value')::numeric) > 0 ORDER BY 1 LOOP
    SELECT jsonb_object_agg(r.key, w.wh) INTO v_inv FROM app.posting_roles r WHERE r.control_kind = 'inventory';
    PERFORM app_private.ledger_post(p_op, 'purchase_receipt', 'purchase_invoice', d.id, d.doc_date, d.branch_id,
      jsonb_build_object('amount', w.v), '{}', jsonb_build_object('warehouses', v_inv, 'description', v_desc));
  END LOOP;
  SELECT s.payment_terms_days INTO v_terms FROM app.supplier_profiles s WHERE s.company_id = c AND s.party_id = d.supplier_id;
  v_due := coalesce(d.due_date, d.doc_date + coalesce(v_terms, 0));
  FOR pt IN SELECT jsonb_array_elements(v_portions) LOOP
    v_entry := app_private.ledger_post(p_op, 'purchase_invoice', 'purchase_invoice', d.id, d.doc_date, d.branch_id,
      jsonb_build_object('goods', (pt ->> 'goods')::numeric, 'tax', (pt ->> 'tax')::numeric, 'total', (pt ->> 'total')::numeric), '{}',
      app_private.subledger_context(NULL, NULL, d.supplier_id) || jsonb_build_object('currency', d.currency, 'due_date', v_due, 'description', v_desc)
      || CASE WHEN d.currency <> v_base_cur THEN jsonb_strip_nulls(jsonb_build_object('rate', (pt ->> 'rate')::numeric, 'rate_type', v_rate_type)) ELSE '{}' END);
    SELECT o.id INTO v_item FROM app.open_items o WHERE o.company_id = c AND o.entry_id = v_entry AND o.party_id = d.supplier_id AND o.side = 'credit' ORDER BY o.line_no LIMIT 1;
    IF pt ? 'item' THEN
      PERFORM app_private.allocate_items(p_op, (pt ->> 'item')::uuid, v_item, (pt ->> 'total')::numeric, 'payment', NULL, 'advances', d.branch_id);
    ELSIF d.settlement = 'cash' THEN
      -- النقدي: سند صرف بالسعر المجمَّد نفسه مخصص لبند الفاتورة (فلا فرق عملة)، بموافقات السند وفحوصه
      IF d.treasury_id IS NULL OR (SELECT t.currency FROM app.treasuries t WHERE t.company_id = c AND t.id = d.treasury_id) <> d.currency THEN
        PERFORM app_private.invalid_why('treasury', 'CURRENCY_MISMATCH', NULL);
      END IF;
      v_pay := app_private.payment(p_op, jsonb_build_object('party', d.supplier_id, 'branch', d.branch_id, 'date', d.doc_date::text,
        'splits', jsonb_build_array(jsonb_build_object('treasury', d.treasury_id, 'amount', (pt ->> 'total')::numeric, 'channel', 'cash')),
        'allocations', jsonb_build_array(jsonb_build_object('item', v_item, 'amount', (pt ->> 'total')::numeric)),
        'reason', coalesce(v_reason, v_desc),
        '_fx', CASE WHEN d.currency <> v_base_cur THEN jsonb_strip_nulls(jsonb_build_object('rate', (pt ->> 'rate')::numeric, 'rate_type', v_rate_type)) ELSE '{}' END),
        'disburse');
      IF v_pay ->> 'type' IS DISTINCT FROM 'payment' THEN
        RAISE EXCEPTION 'cash payment needs approval' USING ERRCODE = 'QDSTA', DETAIL = 'PAYMENT_APPROVAL_REQUIRED';
      END IF;
      d.payment_id := (v_pay ->> 'id')::uuid;
    END IF;
  END LOOP;

  INSERT INTO app.purchase_invoice_lines (company_id, invoice_id, line_no, variant_id, unit_id, factor, qty, bonus_qty, price, discount, tax, net_tx, value_base, warehouse_id, note)
  SELECT c, d.id, g.n, (e ->> 'variant')::uuid, (e ->> 'unit')::uuid,
    coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (e ->> 'unit')::uuid), 1),
    (e ->> 'qty')::numeric, (e ->> 'bonus')::numeric, (e ->> 'price')::numeric, (e ->> 'discount')::numeric, (e ->> 'tax')::numeric,
    round((e ->> 'qty')::numeric * (e ->> 'price')::numeric, 3) - (e ->> 'discount')::numeric, v_vals[g.n],
    coalesce((e ->> 'warehouse')::uuid, d.warehouse_id), e ->> 'note'
  FROM generate_series(1, v_n) g (n) CROSS JOIN LATERAL (SELECT v_lines -> (g.n - 1) AS e) z;

  UPDATE app.purchase_invoices x SET status = 'posted', rate = v_rate, ref_rate = v_ref, ref_rate_type = v_ref_type, deviation_pct = v_dev,
    no_year = d.no_year, goods_tx = v_goods, tax_tx = v_tax, total_tx = v_total, goods_base = v_gbase,
    total_base = v_gbase + (SELECT coalesce(sum(round((e ->> 'tax')::numeric * (e ->> 'rate')::numeric, 3)), 0) FROM jsonb_array_elements(v_portions) e),
    advance_tx = v_adv_total, due_date = v_due, year = v_year, no = v_no, stock_document_id = v_doc, payment_id = d.payment_id,
    posted_by = app.user_id(), posted_at = now(), post_reason = v_reason, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_invoice_posted', d.id);
  RETURN app_private.res('purchase_invoice', d.id, v_ver);
END $$;

-- 8. العكس برمز التحقق: يفك تخصيصات بنود الفاتورة (فما دُفع نقداً أو مقدماً يعود دفعة مقدمة للمورد)، ويعكس قيودها ومستند مخزونها.
CREATE FUNCTION app_private.do_purchase_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_invoices;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_date date;
  v_items uuid[];
  e record;
  l jsonb;
  w uuid;
  v_doc uuid := app_private.new_id();
  v_ver integer;
BEGIN
  d := app_private.guard_purchase(p ->> 'invoice', p -> 'version');
  IF d.status <> 'posted' THEN
    RAISE EXCEPTION 'invoice is %', d.status USING ERRCODE = 'QDSTA', DETAIL = CASE d.status WHEN 'reversed' THEN 'ALREADY_REVERSED' ELSE 'NOT_POSTED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  IF v_date < d.doc_date THEN
    PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
  END IF;
  SELECT array_agg(o.id) INTO v_items FROM app.open_items o JOIN app.journal_entries j ON j.company_id = o.company_id AND j.id = o.entry_id
  WHERE o.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = d.id AND j.kind = 'event';
  PERFORM app_private.unreconcile(p_op, coalesce(v_items, '{}'), v_date, v_reason);
  FOR e IN SELECT j.id FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = d.id AND j.kind = 'event'
           ORDER BY j.entry_seq, j.id LOOP
    PERFORM app_private.ledger_reverse(p_op, e.id, v_date, v_reason, 'purchase_invoice', d.id);
  END LOOP;
  SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'qty', -m.qty_delta, 'value', -m.value_delta)
      || coalesce((SELECT jsonb_build_object('lots', jsonb_agg(jsonb_build_object('lot', ml.lot_id, 'qty', abs(ml.qty_delta)) ORDER BY ml.lot_id))
           FROM app.movement_lots ml WHERE ml.company_id = c AND ml.warehouse_id = m.warehouse_id AND ml.variant_id = m.variant_id AND ml.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
      || coalesce((SELECT jsonb_build_object('serials', jsonb_agg(CASE WHEN m.qty_delta > 0 THEN to_jsonb(ms.unit_id::text) ELSE jsonb_build_object('unit', ms.unit_id) END ORDER BY ms.unit_id))
           FROM app.movement_serials ms WHERE ms.company_id = c AND ms.warehouse_id = m.warehouse_id AND ms.variant_id = m.variant_id AND ms.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
    ORDER BY m.line_no)
  INTO l FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = d.stock_document_id;
  FOR w IN SELECT DISTINCT (x ->> 'warehouse')::uuid FROM jsonb_array_elements(l) x LOOP
    PERFORM app_private.require_stock('inventory.receive', w, (SELECT jsonb_agg(x) FROM jsonb_array_elements(l) x WHERE (x ->> 'warehouse')::uuid = w));
  END LOOP;
  PERFORM app_private.stock_apply(v_doc, 'purchase_receipt', true, l);
  PERFORM app_private.stock_document(v_doc, 'purchase_receipt', d.branch_id, p_op, d.stock_document_id);
  UPDATE app.purchase_invoices x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason,
    reversal_stock_document_id = v_doc, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_invoice_reversed', d.id);
  RETURN app_private.res('purchase_invoice', d.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_purchase_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_purchase_reverse(p_op, p, p_expected);
END $$;

-- 9. منصة الفواتير: أعمدة المستخدم (لكل شاشة) والإعدادات العامة للمستند ----------------------------------------
CREATE FUNCTION app_private.do_ui_set_prefs(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_screen text := p ->> 'screen';
  v_prefs jsonb := p -> 'prefs';
  v_ver integer;
BEGIN
  PERFORM app_private.require_member();
  IF v_screen IS NULL OR v_screen !~ '^[a-z][a-z0-9_.]{2,39}$' THEN
    PERFORM app_private.invalid('screen');
  END IF;
  IF jsonb_typeof(v_prefs) IS DISTINCT FROM 'object' OR (v_prefs - '{columns,widths,density}'::text[]) <> '{}'::jsonb
     OR (v_prefs ? 'columns' AND (jsonb_typeof(v_prefs -> 'columns') <> 'array' OR jsonb_array_length(v_prefs -> 'columns') > 40
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_prefs -> 'columns') e WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[a-z][a-z0-9_]{0,29}$')))
     OR (v_prefs ? 'widths' AND (jsonb_typeof(v_prefs -> 'widths') <> 'object'
         OR EXISTS (SELECT 1 FROM jsonb_each(v_prefs -> 'widths') e WHERE e.key !~ '^[a-z][a-z0-9_]{0,29}$' OR jsonb_typeof(e.value) <> 'number'
                    OR (e.value #>> '{}')::numeric NOT BETWEEN 30 AND 600)))
     OR (v_prefs ? 'density' AND coalesce(v_prefs ->> 'density', '') NOT IN ('compact', 'normal')) THEN
    PERFORM app_private.invalid('prefs');
  END IF;
  INSERT INTO app.user_ui_prefs AS x (company_id, user_id, screen, prefs) VALUES (c, app.user_id(), v_screen, v_prefs)
  ON CONFLICT (company_id, user_id, screen) DO UPDATE SET prefs = EXCLUDED.prefs
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'ui_prefs_saved', app.user_id());
  RETURN app_private.res('user_ui_prefs', app.user_id(), v_ver);
END $$;

-- الإعدادات العامة (D6): الأعمدة الإلزامية والمتاحة، وإلزام رقم المورد، والسداد ونوع السعر الافتراضيان، وتنسيق الطباعة.
CREATE FUNCTION app_private.do_invoice_settings_set(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_kind text := p ->> 'kind';
  v_s jsonb := p -> 'settings';
  s app.document_ui_settings;
  v_ver integer;
BEGIN
  PERFORM app_private.require('settings.manage');
  IF v_kind IS DISTINCT FROM 'purchase_invoice' THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF jsonb_typeof(v_s) IS DISTINCT FROM 'object'
     OR (v_s - '{required_columns,hidden_columns,require_supplier_no,default_settlement,default_rate_basis,print_format,show_last_price}'::text[]) <> '{}'::jsonb
     OR EXISTS (SELECT 1 FROM unnest('{required_columns,hidden_columns}'::text[]) k WHERE v_s ? k AND (jsonb_typeof(v_s -> k) <> 'array' OR jsonb_array_length(v_s -> k) > 40
                OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_s -> k) e WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[a-z][a-z0-9_]{0,29}$')))
     OR EXISTS (SELECT 1 FROM unnest('{require_supplier_no,show_last_price}'::text[]) k WHERE v_s ? k AND jsonb_typeof(v_s -> k) <> 'boolean')
     OR (v_s ? 'default_settlement' AND coalesce(v_s ->> 'default_settlement', '') NOT IN ('credit', 'cash'))
     OR (v_s ? 'default_rate_basis' AND coalesce(v_s ->> 'default_rate_basis', '') NOT IN ('official', 'market', 'actual'))
     OR (v_s ? 'print_format' AND coalesce(v_s ->> 'print_format', '') NOT IN ('a4', 'receipt80')) THEN
    PERFORM app_private.invalid('settings');
  END IF;
  SELECT * INTO s FROM app.document_ui_settings x WHERE x.company_id = c AND x.doc_kind = v_kind FOR UPDATE;
  IF s.doc_kind IS NOT NULL AND (p -> 'version') IS DISTINCT FROM to_jsonb(s.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = s.version::text;
  END IF;
  INSERT INTO app.document_ui_settings AS x (company_id, doc_kind, settings, updated_by) VALUES (c, v_kind, v_s, app.user_id())
  ON CONFLICT (company_id, doc_kind) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'invoice_settings_set', c);
  RETURN app_private.res('document_ui_settings', c, v_ver);
END $$;

-- 10. السند: نسخة 0074 كاملة + _fx داخلي (السعر المجمَّد ونوعه من فاتورة الشراء النقدية؛ مخطط الأمر في الخادم يرفضه من الخارج)
CREATE OR REPLACE FUNCTION app_private.payment(p_op uuid, p jsonb, p_dir text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_party uuid := (p ->> 'party')::uuid;
  v_branch uuid := (p ->> 'branch')::uuid;
  v_perm text := CASE p_dir WHEN 'receive' THEN 'payments.collect' ELSE 'payments.disburse' END;
  v_role text := CASE p_dir WHEN 'receive' THEN 'customer' ELSE 'supplier' END;
  v_date date;
  v_recovery boolean := false;
  v_event text;
  v_splits jsonb := p -> 'splits';
  v_allocs jsonb := coalesce(p -> 'allocations', '[]'::jsonb);
  v_adj jsonb := p -> 'adjustment';
  v_adj_kind text;
  v_adj_amt numeric(18,3);
  v_adj_entry uuid;
  v_total numeric(18,3) := 0;
  v_cur text;
  v_no bigint;
  v_prior uuid;
  v_rate_at text;
  v_gate jsonb;
  v_entries uuid[] := '{}';
  s jsonb;
  t app.treasuries;
  v_amt numeric(18,3);
  v_entry uuid;
  i integer := 0;
  a jsonb;
  tgt app.open_items;
  v_left numeric(18,3);
  v_take numeric(18,3);
  src record;
BEGIN
  PERFORM app_private.require(v_perm, v_branch);
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  v_date := app_private.date_arg(p ->> 'date', 'date');
  v_rate_at := app_private.doc_rate_at(v_date);
  IF NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_party) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.created_by INTO v_prior FROM app.party_roles x WHERE x.company_id = c AND x.party_id = v_party AND x.role = v_role AND x.status = 'active';
  IF NOT FOUND THEN
    PERFORM app_private.invalid('party');
  END IF;
  IF p ? 'recovery' THEN
    IF jsonb_typeof(p -> 'recovery') <> 'boolean' OR p_dir <> 'receive' THEN
      PERFORM app_private.invalid('recovery');
    END IF;
    v_recovery := (p ->> 'recovery')::boolean;
  END IF;
  IF v_recovery AND NOT EXISTS (SELECT 1 FROM app.allocations al JOIN app.open_items oi ON oi.company_id = al.company_id AND oi.id = al.debit_item_id
                                WHERE al.company_id = c AND al.kind = 'write_off' AND oi.party_id = v_party) THEN
    PERFORM app_private.invalid('recovery');
  END IF;
  IF jsonb_typeof(v_splits) IS DISTINCT FROM 'array' OR jsonb_array_length(v_splits) < 1 OR jsonb_array_length(v_splits) > 10 THEN
    PERFORM app_private.invalid('splits');
  END IF;
  IF jsonb_typeof(v_allocs) <> 'array' OR (v_recovery AND jsonb_array_length(v_allocs) > 0) THEN
    PERFORM app_private.invalid('allocations');
  END IF;
  FOR s IN SELECT jsonb_array_elements(v_splits) LOOP
    IF jsonb_typeof(s) <> 'object' OR (s - '{treasury,amount,channel,reference,value_date}'::text[]) <> '{}'::jsonb
       OR coalesce(s ->> 'channel', '') NOT IN ('cash', 'card', 'transfer', 'wallet')
       OR (s ? 'reference' AND char_length(btrim(coalesce(s ->> 'reference', ''))) NOT BETWEEN 1 AND 80) THEN
      PERFORM app_private.invalid('splits');
    END IF;
    IF s ? 'value_date' THEN
      PERFORM app_private.date_arg(s ->> 'value_date', 'splits');
    END IF;
    BEGIN
      t := app_private.treasury_of((s ->> 'treasury')::uuid, 'splits');
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('splits');
    END;
    IF t.branch_id <> v_branch THEN
      PERFORM app_private.invalid_why('splits', 'TREASURY_BRANCH', NULL);
    END IF;
    IF t.currency <> coalesce(v_cur, t.currency) THEN
      PERFORM app_private.invalid_why('splits', 'CURRENCY_MISMATCH', NULL);
    END IF;
    v_cur := t.currency;
    v_amt := app_private.parse_amount(s -> 'amount', 'splits');
    IF v_amt <= 0 THEN
      PERFORM app_private.invalid('splits');
    END IF;
    v_total := v_total + v_amt;
  END LOOP;
  IF v_adj IS NOT NULL AND v_adj <> 'null'::jsonb THEN
    IF jsonb_typeof(v_adj) <> 'object' OR (v_adj - '{kind,amount}'::text[]) <> '{}'::jsonb OR v_recovery
       OR coalesce(v_adj ->> 'kind', '') NOT IN (SELECT unnest(CASE p_dir WHEN 'receive' THEN '{fee,discount,rounding}'::text[] ELSE '{discount,rounding}'::text[] END)) THEN
      PERFORM app_private.invalid('adjustment');
    END IF;
    v_adj_kind := v_adj ->> 'kind';
    v_adj_amt := app_private.parse_amount(v_adj -> 'amount', 'adjustment');
    IF v_adj_amt <= 0 THEN
      PERFORM app_private.invalid('adjustment');
    END IF;
    IF jsonb_array_length(v_allocs) = 0 THEN
      PERFORM app_private.invalid_why('adjustment', 'ADJUSTMENT_NEEDS_INVOICE', NULL);
    END IF;
  END IF;
  FOR a IN SELECT jsonb_array_elements(v_allocs) LOOP
    IF jsonb_typeof(a) <> 'object' OR (a - '{item,amount}'::text[]) <> '{}'::jsonb OR NOT (a ? 'item') THEN
      PERFORM app_private.invalid('allocations');
    END IF;
  END LOOP;
  IF p_dir = 'disburse' AND v_prior IS NOT NULL THEN
    PERFORM app_private.sod_check_document('payments.disburse', 'procurement.manage_suppliers', v_prior, p ->> 'reason');
  END IF;
  IF p_dir = 'disburse' THEN
    v_gate := app_private.approval_gate(p_op, 'payments.disburse', p, app_private.base_value(v_total, v_cur, v_date), v_branch, NULL);
    IF v_gate IS NOT NULL THEN
      RETURN v_gate;
    END IF;
  END IF;
  v_event := CASE WHEN p_dir = 'disburse' THEN 'supplier_payment' WHEN v_recovery THEN 'credit_loss_recovery' ELSE 'customer_receipt' END;

  -- الرقم (عدّاد المستند قبل L6)، ثم L6، ثم البنود المستهدفة
  v_no := app_private.next_document_no(v_branch, CASE p_dir WHEN 'receive' THEN 'receipt' ELSE 'disbursement' END, extract(year FROM v_date)::int);
  PERFORM app_private.lock_period_shared(c);
  BEGIN
    PERFORM 1 FROM app.open_items x WHERE x.company_id = c
      AND x.id IN (SELECT (e ->> 'item')::uuid FROM jsonb_array_elements(v_allocs) e) ORDER BY x.id FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('allocations');
  END;
  IF v_adj_kind IS NOT NULL THEN
    v_adj_entry := app_private.ledger_post(p_op, CASE p_dir WHEN 'receive' THEN 'payment_adjustment_in' ELSE 'payment_adjustment_out' END, 'payment', v,
      v_date, v_branch, jsonb_build_object('amount', v_adj_amt), jsonb_build_object('kind', v_adj_kind),
      app_private.subledger_context(NULL, NULL, v_party) || jsonb_build_object('currency', v_cur, 'rate_at', v_rate_at, 'monetary', false));
    v_entries := v_entries || v_adj_entry;
  END IF;
  INSERT INTO app.payments (company_id, id, direction, party_id, branch_id, payment_date, amount, currency, year, no, reason, actor_id, operation_id,
    adjustment_kind, adjustment_amount, adjustment_entry_id)
  VALUES (c, v, p_dir, v_party, v_branch, v_date, v_total, v_cur, extract(year FROM v_date)::smallint, v_no,
    nullif(btrim(coalesce(p ->> 'reason', '')), ''), app.user_id(), p_op, v_adj_kind, v_adj_amt, v_adj_entry);
  FOR s IN SELECT jsonb_array_elements(v_splits) LOOP
    i := i + 1;
    v_amt := app_private.parse_amount(s -> 'amount', 'splits');
    v_entry := app_private.ledger_post(p_op, v_event, 'payment', v, v_date, v_branch, jsonb_build_object('amount', v_amt), '{}',
      app_private.subledger_context((s ->> 'treasury')::uuid, NULL, v_party) || jsonb_build_object('monetary', false, 'rate_at', v_rate_at)
      || coalesce(p -> '_fx', '{}'::jsonb));
    INSERT INTO app.payment_splits (company_id, payment_id, line_no, treasury_id, amount, channel, reference, entry_id, value_date)
    VALUES (c, v, i, (s ->> 'treasury')::uuid, v_amt, s ->> 'channel', nullif(btrim(coalesce(s ->> 'reference', '')), ''), v_entry,
      CASE WHEN s ? 'value_date' THEN (s ->> 'value_date')::date END);
    v_entries := v_entries || v_entry;
  END LOOP;

  -- التخصيص: كل بند مستهدف من الجهة المقابلة، يُغطى من بنود السند بترتيبها (الدفعات ثم التسوية)
  FOR a IN SELECT jsonb_array_elements(v_allocs) LOOP
    SELECT * INTO tgt FROM app.open_items x WHERE x.company_id = c AND x.id = (a ->> 'item')::uuid;
    IF tgt.id IS NULL OR tgt.party_id <> v_party OR tgt.side <> (CASE p_dir WHEN 'receive' THEN 'debit' ELSE 'credit' END) THEN
      PERFORM app_private.invalid('allocations');
    END IF;
    v_left := CASE WHEN a ? 'amount' THEN app_private.parse_amount(a -> 'amount', 'allocations') ELSE least(tgt.open_tx, (
      SELECT coalesce(sum(o.open_tx), 0) FROM app.open_items o WHERE o.company_id = c AND o.entry_id = ANY (v_entries) AND o.account_id = tgt.account_id)) END;
    IF v_left <= 0 OR v_left > tgt.open_tx THEN
      PERFORM app_private.invalid('allocations');
    END IF;
    FOR src IN
      SELECT o.id, o.open_tx FROM app.open_items o
      LEFT JOIN app.payment_splits ps ON ps.company_id = o.company_id AND ps.payment_id = v AND ps.entry_id = o.entry_id
      WHERE o.company_id = c AND o.entry_id = ANY (v_entries) AND o.open_tx > 0 AND o.account_id = tgt.account_id
      ORDER BY ps.line_no NULLS LAST, o.line_no, o.installment_no NULLS FIRST
    LOOP
      EXIT WHEN v_left = 0;
      v_take := least(v_left, src.open_tx);
      PERFORM app_private.allocate_items(p_op,
        CASE p_dir WHEN 'receive' THEN tgt.id ELSE src.id END, CASE p_dir WHEN 'receive' THEN src.id ELSE tgt.id END,
        v_take, 'payment', NULL, 'allocations', v_branch);
      v_left := v_left - v_take;
      SELECT * INTO tgt FROM app.open_items x WHERE x.company_id = c AND x.id = tgt.id;
    END LOOP;
    IF v_left > 0 THEN
      PERFORM app_private.invalid('allocations');
    END IF;
  END LOOP;
  -- التسوية لا تُترك معلّقة: بندها يُستهلك كله في التخصيص
  IF v_adj_entry IS NOT NULL AND EXISTS (SELECT 1 FROM app.open_items o WHERE o.company_id = c AND o.entry_id = v_adj_entry AND o.open_tx > 0) THEN
    PERFORM app_private.invalid_why('adjustment', 'ADJUSTMENT_EXCEEDS', NULL);
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), CASE p_dir WHEN 'receive' THEN 'payment_received' ELSE 'payment_disbursed' END, v);
  RETURN app_private.res('payment', v, 1);
END $$;

-- 11. أفعال التدقيق الجديدة ← الكيان: نسخة 0078 + R6-4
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
    WHEN p_action LIKE 'account\_voucher\_%' THEN 'account_voucher' -- R6-3B
    WHEN p_action LIKE 'account\_%' THEN 'account'
    WHEN p_action LIKE 'cost\_center\_%' THEN 'cost_center'
    WHEN p_action LIKE 'dimension\_%' THEN 'dimension_definition'
    WHEN p_action LIKE 'accounting\_%' THEN 'accounting_profile'
    WHEN p_action = 'determination_set' THEN 'account_determination'
    WHEN p_action LIKE 'rule\_set\_%' THEN 'posting_rule_set'
    WHEN p_action LIKE 'journal\_draft\_%' THEN 'journal_draft' -- R6-3
    WHEN p_action LIKE 'opening\_draft\_%' THEN 'opening_draft' -- R6-3
    WHEN p_action LIKE 'finance\_draft\_%' THEN 'finance_draft' -- R6-3B
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action LIKE 'fiscal\_year\_%' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    WHEN p_action LIKE 'party\_%' THEN 'party'
    WHEN p_action LIKE 'treasury\_transfer\_%' THEN 'treasury_transfer'
    WHEN p_action LIKE 'treasury\_exchange\_%' THEN 'treasury_exchange' -- R6-3B
    WHEN p_action LIKE 'treasury\_%' THEN 'treasury'
    WHEN p_action LIKE 'payment\_%' THEN 'payment'
    WHEN p_action IN ('allocation_recorded', 'allocation_undone') THEN 'allocation'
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
    WHEN p_action = 'advance_repaid' THEN 'advance_repayment' -- R6-3B
    WHEN p_action LIKE 'bank\_rec\_%' THEN 'bank_reconciliation' -- R6-3C
    WHEN p_action LIKE 'purchase\_%' THEN 'purchase_invoice' -- R6-4
    WHEN p_action = 'supplier_profile_set' THEN 'supplier_profile'
    WHEN p_action = 'invoice_settings_set' THEN 'document_ui_settings'
    WHEN p_action = 'ui_prefs_saved' THEN 'user_ui_prefs'
    WHEN p_action LIKE 'period\_%' THEN 'period'
    ELSE 'membership' END
$$;

-- 12. الأوامر ------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('suppliers.set_profile', 1, 'company', 'do_suppliers_set_profile', 'procurement.manage_suppliers', 'payload', 'normal', false, false, false, 1,
   '{party,version,payment_terms_days,currency,rate_basis,renumbers_yearly,note}', true, NULL, NULL, '{}'),
  ('purchases.save', 1, 'company', 'do_purchase_save', 'inventory.receive', 'payload', 'normal', false, false, false, 500,
   '{invoice,version,branch,warehouse,supplier,date,due_date,currency,rate_basis,rate,rate_reference,supplier_no,settlement,treasury,advances,note,lines}', true, NULL, NULL, '{}'),
  ('purchases.delete', 1, 'company', 'do_purchase_delete', 'inventory.receive', 'entity', 'normal', false, false, false, 1, '{invoice,version}', true, NULL, NULL, '{}'),
  ('purchases.post', 1, 'company', 'do_purchase_post', 'inventory.receive', 'entity', 'high', false, false, false, 500, '{invoice,version,reason}', true, NULL, NULL, '{}'),
  ('purchases.reverse', 1, 'company', 'do_purchase_reverse_mfa', 'inventory.receive', 'entity', 'high', true, false, false, 500, '{invoice,version,reason,date}', true, NULL, NULL, '{}'),
  ('ui.set_prefs', 1, 'company', 'do_ui_set_prefs', NULL, 'company', 'normal', false, false, false, 1, '{screen,prefs}', true, NULL, NULL, '{}'),
  ('invoice_settings.set', 1, 'company', 'do_invoice_settings_set', 'settings.manage', 'company', 'normal', false, false, false, 1, '{kind,version,settings}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 13. القراءات ----------------------------------------------------------------------------------
-- القائمة: الأحدث أولاً (id تنازلياً، والتالي = الأقدم)، ويرى كل فاتورة من يستلم في مخزنها.
CREATE FUNCTION app.list_purchase_invoices(p_q text, p_status text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, supplier_id uuid, supplier_name text, supplier_no text, currency text,
  total_tx numeric, total_base numeric, warehouse_id uuid, branch_id uuid, settlement text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'posted', 'reversed') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY SELECT x.id, x.status, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no) END,
    x.doc_date, x.supplier_id, pt.name, x.supplier_no, x.currency,
    coalesce(x.total_tx, (SELECT sum(app_private.draft_line_net(e)) FROM jsonb_array_elements(x.body -> 'lines') e)),
    x.total_base, x.warehouse_id, x.branch_id, x.settlement, x.created_at, x.version
  FROM app.purchase_invoices x
  LEFT JOIN app.parties pt ON pt.company_id = x.company_id AND pt.id = x.supplier_id
  WHERE x.company_id = c AND (p_after IS NULL OR x.id < p_after) AND (p_status IS NULL OR x.status = p_status)
    AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to)
    AND (p_q IS NULL OR app_private.q_match(p_q, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no) END,
         pt.name, x.supplier_no, x.supplier_no_key, x.note))
    AND app_private.can('inventory.receive', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

-- صافي سطر مسودة (للقائمة فقط): الكمية × السعر − الخصم + الضريبة، والناقص صفر
CREATE FUNCTION app_private.draft_line_net(e jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT round(coalesce((e ->> 'qty')::numeric, 0) * coalesce((e ->> 'price')::numeric, 0), 3) - coalesce((e ->> 'discount')::numeric, 0) + coalesce((e ->> 'tax')::numeric, 0)
$$;

-- الفاتورة كاملة للمحرر: الرأس، والسطور بأسمائها (المسودة من body والمرحَّلة من جدولها)، والقيود والمستندات المرتبطة بعدّاداتها،
-- والسابقة والتالية بترتيب القائمة (السابقة الأحدث والتالية الأقدم).
CREATE FUNCTION app.read_purchase_invoice(p_invoice uuid)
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
  PERFORM app_private.require_any('inventory.receive');
  SELECT * INTO d FROM app.purchase_invoices x WHERE x.company_id = c AND x.id = p_invoice;
  IF d.id IS NULL OR NOT app_private.can('inventory.receive', NULL, d.warehouse_id) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT d.id, d.status, CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'purchase_invoice', d.year, d.no) END,
    d.branch_id, d.warehouse_id, d.supplier_id, (SELECT pt.name FROM app.parties pt WHERE pt.company_id = c AND pt.id = d.supplier_id), d.doc_date, d.due_date,
    d.currency, d.rate_basis, d.rate, d.rate_reference, d.ref_rate, d.ref_rate_type, d.deviation_pct, d.supplier_no, d.settlement, d.treasury_id, d.note,
    coalesce(d.body -> 'advances', '[]'), (d.body ->> 'rate')::numeric,
    CASE WHEN d.status = 'draft' THEN
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('product_name', pr.name, 'label', v.label, 'unit_name', u.unit,
         'factor', coalesce(u.factor, 1), 'base_unit', pr.base_unit, 'track_lot', pr.track_lot, 'track_serial', pr.track_serial) ORDER BY g.n), '[]')
       FROM jsonb_array_elements(coalesce(d.body -> 'lines', '[]')) WITH ORDINALITY AS g (e, n)
       LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = (g.e ->> 'variant')::uuid
       LEFT JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = c AND u.id = (g.e ->> 'unit')::uuid)
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'variant', l.variant_id, 'unit', l.unit_id, 'qty', l.qty, 'bonus', l.bonus_qty,
         'price', l.price, 'discount', l.discount, 'tax', l.tax, 'net', l.net_tx, 'value_base', l.value_base, 'warehouse', l.warehouse_id, 'note', l.note,
         'product_name', pr.name, 'label', v.label, 'unit_name', u.unit, 'factor', l.factor, 'base_unit', pr.base_unit) ORDER BY l.line_no), '[]')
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
      'payment', d.payment_id, 'stock_document', d.stock_document_id, 'reversal_stock_document', d.reversal_stock_document_id,
      'landed_costs', 0, 'returns', 0),
    (SELECT x.id FROM app.purchase_invoices x WHERE x.company_id = c AND x.id > d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_invoices x WHERE x.company_id = c AND x.id < d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

-- ملخص المورد تحت حقله (ملاحظة المالك): الرصيد المستحق بالأساس، والدفعات المقدمة المفتوحة بعملتها، وملفه.
CREATE FUNCTION app.read_supplier_summary(p_party uuid)
RETURNS TABLE (party_id uuid, name text, balance numeric, advances jsonb, payment_terms_days smallint, currency text, rate_basis text,
  renumbers_yearly boolean, note text, profile_version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_member();
  PERFORM app_private.read_scope('{inventory.receive,procurement.view,payments.disburse}');
  RETURN QUERY SELECT pt.id, pt.name,
    (SELECT coalesce(sum(CASE o.side WHEN 'credit' THEN o.open ELSE -o.open END), 0) FROM app.open_items o JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
     WHERE o.company_id = c AND o.party_id = pt.id AND a.control_kind = 'payable'),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('item', o.id, 'currency', o.currency, 'open_tx', o.open_tx, 'rate', o.rate, 'date', j.entry_date) ORDER BY j.entry_date, o.id), '[]')
     FROM app.open_items o JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
     JOIN app.journal_entries j ON j.company_id = o.company_id AND j.id = o.entry_id
     WHERE o.company_id = c AND o.party_id = pt.id AND a.control_kind = 'payable' AND o.side = 'debit' AND o.open_tx > 0),
    s.payment_terms_days, s.currency, s.rate_basis, s.renumbers_yearly, s.note, s.version
  FROM app.parties pt
  JOIN app.party_roles r ON r.company_id = pt.company_id AND r.party_id = pt.id AND r.role = 'supplier'
  LEFT JOIN app.supplier_profiles s ON s.company_id = pt.company_id AND s.party_id = pt.id
  WHERE pt.company_id = c AND pt.id = p_party;
END $$;

-- فحص رقم المورد قبل الترحيل (D10، D11): مكرر قطعاً، وفواتير المورد نفسه في ±3 أيام (تنبيه لين)
CREATE FUNCTION app.check_supplier_invoice_no(p_supplier uuid, p_no text, p_date date, p_invoice uuid)
RETURNS TABLE (duplicate boolean, invoice_id uuid, number text, nearby jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_key text := app_private.norm_supplier_no(p_no);
  v_year smallint := 0;
  hit app.purchase_invoices;
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  IF p_supplier IS NULL THEN
    PERFORM app_private.invalid('supplier');
  END IF;
  IF coalesce((SELECT s.renumbers_yearly FROM app.supplier_profiles s WHERE s.company_id = c AND s.party_id = p_supplier), false) AND p_date IS NOT NULL THEN
    v_year := extract(year FROM p_date)::smallint;
  END IF;
  SELECT * INTO hit FROM app.purchase_invoices x WHERE x.company_id = c AND x.supplier_id = p_supplier AND x.supplier_no_key = v_key AND x.no_year = v_year
    AND x.status = 'posted' AND x.id IS DISTINCT FROM p_invoice LIMIT 1;
  RETURN QUERY SELECT hit.id IS NOT NULL, hit.id,
    CASE WHEN hit.id IS NOT NULL THEN app_private.document_number(hit.branch_id, 'purchase_invoice', hit.year, hit.no) END,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'number', app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no),
       'date', x.doc_date, 'supplier_no', x.supplier_no, 'total', x.total_tx, 'currency', x.currency) ORDER BY x.doc_date DESC), '[]')
     FROM app.purchase_invoices x WHERE x.company_id = c AND x.supplier_id = p_supplier AND x.status = 'posted' AND x.id IS DISTINCT FROM p_invoice
       AND p_date IS NOT NULL AND x.doc_date BETWEEN p_date - 3 AND p_date + 3);
END $$;

-- آخر سعر شراء للصنف من المورد (التلميح عند إدخال السعر): صف واحد دائماً، فارغ إن لم يُشترَ.
CREATE FUNCTION app.read_last_purchase_price(p_supplier uuid, p_variant uuid)
RETURNS TABLE (price numeric, currency text, unit_id uuid, factor numeric, doc_date date, invoice_id uuid, number text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  RETURN QUERY SELECT z.price, z.currency, z.unit_id, z.factor, z.doc_date, z.id, z.number FROM (VALUES (1)) AS one (k)
  LEFT JOIN LATERAL (SELECT l.price, x.currency, l.unit_id, l.factor, x.doc_date, x.id, app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no) AS number
    FROM app.purchase_invoice_lines l JOIN app.purchase_invoices x ON x.company_id = l.company_id AND x.id = l.invoice_id
    WHERE l.company_id = c AND l.variant_id = p_variant AND x.supplier_id = p_supplier AND x.status = 'posted'
    ORDER BY x.doc_date DESC, x.id DESC, l.line_no LIMIT 1) z ON true;
END $$;

CREATE FUNCTION app.read_ui_prefs(p_screen text)
RETURNS TABLE (screen text, prefs jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_member();
  IF p_screen IS NULL OR p_screen !~ '^[a-z][a-z0-9_.]{2,39}$' THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p_screen, coalesce(x.prefs, '{}'::jsonb), x.version FROM (VALUES (1)) AS one (k)
  LEFT JOIN app.user_ui_prefs x ON x.company_id = app.company_id() AND x.user_id = app.user_id() AND x.screen = p_screen;
END $$;

CREATE FUNCTION app.read_invoice_settings(p_kind text)
RETURNS TABLE (doc_kind text, settings jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_member();
  IF p_kind IS DISTINCT FROM 'purchase_invoice' THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p_kind, coalesce(x.settings, '{}'::jsonb), x.version FROM (VALUES (1)) AS one (k)
  LEFT JOIN app.document_ui_settings x ON x.company_id = app.company_id() AND x.doc_kind = p_kind;
END $$;

GRANT EXECUTE ON FUNCTION app.list_purchase_invoices(text, text, date, date, uuid), app.read_purchase_invoice(uuid), app.read_supplier_summary(uuid),
  app.check_supplier_invoice_no(uuid, text, date, uuid), app.read_last_purchase_price(uuid, uuid), app.read_ui_prefs(text), app.read_invoice_settings(text) TO qayd_app;
