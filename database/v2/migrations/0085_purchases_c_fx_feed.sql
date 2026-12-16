-- R6-4 الجزء ج (C1–C6): محرك سعر الموازي من Dinarix.
-- كاش المنصة (لقطة يومية وأسعارها، ديناميكي بلا قائمة ثابتة)، وإعداد الشركة (مفعّل افتراضياً)، ومهمة fx.feed_fetch،
-- ومقترح معلّق في fx_rates بسعر البيع ومصدر dinarix (لا اعتماد تلقائي ولا قيد)، والمعادن خارج fx_rates.
-- المفتاح DINARIX_API_KEY في بيئة الخادم وحدها: لا عمود له هنا.
SET LOCAL ROLE qayd_owner;

-- 0. مساعدا القراءة (يستعملهما 0085–0088): أي مفتاح من القائمة بأي نطاق يفتح الشاشة، وأي مفتاح يغطي المخزن/الفرع يفتح الصف --------
CREATE FUNCTION app_private.has_any_scope(p_keys text[]) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  k text;
BEGIN
  FOREACH k IN ARRAY p_keys LOOP
    BEGIN
      PERFORM app_private.require_any(k);
      RETURN true;
    EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE 'QDMFA' THEN
      NULL;
    END;
  END LOOP;
  RETURN false;
END $$;

CREATE FUNCTION app_private.can_any(p_keys text[], p_branch uuid, p_warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM unnest(p_keys) k WHERE app_private.can(k, p_branch, p_warehouse))
$$;

-- 1. المفتاح fx.feed_settings (شركة، ليس بالنشاط) وأدواره: المالك ومدير الشركة والمحاسب ---------------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('fx.feed_settings', 'company', false, 'write', 'normal', false, false, false);
INSERT INTO app.role_permissions (role_id, permission_key) VALUES
  ('00000000-0000-7000-9000-000000000001', 'fx.feed_settings'),
  ('00000000-0000-7000-9000-000000000002', 'fx.feed_settings'),
  ('00000000-0000-7000-9000-000000000004', 'fx.feed_settings');
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;

-- 2. كاش المنصة: لقطة لكل محاولة جلب، والأسعار للقطة الناجحة وحدها (C3) ----------------------------
CREATE TABLE app.fx_feed_snapshots (
  id         uuid PRIMARY KEY,
  source     text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_]{1,30}$'),
  fetched_on date NOT NULL,
  as_of      date,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  status     text NOT NULL CHECK (status IN ('ok', 'unchanged', 'failed', 'no_key', 'not_configured')),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[A-Z0-9_]{1,40}$'),
  quotes     integer NOT NULL DEFAULT 0 CHECK (quotes BETWEEN 0 AND 500),
  CHECK ((status IN ('ok', 'unchanged')) = (as_of IS NOT NULL)),
  CHECK (status <> 'failed' OR error_code IS NOT NULL),
  CHECK (status = 'ok' OR quotes = 0)
);
CREATE UNIQUE INDEX fx_feed_snapshots_ok_key ON app.fx_feed_snapshots (source, as_of) WHERE status = 'ok';
CREATE INDEX fx_feed_snapshots_day_idx ON app.fx_feed_snapshots (source, fetched_on, fetched_at DESC);

CREATE TABLE app.fx_feed_quotes (
  snapshot_id uuid NOT NULL REFERENCES app.fx_feed_snapshots (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code        text NOT NULL CHECK (code ~ '^[A-Z]{3}$'),
  kind        text NOT NULL CHECK (kind IN ('currency', 'metal')),
  buy         numeric(20,10) CHECK (buy > 0),
  sell        numeric(20,10) NOT NULL CHECK (sell > 0),
  PRIMARY KEY (snapshot_id, code),
  -- رموز المعادن لا تكون عملة (C5)
  CHECK (kind = 'metal' OR code NOT IN ('XAU', 'XAG', 'XPT', 'XPD'))
);

CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.fx_feed_snapshots FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.fx_feed_snapshots FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.fx_feed_quotes FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.fx_feed_quotes FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fx_feed_snapshots', 'fx_feed_quotes'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY catalog_read ON app.%I FOR SELECT TO qayd_owner USING (true)', t);
    EXECUTE format('CREATE POLICY ops_access ON app.%I FOR ALL TO qayd_ops USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT ON app.%I TO qayd_ops', t);
  END LOOP;
END $$;

