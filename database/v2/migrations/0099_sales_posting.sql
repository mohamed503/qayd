-- R6-6 المبيعات (2/4): الترحيل المحاسبي والمخزني لفاتورة البيع (R6-06-PLAN P10–P14).
-- 1) حركة البيع من نوع «المستند المالك» (E7): الفاتورة ترحّل قيدها بنفسها، ولا قاعدة مخزون لها.
-- 2) حدث محاسبي واحد sales_invoice: نقد ودفع إلكتروني وآجل وفرق تقريب، والإيراد إجمالياً والخصم وحده، والتكلفة، وتحرير تخفيض المخزون.
--    (انحراف موثّق عن P13: حدث جديد بدل توسيع sale؛ sale يبقى لنقطة بيع قديمة وقواعده لا تعرف الدفع المجزأ.)
-- 3) دور card_treasury: خزينة جهاز الدفع، حسابها من الخزينة نفسها كدور الخزينة.
-- 4) app_private.sales_book: المخزون ثم القيد ثم تحرير التخفيض، لنقطة البيع والمكتب معاً.
-- لا كود حساب ولا اسم دور في المنطق خارج البذور.
SET LOCAL ROLE qayd_owner;

-- 1. حركة البيع: المستند المالك يرحّل قيده -----------------------------------------------------
ALTER TABLE app.stock_movement_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.stock_movement_types SET posted_by = 'owner_document' WHERE key = 'sale';
ALTER TABLE app.stock_movement_types FORCE ROW LEVEL SECURITY;

-- 2. تخفيض المخزون: التحرير عند البيع ينقص صافي التخفيض كالعكس، بصف إدراج فقط
ALTER TABLE app.inventory_writedowns DROP CONSTRAINT inventory_writedowns_kind_check;
ALTER TABLE app.inventory_writedowns ADD CONSTRAINT inventory_writedowns_kind_check CHECK (kind IN ('writedown', 'reversal', 'sale_release'));

-- 3. دور خزينة الدفع الإلكتروني ---------------------------------------------------------------
ALTER TABLE app.posting_roles NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.posting_roles (key, name, account_types, control_kind, account_from_treasury) VALUES
  ('card_treasury', 'خزينة الدفع الإلكتروني', '{asset}', 'treasury', true);
ALTER TABLE app.posting_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_role_accounts NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.template_role_accounts (template_key, version, role, code)
SELECT r.template_key, r.version, 'card_treasury', r.code FROM app.template_role_accounts r
WHERE r.role = 'treasury' ORDER BY r.template_key, r.version;
ALTER TABLE app.template_role_accounts FORCE ROW LEVEL SECURITY;

-- 4. الحدث ومصادره ومتطابقته وقواعده في القالبين ------------------------------------------------
ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.accounting_event_types (key, name, capability) VALUES ('sales_invoice', 'فاتورة مبيعات', 'sales');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values")
SELECT 'sales_invoice', x.key, 'amount', '{}'::text[]
FROM unnest(ARRAY['revenue', 'discount', 'tax', 'cash', 'card', 'credit', 'rounding_gain', 'rounding_loss', 'cost', 'release']) AS x (key);
-- الإيراد الإجمالي = المقبوض بأنواعه + خسارة التقريب − ربحه + الخصم − الضريبة
INSERT INTO app.accounting_event_identities (event_key, amount_key, term_key, coefficient) VALUES
  ('sales_invoice', 'revenue', 'cash', 1), ('sales_invoice', 'revenue', 'card', 1), ('sales_invoice', 'revenue', 'credit', 1),
  ('sales_invoice', 'revenue', 'rounding_loss', 1), ('sales_invoice', 'revenue', 'rounding_gain', -1),
  ('sales_invoice', 'revenue', 'discount', 1), ('sales_invoice', 'revenue', 'tax', -1);
INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', v, 'sales_invoice' FROM generate_series(1, 2) AS v;
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', v, 'sales_invoice', x.line, x.grp, CASE x.side WHEN 'D' THEN 'debit' ELSE 'credit' END, x.amount, x.role, r.control_kind IS NOT NULL
FROM (VALUES
  (1, 1, 'D', 'cash', 'treasury'), (2, 1, 'D', 'card', 'card_treasury'), (3, 1, 'D', 'credit', 'receivables'),
  (4, 1, 'D', 'rounding_loss', 'rounding'), (5, 1, 'C', 'rounding_gain', 'rounding'), (6, 1, 'C', 'revenue', 'sales_revenue'),
  (7, 1, 'D', 'discount', 'sales_discount'), (8, 1, 'C', 'tax', 'tax_payable'),
  (9, 2, 'D', 'cost', 'cogs'), (10, 2, 'C', 'cost', 'inventory'),
  (11, 3, 'D', 'release', 'inventory_nrv_allowance'), (12, 3, 'C', 'release', 'cogs')
) AS x (line, grp, side, amount, role)
JOIN app.posting_roles r ON r.key = x.role
CROSS JOIN generate_series(1, 2) AS v;
ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;

-- برهان البذور: القاعدة سليمة ومتوازنة في القالبين، والقالبان متساويان، وكل دور له حساب، ودور الخزينة من الخزينة مراقبة خزينة
DO $$
DECLARE
  t record;
  bad text;
