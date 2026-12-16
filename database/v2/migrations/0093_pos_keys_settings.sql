-- R6-5 (1/5): مفاتيح POS الجديدة وحدودها، وإعدادات المتجر (حد الخصم، فرق الصندوق، التقريب، الميزان، العرض)،
-- ورقم الميزان (PLU) على المتغير، والمجموعات السريعة، وخريطة كيانات التدقيق لأفعال R6-5 كلها.
-- التقريب يستعمل دور الترحيل القائم rounding (حساب «فروق التقريب») ولا يضيف دوراً جديداً.
SET LOCAL ROLE qayd_owner;

-- 1. المفاتيح والحدود والقوالب ------------------------------------------------------------------------------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permission_limits NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_limits NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('pos.approve', 'register', true, 'write', 'normal', false, false, false),
  ('pos.policies.manage', 'company', true, 'write', 'normal', false, false, false),
  ('pos.settings.manage', 'company', true, 'write', 'normal', false, false, false),
  ('prices.view', 'branch', false, 'read', 'normal', false, true, false),
  ('prices.manage', 'company', false, 'write', 'normal', false, false, false);
INSERT INTO app.permission_limits (key, permission_key, unit) VALUES
  ('pos.approve_discount_max_pct', 'pos.approve', 'percent'),
  ('pos.approve_cash_difference_max', 'pos.approve', 'money');
-- المالك الكل · مدير الشركة الموافقة والأسعار والسياسات والإعدادات · مدير الفرع الموافقة وعرض الأسعار
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id::uuid, k FROM (VALUES
  ('00000000-0000-7000-9000-000000000001', '{pos.approve,pos.policies.manage,pos.settings.manage,prices.view,prices.manage}'::text[]),
  ('00000000-0000-7000-9000-000000000002', '{pos.approve,pos.policies.manage,pos.settings.manage,prices.view,prices.manage}'),
  ('00000000-0000-7000-9000-000000000003', '{pos.approve,prices.view}')
) AS r (id, keys), unnest(r.keys) k;
-- سقف موافقة المشرف: نسبة خصم وفرق صندوق بالمال. المالك بلا سقف مالي (limit_for)، ونسبته 100.
INSERT INTO app.role_limits (role_id, limit_key, value) VALUES
  ('00000000-0000-7000-9000-000000000001', 'pos.approve_discount_max_pct', 100),
  ('00000000-0000-7000-9000-000000000002', 'pos.approve_discount_max_pct', 50),
  ('00000000-0000-7000-9000-000000000002', 'pos.approve_cash_difference_max', 100),
  ('00000000-0000-7000-9000-000000000003', 'pos.approve_discount_max_pct', 30),
  ('00000000-0000-7000-9000-000000000003', 'pos.approve_cash_difference_max', 50);
ALTER TABLE app.role_limits FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permission_limits FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;

