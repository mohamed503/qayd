-- R6-9 التوريد وتسوية شركات التوصيل وكشف الحساب والاستثناءات (1/4):
-- نوع المستند (RM)، أحداث التتبع (مع منع التكرار والتعليق خارج الترتيب)، كشف التوريد وسطوره واستثناءاته،
-- الصلاحيات وفصل المهام (شطب العجز وإيراد الزيادة)، وخريطة كيانات التدقيق.
SET LOCAL ROLE qayd_owner;

-- 1. نوع المستند: سند توريد RM ------------------------------------------------------------------------------------------
ALTER TABLE app.document_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.document_types (doc_type, prefix, name) VALUES
  ('courier_remittance', 'RM', 'سند توريد');
ALTER TABLE app.document_types FORCE ROW LEVEL SECURITY;

-- 2. أحداث التوصيل (منع التكرار بـ event_id وتعليق الحدث خارج الترتيب) ------------------------------------------------
CREATE TABLE app.courier_events (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  courier_id   uuid NOT NULL,
  event_id     text NOT NULL CHECK (event_id = btrim(event_id) AND char_length(event_id) BETWEEN 1 AND 120),
  shipment_id  uuid,
  waybill_no   text CHECK (waybill_no IS NULL OR (waybill_no = btrim(waybill_no) AND char_length(waybill_no) BETWEEN 1 AND 80)),
  event_type   text NOT NULL CHECK (event_type IN ('dispatched', 'in_transit', 'attempt', 'delivered', 'partial', 'returning', 'returned', 'lost', 'remitted')),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'held')),
  held_reason  text CHECK (held_reason IS NULL OR (held_reason = btrim(held_reason) AND char_length(held_reason) BETWEEN 1 AND 200)),
  applied_at   timestamptz,
  payload      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload) = 'object'),
  created_by   uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, courier_id, event_id),
  FOREIGN KEY (company_id, courier_id) REFERENCES app.courier_profiles (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, shipment_id) REFERENCES app.shipments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'applied') = (applied_at IS NOT NULL)),
  CHECK ((status = 'held') = (held_reason IS NOT NULL)),
  CHECK (shipment_id IS NOT NULL OR waybill_no IS NOT NULL)
);
CREATE INDEX courier_events_list_idx ON app.courier_events (company_id, id DESC);
CREATE INDEX courier_events_courier_idx ON app.courier_events (company_id, courier_id, status, occurred_at);
CREATE INDEX courier_events_shipment_idx ON app.courier_events (company_id, shipment_id) WHERE shipment_id IS NOT NULL;
CREATE INDEX courier_events_created_by_idx ON app.courier_events (created_by);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.courier_events FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'courier_id', 'event_id', 'event_type', 'occurred_at', 'created_by', 'operation_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.courier_events FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 3. كشف التوريد (رأس المستند) ------------------------------------------------------------------------------------------
--    المتطابقة المحاسبية: gross_amount + claim_offset = net_amount + commission + fees
--    حيث: net_amount (مدين خزينة) + commission (مدين مصروف توصيل) + fees (مدين مصروف توصيل)
--         = gross_amount (دائن عهدة المندوبين) + claim_offset (دائن مطالبات المندوبين).
CREATE TABLE app.courier_remittances (
  company_id      uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id              uuid NOT NULL,
  branch_id       uuid NOT NULL,
  year            smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no              bigint NOT NULL CHECK (no > 0),
  courier_id      uuid NOT NULL,
  treasury_id     uuid NOT NULL,
  remittance_date date NOT NULL,
  source          text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import')),
  external_ref    text CHECK (external_ref IS NULL OR (external_ref = btrim(external_ref) AND char_length(external_ref) BETWEEN 1 AND 120)),
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_amount    numeric(18,3) NOT NULL CHECK (gross_amount >= 0),
  commission      numeric(18,3) NOT NULL DEFAULT 0 CHECK (commission >= 0),
  fees            numeric(18,3) NOT NULL DEFAULT 0 CHECK (fees >= 0),
  claim_offset    numeric(18,3) NOT NULL DEFAULT 0 CHECK (claim_offset >= 0),
  net_amount      numeric(18,3) NOT NULL CHECK (net_amount >= 0),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'settled', 'cancelled')),
  entry_id        uuid,
  note            text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 500)),
  created_by      uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  settled_by      uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  settled_at      timestamptz,
  operation_id    uuid NOT NULL,
  version         integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, courier_id) REFERENCES app.courier_profiles (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (gross_amount + claim_offset = net_amount + commission + fees),
  CHECK ((status = 'settled') = (entry_id IS NOT NULL AND settled_by IS NOT NULL AND settled_at IS NOT NULL))
);
CREATE INDEX courier_remittances_list_idx ON app.courier_remittances (company_id, id DESC);
CREATE INDEX courier_remittances_courier_idx ON app.courier_remittances (company_id, courier_id, status);
CREATE INDEX courier_remittances_branch_idx ON app.courier_remittances (company_id, branch_id);
CREATE INDEX courier_remittances_treasury_idx ON app.courier_remittances (company_id, treasury_id);
CREATE INDEX courier_remittances_entry_idx ON app.courier_remittances (company_id, entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX courier_remittances_created_by_idx ON app.courier_remittances (created_by);
CREATE INDEX courier_remittances_settled_by_idx ON app.courier_remittances (settled_by) WHERE settled_by IS NOT NULL;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.courier_remittances FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.courier_remittances FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'branch_id', 'year', 'no', 'courier_id', 'source', 'currency', 'created_by', 'operation_id', 'created_at');
CREATE FUNCTION app_private.guard_courier_remittance() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF OLD.status IN ('settled', 'cancelled') THEN
    RAISE EXCEPTION 'remittance is sealed' USING ERRCODE = 'QDSTA', DETAIL = 'REMITTANCE_SEALED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_sealed BEFORE UPDATE ON app.courier_remittances FOR EACH ROW EXECUTE FUNCTION app_private.guard_courier_remittance();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.courier_remittances FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 4. سطور كشف التوريد (المطابقة سطراً بسطر ومنع تسوية الشحنة مرتين) --------------------------------------------------