BEGIN
  IF (SELECT count(*) FROM app.template_rule_sets s WHERE s.event_key = 'sales_invoice') <> 2 THEN
    RAISE EXCEPTION 'sales_invoice rule sets';
  END IF;
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s WHERE s.event_key = 'sales_invoice' LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key), '[]'::jsonb);
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % % is invalid (%)', t.template_key, t.version, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM app.template_rule_lines WHERE template_key = 'general' AND version = 2)
     <> (SELECT count(*) FROM app.template_rule_lines WHERE template_key = 'general' AND version = 1)
  OR (SELECT count(*) FROM app.template_role_accounts WHERE template_key = 'general' AND version = 2)
     <> (SELECT count(*) FROM app.template_role_accounts WHERE template_key = 'general' AND version = 1) THEN
    RAISE EXCEPTION 'templates v1 and v2 differ';
  END IF;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE NOT EXISTS (SELECT 1 FROM app.template_role_accounts r
             WHERE r.template_key = l.template_key AND r.version = l.version AND r.role = l.role)) THEN
    RAISE EXCEPTION 'template role without account';
  END IF;
  IF EXISTS (SELECT 1 FROM app.posting_roles r WHERE r.account_from_treasury AND r.control_kind IS DISTINCT FROM 'treasury') THEN
    RAISE EXCEPTION 'account_from_treasury role must be a treasury control role';
  END IF;
  IF EXISTS (SELECT 1 FROM app.stock_movement_types m WHERE m.posted_by = 'trigger'
             AND NOT EXISTS (SELECT 1 FROM app.stock_posting_rules sr WHERE sr.stock_type = m.key))
     OR EXISTS (SELECT 1 FROM app.stock_posting_rules sr JOIN app.stock_movement_types m ON m.key = sr.stock_type WHERE m.posted_by <> 'trigger') THEN
    RAISE EXCEPTION 'E7 invariant';
  END IF;
END $$;

-- الشركات القائمة: حساب افتراضي للدور الجديد من قالبها
ALTER TABLE app.account_determination NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.account_determination (company_id, id, role, account_id, valid_from, created_by)
SELECT p.company_id, app_private.new_id(), 'card_treasury', a.id, DATE '2000-01-01', NULL
FROM app.accounting_profiles p
JOIN app.template_role_accounts r ON r.template_key = p.template_key AND r.version = p.template_version AND r.role = 'card_treasury'
JOIN app.accounts a ON a.company_id = p.company_id AND upper(a.code) = upper(r.code)
ORDER BY p.company_id;
ALTER TABLE app.account_determination FORCE ROW LEVEL SECURITY;

