-- R6-7 المرتجع (2/4): الترحيل المحاسبي والمخزني للمرتجع وخروج السليم من الفحص (R6-07-PLAN R5–R7، R16–R18، R20).
-- 1) مرتجع البيع «مستند مالك» (E7): المرتجع يرحّل قيده الواحد بنفسه (الإيراد والخصم والرد والتكلفة وعكس التحرير).
-- 2) حدث محاسبي جديد sales_return («الإصدار 2» في الخطة): حدث sale_return القديم وقواعده يبقيان كما هما للقيود القديمة
--    (انحراف موثّق كقرار R6-6 مع sales_invoice: حدث جديد بدل توسيع القديم ذي الصفة settlement).
-- 3) خروج السليم من الفحص: نوع حركة quarantine_release (نقل بين مخزنين في الفرع نفسه بلا عبور) يرحّله القادح بقاعدة move،
--    ودور مخزون جديد inventory_quarantine يشير افتراضياً إلى حساب المخزون نفسه.
-- 4) صافي التخفيض من دالة واحدة writedown_net (تحسب return_reinstate وmove_in زيادةً): نسختا sales_book (0099)
--    وstock_writedown (0043) بالفرق الوحيد سطر الصافي.
-- لا كود حساب ولا اسم دور في المنطق خارج البذور.
SET LOCAL ROLE qayd_owner;

-- 1. أنواع الحركة --------------------------------------------------------------------------------------------
ALTER TABLE app.stock_movement_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.stock_movement_types SET posted_by = 'owner_document' WHERE key = 'sale_return';
INSERT INTO app.stock_movement_types (key, name, direction, manual, posted_by) VALUES ('quarantine_release', 'خروج من الفحص', 'both', false, 'trigger');
ALTER TABLE app.stock_movement_types FORCE ROW LEVEL SECURITY;

-- 2. دور مخزن الفحص: حسابه في القالب حساب المخزون نفسه -------------------------------------------------------
ALTER TABLE app.posting_roles NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.posting_roles (key, name, account_types, control_kind) VALUES ('inventory_quarantine', 'مخزون الفحص', '{asset}', 'inventory');
ALTER TABLE app.posting_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_role_accounts NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.template_role_accounts (template_key, version, role, code)
SELECT r.template_key, r.version, 'inventory_quarantine', r.code FROM app.template_role_accounts r
WHERE r.role = 'inventory' ORDER BY r.template_key, r.version;
ALTER TABLE app.template_role_accounts FORCE ROW LEVEL SECURITY;

-- 3. الحدثان ومصادرهما ومتطابقتهما وقواعدهما في القالبين -------------------------------------------------------
ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.accounting_event_types (key, name, capability) VALUES
  ('sales_return', 'مرتجع مبيعات', 'sales'), ('stock_quarantine_release', 'خروج من مخزن الفحص', 'core');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values")
SELECT 'sales_return', x.key, 'amount', '{}'::text[]
FROM unnest(ARRAY['revenue', 'discount', 'tax', 'cash', 'credit', 'rounding_gain', 'rounding_loss', 'cost', 'reinstate']) AS x (key);
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values") VALUES ('stock_quarantine_release', 'amount', 'amount', '{}');
-- المردود الإجمالي = النقد المدفوع + تخفيض الذمة والرصيد + الخصم + ربح التقريب − خسارته − الضريبة
INSERT INTO app.accounting_event_identities (event_key, amount_key, term_key, coefficient) VALUES
  ('sales_return', 'revenue', 'cash', 1), ('sales_return', 'revenue', 'credit', 1), ('sales_return', 'revenue', 'discount', 1),
  ('sales_return', 'revenue', 'rounding_gain', 1), ('sales_return', 'revenue', 'rounding_loss', -1), ('sales_return', 'revenue', 'tax', -1);
INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', v, e FROM generate_series(1, 2) AS v, unnest(ARRAY['sales_return', 'stock_quarantine_release']) AS e;
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', v, x.event, x.line, x.grp, CASE x.side WHEN 'D' THEN 'debit' ELSE 'credit' END, x.amount, x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('sales_return', 1, 1, 'D', 'revenue', 'sales_returns'), ('sales_return', 2, 1, 'C', 'discount', 'sales_discount'),
  ('sales_return', 3, 1, 'D', 'tax', 'tax_payable'), ('sales_return', 4, 1, 'C', 'cash', 'treasury'),
  ('sales_return', 5, 1, 'C', 'credit', 'receivables'), ('sales_return', 6, 1, 'C', 'rounding_gain', 'rounding'),
  ('sales_return', 7, 1, 'D', 'rounding_loss', 'rounding'),
  ('sales_return', 8, 2, 'D', 'cost', 'inventory'), ('sales_return', 9, 2, 'C', 'cost', 'cogs'),
  ('sales_return', 10, 3, 'D', 'reinstate', 'cogs'), ('sales_return', 11, 3, 'C', 'reinstate', 'inventory_nrv_allowance'),
  ('stock_quarantine_release', 1, 1, 'D', 'amount', 'inventory'), ('stock_quarantine_release', 2, 1, 'C', 'amount', 'inventory_quarantine')
) AS x (event, line, grp, side, amount, role)
JOIN app.posting_roles r ON r.key = x.role
CROSS JOIN generate_series(1, 2) AS v;
ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;

ALTER TABLE app.stock_posting_rules NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.stock_posting_rules (stock_type, direction, event_key, from_role, to_role) VALUES
  ('quarantine_release', 'move', 'stock_quarantine_release', 'inventory_quarantine', 'inventory');
ALTER TABLE app.stock_posting_rules FORCE ROW LEVEL SECURITY;

-- برهان البذور: القاعدتان سليمتان ومتوازنتان في القالبين، والقالبان متساويان، وكل دور له حساب، وثابت E7
DO $$
DECLARE
  t record;
  bad text;
BEGIN
  IF (SELECT count(*) FROM app.template_rule_sets s WHERE s.event_key IN ('sales_return', 'stock_quarantine_release')) <> 4 THEN
    RAISE EXCEPTION 'R6-7 rule sets';
  END IF;
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s WHERE s.event_key IN ('sales_return', 'stock_quarantine_release') LOOP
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
  IF EXISTS (SELECT 1 FROM app.stock_movement_types m WHERE m.posted_by = 'trigger'
             AND NOT EXISTS (SELECT 1 FROM app.stock_posting_rules sr WHERE sr.stock_type = m.key))
     OR EXISTS (SELECT 1 FROM app.stock_posting_rules sr JOIN app.stock_movement_types m ON m.key = sr.stock_type WHERE m.posted_by <> 'trigger') THEN
    RAISE EXCEPTION 'E7 invariant';
  END IF;
END $$;

-- الشركات القائمة: حساب افتراضي للدور الجديد من قالبها
ALTER TABLE app.account_determination NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.account_determination (company_id, id, role, account_id, valid_from, created_by)
SELECT p.company_id, app_private.new_id(), 'inventory_quarantine', a.id, DATE '2000-01-01', NULL
FROM app.accounting_profiles p
JOIN app.template_role_accounts r ON r.template_key = p.template_key AND r.version = p.template_version AND r.role = 'inventory_quarantine'
JOIN app.accounts a ON a.company_id = p.company_id AND upper(a.code) = upper(r.code)
ORDER BY p.company_id;
ALTER TABLE app.account_determination FORCE ROW LEVEL SECURITY;