-- 3. إعداد الشركة (C4): لا صف = مفعّل لكل عملة لها سياسة؛ currencies فارغ = كل عملة لها سياسة ------------
CREATE TABLE app.fx_feed_settings (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  enabled    boolean NOT NULL DEFAULT true,
  currencies text[] CHECK (currencies IS NULL OR (cardinality(currencies) <= 60 AND array_to_string(currencies, ',') ~ '^([A-Z]{3}(,[A-Z]{3})*)?$')),
  updated_by uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id)
);
CREATE INDEX fx_feed_settings_updated_by_idx ON app.fx_feed_settings (updated_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.fx_feed_settings FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.fx_feed_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.fx_feed_settings FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.fx_feed_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.fx_feed_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.fx_feed_settings FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));
CREATE POLICY ops_read ON app.fx_feed_settings FOR SELECT TO qayd_ops USING (true);
GRANT SELECT ON app.fx_feed_settings TO qayd_ops;

-- 4. fx_rates: المصدر ومرجعه، والمُدخِل اختياري للمقترح وحده، والمعادن مرفوضة (C5، C6) ------------------
ALTER TABLE app.fx_rates
  ADD COLUMN source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'dinarix')),
  ADD COLUMN source_ref jsonb CHECK (source_ref IS NULL OR (jsonb_typeof(source_ref) = 'object' AND pg_column_size(source_ref) <= 1024)),
  ALTER COLUMN entered_by DROP NOT NULL,
  ADD CONSTRAINT fx_rates_entered_by_check CHECK (entered_by IS NOT NULL OR source = 'dinarix'),
  ADD CONSTRAINT fx_rates_source_pair CHECK ((source = 'dinarix') = (source_ref IS NOT NULL)),
  ADD CONSTRAINT fx_rates_not_metal CHECK (currency NOT IN ('XAU', 'XAG', 'XPT', 'XPD'));
-- مقترح واحد لكل لقطة وعملة
CREATE UNIQUE INDEX fx_rates_feed_key ON app.fx_rates (company_id, currency, (source_ref ->> 'snapshot')) WHERE source = 'dinarix';
CREATE INDEX fx_rates_pending_feed_idx ON app.fx_rates (company_id, currency) WHERE source = 'dinarix' AND status = 'pending';
DROP TRIGGER t20_identity ON app.fx_rates;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.fx_rates FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'currency', 'rate_type',
  'rate', 'effective_at', 'entered_by', 'second_required', 'source', 'source_ref', 'created_at');

-- العامل يقرأ السياسات والأسعار ويُدرج المقترح ويرفض الأقدم، ويكتب حدث التدقيق بفاعل النظام
CREATE POLICY ops_read ON app.fx_rates FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_insert ON app.fx_rates FOR INSERT TO qayd_ops WITH CHECK (source = 'dinarix' AND status = 'pending' AND entered_by IS NULL);
CREATE POLICY ops_update ON app.fx_rates FOR UPDATE TO qayd_ops USING (source = 'dinarix' AND status = 'pending') WITH CHECK (source = 'dinarix' AND status = 'rejected');
GRANT SELECT, INSERT ON app.fx_rates TO qayd_ops;
GRANT UPDATE (status, reason) ON app.fx_rates TO qayd_ops;
CREATE POLICY ops_read ON app.fx_rate_policies FOR SELECT TO qayd_ops USING (true);
GRANT SELECT ON app.fx_rate_policies TO qayd_ops;
GRANT INSERT ON app.audit_events TO qayd_ops;

-- 5. نوع الكيان للإعداد الجديد ------------------------------------------------------------------------
-- (entity_of أدناه نسخة 0081 كاملة + سطر fx_feed_settings_set)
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
    ELSE 'membership' END
$$;

-- 6. الاعتماد: نسخة 0047 + المقترح بلا مُدخِل (entered_by فارغ) لا يمر بفصل المهام؛ والمعتمد الثاني كما هو -----
CREATE OR REPLACE FUNCTION app_private.do_fx_approve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.fx_rates;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_self boolean := false;
  v_action text;
  v_ver integer;