CREATE TABLE app.remittance_lines (
  company_id      uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  remittance_id   uuid NOT NULL,
  line_no         smallint NOT NULL CHECK (line_no > 0),
  shipment_id     uuid,
  waybill_no      text CHECK (waybill_no IS NULL OR (waybill_no = btrim(waybill_no) AND char_length(waybill_no) BETWEEN 1 AND 80)),
  expected_amount numeric(18,3) NOT NULL DEFAULT 0 CHECK (expected_amount >= 0),
  reported_amount numeric(18,3) NOT NULL CHECK (reported_amount >= 0),
  commission      numeric(18,3) NOT NULL DEFAULT 0 CHECK (commission >= 0),
  fees            numeric(18,3) NOT NULL DEFAULT 0 CHECK (fees >= 0),
  variance        numeric(18,3) NOT NULL DEFAULT 0,
  match_status    text NOT NULL CHECK (match_status IN ('matched', 'short', 'over', 'unknown_waybill', 'duplicate_in_file', 'already_settled')),
  settled         boolean NOT NULL DEFAULT false,
  note            text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300)),
  PRIMARY KEY (company_id, remittance_id, line_no),
  FOREIGN KEY (company_id, remittance_id) REFERENCES app.courier_remittances (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, shipment_id) REFERENCES app.shipments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (shipment_id IS NOT NULL OR waybill_no IS NOT NULL)
);
CREATE UNIQUE INDEX remittance_lines_settled_shipment_key ON app.remittance_lines (company_id, shipment_id) WHERE settled AND shipment_id IS NOT NULL;
CREATE INDEX remittance_lines_shipment_idx ON app.remittance_lines (company_id, shipment_id) WHERE shipment_id IS NOT NULL;
CREATE TRIGGER t40_keep BEFORE DELETE ON app.remittance_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 5. استثناءات التوريد (عجز، زيادة، بوليصة مجهولة، مكرر) ---------------------------------------------------------------
CREATE TABLE app.remittance_exceptions (
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id            uuid NOT NULL,
  remittance_id uuid NOT NULL,
  line_no       smallint NOT NULL,
  courier_id    uuid NOT NULL,
  shipment_id   uuid,
  waybill_no    text CHECK (waybill_no IS NULL OR (waybill_no = btrim(waybill_no) AND char_length(waybill_no) BETWEEN 1 AND 80)),
  kind          text NOT NULL CHECK (kind IN ('short', 'over', 'unknown_waybill', 'duplicate')),
  amount        numeric(18,3) NOT NULL CHECK (amount >= 0),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'written_off', 'refunded', 'income_recognized', 'cancelled')),
  resolution    text CHECK (resolution IS NULL OR (resolution = btrim(resolution) AND char_length(resolution) BETWEEN 3 AND 500)),
  entry_id      uuid,
  created_by    uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  resolved_by   uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  resolved_at   timestamptz,
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, remittance_id, line_no),
  FOREIGN KEY (company_id, remittance_id) REFERENCES app.courier_remittances (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, remittance_id, line_no) REFERENCES app.remittance_lines (company_id, remittance_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, courier_id) REFERENCES app.courier_profiles (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, shipment_id) REFERENCES app.shipments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'open') = (resolved_by IS NULL AND resolved_at IS NULL)),
  CHECK (status NOT IN ('written_off', 'refunded', 'income_recognized') OR entry_id IS NOT NULL)
);
CREATE INDEX remittance_exceptions_list_idx ON app.remittance_exceptions (company_id, id DESC);
CREATE INDEX remittance_exceptions_courier_idx ON app.remittance_exceptions (company_id, courier_id, status);
CREATE INDEX remittance_exceptions_shipment_idx ON app.remittance_exceptions (company_id, shipment_id) WHERE shipment_id IS NOT NULL;
CREATE INDEX remittance_exceptions_entry_idx ON app.remittance_exceptions (company_id, entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX remittance_exceptions_created_by_idx ON app.remittance_exceptions (created_by);
CREATE INDEX remittance_exceptions_resolved_by_idx ON app.remittance_exceptions (resolved_by) WHERE resolved_by IS NOT NULL;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.remittance_exceptions FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.remittance_exceptions FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'remittance_id', 'line_no', 'courier_id', 'kind', 'amount', 'created_by', 'created_at');
CREATE FUNCTION app_private.guard_remittance_exception() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'exception is closed' USING ERRCODE = 'QDSTA', DETAIL = 'EXCEPTION_CLOSED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_sealed BEFORE UPDATE ON app.remittance_exceptions FOR EACH ROW EXECUTE FUNCTION app_private.guard_remittance_exception();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.remittance_exceptions FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 6. تفعيل وإلزام سياسة عزل الشركات (RLS) -------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['courier_events', 'courier_remittances', 'remittance_lines', 'remittance_exceptions'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- 7. الصلاحيات وفصل المهام (MFA + SoD على شطب العجز وإيراد الزيادة) ----------------------------------------------------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('courier.events.record', 'branch', false, 'write', 'normal', false, false, false),
  ('courier.remittance.record', 'branch', false, 'write', 'normal', false, false, false),
  ('courier.remittance.settle', 'branch', false, 'write', 'normal', false, false, false),
  ('courier.remittance.resolve', 'branch', false, 'write', 'normal', false, false, false),
  ('courier.short.writeoff', 'branch', false, 'write', 'high', false, false, false),
  ('courier.over.income', 'branch', false, 'write', 'high', false, false, false);
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id::uuid, k FROM (VALUES
  ('00000000-0000-7000-9000-000000000001', '{courier.events.record,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve,courier.short.writeoff,courier.over.income}'::text[]),
  ('00000000-0000-7000-9000-000000000002', '{courier.events.record,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve,courier.short.writeoff,courier.over.income}'),
  ('00000000-0000-7000-9000-000000000003', '{courier.events.record,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve}'),
  ('00000000-0000-7000-9000-000000000004', '{courier.remittance.record,courier.remittance.settle,courier.remittance.resolve,courier.short.writeoff,courier.over.income}')
) AS r (id, keys), unnest(r.keys) k
WHERE NOT EXISTS (SELECT 1 FROM app.role_permissions x WHERE x.role_id = r.id::uuid AND x.permission_key = k);
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;