-- 4. ترحيل المرتجع ------------------------------------------------------------------------------------------
-- p_lines: [{line, variant, base_qty, cost, serials?: [معرّف القطعة], lots?: [{lot, qty}]}] (الخدمة لا تتحرك مخزوناً).
-- p_m: {revenue, discount, cash, credit, rounding, reinstate, cash_treasury, customer, description, releases: [{variant, amount}]}
-- يدخل كل شيء مخزن الفحص بتكلفة الأصل (R16، R17)، ثم قيد واحد، ثم صفوف عكس التحرير على مخزن الفحص (R18).
-- يعيد {stock_document, entry, cost, lines: [{line, cost, stock}]}.
CREATE FUNCTION app_private.return_book(p_op uuid, p_id uuid, p_branch uuid, p_wh uuid, p_date date, p_lines jsonb, p_m jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_doc uuid;
  v_stock jsonb := '[]';
  v_res jsonb := '[]';
  v_entry uuid;
  v_cost numeric := 0;
  v_round numeric := coalesce((p_m ->> 'rounding')::numeric, 0);
  v_out jsonb := '[]';
  g record;
  x jsonb;
  r jsonb;
  v_left numeric;
  v_share numeric;
  v_n integer;
  i integer := 0;
BEGIN
  FOR g IN
    SELECT (e ->> 'variant')::uuid AS variant, sum((e ->> 'base_qty')::numeric) AS qty, sum((e ->> 'cost')::numeric) AS cost,
      bool_or(pr.track_serial) AS track_serial, bool_or(pr.track_lot) AS track_lot,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('unit', s.u) ORDER BY s.u), '[]') FROM jsonb_array_elements(p_lines) e2,
         jsonb_array_elements_text(CASE WHEN jsonb_typeof(e2 -> 'serials') = 'array' THEN e2 -> 'serials' ELSE '[]' END) s (u)
       WHERE e2 ->> 'variant' = (e ->> 'variant')) AS serials,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('lot', z.lot, 'qty', z.q) ORDER BY z.lot), '[]') FROM (
         SELECT l ->> 'lot' AS lot, sum((l ->> 'qty')::numeric) AS q FROM jsonb_array_elements(p_lines) e2,
           jsonb_array_elements(CASE WHEN jsonb_typeof(e2 -> 'lots') = 'array' THEN e2 -> 'lots' ELSE '[]' END) l
         WHERE e2 ->> 'variant' = (e ->> 'variant') GROUP BY 1) z) AS lots
    FROM jsonb_array_elements(p_lines) e
    JOIN app.product_variants v ON v.company_id = c AND v.id = (e ->> 'variant')::uuid
    JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
    WHERE pr.kind <> 'service'
    GROUP BY 1, e ->> 'variant' ORDER BY 1
  LOOP
    i := i + 1;
    v_stock := v_stock || jsonb_build_array(jsonb_build_object('line', i, 'warehouse', p_wh, 'variant', g.variant, 'qty', g.qty, 'value', g.cost)
      || CASE WHEN g.track_serial THEN jsonb_build_object('serials', g.serials) ELSE '{}' END
      || CASE WHEN g.track_lot THEN jsonb_build_object('lots', g.lots) ELSE '{}' END);
  END LOOP;
  IF i > 0 THEN
    v_doc := app_private.new_id();
    v_res := app_private.stock_apply(v_doc, 'sale_return', false, v_stock);
    PERFORM app_private.stock_document(v_doc, 'sale_return', p_branch, p_op, NULL);
    SELECT coalesce(sum((x0 ->> 'value')::numeric), 0) INTO v_cost FROM jsonb_array_elements(v_res) x0;
  END IF;

  v_entry := app_private.ledger_post(p_op, 'sales_return', 'sales_return', p_id, p_date, p_branch,
    jsonb_build_object('revenue', (p_m ->> 'revenue')::numeric, 'discount', (p_m ->> 'discount')::numeric, 'tax', 0,
      'cash', (p_m ->> 'cash')::numeric, 'credit', (p_m ->> 'credit')::numeric,
      'rounding_gain', greatest(-v_round, 0), 'rounding_loss', greatest(v_round, 0),
      'cost', v_cost, 'reinstate', coalesce((p_m ->> 'reinstate')::numeric, 0)),
    '{}',
    app_private.subledger_context(nullif(p_m ->> 'cash_treasury', '')::uuid, NULL, nullif(p_m ->> 'customer', '')::uuid)
    || jsonb_strip_nulls(jsonb_build_object(
      'warehouses', (SELECT jsonb_object_agg(r0.key, p_wh) FROM app.posting_roles r0 WHERE r0.control_kind = 'inventory'),
      'description', p_m ->> 'description')));

  -- عكس نصيب التحرير على مخزن الفحص، صفاً لكل متغير (R18)
  FOR r IN SELECT jsonb_array_elements(coalesce(p_m -> 'releases', '[]')) LOOP
    CONTINUE WHEN (r ->> 'amount')::numeric <= 0;
    INSERT INTO app.inventory_writedowns (company_id, id, warehouse_id, variant_id, kind, amount, entry_id, reason, actor_id, operation_id)
    VALUES (c, app_private.new_id(), p_wh, (r ->> 'variant')::uuid, 'return_reinstate', (r ->> 'amount')::numeric, v_entry,
      'عكس تحرير التخفيض عند المرتجع', app.user_id(), p_op);
  END LOOP;

  -- تكلفة كل سطر من القيمة الفعلية لمتغيره بنسبة الكمية، والباقي لآخر سطر (القطع بتكلفتها الخاصة قد تختلف عن تقدير السطر)
  FOR x IN SELECT jsonb_array_elements(v_res) LOOP
    v_left := (x ->> 'value')::numeric;
    SELECT count(*) INTO v_n FROM jsonb_array_elements(p_lines) e WHERE e ->> 'variant' = x ->> 'variant';
    i := 0;
    FOR r IN SELECT e FROM jsonb_array_elements(p_lines) e WHERE e ->> 'variant' = x ->> 'variant' ORDER BY (e ->> 'line')::int LOOP
      i := i + 1;
      v_share := CASE WHEN i = v_n THEN v_left
                      ELSE least(v_left, round((x ->> 'value')::numeric * (r ->> 'base_qty')::numeric / (x ->> 'qty')::numeric, 3)) END;
      v_left := v_left - v_share;
      v_out := v_out || jsonb_build_array(jsonb_build_object('line', (r ->> 'line')::int, 'cost', v_share,
        'stock', jsonb_strip_nulls(jsonb_build_object('lots', r -> 'lots', 'serials', r -> 'serials'))));
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('stock_document', v_doc, 'entry', v_entry, 'cost', v_cost, 'lines', v_out);
END $$;

