-- R6-4 الجزء ب (المحرك، B1–B14): أنواع المستندات (PO، GR، LC، PR)، نوع حركة cost_adjust (E7)،
-- الحساب الوسيط landed_cost_clearing وأحداث فروق الشراء والتكاليف الإضافية والمرتجع، وأبعاد المتغير (الوزن والحجم، B7).
SET LOCAL ROLE qayd_owner;

-- 1. أنواع المستندات الجديدة ------------------------------------------------------------------------
ALTER TABLE app.document_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.document_types (doc_type, prefix, name) VALUES
  ('purchase_order', 'PO', 'أمر شراء'),
  ('purchase_receipt', 'GR', 'إذن استلام'),
  ('landed_cost', 'LC', 'سند تكاليف إضافية'),
  ('purchase_return', 'PR', 'مرتجع مشتريات');
ALTER TABLE app.document_types FORCE ROW LEVEL SECURITY;

-- 2. نوع حركة تعديل تكلفة المخزون بلا كمية (B9، E7: يرحّله المستند المالك) -------------------------
ALTER TABLE app.stock_movement_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.stock_movement_types (key, name, direction, manual, posted_by) VALUES
  ('cost_adjust', 'تعديل تكلفة المخزون', 'both', false, 'owner_document');
ALTER TABLE app.stock_movement_types FORCE ROW LEVEL SECURITY;

-- دالة تعديل قيمة المخزون بلا كمية (لتكاليف الشراء وفروق السعر/الصرف وعكسها): تقفل المخازن والأرصدة،
-- وتتحقق من عدم تجميد الجرد ومن بقاء الكمية والقيمة غير سالبة، وتحدّث تكلفة قطع السيريال المحددة إن وُجدت.
CREATE FUNCTION app_private.stock_cost_adjust(p_document uuid, p_lines jsonb, p_reversal boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  k bigint;
  l record;
  b record;
  n_lines integer;
  se jsonb;
  su app.serial_units;
  v_delta numeric(14,3);
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 OR jsonb_array_length(p_lines) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  n_lines := jsonb_array_length(p_lines);
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid, value numeric)
       WHERE x.warehouse IS NULL OR x.variant IS NULL OR x.value IS NULL OR x.value = 0 OR round(x.value, 3) <> x.value)
     OR (SELECT count(DISTINCT (x.warehouse, x.variant)) FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid)) <> n_lines THEN
    PERFORM app_private.invalid('lines');
  END IF;

  FOR k IN SELECT DISTINCT hashtextextended('stock:' || c::text || ':' || x.warehouse::text, 0)
           FROM jsonb_to_recordset(p_lines) x (warehouse uuid) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock_shared(k);
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid)
    JOIN app.warehouse_freezes f ON f.company_id = c AND f.warehouse_id = x.warehouse
    JOIN app.count_sessions cs ON cs.company_id = c AND cs.id = f.count_session_id
    WHERE cs.scope = 'warehouse'
       OR EXISTS (SELECT 1 FROM app.count_lines cl WHERE cl.company_id = c AND cl.session_id = cs.id AND cl.variant_id = x.variant)
  ) THEN
    RAISE EXCEPTION 'warehouse frozen by stock count' USING ERRCODE = 'QDSTA', DETAIL = 'WAREHOUSE_FROZEN';
  END IF;

  PERFORM 1 FROM app.stock_balances s
  WHERE s.company_id = c AND (s.warehouse_id, s.variant_id) IN (SELECT x.warehouse, x.variant FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid))
  ORDER BY s.warehouse_id, s.variant_id FOR UPDATE;

  FOR l IN SELECT (e.x ->> 'warehouse')::uuid AS warehouse, (e.x ->> 'variant')::uuid AS variant,
      (e.x ->> 'value')::numeric(14,3) AS value, e.ord::smallint AS line_no, e.x -> 'serials' AS serials
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS e (x, ord)
    ORDER BY 1, 2 LOOP
    SELECT s.on_hand, s.value, s.seq, s.held_at INTO b FROM app.stock_balances s
    WHERE s.company_id = c AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    IF b.seq IS NULL OR b.on_hand <= 0 THEN
      RAISE EXCEPTION 'stock changed since document' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_CHANGED_SINCE';
    END IF;
    IF b.held_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock balance held by integrity check' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_HELD';
    END IF;
    IF b.value + l.value < 0 THEN
      RAISE EXCEPTION 'stock value below reversal amount' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_CHANGED_SINCE';
    END IF;
    INSERT INTO app.stock_movements (company_id, warehouse_id, variant_id, seq, document_id, line_no, qty_delta, value_delta, on_hand_after, value_after)
    VALUES (c, l.warehouse, l.variant, b.seq + 1, p_document, l.line_no, 0, l.value, b.on_hand, b.value + l.value);
    UPDATE app.stock_balances SET value = b.value + l.value, seq = b.seq + 1
    WHERE company_id = c AND warehouse_id = l.warehouse AND variant_id = l.variant;

    IF l.serials IS NOT NULL AND jsonb_typeof(l.serials) = 'array' THEN
      FOR se IN SELECT jsonb_array_elements(l.serials) LOOP
        SELECT * INTO su FROM app.serial_units u WHERE u.company_id = c AND u.id = (se ->> 'unit')::uuid FOR UPDATE;
        v_delta := (se ->> 'delta')::numeric(14,3);
        IF su.id IS NULL OR su.disposition <> 'stock' OR su.warehouse_id <> l.warehouse OR coalesce(su.unit_cost, 0) + v_delta < 0 THEN
          RAISE EXCEPTION 'serial unit changed since document' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_CHANGED_SINCE';
        END IF;
        UPDATE app.serial_units SET unit_cost = coalesce(unit_cost, 0) + v_delta WHERE company_id = c AND id = su.id;
      END LOOP;
    END IF;
  END LOOP;
