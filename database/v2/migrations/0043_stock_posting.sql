-- المخزون إلى الأستاذ (R5-03؛ R5-PLAN R5-3 وG2 و§6 A-3؛ R2-04 §5–§6 DEC-09).
-- كل مستند مخزون له قيمة يكتب قيده في المعاملة نفسها عبر قادح واحد AFTER INSERT على stock_documents (الرأس يُدرج
-- آخر كل معالج بعد حركاته ورقمه)، فلا يُعدَّل أي معالج من R4. خطأ في القيد يُفشل الأمر كله.
-- والتخفيض إلى صافي القيمة القابلة للتحقق (IAS 2) بأمرين وجدول إدراج فقط. لا كود حساب ولا اسم دور في المنطق: كلها بيانات.
SET LOCAL ROLE qayd_owner;

-- المنصة ----------------------------------------------------------------
-- نوع مستند المخزون واتجاه قيمته ← الحدث. move: دورا المخزن الذي نقص والذي زاد. نوع بلا صف (البيع والشراء: R6) لا يرحَّل هنا.
CREATE TABLE app.stock_posting_rules (
  stock_type text NOT NULL REFERENCES app.stock_movement_types (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  direction  text NOT NULL CHECK (direction IN ('gain', 'loss', 'move')),
  event_key  text NOT NULL REFERENCES app.accounting_event_types (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  from_role  text REFERENCES app.posting_roles (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  to_role    text REFERENCES app.posting_roles (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  PRIMARY KEY (stock_type, direction),
  CHECK ((direction = 'move' AND from_role IS NOT NULL AND to_role IS NOT NULL AND from_role <> to_role)
         OR (direction <> 'move' AND from_role IS NULL AND to_role IS NULL))
);
CREATE INDEX stock_posting_rules_event_idx ON app.stock_posting_rules (event_key);
CREATE INDEX stock_posting_rules_from_idx ON app.stock_posting_rules (from_role);
CREATE INDEX stock_posting_rules_to_idx ON app.stock_posting_rules (to_role);

-- حساب الدور بحسب نوع المخزن في القالب (مخزن العبور قيمته في حساب آخر غير المخزون العام).
CREATE TABLE app.template_kind_accounts (
  template_key   text NOT NULL,
  version        smallint NOT NULL,
  role           text NOT NULL REFERENCES app.posting_roles (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_kind text NOT NULL CHECK (warehouse_kind IN ('sales', 'central', 'transit', 'quarantine', 'damaged')),
  code           text NOT NULL,
  PRIMARY KEY (template_key, version, role, warehouse_kind),
  FOREIGN KEY (template_key, version, code) REFERENCES app.template_accounts (template_key, version, code) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX template_kind_accounts_code_idx ON app.template_kind_accounts (template_key, version, code);
CREATE INDEX template_kind_accounts_role_idx ON app.template_kind_accounts (role);

-- الشركة ----------------------------------------------------------------
-- التخفيض وعكسه: إدراج فقط. صافي التخفيض لمتغير في مخزن = Σ writedown − Σ reversal.
CREATE TABLE app.inventory_writedowns (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  variant_id   uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('writedown', 'reversal')),
  amount       numeric(18,3) NOT NULL CHECK (amount > 0),
  entry_id     uuid NOT NULL,
  reason       text NOT NULL CHECK (char_length(reason) >= 3 AND char_length(reason) <= 300),
  actor_id     uuid NOT NULL,
  operation_id uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX inventory_writedowns_balance_idx ON app.inventory_writedowns (company_id, warehouse_id, variant_id);
CREATE INDEX inventory_writedowns_variant_idx ON app.inventory_writedowns (company_id, variant_id);
CREATE INDEX inventory_writedowns_entry_idx ON app.inventory_writedowns (company_id, entry_id);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.inventory_writedowns FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.inventory_writedowns FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.inventory_writedowns ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.inventory_writedowns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.inventory_writedowns FOR ALL TO qayd_app, qayd_owner
  USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- البذور (قبل تفعيل RLS على جداول المنصة) ---------------------------------
-- أحداث التخفيض (A-3). الاسم stock_writedown لا inventory_writedown لأن الأخير اسم دور (فحص G11 يمنع اسم دور حرفياً في الأوامر)،
-- وكذلك نوع مصدر القيد وكيان النتيجة stock_writedown.
ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.accounting_event_types (key, name) VALUES
  ('stock_writedown', 'تخفيض المخزون إلى صافي القيمة'), ('stock_writedown_reversal', 'عكس تخفيض المخزون');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values") VALUES
  ('stock_writedown', 'amount', 'amount', '{}'), ('stock_writedown_reversal', 'amount', 'amount', '{}');
INSERT INTO app.template_rule_sets (template_key, version, event_key) VALUES
  ('general', 1, 'stock_writedown'), ('general', 1, 'stock_writedown_reversal');
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', 1, x.event, x.line, 1, x.side, 'amount', x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('stock_writedown', 1, 'debit', 'inventory_writedown'), ('stock_writedown', 2, 'credit', 'inventory_nrv_allowance'),
  ('stock_writedown_reversal', 1, 'debit', 'inventory_nrv_allowance'), ('stock_writedown_reversal', 2, 'credit', 'inventory_writedown')
) AS x (event, line, side, role)
JOIN app.posting_roles r ON r.key = x.role;
ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;

INSERT INTO app.stock_posting_rules (stock_type, direction, event_key, from_role, to_role) VALUES
  ('opening', 'gain', 'stock_opening', NULL, NULL),
  ('adjustment', 'gain', 'stock_gain', NULL, NULL),
  ('adjustment', 'loss', 'stock_loss', NULL, NULL),
  ('count_adjust', 'gain', 'stock_gain', NULL, NULL),
  ('count_adjust', 'loss', 'stock_loss', NULL, NULL),
  ('damage', 'loss', 'stock_loss', NULL, NULL),
  ('loss', 'loss', 'stock_loss', NULL, NULL),
  ('transfer_dispatch', 'move', 'stock_transfer_out', 'inventory', 'inventory_transit'),
  ('transfer_receive', 'move', 'stock_transfer_in', 'inventory_transit', 'inventory');

INSERT INTO app.template_kind_accounts (template_key, version, role, warehouse_kind, code) VALUES
  ('general', 1, 'inventory', 'transit', '1121');

-- برهان البذور: قواعد التخفيض سليمة ومتوازنة ولكل دور حساب؛ وحدث كل صف ترحيل له قاعدة قالب، ودورا move من سطورها
-- ومراقبة مخزون؛ وحساب نوع المخزن يطابق دوره.
DO $$
DECLARE
  t record;
  bad text;
BEGIN
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s
           WHERE s.event_key IN ('stock_writedown', 'stock_writedown_reversal') LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key), '[]');
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % is invalid (%)', t.template_key, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE NOT EXISTS (SELECT 1 FROM app.template_role_accounts r
             WHERE r.template_key = l.template_key AND r.version = l.version AND r.role = l.role)) THEN
    RAISE EXCEPTION 'template role without account';
  END IF;
  IF EXISTS (SELECT 1 FROM app.stock_posting_rules p CROSS JOIN app.accounting_templates a
             WHERE NOT EXISTS (SELECT 1 FROM app.template_rule_sets s WHERE s.template_key = a.key AND s.version = a.version AND s.event_key = p.event_key)) THEN
    RAISE EXCEPTION 'stock posting event without template rule';
  END IF;
  IF EXISTS (SELECT 1 FROM app.stock_posting_rules p JOIN app.posting_roles r ON r.key IN (p.from_role, p.to_role)
             WHERE r.control_kind IS DISTINCT FROM 'inventory'
                OR NOT EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE l.event_key = p.event_key AND l.role = r.key)) THEN
    RAISE EXCEPTION 'stock posting role is not an inventory role of its event';
  END IF;
  IF EXISTS (SELECT 1 FROM app.template_kind_accounts k JOIN app.template_accounts a USING (template_key, version, code)
             JOIN app.posting_roles p ON p.key = k.role
             WHERE NOT a.is_posting OR NOT a.type = ANY (p.account_types) OR a.control_kind IS DISTINCT FROM p.control_kind) THEN
    RAISE EXCEPTION 'template kind account does not fit its role';
  END IF;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_posting_rules', 'template_kind_accounts'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY catalog_read ON app.%I FOR SELECT TO qayd_owner USING (true)', t);
  END LOOP;