-- تخفيض ذمة الفاتورة برجل المرتجع (R8): البند الدائن الذي أنشأه قيد المرتجع يُخصَّص على بنود الفاتورة المدينة المفتوحة،
-- الأقدم استحقاقاً أولاً، بالمبلغ المحسوب مسبقاً (البنود مقفلة منذ الحساب). الباقي من البند الدائن = رصيد للزبون.
CREATE FUNCTION app_private.return_allocate(p_op uuid, p_entry uuid, p_invoice uuid, p_customer uuid, p_amount numeric, p_branch uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_credit uuid;
  v_left numeric := p_amount;
  v_take numeric;
  d record;
BEGIN
  IF coalesce(p_amount, 0) <= 0 THEN
    RETURN;
  END IF;
  SELECT o.id INTO v_credit FROM app.open_items o
  WHERE o.company_id = c AND o.entry_id = p_entry AND o.party_id = p_customer AND o.side = 'credit' ORDER BY o.line_no LIMIT 1;
  IF v_credit IS NULL THEN
    PERFORM app_private.invalid('credit');
  END IF;
  FOR d IN SELECT o.id, o.open_tx FROM app.open_items o
    WHERE o.company_id = c AND o.source_type = 'sales_invoice' AND o.source_id = p_invoice AND o.side = 'debit' AND o.party_id = p_customer AND o.open_tx > 0
    ORDER BY o.due_date NULLS FIRST, o.id FOR UPDATE LOOP
    EXIT WHEN v_left <= 0;
    v_take := least(v_left, d.open_tx);
    PERFORM app_private.allocate_items(p_op, d.id, v_credit, v_take, 'return', NULL, 'credit', p_branch);
    v_left := v_left - v_take;
  END LOOP;
  IF v_left <> 0 THEN
    PERFORM app_private.invalid('credit');
  END IF;
END $$;

-- 5. نسختا sales_book وstock_writedown بصافي التخفيض من writedown_net ------------------------------------------
CREATE OR REPLACE FUNCTION app_private.stock_writedown(p_op uuid, p jsonb, p_reverse boolean) RETURNS jsonb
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
  v_net := app_private.writedown_net(w, v);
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
CREATE OR REPLACE FUNCTION app_private.sales_book(p_op uuid, p_id uuid, p_branch uuid, p_wh uuid, p_date date, p_lines jsonb, p_m jsonb) RETURNS jsonb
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
      v_net := app_private.writedown_net(p_wh, (x ->> 'variant')::uuid);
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

-- 6. حساب سطور المرتجع (R3، R5، R11، R12، R13، R17، R18) ------------------------------------------------------------
-- النسبة التراكمية: نصيب الكمية q من x بالنسبة إلى الكل t بثلاث خانات، والكمية الكاملة تأخذ x بالضبط.
-- الفرق بين نصيبين تراكميين (بعد − قبل) يجعل «آخر مرتجع يستنفد السطر يأخذ الباقي» بلا تخزين للأنصبة.
CREATE FUNCTION app_private.pro_rata(x numeric, q numeric, t numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN t IS NULL OR t = 0 OR q = 0 THEN 0 WHEN q >= t THEN x ELSE round(x * q / t, 3) END
$$;

-- R5: نصيب سطر الفاتورة من خصم رأسها بنسبة صافيه إلى مجموع الصافي، بثلاث خانات، وآخر سطر يأخذ الباقي.
CREATE FUNCTION app_private.invoice_line_share(p_invoice uuid, p_line smallint) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  WITH h AS (SELECT i.discount AS d, (SELECT coalesce(sum(l.net), 0) FROM app.sales_invoice_lines l WHERE l.company_id = i.company_id AND l.invoice_id = i.id) AS s,
      (SELECT max(l.line_no) FROM app.sales_invoice_lines l WHERE l.company_id = i.company_id AND l.invoice_id = i.id) AS last_no
    FROM app.sales_invoices i WHERE i.company_id = app.company_id() AND i.id = p_invoice)
  SELECT CASE WHEN h.d = 0 OR h.s = 0 THEN 0
    WHEN p_line = h.last_no THEN h.d - coalesce((SELECT sum(round(h.d * l.net / h.s, 3)) FROM app.sales_invoice_lines l
      WHERE l.company_id = app.company_id() AND l.invoice_id = p_invoice AND l.line_no <> h.last_no), 0)
    ELSE (SELECT round(h.d * l.net / h.s, 3) FROM app.sales_invoice_lines l WHERE l.company_id = app.company_id() AND l.invoice_id = p_invoice AND l.line_no = p_line) END
  FROM h
$$;

-- ما رُدَّ من سطر فاتورة في مرتجعات مرحّلة (بالوحدة الأساسية).
CREATE FUNCTION app_private.returned_base(p_invoice uuid, p_line smallint) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(sum(rl.base_qty), 0) FROM app.sales_return_lines rl JOIN app.sales_returns r ON r.company_id = rl.company_id AND r.id = rl.return_id
  WHERE rl.company_id = app.company_id() AND rl.invoice_id = p_invoice AND rl.invoice_line_no = p_line AND r.status = 'posted'
$$;

-- السطور المحسوبة من المدخل. بفاتورة: [{line, qty, serials?}] بوحدة سطر الفاتورة؛ بلا فاتورة: [{variant, unit?, qty}].
-- يقفل سطور الفاتورة (FOR UPDATE) فمرتجعان متزامنان على آخر قطعة ⇒ واحد ينجح والآخر RETURN_QTY_EXCEEDED (R3).
-- p_wh: المخزن البيعي لتكلفة المرتجع بلا فاتورة (R11). يعيد {lines, gross, discount, total, cost, reinstate, releases, non_returnable}.
CREATE FUNCTION app_private.return_calc(p_invoice uuid, p_in jsonb, p_customer uuid, p_branch uuid, p_wh uuid, p_date date) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  inv app.sales_invoices;
  il app.sales_invoice_lines;
  pr app.products;
  pz record;
  e jsonb;
  s jsonb;
  i integer := 0;
  v_q numeric;
  v_bq numeric;
  v_before numeric;
  v_after numeric;
  v_share numeric;
  v_gross numeric;
  v_netl numeric;
  v_sh numeric;
  v_cost numeric;
  v_rel numeric;
  v_relv numeric;
  v_vq numeric;
  v_vb numeric;
  v_req jsonb := '{}';
  v_lotsused jsonb := '{}';
  v_units uuid[];
  v_unit uuid;
  v_sold jsonb;
  v_lots jsonb;
  v_rem numeric;
  v_take numeric;
  v_avail numeric;
  lt jsonb;
  v_price numeric;
  v_src text;
  v_uc numeric;
  res jsonb := '[]';
  rels jsonb := '{}';
  t_gross numeric := 0;
  t_disc numeric := 0;
  t_total numeric := 0;
  t_cost numeric := 0;
  t_rein numeric := 0;
  v_nonret boolean := false;
BEGIN
  IF jsonb_typeof(p_in) IS DISTINCT FROM 'array' OR jsonb_array_length(p_in) = 0 OR jsonb_array_length(p_in) > 200 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;
  IF p_invoice IS NOT NULL THEN
    SELECT * INTO inv FROM app.sales_invoices x WHERE x.company_id = c AND x.id = p_invoice AND x.status = 'posted';
    IF inv.id IS NULL THEN
      PERFORM app_private.invalid('invoice');
    END IF;
    IF (SELECT count(DISTINCT x ->> 'line') FROM jsonb_array_elements(p_in) x) <> jsonb_array_length(p_in) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_REPEATED', NULL);
    END IF;
    -- قفل سطور الفاتورة المطلوبة بترتيبها قبل أي حساب
    PERFORM 1 FROM app.sales_invoice_lines l WHERE l.company_id = c AND l.invoice_id = p_invoice
      AND l.line_no IN (SELECT (x ->> 'line')::smallint FROM jsonb_array_elements(p_in) x WHERE jsonb_typeof(x -> 'line') = 'number')
      ORDER BY l.line_no FOR UPDATE;
    FOR e IN SELECT x FROM jsonb_array_elements(p_in) x ORDER BY (x ->> 'line')::numeric LOOP
      i := i + 1;
      IF jsonb_typeof(e) <> 'object' OR (e - '{line,qty,serials}'::text[]) <> '{}'::jsonb OR jsonb_typeof(e -> 'line') IS DISTINCT FROM 'number'
         OR (e ->> 'line')::numeric <> trunc((e ->> 'line')::numeric) OR (e ->> 'line')::numeric NOT BETWEEN 1 AND 32767 THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      SELECT * INTO il FROM app.sales_invoice_lines l WHERE l.company_id = c AND l.invoice_id = p_invoice AND l.line_no = (e ->> 'line')::smallint;
      IF il.line_no IS NULL THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      SELECT p.* INTO pr FROM app.product_variants v JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id WHERE v.company_id = c AND v.id = il.variant_id;
      v_q := app_private.parse_amount(e -> 'qty', 'lines');
      v_bq := v_q * il.factor;
      IF v_q <= 0 OR round(v_bq, 3) <> v_bq THEN
        PERFORM app_private.invalid_why('lines', 'QTY', i);
      END IF;
      v_before := app_private.returned_base(p_invoice, il.line_no);
      IF v_before + v_bq > il.base_qty THEN
        RAISE EXCEPTION 'return exceeds sold quantity' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_QTY_EXCEEDED';
      END IF;
      v_after := v_before + v_bq;
      v_share := app_private.invoice_line_share(p_invoice, il.line_no);
      v_gross := app_private.pro_rata(il.gross, v_after, il.base_qty) - app_private.pro_rata(il.gross, v_before, il.base_qty);
      v_netl := app_private.pro_rata(il.net, v_after, il.base_qty) - app_private.pro_rata(il.net, v_before, il.base_qty);
      v_sh := app_private.pro_rata(v_share, v_after, il.base_qty) - app_private.pro_rata(v_share, v_before, il.base_qty);
      v_cost := app_private.pro_rata(il.cost, v_after, il.base_qty) - app_private.pro_rata(il.cost, v_before, il.base_qty);
      -- عكس التحرير (R18): نصيب المتغير من تحرير الفاتورة بنسبة ما رُدَّ من كل سطوره، تراكمياً
      SELECT coalesce(sum(w.amount), 0) INTO v_relv FROM app.inventory_writedowns w
      WHERE w.company_id = c AND w.entry_id = inv.entry_id AND w.variant_id = il.variant_id AND w.kind = 'sale_release';
      v_rel := 0;
      IF v_relv > 0 THEN
        SELECT coalesce(sum(l.base_qty), 0), coalesce(sum(app_private.returned_base(p_invoice, l.line_no)), 0) INTO v_vq, v_vb
        FROM app.sales_invoice_lines l WHERE l.company_id = c AND l.invoice_id = p_invoice AND l.variant_id = il.variant_id;
        v_vb := v_vb + coalesce((v_req ->> il.variant_id::text)::numeric, 0);
        v_rel := app_private.pro_rata(v_relv, v_vb + v_bq, v_vq) - app_private.pro_rata(v_relv, v_vb, v_vq);
      END IF;
      v_req := v_req || jsonb_build_object(il.variant_id::text, coalesce((v_req ->> il.variant_id::text)::numeric, 0) + v_bq);
      -- السيريال (R12): لازم، وكل قطعة بيعت في هذه الفاتورة بالذات ولم تُرد منها بعد
      v_units := '{}';
      IF pr.track_serial THEN
        IF jsonb_typeof(e -> 'serials') IS DISTINCT FROM 'array' OR jsonb_array_length(e -> 'serials') <> v_bq THEN
          PERFORM app_private.invalid_why('lines', 'SERIAL_REQUIRED', i);
        END IF;
        v_sold := coalesce(il.stock -> 'serials', '[]');
        FOR s IN SELECT jsonb_array_elements(e -> 'serials') LOOP
          v_unit := NULL;
          IF jsonb_typeof(s) = 'string' THEN
            IF (s #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
              SELECT u.id INTO v_unit FROM app.serial_units u WHERE u.company_id = c AND u.id = (s #>> '{}')::uuid;
            END IF;
            IF v_unit IS NULL THEN
              SELECT si.unit_id INTO v_unit FROM app.serial_identifiers si WHERE si.company_id = c AND si.value = app_private.norm_serial(s #>> '{}');
            END IF;
          END IF;
          IF v_unit IS NULL OR NOT (v_sold ? v_unit::text) OR v_unit = ANY (v_units)
             OR NOT EXISTS (SELECT 1 FROM app.serial_units u WHERE u.company_id = c AND u.id = v_unit AND u.disposition = 'sold' AND u.variant_id = il.variant_id)
             OR EXISTS (SELECT 1 FROM app.sales_return_lines rl JOIN app.sales_returns r ON r.company_id = rl.company_id AND r.id = rl.return_id
                        WHERE rl.company_id = c AND rl.invoice_id = p_invoice AND r.status = 'posted' AND rl.stock -> 'serials' ? v_unit::text) THEN
            RAISE EXCEPTION 'serial not sold in this invoice' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_NOT_SOLD_HERE';
          END IF;
          v_units := array_append(v_units, v_unit);
        END LOOP;
      ELSIF e ? 'serials' AND jsonb_typeof(e -> 'serials') = 'array' AND jsonb_array_length(e -> 'serials') > 0 THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      -- الدفعات: من دفعات بيع المتغير في الفاتورة بترتيبها، ناقص ما رُدَّ منها قبلاً وفي هذا الطلب
      v_lots := NULL;
      IF pr.track_lot THEN
        v_lots := '[]';
        v_rem := v_bq;
        FOR lt IN SELECT jsonb_array_elements(coalesce(il.stock -> 'lots', '[]')) LOOP
          EXIT WHEN v_rem <= 0;
          SELECT (lt ->> 'qty')::numeric - coalesce(sum((rlot ->> 'qty')::numeric), 0) INTO v_avail
          FROM app.sales_return_lines rl JOIN app.sales_returns r ON r.company_id = rl.company_id AND r.id = rl.return_id
          CROSS JOIN LATERAL jsonb_array_elements(coalesce(rl.stock -> 'lots', '[]')) rlot
          WHERE rl.company_id = c AND rl.invoice_id = p_invoice AND rl.variant_id = il.variant_id AND r.status = 'posted' AND rlot ->> 'lot' = lt ->> 'lot';
          v_avail := coalesce(v_avail, (lt ->> 'qty')::numeric) - coalesce((v_lotsused ->> (lt ->> 'lot'))::numeric, 0);
          CONTINUE WHEN v_avail <= 0;
          v_take := least(v_rem, v_avail);
          v_lots := v_lots || jsonb_build_array(jsonb_build_object('lot', lt ->> 'lot', 'qty', v_take));
          v_lotsused := v_lotsused || jsonb_build_object(lt ->> 'lot', coalesce((v_lotsused ->> (lt ->> 'lot'))::numeric, 0) + v_take);
          v_rem := v_rem - v_take;
        END LOOP;
        IF v_rem > 0 THEN
          RAISE EXCEPTION 'return exceeds sold lots' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_QTY_EXCEEDED';
        END IF;
      END IF;
      IF NOT il.returnable THEN
        v_nonret := true;
      END IF;
      IF v_rel > 0 THEN
        rels := rels || jsonb_build_object(il.variant_id::text, coalesce((rels ->> il.variant_id::text)::numeric, 0) + v_rel);
      END IF;
      res := res || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', i, 'invoice_line', il.line_no, 'variant', il.variant_id, 'unit', il.unit,
        'factor', il.factor, 'qty', v_q, 'base_qty', v_bq, 'price', il.price, 'source', il.source, 'gross', v_gross, 'line_discount', v_gross - v_netl,
        'share', v_sh, 'net', v_netl - v_sh, 'cost', v_cost, 'reinstate', v_rel, 'returnable', il.returnable,
        'serials', CASE WHEN pr.track_serial THEN to_jsonb(v_units) END, 'lots', v_lots, 'stocked', pr.kind <> 'service')));
      t_gross := t_gross + v_gross;
      t_disc := t_disc + (v_gross - v_netl) + v_sh;
      t_total := t_total + v_netl - v_sh;
      t_cost := t_cost + v_cost;
      t_rein := t_rein + v_rel;
    END LOOP;
  ELSE
    -- بلا فاتورة (R11): سعر أقل بيع مرحّل في 90 يوماً للوحدة الأساسية، وإلا سعر القائمة؛ والتكلفة من المخزن البيعي وإلا آخر حركة
    FOR e IN SELECT x FROM jsonb_array_elements(p_in) x LOOP
      i := i + 1;
      IF jsonb_typeof(e) <> 'object' OR (e - '{variant,unit,qty}'::text[]) <> '{}'::jsonb OR coalesce(e ->> 'variant', '') !~ '^[0-9a-f-]{36}$' THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      SELECT p.* INTO pr FROM app.product_variants v JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
      WHERE v.company_id = c AND v.id = (e ->> 'variant')::uuid;
      IF pr.id IS NULL THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      IF pr.track_serial THEN
        RAISE EXCEPTION 'serial needs invoice' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_NOT_SOLD_HERE';
      END IF;
      IF pr.track_lot THEN
        PERFORM app_private.invalid_why('lines', 'LOT_NEEDS_INVOICE', i);
      END IF;
      SELECT * INTO pz FROM app_private.resolve_price_core((e ->> 'variant')::uuid, nullif(btrim(coalesce(e ->> 'unit', '')), ''), p_customer, p_branch, p_date);
      IF pz.factor IS NULL THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      v_q := app_private.parse_amount(e -> 'qty', 'lines');
      v_bq := v_q * pz.factor;
      IF v_q <= 0 OR round(v_bq, 3) <> v_bq THEN
        PERFORM app_private.invalid_why('lines', 'QTY', i);
      END IF;
      SELECT min(l.net / l.base_qty) INTO v_price FROM app.sales_invoice_lines l JOIN app.sales_invoices x ON x.company_id = l.company_id AND x.id = l.invoice_id
      WHERE l.company_id = c AND l.variant_id = (e ->> 'variant')::uuid AND x.status = 'posted' AND x.doc_date > p_date - 90 AND x.doc_date <= p_date;
      IF v_price IS NOT NULL THEN
        v_price := round(v_price * pz.factor, 3);
        v_src := 'min90';
      ELSIF pz.price IS NOT NULL THEN
        v_price := pz.price;
        v_src := 'list';
      ELSE
        PERFORM app_private.invalid_why('lines', 'NO_PRICE', i);
      END IF;
      v_uc := NULL;
      IF pr.kind <> 'service' THEN
        SELECT CASE WHEN b.on_hand > 0 THEN b.value / b.on_hand END INTO v_uc FROM app.stock_balances b
        WHERE b.company_id = c AND b.warehouse_id = p_wh AND b.variant_id = (e ->> 'variant')::uuid;
        IF v_uc IS NULL THEN
          SELECT abs(m.value_delta / m.qty_delta) INTO v_uc FROM app.stock_movements m
          WHERE m.company_id = c AND m.variant_id = (e ->> 'variant')::uuid AND m.qty_delta <> 0 AND m.value_delta <> 0
          ORDER BY m.created_at DESC, m.seq DESC LIMIT 1;
        END IF;
        IF v_uc IS NULL THEN
          RAISE EXCEPTION 'return cost unknown' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_COST_UNKNOWN';
        END IF;
      END IF;
      v_gross := round(v_q * v_price, 3);
      v_cost := round(coalesce(v_uc, 0) * v_bq, 3);
      IF NOT app_private.variant_returnable((e ->> 'variant')::uuid) THEN
        v_nonret := true;
      END IF;
      res := res || jsonb_build_array(jsonb_build_object('line', i, 'variant', lower(e ->> 'variant'), 'unit', pz.unit, 'factor', pz.factor, 'qty', v_q,
        'base_qty', v_bq, 'price', v_price, 'source', v_src, 'gross', v_gross, 'line_discount', 0, 'share', 0, 'net', v_gross, 'cost', v_cost,
        'reinstate', 0, 'returnable', app_private.variant_returnable((e ->> 'variant')::uuid), 'stocked', pr.kind <> 'service'));
      t_gross := t_gross + v_gross;
      t_total := t_total + v_gross;
      t_cost := t_cost + v_cost;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('lines', res, 'gross', t_gross, 'discount', t_disc, 'total', t_total, 'cost', t_cost, 'reinstate', t_rein,
    'releases', (SELECT coalesce(jsonb_agg(jsonb_build_object('variant', k.key, 'amount', k.value::numeric) ORDER BY k.key), '[]') FROM jsonb_each_text(rels) k),
    'non_returnable', v_nonret);
END $$;