BEGIN
  IF p ->> 'decision' IS NULL OR p ->> 'decision' NOT IN ('approve', 'reject') THEN
    PERFORM app_private.invalid('decision');
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  SELECT * INTO r FROM app.fx_rates x WHERE x.company_id = c AND x.id = (p ->> 'rate')::uuid FOR UPDATE;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'rate already decided' USING ERRCODE = 'QDSTA', DETAIL = 'RATE_DECIDED';
  END IF;
  IF p ->> 'decision' = 'reject' THEN
    UPDATE app.fx_rates x SET status = 'rejected', reason = coalesce(v_reason, x.reason) WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    v_action := 'fx_rate_rejected';
  ELSIF r.approved_by IS NULL THEN
    IF r.entered_by IS NOT NULL THEN
      v_self := app_private.sod_check_document('fx.approve', 'fx.enter', r.entered_by, v_reason);
    END IF;
    UPDATE app.fx_rates x SET approved_by = app.user_id(), approved_at = now(), reason = coalesce(v_reason, x.reason),
      status = CASE WHEN x.second_required THEN 'pending' ELSE 'approved' END
    WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    v_action := CASE WHEN v_self THEN 'fx_rate_self_approved' ELSE 'fx_rate_approved' END;
  ELSE
    IF app.user_id() IN (r.entered_by, r.approved_by)
       AND ((SELECT x.sod_mode FROM app.companies x WHERE x.id = c) <> 'self_approval_logged' OR v_reason IS NULL) THEN
      RAISE EXCEPTION 'separation of duties: second fx approval' USING ERRCODE = 'QDSOD';
    END IF;
    UPDATE app.fx_rates x SET second_approved_by = app.user_id(), status = 'approved', reason = coalesce(v_reason, x.reason)
    WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    v_action := 'fx_rate_second_approved';
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), v_action, r.id);
  RETURN app_private.res('fx_rate', r.id, v_ver);
END $$;

