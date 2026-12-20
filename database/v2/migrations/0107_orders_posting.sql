-- R6-8 الطلبات والعربون والتوصيل (2/5): الترحيل. ضابطا المالك C2 وC3، وفحص دور المندوب على سطر العهدة (D11)،
-- وقواعد حركة المخزون للمندوب (D15، D21)، وأرجل فاتورة التسليم (D18)، والفقد (D22)، وقناة التسليم على فاتورة البيع.
-- لا كود حساب ولا اسم دور في المنطق خارج البذور.
SET LOCAL ROLE qayd_owner;

-- 1. C2: مطالبات على المندوبين حساب رقابة بالطرف (custody) في الدور والقالبين والشركات القائمة -------------------------
--    الشرط: لم يُستعمل الحساب قط (لا سطر عليه)، وإلا يتوقف الترحيل (تغيير نوع رقابة حساب له سطور يكسر الدفتر المساعد).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.journal_lines l JOIN app.account_determination d ON d.company_id = l.company_id AND d.account_id = l.account_id
             WHERE d.role = 'courier_claims') THEN
    RAISE EXCEPTION 'C2: courier_claims account already has lines';
  END IF;
END $$;
ALTER TABLE app.posting_roles NO FORCE ROW LEVEL SECURITY;
UPDATE app.posting_roles SET control_kind = 'custody' WHERE key = 'courier_claims';
ALTER TABLE app.posting_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_accounts NO FORCE ROW LEVEL SECURITY;
UPDATE app.template_accounts a SET control_kind = 'custody'
FROM app.template_role_accounts r WHERE r.role = 'courier_claims' AND r.template_key = a.template_key AND r.version = a.version AND r.code = a.code;
ALTER TABLE app.template_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
UPDATE app.template_rule_lines SET locked = true WHERE role = 'courier_claims';
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounts DISABLE TRIGGER t20_identity;
UPDATE app.accounts a SET control_kind = 'custody'
WHERE a.control_kind IS NULL AND EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = a.company_id AND d.account_id = a.id AND d.role = 'courier_claims');
ALTER TABLE app.accounts ENABLE TRIGGER t20_identity;
ALTER TABLE app.accounts FORCE ROW LEVEL SECURITY;

-- 2. D11: سطر على حساب عهدة طرفه مندوب فعلاً (دور courier نشط). القادح القائم (0044) يفرض الطرف، وهذا يفرض دوره.
CREATE FUNCTION app_private.check_custody_party() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.party_id IS NOT NULL AND EXISTS (SELECT 1 FROM app.accounts a WHERE a.company_id = NEW.company_id AND a.id = NEW.account_id AND a.control_kind = 'custody')
     AND NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = NEW.company_id AND r.party_id = NEW.party_id AND r.role = 'courier' AND r.status = 'active') THEN
    RAISE EXCEPTION 'custody line party is not a courier' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t06_custody BEFORE INSERT OR UPDATE ON app.journal_lines FOR EACH ROW EXECUTE FUNCTION app_private.check_custody_party();

-- 3. أنواع حركة المندوب (C3 4): handover وcourier_return يرحّلهما القادح بقاعدة move، وcourier_delivery وcourier_loss مستندهما المالك
ALTER TABLE app.stock_movement_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.stock_movement_types SET posted_by = 'trigger' WHERE key IN ('handover', 'courier_return');
UPDATE app.stock_movement_types SET posted_by = 'owner_document' WHERE key = 'courier_delivery';
INSERT INTO app.stock_movement_types (key, name, direction, manual, posted_by) VALUES ('courier_loss', 'فقد لدى مندوب', 'out', false, 'owner_document');
ALTER TABLE app.stock_movement_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.stock_posting_rules NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.stock_posting_rules (stock_type, direction, event_key, from_role, to_role) VALUES
  ('handover', 'move', 'courier_dispatched', 'inventory', 'inventory_transit'),
  ('courier_return', 'move', 'courier_returned', 'inventory_transit', 'inventory');
ALTER TABLE app.stock_posting_rules FORCE ROW LEVEL SECURITY;