-- 2. إعدادات المتجر: صف واحد لكل شركة يُنشأ عند أول حفظ، وقبله القيم الافتراضية (pos_settings_of) ---------------
CREATE TABLE app.pos_settings (
  company_id                  uuid NOT NULL PRIMARY KEY REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  discount_max_pct            numeric(6,3) NOT NULL DEFAULT 100 CHECK (discount_max_pct BETWEEN 0 AND 100),
  cash_difference_max         numeric(18,3) NOT NULL DEFAULT 5 CHECK (cash_difference_max >= 0),
  approve_cash_difference_max numeric(18,3) NOT NULL DEFAULT 100 CHECK (approve_cash_difference_max >= 0),
  approve_discount_max_pct    numeric(6,3) NOT NULL DEFAULT 50 CHECK (approve_discount_max_pct BETWEEN 0 AND 100),
  rounding_step               numeric(6,3) CHECK (rounding_step IN (0.050, 0.100, 0.250, 0.500, 1.000)),
  rounding_mode               text NOT NULL DEFAULT 'nearest' CHECK (rounding_mode IN ('nearest', 'customer')),
  scale_enabled               boolean NOT NULL DEFAULT false,
  scale_weight_prefix         text NOT NULL DEFAULT '21' CHECK (scale_weight_prefix ~ '^2[0-9]$'),
  scale_price_prefix          text NOT NULL DEFAULT '22' CHECK (scale_price_prefix ~ '^2[0-9]$'),
  scale_plu_digits            smallint NOT NULL DEFAULT 5 CHECK (scale_plu_digits BETWEEN 4 AND 6),
  scale_value_digits          smallint NOT NULL DEFAULT 5 CHECK (scale_value_digits BETWEEN 4 AND 6),
  scale_divisor               integer NOT NULL DEFAULT 1000 CHECK (scale_divisor IN (1, 10, 100, 1000)),
  product_view                text NOT NULL DEFAULT 'compact' CHECK (product_view IN ('compact', 'images')),
  scan_sound                  boolean NOT NULL DEFAULT true,
  version                     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  CHECK (scale_plu_digits + scale_value_digits = 10),
  CHECK (scale_weight_prefix <> scale_price_prefix)
);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.pos_settings FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.pos_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.pos_settings FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.pos_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pos_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.pos_settings FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE FUNCTION app_private.pos_settings_of(p_company uuid) RETURNS app.pos_settings
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s app.pos_settings;
BEGIN
  SELECT * INTO s FROM app.pos_settings x WHERE x.company_id = p_company;
  IF s.company_id IS NULL THEN
    s := ROW(p_company, 100, 5, 100, 50, NULL, 'nearest', false, '21', '22', 5, 5, 1000, 'compact', true, 1, now(), now())::app.pos_settings;
    s.version := 0; -- لم يُحفظ بعد
  END IF;
  RETURN s;
END $$;

