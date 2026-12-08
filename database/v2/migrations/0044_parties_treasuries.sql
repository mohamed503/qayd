-- الأطراف والخزائن والبنود المفتوحة (R5-04؛ R5-PLAN R5-4 و§4؛ R2-04 A5 وA10 و§3 و§5 و§6). يغلق F46:
-- الخزينة ورصيد الطرف دفتران مساعدان تحت الأستاذ نفسه، يُكتبان في القيد نفسه داخل ledger_post، فلا يختلفان.
-- لا كود حساب ولا اسم دور في المنطق: سطر الخزينة يأخذ حساب الخزينة إن كان دوره يحمل account_from_treasury.
SET LOCAL ROLE qayd_owner;

-- المنصة: دور حسابه حساب الخزينة نفسها (لا الاشتقاق). دور الخزينة وحده الآن؛ تحويلات الطريق من الاشتقاق.
ALTER TABLE app.posting_roles ADD COLUMN account_from_treasury boolean NOT NULL DEFAULT false;
ALTER TABLE app.posting_roles NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE n integer;
BEGIN
  UPDATE app.posting_roles SET account_from_treasury = true WHERE key = 'treasury' AND control_kind = 'treasury';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'treasury role not marked (% rows)', n; END IF;
END $$;
ALTER TABLE app.posting_roles FORCE ROW LEVEL SECURITY;

-- الأطراف بأدوار (A10) ------------------------------------------------------
CREATE TABLE app.party_roles (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id     uuid NOT NULL,
  role         text NOT NULL CHECK (role IN ('customer', 'supplier', 'employee', 'courier')),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  credit_limit numeric(18,3) CHECK (credit_limit IS NULL OR (credit_limit >= 0 AND role = 'customer')),
  created_by   uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, party_id, role),
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX party_roles_role_idx ON app.party_roles (company_id, role, party_id);
CREATE INDEX party_roles_created_by_idx ON app.party_roles (created_by);