-- 7. قراءة الأسعار: نسخة 0047 + المصدر ومرجعه --------------------------------------------------------
DROP FUNCTION app.list_fx_rates(text, uuid);
CREATE FUNCTION app.list_fx_rates(p_status text, p_after uuid)
RETURNS TABLE (id uuid, currency text, rate_type text, rate numeric(20,10), effective_at timestamptz, status text, entered_by uuid,
  approved_by uuid, second_required boolean, second_approved_by uuid, reason text, version integer, source text, source_ref jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_member();
  IF NOT app_private.can('fx.approve') AND NOT app_private.can('fx.enter') THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('pending', 'approved', 'rejected') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY
  SELECT r.id, r.currency, r.rate_type, r.rate, r.effective_at, r.status, r.entered_by, r.approved_by, r.second_required, r.second_approved_by, r.reason, r.version,
    r.source, r.source_ref
  FROM app.fx_rates r
  WHERE r.company_id = c AND (p_status IS NULL OR r.status = p_status) AND (p_after IS NULL OR r.id > p_after)
  ORDER BY r.id
  LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.list_fx_rates(text, uuid) TO qayd_app;

-- 8. أمر الإعداد fx.feed_settings: التفعيل والعملات المختارة (null = كل عملة لها سياسة) ------------------
CREATE FUNCTION app_private.do_fx_feed_settings(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.fx_feed_settings;
  v_cur text[];
  v_ver integer;
BEGIN
  PERFORM app_private.require('fx.feed_settings');
  IF jsonb_typeof(p -> 'enabled') IS DISTINCT FROM 'boolean' THEN
    PERFORM app_private.invalid('enabled');
  END IF;
  IF jsonb_typeof(p -> 'currencies') = 'array' THEN
    IF jsonb_array_length(p -> 'currencies') > 60
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p -> 'currencies') e WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[A-Z]{3}$'
                  OR (e #>> '{}') IN ('XAU', 'XAG', 'XPT', 'XPD')) THEN
      PERFORM app_private.invalid('currencies');
    END IF;
    SELECT coalesce(array_agg(DISTINCT e ORDER BY e), '{}') INTO v_cur FROM jsonb_array_elements_text(p -> 'currencies') e;
  ELSIF (p -> 'currencies') IS NOT NULL AND jsonb_typeof(p -> 'currencies') <> 'null' THEN
    PERFORM app_private.invalid('currencies');
  END IF;
  SELECT * INTO s FROM app.fx_feed_settings x WHERE x.company_id = c FOR UPDATE;
  IF s.company_id IS NOT NULL AND (p -> 'version') IS DISTINCT FROM to_jsonb(s.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = s.version::text;
  END IF;
  INSERT INTO app.fx_feed_settings AS x (company_id, enabled, currencies, updated_by) VALUES (c, (p ->> 'enabled')::boolean, v_cur, app.user_id())
  ON CONFLICT (company_id) DO UPDATE SET enabled = EXCLUDED.enabled, currencies = EXCLUDED.currencies, updated_by = EXCLUDED.updated_by
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'fx_feed_settings_set', c);
  RETURN app_private.res('fx_feed_settings', c, v_ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('fx.feed_settings', 1, 'company', 'do_fx_feed_settings', 'fx.feed_settings', 'company', 'normal', false, false, false, 1, '{enabled,currencies,version}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 9. قراءة شاشة «العملات وDinarix»: الإعداد، وآخر محاولة، وآخر لقطة ناجحة بأسعارها وحال كل عملة في الشركة ---
-- stale: آخر لقطة ناجحة أقدم من اليوم بتوقيت طرابلس. العملة بلا سياسة تُعاد has_policy=false (تظهر معطلة).
CREATE FUNCTION app.read_fx_feed()
RETURNS TABLE (settings jsonb, last_attempt jsonb, snapshot jsonb, quotes jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  fs app.fx_feed_settings;
  la app.fx_feed_snapshots;
  ok app.fx_feed_snapshots;
  v_base text;
  v_today date := (now() AT TIME ZONE 'Africa/Tripoli')::date;
BEGIN
  PERFORM app_private.require_member();
  IF NOT app_private.has_any_scope('{fx.feed_settings,fx.approve,fx.enter}') THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  SELECT * INTO fs FROM app.fx_feed_settings x WHERE x.company_id = c;
  SELECT x.base_currency INTO v_base FROM app.companies x WHERE x.id = c;
  SELECT * INTO la FROM app.fx_feed_snapshots x WHERE x.source = 'dinarix' ORDER BY x.fetched_at DESC, x.id DESC LIMIT 1;
  SELECT * INTO ok FROM app.fx_feed_snapshots x WHERE x.source = 'dinarix' AND x.status = 'ok' ORDER BY x.as_of DESC LIMIT 1;
  RETURN QUERY SELECT
    jsonb_build_object('enabled', coalesce(fs.enabled, true), 'currencies', to_jsonb(fs.currencies), 'version', fs.version),
    CASE WHEN la.id IS NOT NULL THEN jsonb_build_object('status', la.status, 'error_code', la.error_code, 'as_of', la.as_of, 'fetched_at', la.fetched_at) END,
    CASE WHEN ok.id IS NOT NULL THEN jsonb_build_object('id', ok.id, 'as_of', ok.as_of, 'fetched_at', ok.fetched_at, 'stale', ok.as_of < v_today) END,
    coalesce((SELECT jsonb_agg(jsonb_build_object('code', q.code, 'kind', q.kind, 'buy', q.buy, 'sell', q.sell,
        'base', q.code = v_base,
        'has_policy', pol.id IS NOT NULL,
        'selected', q.kind = 'currency' AND pol.id IS NOT NULL AND q.code <> v_base AND (fs.currencies IS NULL OR q.code = ANY (fs.currencies)),
        'pending', (SELECT jsonb_build_object('id', r.id, 'rate', r.rate, 'effective_at', r.effective_at, 'second_required', r.second_required,
                      'first_approved', r.approved_by IS NOT NULL, 'version', r.version)
                    FROM app.fx_rates r WHERE r.company_id = c AND r.currency = q.code AND r.source = 'dinarix' AND r.status = 'pending'
                    ORDER BY r.effective_at DESC LIMIT 1),
        'approved', (SELECT jsonb_build_object('rate', r.rate, 'effective_at', r.effective_at, 'source', r.source)
                     FROM app.fx_rates r WHERE r.company_id = c AND r.currency = q.code AND r.rate_type = 'market' AND r.status = 'approved'
                     ORDER BY r.effective_at DESC, r.approved_at DESC LIMIT 1))
      ORDER BY q.kind, q.code)
      FROM app.fx_feed_quotes q LEFT JOIN app.fx_rate_policies pol ON pol.company_id = c AND pol.currency = q.code
      WHERE q.snapshot_id = ok.id), '[]'::jsonb);
END $$;
GRANT EXECUTE ON FUNCTION app.read_fx_feed() TO qayd_app;

-- 10. المهمة اليومية (C2): تستيقظ كل 30 دقيقة؛ تجلب مرة في اليوم بعد 06:00 طرابلس، وثلاث محاولات فاشلة على الأكثر -------
ALTER TABLE app.jobs NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.jobs (id, kind, every, next_operation_id) VALUES (app_private.new_id(), 'fx.feed_fetch', '30 minutes', app_private.new_id());
ALTER TABLE app.jobs FORCE ROW LEVEL SECURITY;

SET LOCAL ROLE qayd_ops;
-- هل يحين الجلب؟ بعد 06:00 بتوقيت طرابلس، ولا محاولة غير فاشلة اليوم، وأقل من ثلاث فاشلة.
CREATE FUNCTION app.worker_fx_feed_due(p_source text, p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT (p_at AT TIME ZONE 'Africa/Tripoli')::time >= time '06:00'
    AND NOT EXISTS (SELECT 1 FROM app.fx_feed_snapshots s WHERE s.source = p_source AND s.fetched_on = (p_at AT TIME ZONE 'Africa/Tripoli')::date AND s.status <> 'failed')
    AND (SELECT count(*) FROM app.fx_feed_snapshots s WHERE s.source = p_source AND s.fetched_on = (p_at AT TIME ZONE 'Africa/Tripoli')::date AND s.status = 'failed') < 3
$$;

-- حفظ محاولة: {status, error_code, as_of, quotes:[{code, kind, buy, sell}]}. ok بتاريخ أقدم من آخر ناجح ⇒ failed FEED_OLD_DATE،
-- وبالتاريخ نفسه ⇒ unchanged بلا أسعار. الرد يُفحص هنا أيضاً (الرمز والنوع والسعر الموجب وعدم التكرار).
CREATE FUNCTION app.worker_fx_feed_store(p_source text, p_at timestamptz, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  v_status text := p ->> 'status';
  v_code text := nullif(p ->> 'error_code', '');
  v_as_of date;
  v_last date;
  v_day date := (p_at AT TIME ZONE 'Africa/Tripoli')::date;
  v_n integer := 0;
BEGIN
  IF v_status IS NULL OR v_status NOT IN ('ok', 'failed', 'no_key', 'not_configured') THEN
    v_status := 'failed';
    v_code := 'FEED_INVALID';
  END IF;
  IF v_status = 'ok' THEN
    BEGIN
      v_as_of := (p ->> 'as_of')::date;
    EXCEPTION WHEN OTHERS THEN
      v_as_of := NULL;
    END;
    IF v_as_of IS NULL OR v_as_of > v_day + 1 OR jsonb_typeof(p -> 'quotes') IS DISTINCT FROM 'array'
       OR jsonb_array_length(p -> 'quotes') NOT BETWEEN 1 AND 500
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p -> 'quotes') q
                  WHERE jsonb_typeof(q) <> 'object' OR coalesce(q ->> 'code', '') !~ '^[A-Z]{3}$' OR coalesce(q ->> 'kind', '') NOT IN ('currency', 'metal')
                     OR (q ->> 'kind' = 'currency' AND q ->> 'code' IN ('XAU', 'XAG', 'XPT', 'XPD'))
                     OR jsonb_typeof(q -> 'sell') <> 'number' OR (q ->> 'sell')::numeric <= 0 OR (q ->> 'sell')::numeric >= 1e10
                     OR (q ? 'buy' AND jsonb_typeof(q -> 'buy') <> 'null' AND (jsonb_typeof(q -> 'buy') <> 'number' OR (q ->> 'buy')::numeric <= 0 OR (q ->> 'buy')::numeric >= 1e10)))
       OR (SELECT count(DISTINCT q ->> 'code') FROM jsonb_array_elements(p -> 'quotes') q) <> jsonb_array_length(p -> 'quotes') THEN
      v_status := 'failed';
      v_code := 'FEED_INVALID';
      v_as_of := NULL;
    ELSE
      SELECT max(s.as_of) INTO v_last FROM app.fx_feed_snapshots s WHERE s.source = p_source AND s.status = 'ok';
      IF v_last IS NOT NULL AND v_as_of < v_last THEN
        v_status := 'failed';
        v_code := 'FEED_OLD_DATE';
        v_as_of := NULL;
      ELSIF v_as_of = v_last THEN
        v_status := 'unchanged';
      END IF;
    END IF;
  ELSIF v_status = 'failed' THEN
    v_code := CASE WHEN v_code ~ '^[A-Z0-9_]{1,40}$' THEN v_code ELSE 'FEED_ERROR' END;
  ELSE
    v_code := CASE WHEN v_status = 'not_configured' THEN 'FEED_NOT_CONFIGURED' END;
  END IF;
  IF v_status = 'ok' THEN
    v_n := jsonb_array_length(p -> 'quotes');
  END IF;
  INSERT INTO app.fx_feed_snapshots (id, source, fetched_on, as_of, fetched_at, status, error_code, quotes)
  VALUES (v, p_source, v_day, v_as_of, p_at, v_status, CASE WHEN v_status IN ('ok', 'unchanged') THEN NULL ELSE v_code END, v_n);
  IF v_status = 'ok' THEN
    INSERT INTO app.fx_feed_quotes (snapshot_id, code, kind, buy, sell)
    SELECT v, q ->> 'code', q ->> 'kind', CASE WHEN jsonb_typeof(q -> 'buy') = 'number' THEN (q ->> 'buy')::numeric(20,10) END, (q ->> 'sell')::numeric(20,10)
    FROM jsonb_array_elements(p -> 'quotes') q;
  END IF;
  RETURN jsonb_build_object('id', v, 'status', v_status);
END $$;

-- المقترح (C5): لكل شركة مفعّلة ولكل عملة نقدية مختارة لها سياسة (غير العملة الأساسية)، صف market معلّق بسعر البيع،
-- بلا مُدخِل، ويُرفض المقترح الأقدم المعلّق للعملة نفسها. لا قيد ولا اعتماد. حدثا التدقيق بفاعل النظام (الصفر).
CREATE FUNCTION app.worker_fx_feed_propose(p_snapshot uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s app.fx_feed_snapshots;
  r record;
  o record;
  v uuid;
  v_last numeric;
  v_second boolean;
  v_epoch integer := (SELECT x.epoch FROM app.audit_state x);
  z constant uuid := '00000000-0000-0000-0000-000000000000';
  n integer := 0;
BEGIN
  SELECT * INTO s FROM app.fx_feed_snapshots x WHERE x.id = p_snapshot;
  IF s.id IS NULL OR s.status <> 'ok' THEN
    RETURN 0;
  END IF;
  FOR r IN
    SELECT co.id AS company_id, q.code, q.sell, pol.max_deviation_pct
    FROM app.companies co
    JOIN app.fx_feed_quotes q ON q.snapshot_id = s.id AND q.kind = 'currency' AND q.code <> co.base_currency
    JOIN app.fx_rate_policies pol ON pol.company_id = co.id AND pol.currency = q.code
    LEFT JOIN app.fx_feed_settings fs ON fs.company_id = co.id
    WHERE coalesce(fs.enabled, true) AND (fs.currencies IS NULL OR q.code = ANY (fs.currencies))
      AND NOT EXISTS (SELECT 1 FROM app.fx_rates x WHERE x.company_id = co.id AND x.currency = q.code AND x.source = 'dinarix' AND x.source_ref ->> 'snapshot' = s.id::text)
    ORDER BY co.id, q.code
  LOOP
    FOR o IN UPDATE app.fx_rates x SET status = 'rejected', reason = 'حلّ محله مقترح أحدث'
      WHERE x.company_id = r.company_id AND x.currency = r.code AND x.source = 'dinarix' AND x.status = 'pending' RETURNING x.id
    LOOP
      INSERT INTO app.audit_events (company_id, id, operation_id, actor_id, session_id, action, entity_type, entity_id, reason, epoch)
      VALUES (r.company_id, app_private.new_id(), NULL, z, NULL, 'fx_rate_superseded', 'fx_rate', o.id, NULL, v_epoch);
    END LOOP;
    SELECT x.rate INTO v_last FROM app.fx_rates x
    WHERE x.company_id = r.company_id AND x.currency = r.code AND x.rate_type = 'market' AND x.status = 'approved'
    ORDER BY x.effective_at DESC, x.approved_at DESC LIMIT 1;
    v_second := v_last IS NOT NULL AND abs(r.sell - v_last) * 100 > r.max_deviation_pct * v_last;
    v := app_private.new_id();
    INSERT INTO app.fx_rates (company_id, id, currency, rate_type, rate, effective_at, entered_by, second_required, source, source_ref)
    VALUES (r.company_id, v, r.code, 'market', r.sell, s.fetched_at, NULL, v_second, 'dinarix',
      jsonb_build_object('snapshot', s.id, 'side', 'sell', 'as_of', s.as_of));
    INSERT INTO app.audit_events (company_id, id, operation_id, actor_id, session_id, action, entity_type, entity_id, reason, epoch)
    VALUES (r.company_id, app_private.new_id(), NULL, z, NULL, 'fx_rate_proposed', 'fx_rate', v, NULL, v_epoch);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
GRANT EXECUTE ON FUNCTION app.worker_fx_feed_due(text, timestamptz), app.worker_fx_feed_store(text, timestamptz, jsonb), app.worker_fx_feed_propose(uuid) TO qayd_worker;
SET LOCAL ROLE qayd_owner;