END $$;

-- القالب: بعد الاشتقاق الافتراضي، اشتقاق الدور بنوع المخزن ------------------------
CREATE OR REPLACE FUNCTION app_private.apply_accounting_template(p_company uuid, p_template text, p_user uuid) RETURNS smallint
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  t app.accounting_templates;
  pr app.accounting_profiles;
  a record;
  ex record;
  v_today date;
  v_month smallint;
  v_start date;
BEGIN
  SELECT * INTO t FROM app.accounting_templates x WHERE x.key = coalesce(p_template, (SELECT d.key FROM app.accounting_templates d WHERE d.is_default))
    AND x.status = 'active' ORDER BY x.version DESC LIMIT 1;
  IF t.key IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO pr FROM app.accounting_profiles x WHERE x.company_id = p_company FOR UPDATE;
  IF pr.company_id IS NOT NULL AND pr.template_key <> t.key THEN
    RAISE EXCEPTION 'company uses template %', pr.template_key USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_CONFLICT';
  ELSIF pr.company_id IS NOT NULL AND pr.template_version >= t.version THEN
    RAISE EXCEPTION 'template applied' USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_APPLIED';
  END IF;
  FOR a IN WITH RECURSIVE tree AS (
      SELECT x.code, x.name, x.type, x.parent_code, x.is_posting, x.control_kind, 1 AS depth FROM app.template_accounts x
      WHERE x.template_key = t.key AND x.version = t.version AND x.parent_code IS NULL
      UNION ALL
      SELECT x.code, x.name, x.type, x.parent_code, x.is_posting, x.control_kind, tree.depth + 1 FROM app.template_accounts x
      JOIN tree ON x.parent_code = tree.code WHERE x.template_key = t.key AND x.version = t.version)
    SELECT * FROM tree ORDER BY tree.depth, tree.code LOOP
    SELECT x.id, x.type, x.is_posting, x.control_kind INTO ex FROM app.accounts x WHERE x.company_id = p_company AND upper(x.code) = upper(a.code);
    IF ex.id IS NULL THEN
      INSERT INTO app.accounts (company_id, id, code, name, type, parent_id, is_posting, control_kind)
      VALUES (p_company, app_private.new_id(), a.code, a.name, a.type,
        (SELECT x.id FROM app.accounts x WHERE x.company_id = p_company AND upper(x.code) = upper(a.parent_code)), a.is_posting, a.control_kind);
    ELSIF ex.type <> a.type OR ex.is_posting <> a.is_posting OR ex.control_kind IS DISTINCT FROM a.control_kind THEN
      RAISE EXCEPTION 'account % conflicts with the template', a.code USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_CONFLICT';
    END IF;
  END LOOP;
  INSERT INTO app.account_determination (company_id, id, role, account_id, valid_from, created_by)
  SELECT p_company, app_private.new_id(), r.role, x.id, DATE '2000-01-01', p_user
  FROM app.template_role_accounts r JOIN app.accounts x ON x.company_id = p_company AND upper(x.code) = upper(r.code)
  WHERE r.template_key = t.key AND r.version = t.version
    AND NOT EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = p_company AND d.role = r.role
      AND num_nonnulls(d.branch_id, d.activity_id, d.category_id, d.warehouse_kind) = 0)
  ORDER BY r.role;
  -- R5-3: حساب الدور بنوع المخزن (مثل مخزون العبور)
  INSERT INTO app.account_determination (company_id, id, role, account_id, warehouse_kind, valid_from, created_by)
  SELECT p_company, app_private.new_id(), k.role, x.id, k.warehouse_kind, DATE '2000-01-01', p_user
  FROM app.template_kind_accounts k JOIN app.accounts x ON x.company_id = p_company AND upper(x.code) = upper(k.code)
  WHERE k.template_key = t.key AND k.version = t.version
    AND NOT EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = p_company AND d.role = k.role
      AND d.warehouse_kind = k.warehouse_kind AND num_nonnulls(d.branch_id, d.activity_id, d.category_id) = 0)
  ORDER BY k.role, k.warehouse_kind;
  IF pr.company_id IS NULL THEN
    INSERT INTO app.accounting_profiles (company_id, template_key, template_version) VALUES (p_company, t.key, t.version);
    v_month := 1;
  ELSE
    UPDATE app.accounting_profiles x SET template_version = t.version WHERE x.company_id = p_company;
    v_month := pr.fiscal_start_month;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.fiscal_years y WHERE y.company_id = p_company) THEN
    SELECT (now() AT TIME ZONE c.timezone)::date INTO v_today FROM app.companies c WHERE c.id = p_company;
    v_start := make_date(extract(year FROM v_today)::int - CASE WHEN extract(month FROM v_today)::int < v_month THEN 1 ELSE 0 END, v_month, 1);
    PERFORM app_private.open_fiscal_year(p_company, v_start);
  END IF;
  RETURN t.version;