-- الخزائن ------------------------------------------------------------------
CREATE TABLE app.treasuries (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id          uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('drawer', 'safe', 'bank', 'wallet', 'terminal')),
  name        text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  branch_id   uuid NOT NULL,
  register_id uuid,
  account_id  uuid NOT NULL,
  currency    text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((kind = 'drawer') = (register_id IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, register_id) REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX treasuries_branch_idx ON app.treasuries (company_id, branch_id);
CREATE UNIQUE INDEX treasuries_register_key ON app.treasuries (company_id, register_id) WHERE register_id IS NOT NULL;
CREATE INDEX treasuries_account_idx ON app.treasuries (company_id, account_id);

-- رصيد متزامن للدرج والخزنة وحدهما (لا سالب). الصف موجود ⇔ الخزينة نقدية.
CREATE TABLE app.treasury_balances (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  treasury_id uuid NOT NULL,
  balance     numeric(18,3) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  version     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, treasury_id),
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- رصيد الطرف على الحساب = Σ سطوره (لحد الائتمان)
CREATE TABLE app.party_balances (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id   uuid NOT NULL,
  account_id uuid NOT NULL,
  currency   text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  balance    numeric(18,3) NOT NULL DEFAULT 0,
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, party_id, account_id, currency),
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX party_balances_account_idx ON app.party_balances (company_id, account_id);

-- سطور القيد تحمل دفترها المساعد -----------------------------------------------
ALTER TABLE app.journal_lines
  ADD COLUMN treasury_id uuid,
  ADD COLUMN party_id uuid,
  ADD CONSTRAINT journal_lines_company_id_treasury_id_fkey FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT journal_lines_company_id_party_id_fkey FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX journal_lines_treasury_idx ON app.journal_lines (company_id, treasury_id) WHERE treasury_id IS NOT NULL;
CREATE INDEX journal_lines_party_idx ON app.journal_lines (company_id, party_id, entry_date, entry_id) WHERE party_id IS NOT NULL;

-- البنود المفتوحة والتخصيص ------------------------------------------------------
CREATE TABLE app.open_items (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  party_id       uuid NOT NULL,
  account_id     uuid NOT NULL,
  currency       text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  side           text NOT NULL CHECK (side IN ('debit', 'credit')),
  original       numeric(18,3) NOT NULL CHECK (original > 0),
  open           numeric(18,3) NOT NULL,
  due_date       date,
  installment_no smallint CHECK (installment_no IS NULL OR installment_no BETWEEN 1 AND 120),
  entry_id       uuid NOT NULL,
  line_no        smallint NOT NULL,
  source_type    text CHECK (source_type IS NULL OR source_type ~ '^[a-z_]{2,40}$'),
  source_id      uuid,
  version        integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (open >= 0 AND open <= original),
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id, line_no) REFERENCES app.journal_lines (company_id, entry_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX open_items_party_idx ON app.open_items (company_id, party_id, account_id, currency);
CREATE INDEX open_items_account_idx ON app.open_items (company_id, account_id);
CREATE INDEX open_items_aging_idx ON app.open_items (company_id, account_id, due_date, id) WHERE open > 0;
CREATE INDEX open_items_line_idx ON app.open_items (company_id, entry_id, line_no);

CREATE TABLE app.allocations (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  debit_item_id  uuid NOT NULL,
  credit_item_id uuid NOT NULL,
  amount         numeric(18,3) NOT NULL CHECK (amount > 0),
  kind           text NOT NULL CHECK (kind IN ('payment', 'reversal', 'write_off')),
  entry_id       uuid,
  actor_id       uuid NOT NULL,
  operation_id   uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (debit_item_id <> credit_item_id),
  FOREIGN KEY (company_id, debit_item_id) REFERENCES app.open_items (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, credit_item_id) REFERENCES app.open_items (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX allocations_debit_idx ON app.allocations (company_id, debit_item_id);
CREATE INDEX allocations_credit_idx ON app.allocations (company_id, credit_item_id);
CREATE INDEX allocations_entry_idx ON app.allocations (company_id, entry_id);

-- السندات وأجزاؤها (إدراج فقط) ---------------------------------------------------
CREATE TABLE app.payments (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  direction    text NOT NULL CHECK (direction IN ('receive', 'disburse')),
  party_id     uuid NOT NULL,
  branch_id    uuid NOT NULL,
  payment_date date NOT NULL,
  amount       numeric(18,3) NOT NULL CHECK (amount > 0),
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  year         smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no           bigint NOT NULL CHECK (no > 0),
  reason       text CHECK (reason IS NULL OR char_length(reason) BETWEEN 3 AND 300),
  actor_id     uuid NOT NULL,
  operation_id uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, direction, year, no),
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX payments_party_idx ON app.payments (company_id, party_id, payment_date);

CREATE TABLE app.payment_splits (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  payment_id  uuid NOT NULL,
  line_no     smallint NOT NULL CHECK (line_no BETWEEN 1 AND 20),
  treasury_id uuid NOT NULL,
  amount      numeric(18,3) NOT NULL CHECK (amount > 0),
  channel     text NOT NULL CHECK (channel IN ('cash', 'card', 'transfer', 'wallet')),
  reference   text CHECK (reference IS NULL OR char_length(reference) BETWEEN 1 AND 80),
  entry_id    uuid NOT NULL,
  PRIMARY KEY (company_id, payment_id, line_no),
  FOREIGN KEY (company_id, payment_id) REFERENCES app.payments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX payment_splits_treasury_idx ON app.payment_splits (company_id, treasury_id);
CREATE INDEX payment_splits_entry_idx ON app.payment_splits (company_id, entry_id);

-- تحويل الخزائن بمرحلتين (جدول زائد عن R5-PLAN §3: يحتاج حالة)
CREATE TABLE app.treasury_transfers (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                uuid NOT NULL,
  from_treasury_id  uuid NOT NULL,
  to_treasury_id    uuid NOT NULL,
  amount            numeric(18,3) NOT NULL CHECK (amount > 0),
  received_amount   numeric(18,3),
  status            text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'received')),
  sent_by           uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  received_by       uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  sent_entry_id     uuid NOT NULL,
  received_entry_id uuid,
  version           integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (from_treasury_id <> to_treasury_id),
  CHECK ((status = 'received') = (received_by IS NOT NULL AND received_amount IS NOT NULL)),
  CHECK (received_amount IS NULL OR (received_amount >= 0 AND received_amount <= amount)),
  FOREIGN KEY (company_id, from_treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, to_treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, sent_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, received_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX treasury_transfers_from_idx ON app.treasury_transfers (company_id, from_treasury_id);
CREATE INDEX treasury_transfers_to_idx ON app.treasury_transfers (company_id, to_treasury_id);
CREATE INDEX treasury_transfers_sent_entry_idx ON app.treasury_transfers (company_id, sent_entry_id);
CREATE INDEX treasury_transfers_received_entry_idx ON app.treasury_transfers (company_id, received_entry_id);
CREATE INDEX treasury_transfers_sent_by_idx ON app.treasury_transfers (sent_by);
CREATE INDEX treasury_transfers_received_by_idx ON app.treasury_transfers (received_by);

-- القوادح ------------------------------------------------------------------
-- الخزينة: الحساب للشركة، قابل للترحيل، نشط، مراقبة خزينة؛ العملة الأساسية (R5-5 يفتح غيرها)؛ الدرج من نقطة بيع في فرعه.
CREATE FUNCTION app_private.check_treasury() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE a record;
BEGIN
  SELECT x.is_posting, x.status, x.control_kind INTO a FROM app.accounts x WHERE x.company_id = NEW.company_id AND x.id = NEW.account_id;
  IF FOUND AND (NOT a.is_posting OR a.status <> 'active' OR a.control_kind IS DISTINCT FROM 'treasury') THEN
    RAISE EXCEPTION 'treasury account must be an active treasury control account' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.currency IS DISTINCT FROM (SELECT c.base_currency FROM app.companies c WHERE c.id = NEW.company_id) THEN
    RAISE EXCEPTION 'treasury currency must be the base currency' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.register_id IS NOT NULL AND EXISTS (SELECT 1 FROM app.pos_registers r
     WHERE r.company_id = NEW.company_id AND r.id = NEW.register_id AND r.branch_id <> NEW.branch_id) THEN
    RAISE EXCEPTION 'drawer register is in another branch' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- السطر يُدرج فقط في معاملة رأسه، ويطابق الدفتر والتاريخ، والحساب صالح، ومراقبة الحساب لها دفترها المساعد (R2-04 §3).
CREATE OR REPLACE FUNCTION app_private.check_journal_line() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  h record;
  a record;
BEGIN
  SELECT e.book, e.entry_date, e.posted_txid INTO h
  FROM app.journal_entries e WHERE e.company_id = NEW.company_id AND e.id = NEW.entry_id;
  IF NOT FOUND OR h.posted_txid <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'ledger line outside entry transaction' USING ERRCODE = 'QDSTA', DETAIL = 'LEDGER_LINE_OUTSIDE_ENTRY';
  END IF;
  IF NEW.book <> h.book OR NEW.entry_date <> h.entry_date THEN
    RAISE EXCEPTION 'journal line mismatches entry header' USING ERRCODE = 'check_violation';
  END IF;
  SELECT x.is_posting, x.status, x.control_kind INTO a
  FROM app.accounts x WHERE x.company_id = NEW.company_id AND x.id = NEW.account_id;
  IF NOT FOUND OR NOT a.is_posting OR a.status <> 'active' THEN
    RAISE EXCEPTION 'account is not postable' USING ERRCODE = 'check_violation';
  END IF;
  IF (coalesce(a.control_kind = 'inventory', false)) IS DISTINCT FROM (NEW.warehouse_id IS NOT NULL) THEN
    RAISE EXCEPTION 'inventory control account requires warehouse' USING ERRCODE = 'check_violation';
  END IF;
  IF (coalesce(a.control_kind = 'treasury', false)) IS DISTINCT FROM (NEW.treasury_id IS NOT NULL) THEN
    RAISE EXCEPTION 'treasury control account requires treasury' USING ERRCODE = 'check_violation';
  END IF;
  IF (coalesce(a.control_kind = ANY ('{receivable,payable,custody}'::text[]), false)) IS DISTINCT FROM (NEW.party_id IS NOT NULL) THEN
    RAISE EXCEPTION 'party control account requires party' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- مجموع أجزاء السند = مبلغه (عند COMMIT؛ بهوية qayd_app فيحتاج SECURITY DEFINER)
CREATE FUNCTION app_private.check_payment_splits() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.amount IS DISTINCT FROM (SELECT sum(s.amount) FROM app.payment_splits s WHERE s.company_id = NEW.company_id AND s.payment_id = NEW.id) THEN
    RAISE EXCEPTION 'payment splits do not sum to its amount' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

-- الزبون الجديد يأخذ دور الزبون على طرفه (A10)
CREATE FUNCTION app_private.on_customer_created() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  INSERT INTO app.party_roles (company_id, party_id, role, created_by)
  VALUES (NEW.company_id, NEW.party_id, 'customer', app.user_id())
  ON CONFLICT (company_id, party_id, role) DO NOTHING;
  RETURN NULL;
END $$;

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.party_roles FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.party_roles FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'party_id', 'role', 'created_by', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.party_roles FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t05_check BEFORE INSERT OR UPDATE ON app.treasuries FOR EACH ROW EXECUTE FUNCTION app_private.check_treasury();
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.treasuries FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.treasuries FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'kind', 'branch_id', 'register_id', 'account_id', 'currency', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.treasuries FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.treasury_balances FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.treasury_balances FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'treasury_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.treasury_balances FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.party_balances FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.party_balances FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'party_id', 'account_id', 'currency', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.party_balances FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.open_items FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.open_items FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'party_id', 'account_id',
  'currency', 'side', 'original', 'due_date', 'installment_no', 'entry_id', 'line_no', 'source_type', 'source_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.open_items FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.allocations FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.allocations FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.payments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.payments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE CONSTRAINT TRIGGER t90_splits AFTER INSERT ON app.payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_payment_splits();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.payment_splits FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.payment_splits FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.treasury_transfers FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.treasury_transfers FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'from_treasury_id',
  'to_treasury_id', 'amount', 'sent_by', 'sent_entry_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.treasury_transfers FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t50_role AFTER INSERT ON app.customers FOR EACH ROW EXECUTE FUNCTION app_private.on_customer_created();

-- RLS ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['party_roles', 'treasuries', 'treasury_balances', 'party_balances', 'open_items', 'allocations',
      'payments', 'payment_splits', 'treasury_transfers'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- استكمال: الزبون الحالي يأخذ دور الزبون (لا سياق: صفوف كل الشركات)
ALTER TABLE app.party_roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.customers NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.party_roles (company_id, party_id, role)
SELECT cu.company_id, cu.party_id, 'customer' FROM app.customers cu
ON CONFLICT (company_id, party_id, role) DO NOTHING;
ALTER TABLE app.customers FORCE ROW LEVEL SECURITY;
ALTER TABLE app.party_roles FORCE ROW LEVEL SECURITY;

-- أحداث جديدة وقواعد القالب العام v1 (لا تعديل لقواعد v1 الموجودة: B5) ---------------
ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.accounting_event_types (key, name) VALUES
  ('credit_loss_provision', 'تكوين مخصص الخسائر الائتمانية'), ('credit_loss_release', 'رد مخصص الخسائر الائتمانية'),
  ('receivable_write_off', 'شطب ذمة مدينة'), ('credit_loss_recovery', 'استرداد ذمة مشطوبة'),
  ('treasury_transfer_short', 'عجز تحويل خزائن');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values") VALUES
  ('credit_loss_provision', 'amount', 'amount', '{}'), ('credit_loss_release', 'amount', 'amount', '{}'),
  ('receivable_write_off', 'total', 'amount', '{}'), ('receivable_write_off', 'from_allowance', 'amount', '{}'),
  ('receivable_write_off', 'to_expense', 'amount', '{}'),
  ('credit_loss_recovery', 'amount', 'amount', '{}'), ('treasury_transfer_short', 'amount', 'amount', '{}');
INSERT INTO app.accounting_event_identities (event_key, amount_key, term_key, coefficient) VALUES
  ('receivable_write_off', 'total', 'from_allowance', 1), ('receivable_write_off', 'total', 'to_expense', 1);
INSERT INTO app.template_rule_sets (template_key, version, event_key) VALUES
  ('general', 1, 'credit_loss_provision'), ('general', 1, 'credit_loss_release'), ('general', 1, 'receivable_write_off'),
  ('general', 1, 'credit_loss_recovery'), ('general', 1, 'treasury_transfer_short');
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', 1, x.event, x.line, 1, x.side, x.amount, x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('credit_loss_provision', 1, 'debit', 'amount', 'credit_loss_expense'), ('credit_loss_provision', 2, 'credit', 'amount', 'credit_loss_allowance'),
  ('credit_loss_release', 1, 'debit', 'amount', 'credit_loss_allowance'), ('credit_loss_release', 2, 'credit', 'amount', 'credit_loss_expense'),
  ('receivable_write_off', 1, 'debit', 'from_allowance', 'credit_loss_allowance'), ('receivable_write_off', 2, 'debit', 'to_expense', 'credit_loss_expense'),
  ('receivable_write_off', 3, 'credit', 'total', 'receivables'),
  ('credit_loss_recovery', 1, 'debit', 'amount', 'treasury'), ('credit_loss_recovery', 2, 'credit', 'amount', 'credit_loss_expense'),
  ('treasury_transfer_short', 1, 'debit', 'amount', 'cash_over_short'), ('treasury_transfer_short', 2, 'credit', 'amount', 'treasury_transit')
) AS x (event, line, side, amount, role)
JOIN app.posting_roles r ON r.key = x.role;
ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;

-- برهان البذور: القواعد الجديدة سليمة ومتوازنة ولكل دور حساب؛ ودور account_from_treasury مراقبة خزينة.
DO $$
DECLARE
  t record;
  bad text;
BEGIN
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s
           WHERE s.event_key IN ('credit_loss_provision', 'credit_loss_release', 'receivable_write_off', 'credit_loss_recovery', 'treasury_transfer_short') LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key), '[]');
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % is invalid (%)', t.template_key, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE NOT EXISTS (SELECT 1 FROM app.template_role_accounts r
             WHERE r.template_key = l.template_key AND r.version = l.version AND r.role = l.role)) THEN
    RAISE EXCEPTION 'template role without account';
  END IF;
  IF EXISTS (SELECT 1 FROM app.posting_roles r WHERE r.account_from_treasury AND r.control_kind IS DISTINCT FROM 'treasury') THEN
    RAISE EXCEPTION 'account_from_treasury role must be a treasury control role';
  END IF;
END $$;

-- الكاتب الوحيد للأستاذ: امتداد الخزائن والأطراف والبنود والأرصدة (R5-04 §4) --------------------
CREATE OR REPLACE FUNCTION app_private.ledger_post(
  p_op uuid, p_event text, p_source_type text, p_source_id uuid, p_date date, p_branch uuid,
  p_amounts jsonb, p_attrs jsonb DEFAULT '{}', p_context jsonb DEFAULT '{}', p_book text DEFAULT 'main')
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_cur text;
  v_rule record;
  v_key text;
  v_val jsonb;
  v_amt numeric(18,3);
  v_amts jsonb := '{}'::jsonb;
  v_attrs jsonb := coalesce(p_attrs, '{}'::jsonb);
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_whs jsonb := coalesce(v_ctx -> 'warehouses', '{}'::jsonb);
  v_trs jsonb := coalesce(v_ctx -> 'treasuries', '{}'::jsonb);
  v_pts jsonb := coalesce(v_ctx -> 'parties', '{}'::jsonb);
  v_inst jsonb := v_ctx -> 'installments';
  v_due date;
  v_override boolean := false;
  v_has_party boolean;
  v_has_tr boolean;
  v_act uuid;
  v_cat uuid;
  v_cc uuid;
  v_desc text := nullif(btrim(v_ctx ->> 'description'), '');
  v_dim_set uuid;
  v_id_bad text;
  v_attr_bad text;
  v_rule_ver integer;
  v_lines jsonb := '[]'::jsonb;
  v_sum numeric(18,3) := 0;
  v_cnt integer := 0;
  v_acc uuid;
  v_acc_ctl text;
  v_wh uuid;
  v_wk text;
  v_tr uuid;
  v_tr_acc uuid;
  v_pt uuid;
  v_period uuid;
  v_no bigint;
  v_seq smallint;
  v_entry uuid := app_private.new_id();
  r record;
  b record;
BEGIN
  IF p_book IS NULL OR p_book NOT IN ('main', 'tax') THEN
    PERFORM app_private.invalid('book');
  END IF;
  IF p_event IS NULL OR NOT EXISTS (SELECT 1 FROM app.accounting_event_types e WHERE e.key = p_event AND e.status = 'active') THEN
    PERFORM app_private.invalid('event');
  END IF;
  IF p_amounts IS NULL OR jsonb_typeof(p_amounts) <> 'object' THEN
    PERFORM app_private.invalid('amounts');
  END IF;
  IF jsonb_typeof(v_attrs) <> 'object' THEN
    PERFORM app_private.invalid('attrs');
  END IF;
  IF jsonb_typeof(v_ctx) <> 'object' OR (v_ctx ? 'warehouses' AND jsonb_typeof(v_whs) <> 'object') THEN
    PERFORM app_private.invalid('context');
  END IF;
  IF jsonb_typeof(v_trs) <> 'object' THEN
    PERFORM app_private.invalid('treasuries');
  END IF;
  IF jsonb_typeof(v_pts) <> 'object' THEN
    PERFORM app_private.invalid('parties');
  END IF;
  BEGIN
    v_act := (v_ctx ->> 'activity')::uuid;
    v_cat := (v_ctx ->> 'category')::uuid;
    v_cc := (v_ctx ->> 'cost_center')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('context');
  END;
  IF v_ctx ? 'credit_override' THEN
    IF jsonb_typeof(v_ctx -> 'credit_override') <> 'boolean' THEN
      PERFORM app_private.invalid('credit_override');
    END IF;
    v_override := (v_ctx ->> 'credit_override')::boolean;
  END IF;
  IF v_ctx ? 'due_date' AND v_ctx ->> 'due_date' IS NOT NULL THEN
    v_due := app_private.date_arg(v_ctx ->> 'due_date', 'due_date');
  END IF;
  IF v_inst IS NOT NULL AND v_inst <> 'null'::jsonb THEN
    IF jsonb_typeof(v_inst) <> 'array' OR jsonb_array_length(v_inst) < 1 OR jsonb_array_length(v_inst) > 120
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_inst) x WHERE jsonb_typeof(x) <> 'object'
                  OR (x - '{due_date,amount}'::text[]) <> '{}'::jsonb OR NOT (x ? 'due_date') OR NOT (x ? 'amount')) THEN
      PERFORM app_private.invalid('installments');
    END IF;
    SELECT jsonb_agg(jsonb_build_object('due_date', app_private.date_arg(x ->> 'due_date', 'installments'),
                                        'amount', app_private.parse_amount(x -> 'amount', 'installments')) ORDER BY o)
    INTO v_inst FROM jsonb_array_elements(v_inst) WITH ORDINALITY AS e (x, o);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_inst) x WHERE (x ->> 'amount')::numeric <= 0) THEN
      PERFORM app_private.invalid('installments');
    END IF;
  ELSE
    v_inst := NULL;
  END IF;

  -- 2. المبالغ
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(p_amounts) e LOOP
    IF NOT EXISTS (SELECT 1 FROM app.accounting_event_sources s WHERE s.event_key = p_event AND s.key = v_key AND s.kind = 'amount') THEN
      PERFORM app_private.invalid('amounts');
    END IF;
    v_amt := app_private.parse_amount(v_val, 'amounts');
    v_amts := v_amts || jsonb_build_object(v_key, v_amt);
  END LOOP;

  -- 3. المتطابقات
  SELECT i.amount_key INTO v_id_bad
  FROM app.accounting_event_identities i
  WHERE i.event_key = p_event
  GROUP BY i.amount_key
  HAVING coalesce((v_amts ->> i.amount_key)::numeric, 0)
      <> sum(i.coefficient * coalesce((v_amts ->> i.term_key)::numeric, 0))
  LIMIT 1;
  IF v_id_bad IS NOT NULL THEN
    PERFORM app_private.invalid(v_id_bad);
  END IF;

  -- 4. الصفات (الممررة يجب أن تكون من قائمة الحدث وقيمها)
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(v_attrs) e LOOP
    IF jsonb_typeof(v_val) <> 'string'
       OR NOT EXISTS (SELECT 1 FROM app.accounting_event_sources s
                      WHERE s.event_key = p_event AND s.key = v_key AND s.kind = 'attribute' AND (v_val #>> '{}') = ANY (s."values")) THEN
      PERFORM app_private.invalid(v_key);
    END IF;
  END LOOP;

  -- 5. القاعدة الفعالة
  SELECT * INTO v_rule FROM app_private.effective_rules(c, p_event, p_date);
  IF v_rule.source IS NULL THEN
    RAISE EXCEPTION 'no posting rule for % on %', p_event, p_date USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
  END IF;

  IF v_rule.source = 'company' THEN
    SELECT k.attribute INTO v_attr_bad FROM app.posting_conditions k
    WHERE k.company_id = c AND k.rule_set_id = v_rule.rule_set_id AND NOT (v_attrs ? k.attribute) LIMIT 1;
    v_rule_ver := v_rule.version;
  ELSE
    SELECT k.attribute INTO v_attr_bad FROM app.template_rule_conditions k
    WHERE k.template_key = v_rule.template_key AND k.version = v_rule.template_version AND k.event_key = p_event
      AND NOT (v_attrs ? k.attribute) LIMIT 1;
    v_rule_ver := v_rule.template_version;
  END IF;
  IF v_attr_bad IS NOT NULL THEN
    PERFORM app_private.invalid(v_attr_bad);
  END IF;

  -- 6–7. السطور واشتقاق الحسابات ودفاترها المساعدة
  FOR r IN
    WITH src_lines AS (
      SELECT l.line_no, l.group_no, l.side, l.amount_source, l.role
      FROM app.posting_rule_lines l
      WHERE v_rule.source = 'company' AND l.company_id = c AND l.rule_set_id = v_rule.rule_set_id
      UNION ALL
      SELECT l.line_no, l.group_no, l.side, l.amount_source, l.role
      FROM app.template_rule_lines l
      WHERE v_rule.source = 'template' AND l.template_key = v_rule.template_key AND l.version = v_rule.template_version AND l.event_key = p_event
    ), src_conds AS (
      SELECT k.group_no, k.attribute, k.operator, k."values"
      FROM app.posting_conditions k
      WHERE v_rule.source = 'company' AND k.company_id = c AND k.rule_set_id = v_rule.rule_set_id
      UNION ALL
      SELECT k.group_no, k.attribute, k.operator, k."values"
      FROM app.template_rule_conditions k
      WHERE v_rule.source = 'template' AND k.template_key = v_rule.template_key AND k.version = v_rule.template_version AND k.event_key = p_event
    )
    SELECT l.line_no, l.side, l.amount_source, l.role, pr.account_from_treasury
    FROM src_lines l JOIN app.posting_roles pr ON pr.key = l.role
    WHERE NOT EXISTS (
      SELECT 1 FROM src_conds k
      WHERE k.group_no = l.group_no
        AND NOT CASE k.operator
          WHEN 'ne' THEN NOT ((v_attrs ->> k.attribute) = ANY (k."values"))
          ELSE (v_attrs ->> k.attribute) = ANY (k."values")
        END
    )
    ORDER BY l.line_no
  LOOP
    v_amt := coalesce((v_amts ->> r.amount_source)::numeric(18,3), 0);
    IF v_amt = 0 THEN
      CONTINUE;
    END IF;
    v_wh := NULL;
    v_wk := NULL;
    v_tr := NULL;
    v_pt := NULL;
    IF v_whs ? r.role AND v_whs ->> r.role IS NOT NULL THEN
      BEGIN
        v_wh := (v_whs ->> r.role)::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('warehouses');
      END;
      SELECT w.kind INTO v_wk FROM app.warehouses w WHERE w.company_id = c AND w.id = v_wh;
      IF NOT FOUND THEN
        PERFORM app_private.invalid('warehouses');
      END IF;
    END IF;
    v_acc := app_private.resolve_account(c, r.role, p_date, p_branch, v_act, v_cat, v_wk);
    IF v_acc IS NULL THEN
      RAISE EXCEPTION 'no account for role %', r.role USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNT_FOR_ROLE';
    END IF;
    SELECT a.control_kind INTO v_acc_ctl FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc;
    IF v_acc_ctl = 'inventory' AND v_wh IS NULL THEN
      PERFORM app_private.invalid('warehouses');
    END IF;
    IF v_acc_ctl IS DISTINCT FROM 'inventory' THEN
      v_wh := NULL;
    END IF;
    -- سطر مراقبة الخزينة: الخزينة من السياق؛ وحسابه حساب الخزينة إن كان دوره يتبعها (§2.2)
    IF v_acc_ctl = 'treasury' THEN
      BEGIN
        v_tr := (v_trs ->> r.role)::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('treasuries');
      END;
      SELECT t.account_id INTO v_tr_acc FROM app.treasuries t WHERE t.company_id = c AND t.id = v_tr AND t.status = 'active';
      IF v_tr IS NULL OR v_tr_acc IS NULL THEN
        PERFORM app_private.invalid('treasuries');
      END IF;
      IF r.account_from_treasury THEN
        v_acc := v_tr_acc;
      END IF;
    -- سطر مراقبة الذمم أو العهدة: الطرف من السياق
    ELSIF v_acc_ctl = ANY ('{receivable,payable,custody}'::text[]) THEN
      BEGIN
        v_pt := (v_pts ->> r.role)::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('parties');
      END;
      IF v_pt IS NULL OR NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_pt) THEN
        PERFORM app_private.invalid('parties');
      END IF;
      IF v_inst IS NOT NULL AND (SELECT sum((x ->> 'amount')::numeric) FROM jsonb_array_elements(v_inst) x) <> v_amt THEN
        PERFORM app_private.invalid('installments');
      END IF;
    END IF;
    IF r.side = 'credit' THEN
      v_amt := -v_amt;
    END IF;
    v_cnt := v_cnt + 1;
    v_sum := v_sum + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'line_no', v_cnt, 'account_id', v_acc, 'amount', v_amt, 'warehouse_id', v_wh, 'rule_line', r.line_no,
      'treasury_id', v_tr, 'party_id', v_pt, 'ctl', v_acc_ctl));
  END LOOP;

  -- كل المبالغ صفر ⇒ لا قيد ولا قفل ولا رقم
  IF v_cnt = 0 THEN
    RETURN NULL;
  END IF;

  -- 8. الأبعاد والبُعد الإلزامي
  v_dim_set := app_private.dimension_set(c, v_ctx -> 'dimensions');
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_lines) x
    JOIN app.account_dimension_rules adr ON adr.company_id = c AND adr.account_id = (x ->> 'account_id')::uuid
    WHERE v_dim_set IS NULL OR NOT EXISTS (
      SELECT 1 FROM app.dimension_set_items di
      WHERE di.company_id = c AND di.set_id = v_dim_set AND di.definition_id = adr.definition_id)
  ) THEN
    PERFORM app_private.invalid('dimensions');
  END IF;

  -- 9. التوازن
  IF v_cnt < 2 OR v_sum <> 0 THEN
    PERFORM app_private.invalid('amounts');
  END IF;

  -- 10. القفل L6 ثم فحص تاريخ الترحيل
  PERFORM app_private.lock_period_shared(c);
  v_period := app_private.check_posting_date(c, p_date, 'event', ARRAY[p_branch]);
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;

  -- 10ب. أرصدة الأطراف بترتيب المفتاح (تُنشأ إن غابت)، ثم أرصدة الخزائن، ثم الحدود (قيد بلا طرف ولا خزينة يتخطاها)
  SELECT p_book = 'main' AND bool_or(x ->> 'party_id' IS NOT NULL), p_book = 'main' AND bool_or(x ->> 'treasury_id' IS NOT NULL)
  INTO v_has_party, v_has_tr FROM jsonb_array_elements(v_lines) x;
  IF v_has_party OR v_has_tr THEN
    PERFORM app_private.lock_subledgers(c, v_cur, v_lines);
  END IF;
  FOR b IN
    SELECT (x ->> 'party_id')::uuid AS party_id, sum((x ->> 'amount')::numeric) AS delta
    FROM jsonb_array_elements(v_lines) x
    WHERE v_has_party AND x ->> 'ctl' = 'receivable' AND x ->> 'party_id' IS NOT NULL
    GROUP BY 1
    HAVING bool_or((x ->> 'amount')::numeric > 0)
    ORDER BY 1
  LOOP
    IF NOT v_override AND EXISTS (
      SELECT 1 FROM app.party_roles pr
      WHERE pr.company_id = c AND pr.party_id = b.party_id AND pr.role = 'customer' AND pr.status = 'active' AND pr.credit_limit IS NOT NULL
        AND pr.credit_limit < b.delta + coalesce((
          SELECT sum(pb.balance) FROM app.party_balances pb JOIN app.accounts a ON a.company_id = pb.company_id AND a.id = pb.account_id
          WHERE pb.company_id = c AND pb.party_id = b.party_id AND pb.currency = v_cur AND a.control_kind = 'receivable'), 0)) THEN
      RAISE EXCEPTION 'credit limit exceeded' USING ERRCODE = 'QDSTA', DETAIL = 'CREDIT_LIMIT';
    END IF;
  END LOOP;

  -- 11. L7 عدّاد القيد آخر قفل في المعاملة
  v_no := app_private.next_document_no(p_branch, CASE WHEN p_book = 'tax' THEN 'journal_tax' ELSE 'journal' END, extract(year FROM p_date)::int);
  SELECT coalesce(max(e.entry_seq), 0)::smallint + 1 INTO v_seq
  FROM app.journal_entries e WHERE e.company_id = c AND e.operation_id = p_op;

  -- 12. إدراج الرأس ثم السطور
  INSERT INTO app.journal_entries (
    company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq,
    event_key, source_type, source_id, rule_source, rule_set_id, template_key, template_version, description)
  VALUES (
    c, v_entry, p_book, 'event', p_branch, extract(year FROM p_date)::smallint, v_no, p_date, v_period, app.user_id(), p_op, v_seq,
    p_event, p_source_type, p_source_id, v_rule.source, v_rule.rule_set_id, v_rule.template_key, v_rule.template_version, v_desc);

  INSERT INTO app.journal_lines (
    company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate,
    branch_id, activity_id, cost_center_id, dimension_set_id, warehouse_id, treasury_id, party_id, rule_set_version, rule_line)
  SELECT
    c, v_entry, (x ->> 'line_no')::smallint, p_book, p_date, (x ->> 'account_id')::uuid, (x ->> 'amount')::numeric(18,3),
    v_cur, (x ->> 'amount')::numeric(18,6), 1,
    p_branch, v_act, v_cc, v_dim_set, (x ->> 'warehouse_id')::uuid, (x ->> 'treasury_id')::uuid, (x ->> 'party_id')::uuid,
    v_rule_ver, (x ->> 'rule_line')::smallint
  FROM jsonb_array_elements(v_lines) x;

  -- 13. الأرصدة ثم البنود المفتوحة (بند لكل سطر طرف، أو لكل قسط)
  IF v_has_party OR v_has_tr THEN
    PERFORM app_private.apply_subledgers(c, v_entry, v_cur, v_has_party, v_has_tr);
  END IF;
  IF v_has_party THEN
    INSERT INTO app.open_items (company_id, id, party_id, account_id, currency, side, original, open, due_date, installment_no,
      entry_id, line_no, source_type, source_id)
    SELECT c, app_private.new_id(), l.party_id, l.account_id, v_cur, CASE WHEN l.amount > 0 THEN 'debit' ELSE 'credit' END,
      coalesce((i.x ->> 'amount')::numeric, abs(l.amount)), coalesce((i.x ->> 'amount')::numeric, abs(l.amount)),
      coalesce((i.x ->> 'due_date')::date, v_due), i.o::smallint, v_entry, l.line_no, p_source_type, p_source_id
    FROM app.journal_lines l
    LEFT JOIN LATERAL jsonb_array_elements(v_inst) WITH ORDINALITY AS i (x, o) ON true
    WHERE l.company_id = c AND l.entry_id = v_entry AND l.party_id IS NOT NULL
    ORDER BY l.line_no, i.o;
  END IF;

  RETURN v_entry;