END $$;

-- 3. الدور الوسيط landed_cost_clearing وحسابه في القالبين والأحداث المحاسبية للجزء ب ---------------
ALTER TABLE app.posting_roles NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.posting_roles (key, name, account_types, control_kind) VALUES
  ('landed_cost_clearing', 'تكاليف شراء تحت التوزيع', '{asset,liability}', NULL);
ALTER TABLE app.posting_roles FORCE ROW LEVEL SECURITY;

ALTER TABLE app.template_accounts NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.template_accounts (template_key, version, code, name, type, parent_code, is_posting, control_kind, term) VALUES
  ('general', 1, '1123', 'تكاليف شراء تحت التوزيع', 'asset', '1', true, NULL, NULL),
  ('general', 2, '1103004', 'تكاليف شراء تحت التوزيع', 'asset', '1103', true, NULL, 'current');
ALTER TABLE app.template_accounts FORCE ROW LEVEL SECURITY;

ALTER TABLE app.template_role_accounts NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.template_role_accounts (template_key, version, role, code) VALUES
  ('general', 1, 'landed_cost_clearing', '1123'),
  ('general', 2, 'landed_cost_clearing', '1103004');
ALTER TABLE app.template_role_accounts FORCE ROW LEVEL SECURITY;

ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions NO FORCE ROW LEVEL SECURITY;

INSERT INTO app.accounting_event_types (key, name, capability) VALUES
  ('purchase_variance', 'فرق سعر أو صرف شراء', 'purchases_b'),
  ('landed_cost_in', 'تكاليف شراء تحت التوزيع: إثبات', 'purchases_b'),
  ('landed_cost_alloc', 'تكاليف شراء تحت التوزيع: توزيع', 'purchases_b'),
  ('purchase_return_credit', 'مرتجع مشتريات: إشعار مدين', 'purchases_b'),
  ('purchase_return_stock', 'مرتجع مشتريات: إخراج مخزون', 'purchases_b');

INSERT INTO app.accounting_event_sources (event_key, key, kind, "values") VALUES
  ('purchase_variance', 'amount', 'amount', '{}'),
  ('purchase_variance', 'target', 'attribute', '{inventory,variance}'),
  ('purchase_variance', 'direction', 'attribute', '{debit,credit}'),
  ('landed_cost_in', 'amount', 'amount', '{}'),
  ('landed_cost_in', 'settlement', 'attribute', '{credit,cash}'),
  ('landed_cost_alloc', 'amount', 'amount', '{}'),
  ('landed_cost_alloc', 'target', 'attribute', '{inventory,cogs}'),
  ('purchase_return_credit', 'goods', 'amount', '{}'),
  ('purchase_return_credit', 'tax', 'amount', '{}'),
  ('purchase_return_credit', 'total', 'amount', '{}'),
  ('purchase_return_stock', 'amount', 'amount', '{}');

INSERT INTO app.accounting_event_identities (event_key, amount_key, term_key, coefficient) VALUES
  ('purchase_return_credit', 'total', 'goods', 1),
  ('purchase_return_credit', 'total', 'tax', 1);

INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', v, e.key FROM app.accounting_event_types e, generate_series(1, 2) AS v
WHERE e.capability = 'purchases_b' ORDER BY v, e.key;

INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', v, x.event, x.line, x.grp, x.side, x.amt, x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('purchase_variance', 1, 1, 'debit', 'amount', 'inventory'), ('purchase_variance', 2, 1, 'credit', 'amount', 'grni'),
  ('purchase_variance', 3, 2, 'debit', 'amount', 'grni'), ('purchase_variance', 4, 2, 'credit', 'amount', 'inventory'),
  ('purchase_variance', 5, 3, 'debit', 'amount', 'purchase_variance'), ('purchase_variance', 6, 3, 'credit', 'amount', 'grni'),
  ('purchase_variance', 7, 4, 'debit', 'amount', 'grni'), ('purchase_variance', 8, 4, 'credit', 'amount', 'purchase_variance'),
  ('landed_cost_in', 1, 1, 'debit', 'amount', 'landed_cost_clearing'), ('landed_cost_in', 2, 1, 'credit', 'amount', 'payables'),
  ('landed_cost_in', 3, 2, 'debit', 'amount', 'landed_cost_clearing'), ('landed_cost_in', 4, 2, 'credit', 'amount', 'treasury'),
  ('landed_cost_alloc', 1, 1, 'debit', 'amount', 'inventory'), ('landed_cost_alloc', 2, 1, 'credit', 'amount', 'landed_cost_clearing'),
  ('landed_cost_alloc', 3, 2, 'debit', 'amount', 'cogs'), ('landed_cost_alloc', 4, 2, 'credit', 'amount', 'landed_cost_clearing'),
  ('purchase_return_credit', 1, 1, 'debit', 'total', 'payables'), ('purchase_return_credit', 2, 1, 'credit', 'goods', 'grni'),
  ('purchase_return_credit', 3, 1, 'credit', 'tax', 'tax_recoverable'),
  ('purchase_return_stock', 1, 1, 'debit', 'amount', 'grni'), ('purchase_return_stock', 2, 1, 'credit', 'amount', 'inventory')
) AS x (event, line, grp, side, amt, role)
JOIN app.posting_roles r ON r.key = x.role
CROSS JOIN generate_series(1, 2) AS v;

INSERT INTO app.template_rule_conditions (template_key, version, event_key, group_no, attribute, operator, "values")
SELECT 'general', v, x.event, x.grp, x.attr, 'eq', ARRAY[x.val]
FROM (VALUES
  ('purchase_variance', 1, 'target', 'inventory'), ('purchase_variance', 1, 'direction', 'debit'),
  ('purchase_variance', 2, 'target', 'inventory'), ('purchase_variance', 2, 'direction', 'credit'),
  ('purchase_variance', 3, 'target', 'variance'), ('purchase_variance', 3, 'direction', 'debit'),
  ('purchase_variance', 4, 'target', 'variance'), ('purchase_variance', 4, 'direction', 'credit'),
  ('landed_cost_in', 1, 'settlement', 'credit'), ('landed_cost_in', 2, 'settlement', 'cash'),
  ('landed_cost_alloc', 1, 'target', 'inventory'), ('landed_cost_alloc', 2, 'target', 'cogs')
) AS x (event, grp, attr, val)
CROSS JOIN generate_series(1, 2) AS v;

ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions FORCE ROW LEVEL SECURITY;

-- برهان البذور: كل قاعدة جديدة سليمة ومتوازنة في القالبين
DO $$
DECLARE
  t record;
  bad text;
  n integer;
BEGIN
  SELECT count(*) INTO n FROM app.template_rule_sets s JOIN app.accounting_event_types e ON e.key = s.event_key WHERE e.capability = 'purchases_b';
  IF n <> 10 THEN RAISE EXCEPTION 'purchases_b rule sets: %', n; END IF;
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s JOIN app.accounting_event_types e ON e.key = s.event_key
           WHERE e.capability = 'purchases_b' LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key),
      (SELECT coalesce(jsonb_agg(jsonb_build_object('group', k.group_no, 'attribute', k.attribute, 'operator', k.operator, 'values', to_jsonb(k."values"))), '[]'::jsonb)
       FROM app.template_rule_conditions k WHERE k.template_key = t.template_key AND k.version = t.version AND k.event_key = t.event_key));
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % % is invalid (%)', t.template_key, t.version, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
END $$;

-- 4. الوزن والحجم على بطاقة المتغير (B7) وأمر catalog.set_variant_measures --------------------------
ALTER TABLE app.product_variants NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.product_variants
  ADD COLUMN weight_kg numeric(12,4) CHECK (weight_kg IS NULL OR weight_kg > 0),
  ADD COLUMN volume_m3 numeric(12,6) CHECK (volume_m3 IS NULL OR volume_m3 > 0);
ALTER TABLE app.product_variants FORCE ROW LEVEL SECURITY;