ALTER TABLE app.sod_rules NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.sod_rules (permission_a, permission_b, level) VALUES
  ('courier.remittance.record', 'courier.short.writeoff', 'same_document'),
  ('courier.over.income', 'courier.remittance.record', 'same_document');
ALTER TABLE app.sod_rules FORCE ROW LEVEL SECURITY;

-- 8. تحديث خريطة كيانات التدقيق (نسخة 0106 + أفعال R6-9) ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.entity_of(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
    WHEN p_action LIKE 'courier\_event\_%' THEN 'courier_event'
    WHEN p_action LIKE 'courier\_remittance\_%' THEN 'courier_remittance'
    WHEN p_action LIKE 'remittance\_exception\_%' THEN 'remittance_exception'
    WHEN p_action = 'courier_claim_collected' THEN 'courier_profile'
    WHEN p_action LIKE 'order\_deposit\_%' THEN 'order_deposit'
    WHEN p_action LIKE 'shipment\_%' THEN 'shipment'
    WHEN p_action LIKE 'courier\_manifest\_%' THEN 'courier_manifest'
    WHEN p_action LIKE 'courier\_profile\_%' THEN 'courier_profile'
    WHEN p_action = 'order_policy_set' THEN 'order_policy'
    WHEN p_action IN ('sales_return_saved', 'sales_return_deleted', 'sales_return_posted', 'sales_return_reprinted', 'sales_exchanged') THEN 'sales_return'
    WHEN p_action = 'return_inspected' THEN 'return_inspection'
    WHEN p_action = 'return_policy_set' THEN 'return_policy'
    WHEN p_action = 'returnable_set' THEN 'returnable'
    WHEN p_action IN ('sales_invoice_saved', 'sales_invoice_deleted', 'sales_invoice_posted', 'sales_checkout', 'sales_pickup', 'sales_rep_set') THEN 'sales_invoice'
    WHEN p_action IN ('pos_drawer_opened', 'pos_receipt_reprinted') THEN 'pos_event'
    WHEN p_action IN ('rep_assigned', 'rep_ended') THEN 'party_rep_assignment'
    WHEN p_action = 'customer_terms_set' THEN 'party'
    WHEN p_action = 'register_terminal_set' THEN 'register'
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
