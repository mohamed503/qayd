-- الإقفال والثوابت (R5-07 §2؛ R2-04 A4 وA9 و§6 و§8 وQ16؛ R2-04B §6): لقطة الفترة، والتجميع اليومي بعلامة رقم المعاملة،
-- وختم الأستاذ بسلسلة بصمات، ونتائج قائمة الإقفال، وجداول الضريبة معطّلة. ونوع قيد جديد closing لإقفال السنة.
SET LOCAL ROLE qayd_owner;

-- نوع القيد closing: بلا حدث ولا قاعدة ولا عكس، ومصدره السنة المالية، وبسبب
ALTER TABLE app.journal_entries DROP CONSTRAINT journal_entries_kind_check;
ALTER TABLE app.journal_entries ADD CONSTRAINT journal_entries_kind_check CHECK (kind IN ('event', 'manual', 'reversal', 'closing'));
ALTER TABLE app.journal_entries ADD CONSTRAINT journal_entries_closing_check
  CHECK (kind <> 'closing' OR (event_key IS NULL AND rule_source IS NULL AND reverses_id IS NULL AND source_type IS NOT NULL AND reason IS NOT NULL));
-- مدى العلامة والختم: القيود برقم معاملتها (لا بتاريخها)، فالقيد المتأخر لا يضيع (بند 24)
CREATE INDEX journal_entries_txid_idx ON app.journal_entries (company_id, posted_txid);

-- الدور الذي يستقبل فرق إقفال السنة: علامة بيانات لا اسم في الدالة (G11)
ALTER TABLE app.posting_roles ADD COLUMN closes_year boolean NOT NULL DEFAULT false;
ALTER TABLE app.posting_roles NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE n integer;
BEGIN
  UPDATE app.posting_roles SET closes_year = true WHERE key = 'retained_earnings';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'year-close role not marked (% rows)', n; END IF;
END $$;
ALTER TABLE app.posting_roles FORCE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX posting_roles_closes_year_key ON app.posting_roles (closes_year) WHERE closes_year;