-- 4. الأحداث الجديدة وأرجل فاتورة التسليم في القالبين -----------------------------------------------------------------
--    deposit_to_credit (C3 1): العربون الزائد رصيداً للزبون (بند دائن مفتوح على الذمم).
--    deposit_settled: مصادرة جزئية مع رد الباقي في قيد واحد (العربون = المصادَر + المردود).
--    courier_loss_claim / courier_loss_expense (D22): الفقد بالتكلفة على مطالبات المندوب الملزم أو خسائر المندوبين.
--    sales_invoice (D18): أرجل deposit وcod (بطرف المندوب) وdelivery_fee (المحل أصيل)، والمتطابقة توسَّع بها.
ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.accounting_event_types (key, name, capability) VALUES
  ('deposit_to_credit', 'تحويل عربون إلى رصيد الزبون', 'sales'),
  ('deposit_settled', 'مصادرة عربون مع رد الباقي', 'sales'),
  ('courier_loss_claim', 'فقد لدى مندوب ملزم', 'sales'),
  ('courier_loss_expense', 'فقد لدى مندوب غير ملزم', 'sales');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values") VALUES
  ('deposit_to_credit', 'amount', 'amount', '{}'), ('courier_loss_claim', 'amount', 'amount', '{}'), ('courier_loss_expense', 'amount', 'amount', '{}'),
  ('deposit_settled', 'deposit', 'amount', '{}'), ('deposit_settled', 'forfeit', 'amount', '{}'), ('deposit_settled', 'refund', 'amount', '{}'),
  ('sales_invoice', 'deposit', 'amount', '{}'), ('sales_invoice', 'cod', 'amount', '{}'), ('sales_invoice', 'delivery_fee', 'amount', '{}');
INSERT INTO app.accounting_event_identities (event_key, amount_key, term_key, coefficient) VALUES
  ('deposit_settled', 'deposit', 'forfeit', 1), ('deposit_settled', 'deposit', 'refund', 1),
  ('sales_invoice', 'revenue', 'deposit', 1), ('sales_invoice', 'revenue', 'cod', 1), ('sales_invoice', 'revenue', 'delivery_fee', -1);
INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', v, e FROM generate_series(1, 2) AS v, unnest(ARRAY['deposit_to_credit', 'deposit_settled', 'courier_loss_claim', 'courier_loss_expense']) AS e;
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', v, x.event, x.line, x.grp, CASE x.side WHEN 'D' THEN 'debit' ELSE 'credit' END, x.amount, x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('deposit_to_credit', 1, 1, 'D', 'amount', 'customer_deposits'), ('deposit_to_credit', 2, 1, 'C', 'amount', 'receivables'),
  ('deposit_settled', 1, 1, 'D', 'deposit', 'customer_deposits'), ('deposit_settled', 2, 1, 'C', 'forfeit', 'deposit_forfeit'),
  ('deposit_settled', 3, 1, 'C', 'refund', 'treasury'),
  ('courier_loss_claim', 1, 1, 'D', 'amount', 'courier_claims'), ('courier_loss_claim', 2, 1, 'C', 'amount', 'inventory_transit'),
  ('courier_loss_expense', 1, 1, 'D', 'amount', 'courier_loss'), ('courier_loss_expense', 2, 1, 'C', 'amount', 'inventory_transit'),
  ('sales_invoice', 13, 1, 'D', 'deposit', 'customer_deposits'), ('sales_invoice', 14, 1, 'D', 'cod', 'courier_clearing'),
  ('sales_invoice', 15, 1, 'C', 'delivery_fee', 'delivery_revenue')
) AS x (event, line, grp, side, amount, role)
JOIN app.posting_roles r ON r.key = x.role
CROSS JOIN generate_series(1, 2) AS v;
ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;

-- برهان البذور: القواعد سليمة ومتوازنة في القالبين، والقالبان متساويان، وكل دور له حساب، وحساب المطالبات custody في القالبين
-- ودوره (C2)، وقواعد move لأدوار مخزون حدثها، وثابت E7 (كل نوع للقادح له قاعدة، ولا قاعدة لغيره).
DO $$
DECLARE
  t record;
  bad text;