END $$;

-- استكمال الشركات الموجودة (بيانات من الجدول لا كود). FORCE RLS يحجب الإدراج بلا سياق، فيُرفع ويعاد في المعاملة نفسها.
ALTER TABLE app.account_determination NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.account_determination (company_id, id, role, account_id, warehouse_kind, valid_from, created_by)
SELECT p.company_id, app_private.new_id(), k.role, x.id, k.warehouse_kind, DATE '2000-01-01', NULL
FROM app.accounting_profiles p
JOIN app.template_kind_accounts k ON k.template_key = p.template_key AND k.version <= p.template_version
JOIN app.accounts x ON x.company_id = p.company_id AND upper(x.code) = upper(k.code)
WHERE NOT EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = p.company_id AND d.role = k.role
    AND d.warehouse_kind = k.warehouse_kind AND num_nonnulls(d.branch_id, d.activity_id, d.category_id) = 0)
ORDER BY p.company_id, k.role, k.warehouse_kind;
ALTER TABLE app.account_determination FORCE ROW LEVEL SECURITY;

-- الترحيل ----------------------------------------------------------------
-- قيد مستند مخزون. العكس: يعكس قيود المستند الأصلي. gain/loss: قيد لكل مخزن ولكل اتجاه (زيادة ونقص لا صافي).
-- move: المخزن الذي نقص ← الذي زاد بالقيمة نفسها (أزواج بترتيب معرّف المخزن). التاريخ بتوقيت الشركة، والفرع فرع المستند.
-- الأقفال: المعالج أخذ أقفال المخزون ورقم المستند، وهنا L6 قفل الفترة ثم L7 رقم القيد (داخل ledger_post).
CREATE FUNCTION app_private.post_stock_document(d app.stock_documents) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_date date;
  v_rule app.stock_posting_rules;
  v_inv jsonb;
  e record;
  w record;
  v_from jsonb := '[]';
  v_to jsonb := '[]';
  i integer := 0;
  j integer := 0;
  v_fv numeric;
  v_tv numeric;
  v_amt numeric;