CREATE FUNCTION app_private.do_catalog_set_variant_measures(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_id uuid;
  v_w numeric(12,4);
  v_vol numeric(12,6);
  v_ver integer;
BEGIN
  PERFORM app_private.require('catalog.manage');
  BEGIN
    v_id := (p ->> 'variant')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('variant');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.product_variants x WHERE x.company_id = c AND x.id = v_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p ? 'weight_kg' AND p -> 'weight_kg' <> 'null'::jsonb THEN
    IF jsonb_typeof(p -> 'weight_kg') <> 'number' OR (p ->> 'weight_kg')::numeric <= 0 OR (p ->> 'weight_kg')::numeric >= 100000000 THEN
      PERFORM app_private.invalid('weight_kg');
    END IF;
    v_w := round((p ->> 'weight_kg')::numeric, 4);
  END IF;
  IF p ? 'volume_m3' AND p -> 'volume_m3' <> 'null'::jsonb THEN
    IF jsonb_typeof(p -> 'volume_m3') <> 'number' OR (p ->> 'volume_m3')::numeric <= 0 OR (p ->> 'volume_m3')::numeric >= 1000000 THEN
      PERFORM app_private.invalid('volume_m3');
    END IF;
    v_vol := round((p ->> 'volume_m3')::numeric, 6);
  END IF;
  UPDATE app.product_variants x SET
    weight_kg = CASE WHEN p ? 'weight_kg' THEN v_w ELSE x.weight_kg END,
    volume_m3 = CASE WHEN p ? 'volume_m3' THEN v_vol ELSE x.volume_m3 END
  WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'variant_measures_set', v_id);
  RETURN app_private.res('product_variant', v_id, v_ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('catalog.set_variant_measures', 1, 'company', 'do_catalog_set_variant_measures', 'catalog.manage', 'company', 'normal', false, false, false, 1,
   '{variant,weight_kg,volume_m3}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 5. توسيع إعدادات المستندات لتشمل أنواع الشراء الخمسة وحد تفاوت المطابقة وطريقة التكاليف الافتراضية
ALTER TABLE app.document_ui_settings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.document_ui_settings DROP CONSTRAINT document_ui_settings_doc_kind_check;
ALTER TABLE app.document_ui_settings ADD CONSTRAINT document_ui_settings_doc_kind_check
  CHECK (doc_kind IN ('purchase_invoice', 'purchase_order', 'purchase_receipt', 'landed_cost', 'purchase_return'));
ALTER TABLE app.document_ui_settings FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.do_invoice_settings_set(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_kind text := p ->> 'kind';
  v_s jsonb := p -> 'settings';
  s app.document_ui_settings;
  v_ver integer;
BEGIN
  PERFORM app_private.require('settings.manage');
  IF coalesce(v_kind, '') NOT IN ('purchase_invoice', 'purchase_order', 'purchase_receipt', 'landed_cost', 'purchase_return') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF jsonb_typeof(v_s) IS DISTINCT FROM 'object'
     OR (v_s - '{required_columns,hidden_columns,require_supplier_no,default_settlement,default_rate_basis,print_format,show_last_price,match_tolerance_pct,default_lc_method}'::text[]) <> '{}'::jsonb
     OR EXISTS (SELECT 1 FROM unnest('{required_columns,hidden_columns}'::text[]) k WHERE v_s ? k AND (jsonb_typeof(v_s -> k) <> 'array' OR jsonb_array_length(v_s -> k) > 40
                OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_s -> k) e WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[a-z][a-z0-9_]{0,29}$')))
     OR EXISTS (SELECT 1 FROM unnest('{require_supplier_no,show_last_price}'::text[]) k WHERE v_s ? k AND jsonb_typeof(v_s -> k) <> 'boolean')
     OR (v_s ? 'default_settlement' AND coalesce(v_s ->> 'default_settlement', '') NOT IN ('credit', 'cash'))
     OR (v_s ? 'default_rate_basis' AND coalesce(v_s ->> 'default_rate_basis', '') NOT IN ('official', 'market', 'actual'))
     OR (v_s ? 'print_format' AND coalesce(v_s ->> 'print_format', '') NOT IN ('a4', 'receipt80'))
     OR (v_s ? 'match_tolerance_pct' AND (jsonb_typeof(v_s -> 'match_tolerance_pct') <> 'number' OR (v_s ->> 'match_tolerance_pct')::numeric NOT BETWEEN 0 AND 100))
     OR (v_s ? 'default_lc_method' AND coalesce(v_s ->> 'default_lc_method', '') NOT IN ('value', 'qty', 'weight', 'volume', 'manual')) THEN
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

CREATE OR REPLACE FUNCTION app.read_invoice_settings(p_kind text)
RETURNS TABLE (doc_kind text, settings jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_member();
  IF coalesce(p_kind, '') NOT IN ('purchase_invoice', 'purchase_order', 'purchase_receipt', 'landed_cost', 'purchase_return') THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p_kind, coalesce(x.settings, '{}'::jsonb), x.version FROM (VALUES (1)) AS one (k)
  LEFT JOIN app.document_ui_settings x ON x.company_id = app.company_id() AND x.doc_kind = p_kind;
END $$;

-- 6. تحديث خريطة الكيانات للتدقيق (entity_of) لتشمل أفعال الجزء ب -----------------------------------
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