BEGIN
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s
           WHERE s.event_key IN ('deposit_to_credit', 'deposit_settled', 'courier_loss_claim', 'courier_loss_expense', 'sales_invoice', 'courier_dispatched', 'courier_returned', 'courier_fee',
             'deposit_received', 'deposit_refunded', 'deposit_forfeited') LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key), '[]'::jsonb);
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % % is invalid (%)', t.template_key, t.version, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM app.template_rule_sets s WHERE s.event_key IN ('deposit_to_credit', 'deposit_settled', 'courier_loss_claim', 'courier_loss_expense')) <> 8 THEN
    RAISE EXCEPTION 'R6-8 rule sets';
  END IF;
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
  IF (SELECT control_kind FROM app.posting_roles WHERE key = 'courier_claims') IS DISTINCT FROM 'custody'
     OR EXISTS (SELECT 1 FROM app.template_role_accounts r JOIN app.template_accounts a USING (template_key, version, code)
                WHERE r.role = 'courier_claims' AND a.control_kind IS DISTINCT FROM 'custody')
     OR (SELECT count(*) FROM app.template_role_accounts WHERE role = 'courier_claims') <> 2
     OR EXISTS (SELECT 1 FROM app.accounts a JOIN app.account_determination d ON d.company_id = a.company_id AND d.account_id = a.id
                WHERE d.role = 'courier_claims' AND a.control_kind IS DISTINCT FROM 'custody') THEN
    RAISE EXCEPTION 'C2: courier_claims is not a custody control account';
  END IF;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l JOIN app.posting_roles r ON r.key = l.role WHERE l.locked IS DISTINCT FROM (r.control_kind IS NOT NULL)) THEN
    RAISE EXCEPTION 'locked lines differ from control roles';
  END IF;
  IF EXISTS (SELECT 1 FROM app.stock_posting_rules p JOIN app.posting_roles r ON r.key IN (p.from_role, p.to_role)
             WHERE r.control_kind IS DISTINCT FROM 'inventory'
                OR NOT EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE l.event_key = p.event_key AND l.role = r.key)) THEN
    RAISE EXCEPTION 'stock posting role is not an inventory role of its event';
  END IF;
  IF EXISTS (SELECT 1 FROM app.stock_movement_types m WHERE m.posted_by = 'trigger'
             AND NOT EXISTS (SELECT 1 FROM app.stock_posting_rules sr WHERE sr.stock_type = m.key))
     OR EXISTS (SELECT 1 FROM app.stock_posting_rules sr JOIN app.stock_movement_types m ON m.key = sr.stock_type WHERE m.posted_by <> 'trigger')
     OR (SELECT posted_by FROM app.stock_movement_types WHERE key = 'courier_delivery') <> 'owner_document' THEN
    RAISE EXCEPTION 'E7 invariant';
  END IF;
END $$;

-- 5. فاتورة البيع: قناة التسليم delivery وأرجلها ------------------------------------------------------------------------
--    total = صافي البضاعة المسلَّمة + رسم التوصيل حين يكون المحل أصيلاً؛ والأرجل: النقد والبطاقة والآجل والرصيد والعربون والتحصيل.
ALTER TABLE app.sales_invoices ADD COLUMN shipment_id uuid;
ALTER TABLE app.sales_invoices ADD COLUMN courier_id uuid;
ALTER TABLE app.sales_invoices ADD COLUMN deposit numeric(18,3) NOT NULL DEFAULT 0 CHECK (deposit >= 0);
ALTER TABLE app.sales_invoices ADD COLUMN cod numeric(18,3) NOT NULL DEFAULT 0 CHECK (cod >= 0);
ALTER TABLE app.sales_invoices ADD COLUMN delivery_fee numeric(18,3) NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0);
ALTER TABLE app.sales_invoices DROP CONSTRAINT sales_invoices_legs_check;
ALTER TABLE app.sales_invoices ADD CONSTRAINT sales_invoices_legs_check
  CHECK (status = 'draft' OR cash - rounding + card + credit + store_credit + deposit + cod = total);
DO $$
DECLARE k text;
BEGIN
  FOR k IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid = 'app.sales_invoices'::regclass AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%channel = ANY%' LOOP
    EXECUTE format('ALTER TABLE app.sales_invoices DROP CONSTRAINT %I', k);
  END LOOP;
  FOR k IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid = 'app.sales_invoice_payments'::regclass AND c.contype = 'c'
    AND (pg_get_constraintdef(c.oid) LIKE '%method%') LOOP
    EXECUTE format('ALTER TABLE app.sales_invoice_payments DROP CONSTRAINT %I', k);
  END LOOP;