BEGIN
  SELECT (d.occurred_at AT TIME ZONE c.timezone)::date INTO v_date FROM app.companies c WHERE c.id = d.company_id;

  -- 1. مستند عكس: كل قيد حدث مصدره المستند الأصلي يُعكس بتاريخ مستند العكس
  IF d.reverses_id IS NOT NULL THEN
    FOR e IN SELECT x.id FROM app.journal_entries x
             WHERE x.company_id = d.company_id AND x.source_type = 'stock_document' AND x.source_id = d.reverses_id AND x.kind = 'event'
             ORDER BY x.entry_seq, x.id LOOP
      PERFORM app_private.ledger_reverse(d.operation_id, e.id, v_date, d.reason, 'stock_document', d.id);
    END LOOP;
    RETURN;
  END IF;

  -- 2. نوع بلا صف ترحيل ⇒ لا شيء
  IF NOT EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type) THEN
    RETURN;
  END IF;

  -- 3–4. زيادة ونقص لكل مخزن. دور المخزن: كل دور مراقبة مخزون (القاعدة تأخذ ما في سطورها، والحساب بنوع المخزن)
  IF NOT EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'move') THEN
    FOR w IN SELECT m.warehouse_id, sum(m.value_delta) FILTER (WHERE m.value_delta > 0) AS gain,
                    -sum(m.value_delta) FILTER (WHERE m.value_delta < 0) AS loss
             FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id
             GROUP BY m.warehouse_id ORDER BY m.warehouse_id LOOP
      SELECT jsonb_object_agg(r.key, w.warehouse_id) INTO v_inv FROM app.posting_roles r WHERE r.control_kind = 'inventory';
      IF coalesce(w.gain, 0) > 0 THEN
        SELECT * INTO v_rule FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'gain';
        IF v_rule.stock_type IS NULL THEN
          RAISE EXCEPTION 'no stock posting rule for % gain', d.type USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
        END IF;
        PERFORM app_private.ledger_post(d.operation_id, v_rule.event_key, 'stock_document', d.id, v_date, d.branch_id,
          jsonb_build_object('amount', w.gain), '{}', jsonb_build_object('warehouses', v_inv));
      END IF;
      IF coalesce(w.loss, 0) > 0 THEN
        v_rule := NULL;
        SELECT * INTO v_rule FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'loss';
        IF v_rule.stock_type IS NULL THEN
          RAISE EXCEPTION 'no stock posting rule for % loss', d.type USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
        END IF;
        PERFORM app_private.ledger_post(d.operation_id, v_rule.event_key, 'stock_document', d.id, v_date, d.branch_id,
          jsonb_build_object('amount', w.loss), '{}', jsonb_build_object('warehouses', v_inv));
      END IF;
    END LOOP;
    RETURN;
  END IF;

  -- 5. move: صافي كل مخزن؛ الناقص من، والزائد إلى، والمجموعان متساويان بالضبط
  SELECT * INTO v_rule FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'move';
  FOR w IN SELECT m.warehouse_id, sum(m.value_delta) AS net
           FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id
           GROUP BY m.warehouse_id HAVING sum(m.value_delta) <> 0 ORDER BY m.warehouse_id LOOP
    IF w.net < 0 THEN
      v_from := v_from || jsonb_build_array(jsonb_build_object('w', w.warehouse_id, 'v', -w.net));
    ELSE
      v_to := v_to || jsonb_build_array(jsonb_build_object('w', w.warehouse_id, 'v', w.net));
    END IF;
  END LOOP;
  IF (SELECT coalesce(sum((x ->> 'v')::numeric), 0) FROM jsonb_array_elements(v_from) x)
     <> (SELECT coalesce(sum((x ->> 'v')::numeric), 0) FROM jsonb_array_elements(v_to) x) THEN
    RAISE EXCEPTION 'stock document % moves unequal values', d.id USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_VALUE_MISMATCH';
  END IF;
  WHILE i < jsonb_array_length(v_from) AND j < jsonb_array_length(v_to) LOOP
    v_fv := coalesce(v_fv, (v_from -> i ->> 'v')::numeric);
    v_tv := coalesce(v_tv, (v_to -> j ->> 'v')::numeric);
    v_amt := least(v_fv, v_tv);
    PERFORM app_private.ledger_post(d.operation_id, v_rule.event_key, 'stock_document', d.id, v_date, d.branch_id,
      jsonb_build_object('amount', v_amt), '{}',
      jsonb_build_object('warehouses', jsonb_build_object(v_rule.from_role, v_from -> i ->> 'w', v_rule.to_role, v_to -> j ->> 'w')));
    v_fv := v_fv - v_amt;
    v_tv := v_tv - v_amt;
    IF v_fv = 0 THEN i := i + 1; v_fv := NULL; END IF;
    IF v_tv = 0 THEN j := j + 1; v_tv := NULL; END IF;
  END LOOP;