-- التقريب النقدي: nearest لأقرب خطوة، customer لصالح الزبون (نحو الصفر). الخطوة الفارغة = بلا تقريب.
CREATE FUNCTION app.cash_round(p_amount numeric, p_step numeric, p_mode text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN p_step IS NULL OR p_step <= 0 THEN p_amount
    WHEN p_mode = 'customer' THEN (sign(p_amount) * floor(abs(p_amount) / p_step) * p_step)::numeric(18,3)
    ELSE (round(p_amount / p_step) * p_step)::numeric(18,3) END
$$;
GRANT EXECUTE ON FUNCTION app.cash_round(numeric, numeric, text) TO qayd_app;

-- 3. رقم الميزان على المتغير (فريد في الشركة)، وقراءة ملصق EAN-13 بخانة تحقق صحيحة ----------------------------
ALTER TABLE app.product_variants ADD COLUMN plu text CHECK (plu ~ '^[0-9]{4,6}$');
CREATE UNIQUE INDEX product_variants_plu_key ON app.product_variants (company_id, plu) WHERE plu IS NOT NULL;

CREATE FUNCTION app_private.ean13_ok(p_code text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT p_code ~ '^[0-9]{13}$' AND (10 - (SELECT sum(substr(p_code, i, 1)::int * CASE WHEN i % 2 = 0 THEN 3 ELSE 1 END) FROM generate_series(1, 12) i) % 10) % 10
    = substr(p_code, 13, 1)::int
$$;

-- kind: weight (القيمة كمية) أو price (القيمة مبلغ). NULL إن لم يكن ملصق ميزان لهذه الشركة.
CREATE FUNCTION app.parse_scale_label(p_company uuid, p_code text, OUT kind text, OUT variant_id uuid, OUT plu text, OUT value numeric)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s app.pos_settings := app_private.pos_settings_of(p_company);
BEGIN
  IF NOT s.scale_enabled OR NOT app_private.ean13_ok(p_code) OR left(p_code, 2) NOT IN (s.scale_weight_prefix, s.scale_price_prefix) THEN
    RETURN;
  END IF;
  kind := CASE left(p_code, 2) WHEN s.scale_weight_prefix THEN 'weight' ELSE 'price' END;
  plu := substr(p_code, 3, s.scale_plu_digits);
  value := (substr(p_code, 3 + s.scale_plu_digits, s.scale_value_digits)::numeric / s.scale_divisor)::numeric(18,3);
  SELECT v.id INTO variant_id FROM app.product_variants v WHERE v.company_id = p_company AND v.plu = parse_scale_label.plu AND v.status = 'active';
  IF variant_id IS NULL THEN
    RAISE EXCEPTION 'scale plu unknown' USING ERRCODE = 'QDSTA', DETAIL = 'SCALE_PLU_UNKNOWN';
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.parse_scale_label(uuid, text) TO qayd_app;

-- 4. المجموعات السريعة لشاشة الكاشير (بالمنتج وحده: لا عمود متغير يقفل الوحدة الأساسية) ---------------------------
CREATE TABLE app.pos_quick_groups (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 40),
  color      text NOT NULL DEFAULT 'emerald' CHECK (color IN ('emerald', 'sky', 'amber', 'rose', 'violet', 'slate')),
  position   smallint NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE UNIQUE INDEX pos_quick_groups_name ON app.pos_quick_groups (company_id, app_private.norm_value(name)) WHERE status = 'active';
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.pos_quick_groups FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.pos_quick_groups FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.pos_quick_groups FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.pos_quick_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pos_quick_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.pos_quick_groups FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE TABLE app.pos_quick_group_items (
  company_id uuid NOT NULL,
  group_id   uuid NOT NULL,
  product_id uuid NOT NULL,
  position   smallint NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, group_id, product_id),
  FOREIGN KEY (company_id, group_id) REFERENCES app.pos_quick_groups (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, product_id) REFERENCES app.products (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX pos_quick_group_items_product_idx ON app.pos_quick_group_items (company_id, product_id);
ALTER TABLE app.pos_quick_group_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pos_quick_group_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.pos_quick_group_items FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 5. خريطة كيانات التدقيق: نسخة 0090 كاملة + أفعال R6-5 ------------------------------------------------------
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
    WHEN p_action IN ('pos_shift_opened', 'pos_shift_pending', 'pos_shift_closed', 'pos_opening_reviewed', 'pos_cash_dropped', 'pos_float_received') THEN 'pos_shift'
    WHEN p_action = 'pos_policy_set' THEN 'pos_action_policy'
    WHEN p_action IN ('pos_approval_requested', 'pos_approval_issued') THEN 'pos_approval_token'
    WHEN p_action = 'pos_settings_set' THEN 'pos_settings'
    WHEN p_action = 'pos_quick_groups_set' THEN 'pos_quick_group'
    WHEN p_action = 'scale_plu_set' THEN 'product_variant'
    WHEN p_action IN ('price_list_created', 'price_list_updated', 'price_list_items_set') THEN 'price_list'
    WHEN p_action IN ('price_list_assigned', 'price_list_unassigned') THEN 'price_list_assignment'
    ELSE 'membership' END
$$;

-- 6. الأوامر -----------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.pos_pct(p jsonb, p_field text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v numeric := app_private.parse_amount(p, p_field);
BEGIN
  IF v > 100 THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN v;
END $$;

CREATE FUNCTION app_private.do_pos_set_settings(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_settings := app_private.pos_settings_of(c);
  v_ver integer;
BEGIN
  PERFORM app_private.require('pos.settings.manage');
  IF p ? 'discount_max_pct' THEN s.discount_max_pct := app_private.pos_pct(p -> 'discount_max_pct', 'discount_max_pct'); END IF;
  IF p ? 'cash_difference_max' THEN s.cash_difference_max := app_private.parse_amount(p -> 'cash_difference_max', 'cash_difference_max'); END IF;
  IF p ? 'approve_cash_difference_max' THEN s.approve_cash_difference_max := app_private.parse_amount(p -> 'approve_cash_difference_max', 'approve_cash_difference_max'); END IF;
  IF p ? 'approve_discount_max_pct' THEN s.approve_discount_max_pct := app_private.pos_pct(p -> 'approve_discount_max_pct', 'approve_discount_max_pct'); END IF;
  IF p ? 'rounding_step' THEN
    s.rounding_step := CASE WHEN jsonb_typeof(p -> 'rounding_step') = 'null' THEN NULL ELSE app_private.parse_amount(p -> 'rounding_step', 'rounding_step') END;
    IF s.rounding_step IS NOT NULL AND s.rounding_step NOT IN (0.050, 0.100, 0.250, 0.500, 1.000) THEN
      PERFORM app_private.invalid('rounding_step');
    END IF;
  END IF;
  s.rounding_mode := coalesce(p ->> 'rounding_mode', s.rounding_mode);
  s.scale_enabled := coalesce((p ->> 'scale_enabled')::boolean, s.scale_enabled);
  s.scale_weight_prefix := coalesce(p ->> 'scale_weight_prefix', s.scale_weight_prefix);
  s.scale_price_prefix := coalesce(p ->> 'scale_price_prefix', s.scale_price_prefix);
  s.scale_plu_digits := coalesce((p ->> 'scale_plu_digits')::smallint, s.scale_plu_digits);
  s.scale_value_digits := 10 - s.scale_plu_digits;
  s.scale_divisor := coalesce((p ->> 'scale_divisor')::integer, s.scale_divisor);
  s.product_view := coalesce(p ->> 'product_view', s.product_view);
  s.scan_sound := coalesce((p ->> 'scan_sound')::boolean, s.scan_sound);
  INSERT INTO app.pos_settings AS x (company_id, discount_max_pct, cash_difference_max, approve_cash_difference_max, approve_discount_max_pct, rounding_step, rounding_mode,
    scale_enabled, scale_weight_prefix, scale_price_prefix, scale_plu_digits, scale_value_digits, scale_divisor, product_view, scan_sound)
  VALUES (c, s.discount_max_pct, s.cash_difference_max, s.approve_cash_difference_max, s.approve_discount_max_pct, s.rounding_step, s.rounding_mode,
    s.scale_enabled, s.scale_weight_prefix, s.scale_price_prefix, s.scale_plu_digits, s.scale_value_digits, s.scale_divisor, s.product_view, s.scan_sound)
  ON CONFLICT (company_id) DO UPDATE SET discount_max_pct = EXCLUDED.discount_max_pct, cash_difference_max = EXCLUDED.cash_difference_max,
    approve_cash_difference_max = EXCLUDED.approve_cash_difference_max, approve_discount_max_pct = EXCLUDED.approve_discount_max_pct,
    rounding_step = EXCLUDED.rounding_step, rounding_mode = EXCLUDED.rounding_mode, scale_enabled = EXCLUDED.scale_enabled,
    scale_weight_prefix = EXCLUDED.scale_weight_prefix, scale_price_prefix = EXCLUDED.scale_price_prefix, scale_plu_digits = EXCLUDED.scale_plu_digits,
    scale_value_digits = EXCLUDED.scale_value_digits, scale_divisor = EXCLUDED.scale_divisor, product_view = EXCLUDED.product_view,
    scan_sound = EXCLUDED.scan_sound, version = x.version + 1
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_settings_set', c);
  RETURN app_private.res('pos_settings', c, v_ver);
END $$;

CREATE FUNCTION app_private.do_pos_set_scale_plu(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v app.product_variants;
  v_plu text := nullif(p ->> 'plu', '');
BEGIN
  PERFORM app_private.require('pos.settings.manage');
  SELECT * INTO v FROM app.product_variants x WHERE x.company_id = c AND x.id = (p ->> 'variant')::uuid FOR UPDATE;
  IF v.id IS NULL THEN
    PERFORM app_private.invalid('variant');
  END IF;
  IF v_plu IS NOT NULL AND EXISTS (SELECT 1 FROM app.product_variants x WHERE x.company_id = c AND x.plu = v_plu AND x.id <> v.id) THEN
    PERFORM app_private.invalid_why('plu', 'PLU_TAKEN', NULL);
  END IF;
  UPDATE app.product_variants x SET plu = v_plu, version = x.version + 1 WHERE x.company_id = c AND x.id = v.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'scale_plu_set', v.id);
  RETURN app_private.res('product_variant', v.id, v.version + 1);
END $$;

-- يستبدل المجموعات كلها: المرسلة تُحفظ بترتيبها، والغائبة تُوقف، وأصنافها تُستبدل.
CREATE FUNCTION app_private.do_pos_set_quick_groups(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  g jsonb;
  v_id uuid;
  v_keep uuid[] := '{}';
  i integer := 0;
BEGIN
  PERFORM app_private.require('pos.settings.manage');
  IF jsonb_typeof(p -> 'groups') <> 'array' OR jsonb_array_length(p -> 'groups') > 12 THEN
    PERFORM app_private.invalid('groups');
  END IF;
  FOR g IN SELECT x FROM jsonb_array_elements(p -> 'groups') x LOOP
    i := i + 1;
    v_id := coalesce((g ->> 'id')::uuid, app_private.new_id());
    IF EXISTS (SELECT 1 FROM app.pos_quick_groups x WHERE x.company_id = c AND x.id = v_id) THEN
      UPDATE app.pos_quick_groups x SET name = btrim(g ->> 'name'), color = coalesce(g ->> 'color', x.color), position = i, status = 'active', version = x.version + 1
      WHERE x.company_id = c AND x.id = v_id;
    ELSIF g ? 'id' THEN
      PERFORM app_private.invalid_why('groups', 'GROUP_UNKNOWN', i);
    ELSE
      INSERT INTO app.pos_quick_groups (company_id, id, name, color, position) VALUES (c, v_id, btrim(g ->> 'name'), coalesce(g ->> 'color', 'emerald'), i);
    END IF;
    v_keep := v_keep || v_id;
    DELETE FROM app.pos_quick_group_items x WHERE x.company_id = c AND x.group_id = v_id;
    INSERT INTO app.pos_quick_group_items (company_id, group_id, product_id, position)
    SELECT c, v_id, pr.id, (e.n)::smallint FROM jsonb_array_elements_text(coalesce(g -> 'products', '[]')) WITH ORDINALITY e (pid, n)
    JOIN app.products pr ON pr.company_id = c AND pr.id = e.pid::uuid;
    IF (SELECT count(*) FROM app.pos_quick_group_items x WHERE x.company_id = c AND x.group_id = v_id) <> jsonb_array_length(coalesce(g -> 'products', '[]')) THEN
      PERFORM app_private.invalid_why('groups', 'PRODUCT_UNKNOWN', i);
    END IF;
  END LOOP;
  UPDATE app.pos_quick_groups x SET status = 'inactive', version = x.version + 1 WHERE x.company_id = c AND x.status = 'active' AND NOT x.id = ANY (v_keep);
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_quick_groups_set', c);
  RETURN app_private.res('pos_quick_groups', c, 1);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('pos.set_settings', 1, 'company', 'do_pos_set_settings', 'pos.settings.manage', 'company', 'normal', false, false, false, 1,
    '{discount_max_pct,cash_difference_max,approve_cash_difference_max,approve_discount_max_pct,rounding_step,rounding_mode,scale_enabled,scale_weight_prefix,scale_price_prefix,scale_plu_digits,scale_divisor,product_view,scan_sound}', true, NULL, NULL, '{}'),
  ('pos.set_scale_plu', 1, 'company', 'do_pos_set_scale_plu', 'pos.settings.manage', 'company', 'normal', false, false, false, 1, '{variant,plu}', true, NULL, NULL, '{}'),
  ('pos.set_quick_groups', 1, 'company', 'do_pos_set_quick_groups', 'pos.settings.manage', 'company', 'normal', false, false, false, 12, '{groups}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 7. قراءة الإعدادات للإدارة (والكاشير يقرؤها من مساره) -------------------------------------------------------------
CREATE FUNCTION app.read_pos_settings()
RETURNS TABLE (settings jsonb, quick_groups jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_settings := app_private.pos_settings_of(c);
BEGIN
  IF NOT app_private.has_any_scope('{pos.settings.manage,pos.view,pos.sell}') THEN
    PERFORM app_private.require_any('pos.settings.manage');
  END IF;
  RETURN QUERY SELECT to_jsonb(s) - '{company_id,version,created_at,updated_at}'::text[],
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color,
       'products', (SELECT coalesce(jsonb_agg(i.product_id ORDER BY i.position), '[]') FROM app.pos_quick_group_items i WHERE i.company_id = c AND i.group_id = g.id))
       ORDER BY g.position), '[]')
     FROM app.pos_quick_groups g WHERE g.company_id = c AND g.status = 'active'),
    s.version;
END $$;
GRANT EXECUTE ON FUNCTION app.read_pos_settings() TO qayd_app;