END $$;
ALTER TABLE app.sales_invoices ADD CONSTRAINT sales_invoices_channel_check CHECK (channel IN ('pos', 'office', 'delivery'));
ALTER TABLE app.sales_invoices ADD CONSTRAINT sales_invoices_delivery_check CHECK ((channel = 'delivery') = (shipment_id IS NOT NULL)
  AND (channel = 'delivery' OR (cod = 0 AND delivery_fee = 0 AND courier_id IS NULL))
  AND (cod = 0 OR courier_id IS NOT NULL) AND (deposit = 0 OR reservation_id IS NOT NULL));
ALTER TABLE app.sales_invoices ADD CONSTRAINT sales_invoices_shipment_fkey FOREIGN KEY (company_id, shipment_id) REFERENCES app.shipments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE app.sales_invoices ADD CONSTRAINT sales_invoices_courier_fkey FOREIGN KEY (company_id, courier_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX sales_invoices_shipment_key ON app.sales_invoices (company_id, shipment_id) WHERE shipment_id IS NOT NULL;
CREATE INDEX sales_invoices_courier_idx ON app.sales_invoices (company_id, courier_id) WHERE courier_id IS NOT NULL;
-- الطلب قد يُسلَّم بشحنتين (فاتورتان)؛ والاستلام من المحل فاتورة واحدة للطلب كما كان
DROP INDEX app.sales_invoices_reservation_key;
CREATE UNIQUE INDEX sales_invoices_reservation_key ON app.sales_invoices (company_id, reservation_id) WHERE reservation_id IS NOT NULL AND shipment_id IS NULL;
CREATE INDEX sales_invoices_reservation_idx ON app.sales_invoices (company_id, reservation_id) WHERE reservation_id IS NOT NULL;
ALTER TABLE app.sales_invoice_payments ADD CONSTRAINT sales_invoice_payments_method_check CHECK (method IN ('cash', 'card', 'credit', 'store_credit', 'deposit', 'cod'));
ALTER TABLE app.sales_invoice_payments ADD CONSTRAINT sales_invoice_payments_treasury_check CHECK ((method IN ('cash', 'card')) = (treasury_id IS NOT NULL));

-- 6. ترحيل الفاتورة (نسخة 0103) بالأرجل الجديدة اختيارية بقيمة 0 (C3 2)، وطرف المندوب لأدوار العهدة (C3 3)، ونوع حركة المخزون
--    من المستند (courier_delivery لفاتورة التسليم من مخزن طريق المندوب، وإلا sale).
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
  v_type text := coalesce(p_m ->> 'stock_type', 'sale');
BEGIN
  IF v_type NOT IN ('sale', 'courier_delivery') THEN
    PERFORM app_private.invalid('stock_type');
  END IF;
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
    v_res := app_private.stock_apply(v_doc, v_type, false, v_stock);
    PERFORM app_private.stock_document(v_doc, v_type, p_branch, p_op, NULL);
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
      'rounding_gain', greatest(v_round, 0), 'rounding_loss', greatest(-v_round, 0), 'cost', v_cost, 'release', v_release,
      'deposit', coalesce((p_m ->> 'deposit')::numeric, 0), 'cod', coalesce((p_m ->> 'cod')::numeric, 0),
      'delivery_fee', coalesce((p_m ->> 'delivery_fee')::numeric, 0)),
    '{}',
    jsonb_strip_nulls(jsonb_build_object(
      'warehouses', (SELECT jsonb_object_agg(r0.key, p_wh) FROM app.posting_roles r0 WHERE r0.control_kind = 'inventory'),
      'treasuries', jsonb_strip_nulls(jsonb_build_object('treasury', p_m -> 'cash_treasury', 'card_treasury', p_m -> 'card_treasury')),
      'parties', (SELECT jsonb_object_agg(r0.key, CASE r0.control_kind WHEN 'receivable' THEN p_m ->> 'customer' ELSE p_m ->> 'courier' END)
        FROM app.posting_roles r0 WHERE (r0.control_kind = 'receivable' AND p_m ->> 'customer' IS NOT NULL)
          OR (r0.control_kind = 'custody' AND p_m ->> 'courier' IS NOT NULL)),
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