-- لقطة الفترة عند الإقفال: حركة الفترة لكل حساب وفرع (لا الرصيد التراكمي). إدراج فقط، وتحذفها إعادة الفتح وحدها.
CREATE TABLE app.period_balances (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  period_id  uuid NOT NULL,
  account_id uuid NOT NULL,
  branch_id  uuid NOT NULL,
  debit      numeric(18,3) NOT NULL CHECK (debit >= 0),
  credit     numeric(18,3) NOT NULL CHECK (credit >= 0),
  seal       text NOT NULL CHECK (seal ~ '^[0-9a-f]{32}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, period_id, account_id, branch_id),
  FOREIGN KEY (company_id, period_id) REFERENCES app.periods (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX period_balances_account_idx ON app.period_balances (company_id, account_id);
CREATE INDEX period_balances_branch_idx ON app.period_balances (company_id, branch_id);

-- التجميع اليومي: مشتق، يبنيه العامل حتى علامة رقم المعاملة، ويُعاد بناؤه
CREATE TABLE app.account_daily_totals (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  account_id uuid NOT NULL,
  branch_id  uuid NOT NULL,
  day        date NOT NULL,
  debit      numeric(18,3) NOT NULL CHECK (debit >= 0),
  credit     numeric(18,3) NOT NULL CHECK (credit >= 0),
  built_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, account_id, branch_id, day),
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX account_daily_totals_branch_idx ON app.account_daily_totals (company_id, branch_id);
CREATE INDEX account_daily_totals_day_idx ON app.account_daily_totals (company_id, day);

-- العلامة: كل قيد posted_txid < built_through_txid في التجميع، والباقي ذيل يُقرأ من السطور
CREATE TABLE app.ledger_watermarks (
  company_id         uuid NOT NULL PRIMARY KEY REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  built_through_txid xid8 NOT NULL,
  built_through_at   timestamptz NOT NULL DEFAULT now()
);

-- ختم الأستاذ (A9): مدى أرقام معاملات مكتملة، وبصمة سطوره، وسلسلة: hash = md5(previous_hash || digest). إدراج فقط.
-- الاسم ledger_seals لا audit_seals (موجود لختم التدقيق منذ 0017).
CREATE TABLE app.ledger_seals (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  seq        integer NOT NULL CHECK (seq >= 1),
  period_id  uuid,
  from_txid  xid8 NOT NULL,
  to_txid    xid8 NOT NULL,
  entries    integer NOT NULL CHECK (entries >= 0),
  digest     text NOT NULL CHECK (digest ~ '^[0-9a-f]{32}$'),
  hash       text NOT NULL CHECK (hash ~ '^[0-9a-f]{32}$'),
  sealed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, seq),
  CHECK (to_txid > from_txid),
  FOREIGN KEY (company_id, period_id) REFERENCES app.periods (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX ledger_seals_period_idx ON app.ledger_seals (company_id, period_id);

-- نتيجة قائمة الإقفال: صف لكل بند في كل تشغيل. إدراج فقط. الختم المكسور بلا فترة.
CREATE TABLE app.close_checks (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  run_id     uuid NOT NULL,
  period_id  uuid,
  run_at     timestamptz NOT NULL DEFAULT now(),
  item       text NOT NULL CHECK (item ~ '^[a-z_]{2,40}$'),
  status     text NOT NULL CHECK (status IN ('ok', 'blocked')),
  detail     jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, period_id) REFERENCES app.periods (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX close_checks_period_idx ON app.close_checks (company_id, period_id, run_at);
CREATE INDEX close_checks_run_idx ON app.close_checks (company_id, run_id);

-- الضريبة (R2-04B §6): جداول فقط ومعطّلة. بلا أوامر، وtax_regime يبقى none بقيد CHECK (0039).
CREATE TABLE app.tax_codes (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[0-9A-Za-z][0-9A-Za-z._-]{0,19}$'),
  name       text NOT NULL CHECK (char_length(name) >= 1 AND char_length(name) <= 120),
  kind       text NOT NULL CHECK (kind IN ('rate', 'amount', 'stamp', 'withholding')),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, code)
);

CREATE TABLE app.tax_rates (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id          uuid NOT NULL,
  tax_code_id uuid NOT NULL,
  valid_from  date NOT NULL,
  rate        numeric(9,6) CHECK (rate IS NULL OR (rate >= 0 AND rate <= 100)),
  amount      numeric(18,3) CHECK (amount IS NULL OR amount >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, tax_code_id, valid_from),
  CHECK (num_nonnulls(rate, amount) = 1),
  FOREIGN KEY (company_id, tax_code_id) REFERENCES app.tax_codes (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE app.tax_groups (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[0-9A-Za-z][0-9A-Za-z._-]{0,19}$'),
  name       text NOT NULL CHECK (char_length(name) >= 1 AND char_length(name) <= 120),
  compound   boolean NOT NULL DEFAULT false,
  members    uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, code)
);

CREATE TABLE app.tax_rules (
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id            uuid NOT NULL,
  tax_code_id   uuid NOT NULL,
  party_class   text CHECK (party_class IS NULL OR party_class ~ '^[a-z_]{2,40}$'),
  product_class text CHECK (product_class IS NULL OR product_class ~ '^[a-z_]{2,40}$'),
  document_type text CHECK (document_type IS NULL OR document_type ~ '^[a-z_]{2,40}$'),
  exempt        boolean NOT NULL DEFAULT false,
  inclusive     boolean NOT NULL DEFAULT false,
  valid_from    date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, tax_code_id) REFERENCES app.tax_codes (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX tax_rules_code_idx ON app.tax_rules (company_id, tax_code_id);

-- لقطة الضريبة على المستند: أي إدراج وضريبة الشركة none ⇒ رفض
CREATE TABLE app.document_taxes (
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id            uuid NOT NULL,
  document_type text NOT NULL CHECK (document_type ~ '^[a-z_]{2,40}$'),
  document_id   uuid NOT NULL,
  tax_code_id   uuid NOT NULL,
  base          numeric(18,3) NOT NULL,
  amount        numeric(18,3) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, tax_code_id) REFERENCES app.tax_codes (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX document_taxes_code_idx ON app.document_taxes (company_id, tax_code_id);
CREATE INDEX document_taxes_document_idx ON app.document_taxes (company_id, document_type, document_id);

-- القوادح ------------------------------------------------------------------
-- اللقطة مشتقة: الحذف لدالة إعادة الفتح وحدها (تضبط app.reopen_period للفترة نفسها في معاملتها)
CREATE FUNCTION app_private.guard_period_balances() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.reopen_period', true) = OLD.period_id::text THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'rows of % are never changed', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

-- الضريبة معطّلة: لا لقطة ضريبة لشركة tax_regime = none (SECURITY DEFINER: يقرأ الملف المحاسبي أياً كان المُدرِج)
CREATE FUNCTION app_private.check_document_tax() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF coalesce((SELECT p.tax_regime FROM app.accounting_profiles p WHERE p.company_id = NEW.company_id), 'none') = 'none' THEN
    RAISE EXCEPTION 'tax is disabled for this company' USING ERRCODE = 'QDSTA', DETAIL = 'TAX_DISABLED';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.period_balances FOR EACH ROW EXECUTE FUNCTION app_private.guard_period_balances();
CREATE TRIGGER t41_no_trunc BEFORE TRUNCATE ON app.period_balances FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.ledger_seals FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.ledger_seals FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t41_no_trunc BEFORE TRUNCATE ON app.ledger_seals FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.close_checks FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.close_checks FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t05_tax_disabled BEFORE INSERT ON app.document_taxes FOR EACH ROW EXECUTE FUNCTION app_private.check_document_tax();

-- RLS ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['period_balances', 'account_daily_totals', 'ledger_watermarks', 'ledger_seals', 'close_checks',
      'tax_codes', 'tax_rates', 'tax_groups', 'tax_rules', 'document_taxes'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- اتساع جديد لـqayd_ops (R5-07 §3.2، مكتوب في الفروق بنداً بنداً): مهام العامل تقرأ الدفاتر لتبني التجميع وتختم وتفحص.
-- قراءة فقط لكل جداول القائمة والأستاذ؛ وكتابة التجميع والعلامة والختم ونتائج الفحص وحدها. لا كتابة في journal_* أبداً.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['journal_entries', 'journal_lines', 'periods', 'accounts', 'warehouses',
      'treasuries', 'treasury_balances', 'party_balances', 'open_items', 'treasury_transfers', 'fx_revaluations', 'approval_requests',
      'stock_documents'] LOOP
    EXECUTE format('CREATE POLICY ops_read ON app.%I FOR SELECT TO qayd_ops USING (true)', t);
    EXECUTE format('GRANT SELECT ON app.%I TO qayd_ops', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['account_daily_totals', 'ledger_watermarks', 'ledger_seals', 'close_checks'] LOOP
    EXECUTE format('CREATE POLICY ops_access ON app.%I FOR ALL TO qayd_ops USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.account_daily_totals, app.ledger_watermarks TO qayd_ops;
GRANT SELECT, INSERT ON app.ledger_seals, app.close_checks TO qayd_ops;
GRANT SELECT (id, base_currency, timezone) ON app.companies TO qayd_ops;
GRANT INSERT ON app.outbox TO qayd_ops;
GRANT SELECT ON app.stock_posting_rules TO qayd_ops;
CREATE POLICY ops_read ON app.stock_posting_rules FOR SELECT TO qayd_ops USING (true);

-- تنبيه الأستاذ (ختم مكسور أو بند مانع) عبر outbox
ALTER TABLE app.outbox_topics NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.outbox_topics (topic, on_unknown, max_attempts) VALUES ('ledger.alert', 'retry_once', 8);
ALTER TABLE app.outbox_topics FORCE ROW LEVEL SECURITY;