END $$;

CREATE FUNCTION app_private.on_stock_document() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.post_stock_document(NEW);
  RETURN NULL;
END $$;

-- غير مؤجل: خطأ القيد يُفشل الأمر نفسه (لا عند COMMIT).
CREATE TRIGGER t50_post AFTER INSERT ON app.stock_documents FOR EACH ROW EXECUTE FUNCTION app_private.on_stock_document();

-- الأوامر ----------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('stock.writedown', 1, 'company', 'do_stock_writedown', 'inventory.adjust', 'payload', 'high', true, false, false, 1, '{warehouse,variant,amount,reason}', true, NULL, NULL, '{}'),
  ('stock.writedown_reverse', 1, 'company', 'do_stock_writedown_reverse', 'inventory.adjust', 'payload', 'high', true, false, false, 1, '{warehouse,variant,amount,reason}', true, NULL, NULL, '{}');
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
    WHEN p_action = 'fiscal_year_opened' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    ELSE 'membership' END
$$;

-- التخفيض وعكسه: قفل صف الرصيد أولاً (لا يتسابق تخفيضان)، ثم الحد، ثم القيد (L6 ثم L7)، ثم صف الجدول.
-- p_reverse: false ⇒ المبلغ ≤ قيمة المتغير في المخزن − صافي تخفيضه؛ true ⇒ المبلغ ≤ صافي التخفيض.
CREATE FUNCTION app_private.stock_writedown(p_op uuid, p jsonb, p_reverse boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  w uuid := (p ->> 'warehouse')::uuid;
  v uuid := (p ->> 'variant')::uuid;
  v_amt numeric(18,3) := app_private.parse_amount(p -> 'amount', 'amount');
  v_reason text := nullif(btrim(p ->> 'reason'), '');
  v_value numeric;
  v_net numeric;
  v_branch uuid;
  v_date date;
  v_entry uuid;
  v_id uuid := app_private.new_id();
BEGIN
  IF v_amt <= 0 THEN
    PERFORM app_private.invalid('amount');
  END IF;
  PERFORM app_private.require_stock('inventory.adjust', w, jsonb_build_array(jsonb_build_object('variant', v)));
  IF NOT EXISTS (SELECT 1 FROM app.product_variants x WHERE x.company_id = c AND x.id = v) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 3 OR char_length(v_reason) > 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  SELECT s.value INTO v_value FROM app.stock_balances s WHERE s.company_id = c AND s.warehouse_id = w AND s.variant_id = v FOR UPDATE;
  SELECT coalesce(sum(CASE x.kind WHEN 'writedown' THEN x.amount ELSE -x.amount END), 0) INTO v_net
  FROM app.inventory_writedowns x WHERE x.company_id = c AND x.warehouse_id = w AND x.variant_id = v;
  IF p_reverse THEN
    IF v_amt > v_net THEN
      RAISE EXCEPTION 'reversal exceeds net writedown' USING ERRCODE = 'QDSTA', DETAIL = 'WRITEDOWN_EXCEEDED';
    END IF;
  ELSIF v_amt > coalesce(v_value, 0) - v_net THEN
    PERFORM app_private.invalid('amount');
  END IF;
  SELECT x.home_branch_id INTO v_branch FROM app.warehouses x WHERE x.company_id = c AND x.id = w;
  SELECT (coalesce((SELECT o.occurred_at FROM app.operations o WHERE o.company_id = c AND o.operation_id = p_op), now()) AT TIME ZONE x.timezone)::date
  INTO v_date FROM app.companies x WHERE x.id = c;
  v_entry := app_private.ledger_post(p_op, CASE WHEN p_reverse THEN 'stock_writedown_reversal' ELSE 'stock_writedown' END,
    'stock_writedown', v_id, v_date, v_branch, jsonb_build_object('amount', v_amt), '{}', '{}');
  INSERT INTO app.inventory_writedowns (company_id, id, warehouse_id, variant_id, kind, amount, entry_id, reason, actor_id, operation_id)
  VALUES (c, v_id, w, v, CASE WHEN p_reverse THEN 'reversal' ELSE 'writedown' END, v_amt, v_entry, v_reason, app.user_id(), p_op);
  PERFORM app_private.record_company_event(c, app.user_id(), CASE WHEN p_reverse THEN 'stock_writedown_reversed' ELSE 'stock_writedown_recorded' END, v_id);
  RETURN app_private.res('stock_writedown', v_id, 1);
END $$;

CREATE FUNCTION app_private.do_stock_writedown(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.stock_writedown(p_op, p, false)
$$;

CREATE FUNCTION app_private.do_stock_writedown_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.stock_writedown(p_op, p, true)
$$;