-- 5. الترحيل ---------------------------------------------------------------------------------
-- p_lines: [{line, variant, base_qty, serials?}] (سطور الفاتورة بالكمية الأساسية؛ الخدمة لا تتحرك مخزوناً)
-- p_m: {revenue, discount, tax, cash, card, credit, rounding, cash_treasury, card_treasury, customer, due_date, credit_override, description}
-- يعيد {stock_document, entry, cost, release, lines: [{line, cost, stock}]}: تكلفة كل سطر بنصيبه من كمية متغيره (والباقي لآخر سطر).
CREATE FUNCTION app_private.sales_book(p_op uuid, p_id uuid, p_branch uuid, p_wh uuid, p_date date, p_lines jsonb, p_m jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_doc uuid;
  v_stock jsonb := '[]';
  v_res jsonb := '[]';
  v_entry uuid;
  v_cost numeric := 0;
  v_release numeric := 0;
  v_round numeric := coalesce((p_m ->> 'rounding')::numeric, 0);
  v_out jsonb := '[]';
  g record;
  x jsonb;
  r jsonb;
  v_net numeric;
  v_after numeric;
  v_rel numeric;
  v_left numeric;
  v_share numeric;
  v_n integer;
  i integer;
  v_rels jsonb := '[]';
BEGIN
  -- المخزون: سطر لكل متغير مخزني (مجموع الكمية والسيريالات)، بترتيب المتغير
  i := 0;
  FOR g IN
    SELECT (e ->> 'variant')::uuid AS variant, sum((e ->> 'base_qty')::numeric) AS qty,
      coalesce(jsonb_agg(s.sn ORDER BY (e ->> 'line')::int, s.ord) FILTER (WHERE s.sn IS NOT NULL), '[]') AS serials,
      bool_or(pr.track_serial) AS track_serial
    FROM jsonb_array_elements(p_lines) e
    JOIN app.product_variants v ON v.company_id = c AND v.id = (e ->> 'variant')::uuid
    JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
    LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e -> 'serials') = 'array' THEN e -> 'serials' ELSE '[]' END) WITH ORDINALITY s (sn, ord) ON true
    WHERE pr.kind <> 'service'
    GROUP BY 1 ORDER BY 1
  LOOP
    i := i + 1;
    v_stock := v_stock || jsonb_build_array(jsonb_build_object('line', i, 'warehouse', p_wh, 'variant', g.variant, 'qty', -g.qty)
      || CASE WHEN g.track_serial THEN jsonb_build_object('serials', g.serials) ELSE '{}' END);
  END LOOP;
  IF i > 0 THEN
    v_doc := app_private.new_id();
    v_res := app_private.stock_apply(v_doc, 'sale', false, v_stock);
    PERFORM app_private.stock_document(v_doc, 'sale', p_branch, p_op, NULL);
    -- تحرير تخفيض المخزون بنسبة المباع من الرصيد قبل البيع (والرصيد مقفل الآن بالحركة)
    FOR x IN SELECT jsonb_array_elements(v_res) LOOP
      v_cost := v_cost + abs((x ->> 'value')::numeric);
      SELECT coalesce(sum(CASE w.kind WHEN 'writedown' THEN w.amount ELSE -w.amount END), 0) INTO v_net
      FROM app.inventory_writedowns w WHERE w.company_id = c AND w.warehouse_id = p_wh AND w.variant_id = (x ->> 'variant')::uuid;
      IF v_net > 0 THEN
        SELECT s.on_hand INTO v_after FROM app.stock_balances s WHERE s.company_id = c AND s.warehouse_id = p_wh AND s.variant_id = (x ->> 'variant')::uuid;
        v_rel := CASE WHEN coalesce(v_after, 0) = 0 THEN v_net
                      ELSE least(v_net, round(v_net * abs((x ->> 'qty')::numeric) / (v_after + abs((x ->> 'qty')::numeric)), 3)) END;
        IF v_rel > 0 THEN
          v_release := v_release + v_rel;
          v_rels := v_rels || jsonb_build_array(jsonb_build_object('variant', x ->> 'variant', 'amount', v_rel));
        END IF;
      END IF;
    END LOOP;
  END IF;

  v_entry := app_private.ledger_post(p_op, 'sales_invoice', 'sales_invoice', p_id, p_date, p_branch,
    jsonb_build_object('revenue', (p_m ->> 'revenue')::numeric, 'discount', (p_m ->> 'discount')::numeric, 'tax', coalesce((p_m ->> 'tax')::numeric, 0),
      'cash', (p_m ->> 'cash')::numeric, 'card', (p_m ->> 'card')::numeric, 'credit', (p_m ->> 'credit')::numeric,
      'rounding_gain', greatest(v_round, 0), 'rounding_loss', greatest(-v_round, 0), 'cost', v_cost, 'release', v_release),
    '{}',
    jsonb_strip_nulls(jsonb_build_object(
      'warehouses', (SELECT jsonb_object_agg(r0.key, p_wh) FROM app.posting_roles r0 WHERE r0.control_kind = 'inventory'),
      'treasuries', jsonb_strip_nulls(jsonb_build_object('treasury', p_m -> 'cash_treasury', 'card_treasury', p_m -> 'card_treasury')),
      'parties', CASE WHEN p_m ->> 'customer' IS NOT NULL
        THEN (SELECT jsonb_object_agg(r0.key, p_m ->> 'customer') FROM app.posting_roles r0 WHERE r0.control_kind = 'receivable') END,
      'due_date', CASE WHEN (p_m ->> 'credit')::numeric > 0 THEN p_m -> 'due_date' END,
      'credit_override', coalesce((p_m ->> 'credit_override')::boolean, false),
      'description', p_m ->> 'description')));

  FOR r IN SELECT jsonb_array_elements(v_rels) LOOP
    INSERT INTO app.inventory_writedowns (company_id, id, warehouse_id, variant_id, kind, amount, entry_id, reason, actor_id, operation_id)
    VALUES (c, app_private.new_id(), p_wh, (r ->> 'variant')::uuid, 'sale_release', (r ->> 'amount')::numeric, v_entry,
      'تحرير تخفيض المخزون عند البيع', app.user_id(), p_op);
  END LOOP;

  -- تكلفة كل سطر: نصيبه من تكلفة متغيره بالكمية، والباقي لآخر سطر من المتغير
  FOR x IN SELECT jsonb_array_elements(v_res) LOOP
    v_left := abs((x ->> 'value')::numeric);
    SELECT count(*) INTO v_n FROM jsonb_array_elements(p_lines) e WHERE e ->> 'variant' = x ->> 'variant';
    i := 0;
    FOR r IN SELECT e FROM jsonb_array_elements(p_lines) e WHERE e ->> 'variant' = x ->> 'variant' ORDER BY (e ->> 'line')::int LOOP
      i := i + 1;
      v_share := CASE WHEN i = v_n THEN v_left
                      ELSE least(v_left, round(abs((x ->> 'value')::numeric) * (r ->> 'base_qty')::numeric / abs((x ->> 'qty')::numeric), 3)) END;
      v_left := v_left - v_share;
      v_out := v_out || jsonb_build_array(jsonb_build_object('line', (r ->> 'line')::int, 'cost', v_share,
        'stock', jsonb_strip_nulls(jsonb_build_object('lots', x -> 'lots', 'serials', x -> 'serials'))));
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('stock_document', v_doc, 'entry', v_entry, 'cost', v_cost, 'release', v_release, 'lines', v_out);
END $$;