END $$;

-- أقفال الدفاتر المساعدة لسطور قيد قادم (بعد L6 وقبل L7): أرصدة الأطراف بترتيب المفتاح (تُنشأ صفرية إن غابت)،
-- ثم أرصدة الخزائن النقدية بترتيب المعرّف، وفحص النقد: سطر يجعل الدرج أو الخزنة سالباً ⇒ INSUFFICIENT_CASH.
CREATE FUNCTION app_private.lock_subledgers(c uuid, p_cur text, p_lines jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT (x ->> 'party_id')::uuid AS party_id, (x ->> 'account_id')::uuid AS account_id
    FROM jsonb_array_elements(p_lines) x WHERE x ->> 'party_id' IS NOT NULL ORDER BY 1, 2
  LOOP
    INSERT INTO app.party_balances (company_id, party_id, account_id, currency) VALUES (c, r.party_id, r.account_id, p_cur)
    ON CONFLICT (company_id, party_id, account_id, currency) DO NOTHING;
    PERFORM 1 FROM app.party_balances b
    WHERE b.company_id = c AND b.party_id = r.party_id AND b.account_id = r.account_id AND b.currency = p_cur FOR UPDATE;
  END LOOP;
  FOR r IN
    SELECT tb.treasury_id, tb.balance, s.delta
    FROM (SELECT (x ->> 'treasury_id')::uuid AS treasury_id, sum((x ->> 'amount')::numeric) AS delta
          FROM jsonb_array_elements(p_lines) x
          JOIN app.treasuries t ON t.company_id = c AND t.id = (x ->> 'treasury_id')::uuid AND t.account_id = (x ->> 'account_id')::uuid
          GROUP BY 1) s
    JOIN app.treasury_balances tb ON tb.company_id = c AND tb.treasury_id = s.treasury_id
    ORDER BY tb.treasury_id
    FOR UPDATE OF tb
  LOOP
    IF r.balance + r.delta < 0 THEN
      RAISE EXCEPTION 'insufficient cash in treasury' USING ERRCODE = 'QDSTA', DETAIL = 'INSUFFICIENT_CASH';
    END IF;
  END LOOP;
END $$;

-- تطبيق سطور قيد مُدرج على الأرصدة المتزامنة (الصفوف مقفلة سلفاً بـ lock_subledgers)
CREATE FUNCTION app_private.apply_subledgers(c uuid, p_entry uuid, p_cur text, p_party boolean DEFAULT true, p_tr boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p_party THEN
  UPDATE app.party_balances b SET balance = b.balance + s.delta
  FROM (SELECT l.party_id, l.account_id, sum(l.amount) AS delta FROM app.journal_lines l
        WHERE l.company_id = c AND l.entry_id = p_entry AND l.party_id IS NOT NULL GROUP BY 1, 2) s
  WHERE b.company_id = c AND b.party_id = s.party_id AND b.account_id = s.account_id AND b.currency = p_cur;
  END IF;
  IF NOT p_tr THEN
    RETURN;
  END IF;
  UPDATE app.treasury_balances b SET balance = b.balance + s.delta
  FROM (SELECT l.treasury_id, sum(l.amount) AS delta FROM app.journal_lines l
        JOIN app.treasuries t ON t.company_id = l.company_id AND t.id = l.treasury_id AND t.account_id = l.account_id
        WHERE l.company_id = c AND l.entry_id = p_entry GROUP BY 1) s
  WHERE b.company_id = c AND b.treasury_id = s.treasury_id;
END $$;

-- عكس قيد: يعكس الأرصدة أيضاً، وينشئ بنوداً معاكسة تُخصص للأصلية فوراً. بند أصلي خُصص منه شيء ⇒ OPEN_ITEM_ALLOCATED.
CREATE OR REPLACE FUNCTION app_private.ledger_reverse(
  p_op uuid, p_entry uuid, p_date date, p_reason text, p_source_type text DEFAULT NULL, p_source_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  orig app.journal_entries;
  v_branches uuid[];
  v_period uuid;
  v_no bigint;
  v_seq smallint;
  v_cur text;
  v_lines jsonb;
  v_id uuid := app_private.new_id();
  it record;
  v_new uuid;
BEGIN
  SELECT * INTO orig FROM app.journal_entries e WHERE e.company_id = c AND e.id = p_entry;
  IF orig.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF orig.kind = 'reversal' THEN
    RAISE EXCEPTION 'cannot reverse a reversal' USING ERRCODE = 'QDSTA', DETAIL = 'REVERSAL_OF_REVERSAL';
  END IF;
  IF EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = c AND e.reverses_id = p_entry) THEN
    RAISE EXCEPTION 'already reversed' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_REVERSED';
  END IF;
  SELECT ARRAY(
    SELECT DISTINCT b FROM (
      SELECT orig.branch_id AS b
      UNION ALL
      SELECT l.branch_id FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = p_entry
    ) s
  ) INTO v_branches;

  PERFORM app_private.lock_period_shared(c);
  v_period := app_private.check_posting_date(c, p_date, 'reversal', v_branches);
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;

  -- البنود الأصلية أولاً بترتيب المعرّف، ثم أرصدة الأطراف والخزائن للسطور المعكوسة
  PERFORM 1 FROM app.open_items i WHERE i.company_id = c AND i.entry_id = p_entry ORDER BY i.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.open_items i WHERE i.company_id = c AND i.entry_id = p_entry AND i.open <> i.original) THEN
    RAISE EXCEPTION 'open item already allocated' USING ERRCODE = 'QDSTA', DETAIL = 'OPEN_ITEM_ALLOCATED';
  END IF;
  IF orig.book = 'main' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', l.account_id, 'amount', -l.amount,
      'treasury_id', l.treasury_id, 'party_id', l.party_id)), '[]'::jsonb)
    INTO v_lines FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = p_entry;
    PERFORM app_private.lock_subledgers(c, v_cur, v_lines);
  END IF;

  v_no := app_private.next_document_no(orig.branch_id, CASE WHEN orig.book = 'tax' THEN 'journal_tax' ELSE 'journal' END, extract(year FROM p_date)::int);
  SELECT coalesce(max(e.entry_seq), 0)::smallint + 1 INTO v_seq
  FROM app.journal_entries e WHERE e.company_id = c AND e.operation_id = p_op;

  INSERT INTO app.journal_entries (
    company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq,
    event_key, source_type, source_id, rule_source, rule_set_id, template_key, template_version, reverses_id, description, reason)
  VALUES (
    c, v_id, orig.book, 'reversal', orig.branch_id, extract(year FROM p_date)::smallint, v_no, p_date, v_period, app.user_id(), p_op, v_seq,
    orig.event_key, coalesce(p_source_type, orig.source_type), coalesce(p_source_id, orig.source_id),
    orig.rule_source, orig.rule_set_id, orig.template_key, orig.template_version, orig.id, orig.description, p_reason);

  INSERT INTO app.journal_lines (
    company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate,
    branch_id, activity_id, cost_center_id, dimension_set_id, warehouse_id, treasury_id, party_id, rule_set_version, rule_line, memo)
  SELECT
    c, v_id, l.line_no, orig.book, p_date, l.account_id, -l.amount, l.currency, -l.amount_tx, l.rate,
    l.branch_id, l.activity_id, l.cost_center_id, l.dimension_set_id, l.warehouse_id, l.treasury_id, l.party_id, l.rule_set_version, l.rule_line, l.memo
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.entry_id = p_entry
  ORDER BY l.line_no;

  IF orig.book = 'main' THEN
    PERFORM app_private.apply_subledgers(c, v_id, v_cur);
    FOR it IN SELECT * FROM app.open_items i WHERE i.company_id = c AND i.entry_id = p_entry ORDER BY i.id LOOP
      v_new := app_private.new_id();
      INSERT INTO app.open_items (company_id, id, party_id, account_id, currency, side, original, open, due_date, installment_no,
        entry_id, line_no, source_type, source_id)
      VALUES (c, v_new, it.party_id, it.account_id, it.currency, CASE it.side WHEN 'debit' THEN 'credit' ELSE 'debit' END,
        it.original, 0, it.due_date, it.installment_no, v_id, it.line_no, coalesce(p_source_type, it.source_type), coalesce(p_source_id, it.source_id));
      UPDATE app.open_items i SET open = 0 WHERE i.company_id = c AND i.id = it.id;
      INSERT INTO app.allocations (company_id, id, debit_item_id, credit_item_id, amount, kind, entry_id, actor_id, operation_id)
      VALUES (c, app_private.new_id(), CASE it.side WHEN 'debit' THEN it.id ELSE v_new END, CASE it.side WHEN 'debit' THEN v_new ELSE it.id END,
        it.original, 'reversal', v_id, app.user_id(), p_op);
    END LOOP;
  END IF;

  RETURN v_id;
END $$;
