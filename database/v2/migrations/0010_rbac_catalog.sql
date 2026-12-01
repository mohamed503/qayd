-- كتالوج الصلاحيات والأدوار والسقوف وفصل المهام (R2-01 §4–7، R3-03 §5).
SET LOCAL ROLE qayd_authz;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

SET LOCAL ROLE qayd_owner;
GRANT USAGE, CREATE ON SCHEMA app, app_private TO qayd_authz;

ALTER TABLE app.companies ADD COLUMN sod_mode text NOT NULL DEFAULT 'self_approval_logged'
  CHECK (sod_mode IN ('self_approval_logged', 'enforced'));

CREATE TABLE app.permissions (
  key            text PRIMARY KEY CHECK (key ~ '^[a-z_]+(\.[a-z_]+)+$'),
  -- أضيق نطاق يقبله المفتاح: company ثم branch ثم warehouse ثم register، وكل درجة تقبل ما قبلها.
  finest_scope   text NOT NULL CHECK (finest_scope IN ('company', 'branch', 'warehouse', 'register')),
  by_activity    boolean NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('read', 'write')),
  risk           text NOT NULL CHECK (risk IN ('normal', 'high')),
  owner_only     boolean NOT NULL,
  when_read_only boolean NOT NULL,
  when_suspended boolean NOT NULL
);

CREATE TABLE app.permission_limits (
  key            text PRIMARY KEY CHECK (key ~ '^[a-z_]+(\.[a-z_]+)+$'),
  permission_key text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit           text NOT NULL CHECK (unit IN ('percent', 'money', 'days', 'count'))
);
CREATE INDEX permission_limits_permission_idx ON app.permission_limits (permission_key);

-- company_id فارغ = قالب نظام (K2).
CREATE TABLE app.roles (
  id         uuid PRIMARY KEY,
  company_id uuid REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX roles_key ON app.roles (company_id, lower(key)) NULLS NOT DISTINCT;

CREATE TABLE app.role_permissions (
  role_id        uuid NOT NULL REFERENCES app.roles (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  permission_key text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  PRIMARY KEY (role_id, permission_key)
);
CREATE INDEX role_permissions_key_idx ON app.role_permissions (permission_key);

CREATE TABLE app.role_limits (
  role_id   uuid NOT NULL REFERENCES app.roles (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  limit_key text NOT NULL REFERENCES app.permission_limits (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  value     numeric(18,4) NOT NULL CHECK (value >= 0 AND value <> 'NaN'),
  currency  text CHECK (currency ~ '^[A-Z]{3}$'),
  PRIMARY KEY (role_id, limit_key)
);
CREATE INDEX role_limits_key_idx ON app.role_limits (limit_key);

CREATE TABLE app.sod_rules (
  permission_a text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  permission_b text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  level        text NOT NULL CHECK (level IN ('same_document', 'same_user', 'both')),
  PRIMARY KEY (permission_a, permission_b),
  CHECK (permission_a < permission_b)
);
CREATE INDEX sod_rules_b_idx ON app.sod_rules (permission_b);

-- القالب بترحيل فقط. الدور الشركي لا يحوي مفتاح مالك ولا مفتاح مجموعة.
CREATE FUNCTION app_private.guard_role() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF session_user <> 'qayd_migrator' AND (
       (TG_OP <> 'INSERT' AND OLD.company_id IS NULL) OR (TG_OP <> 'DELETE' AND NEW.company_id IS NULL)) THEN
    RAISE EXCEPTION 'system role changes by migration only' USING ERRCODE = '42501';
  END IF;
  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END $$;

CREATE FUNCTION app_private.guard_role_content() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_role uuid := CASE TG_OP WHEN 'DELETE' THEN OLD.role_id ELSE NEW.role_id END;
  v_company uuid;
  v_currency text;
  v_unit text;
BEGIN
  IF session_user = 'qayd_migrator' THEN
    RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role_id <> OLD.role_id THEN
    RAISE EXCEPTION 'column %.role_id is immutable', TG_TABLE_NAME USING ERRCODE = '23514';
  END IF;
  SELECT r.company_id, c.base_currency INTO v_company, v_currency
  FROM app.roles r LEFT JOIN app.companies c ON c.id = r.company_id WHERE r.id = v_role;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'system role changes by migration only' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_TABLE_NAME = 'role_permissions' THEN
    IF EXISTS (SELECT 1 FROM app.permissions p WHERE p.key = NEW.permission_key AND (p.owner_only OR starts_with(p.key, 'group.'))) THEN
      RAISE EXCEPTION 'permission % cannot be in a company role', NEW.permission_key USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT l.unit INTO v_unit FROM app.permission_limits l WHERE l.key = NEW.limit_key;
    IF (v_unit = 'money') IS DISTINCT FROM (NEW.currency IS NOT NULL)
       OR (v_unit = 'money' AND NEW.currency <> v_currency)
       OR (v_unit = 'percent' AND NEW.value > 100) THEN
      RAISE EXCEPTION 'bad limit %', NEW.limit_key USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.roles FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t15_system BEFORE INSERT OR UPDATE OR DELETE ON app.roles FOR EACH ROW EXECUTE FUNCTION app_private.guard_role();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.roles FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('id', 'company_id', 'key', 'created_at');
CREATE TRIGGER t15_content BEFORE INSERT OR UPDATE OR DELETE ON app.role_permissions FOR EACH ROW EXECUTE FUNCTION app_private.guard_role_content();
CREATE TRIGGER t15_content BEFORE INSERT OR UPDATE OR DELETE ON app.role_limits FOR EACH ROW EXECUTE FUNCTION app_private.guard_role_content();

-- البذور ------------------------------------------------------------------
WITH seed (scope, keys) AS (VALUES
  ('company', 'company.manage company.export members.suspend catalog.manage inventory.edit_catalog coa.manage payroll.view payroll.manage payroll.approve
    periods.close periods.reopen accounting.rules.manage templates.apply capabilities.manage integrations.manage
    group.reports.view group.companies.create group.members.manage'),
  ('branch', 'settings.manage branches.manage customers.view customers.manage orders.view orders.create orders.manage orders.refund
    invoices.create payments.collect procurement.view procurement.manage_suppliers procurement.return logistics.view logistics.manage_partners logistics.settle
    reports.finance expenses.create journal.post journal.reverse marketing.view marketing.manage
    warehouses.manage registers.manage devices.approve devices.transfer members.invite roles.manage branches.view invoices.view audit.view
    reservations.view reservations.create reservations.extend reservations.release reservations.handover reservations.record_collection reservations.settle reservations.write_off
    fx.enter fx.approve treasury.transfer treasury.count bank.reconcile writeoff.approve credit.override approvals.manage payments.disburse
    pharmacy.substitute_a pharmacy.substitute_b pharmacy.groups.approve pharmacy.compositions.manage
    rentals.view rentals.create rentals.handover rentals.receive rentals.assess_damage rentals.forfeit_deposit rentals.override_rate leases.manage folios.post nightaudit.run
    channels.resolve access.issue access.revoke tracking.view guests.register guests.export'),
  ('warehouse', 'inventory.view inventory.receive inventory.adjust inventory.dispose transfers.create transfers.approve audit.count audit.approve stock.lot_override stock_requests.respond'),
  ('register', 'pos.sell pos.shift.open pos.shift.close_own pos.shift.close_any pos.discount pos.exchange pos.view catalog.view stock.availability_others stock_requests.create')
), k AS (SELECT s.scope, x.key FROM seed s, regexp_split_to_table(btrim(s.keys), '\s+') AS x (key))
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended)
SELECT key, scope,
  key ~ '^(catalog|orders|invoices|inventory|transfers|procurement|reservations|pos|rentals|pharmacy|stock|stock_requests|marketing)\.'
    OR key IN ('payments.collect', 'reports.finance', 'expenses.create', 'audit.count', 'audit.approve'),
  CASE WHEN key ~ '\.(view|export)$' OR key IN ('reports.finance', 'stock.availability_others') THEN 'read' ELSE 'write' END,
  CASE WHEN key ~ '^(members|payroll|periods|devices)\.' OR key IN ('company.manage', 'company.export', 'roles.manage', 'coa.manage', 'accounting.rules.manage',
    'templates.apply', 'journal.reverse', 'writeoff.approve', 'reservations.write_off', 'fx.approve', 'bank.reconcile', 'approvals.manage',
    'integrations.manage', 'guests.export', 'tracking.view', 'payments.disburse') THEN 'high' ELSE 'normal' END,
  key IN ('branches.manage', 'coa.manage', 'payroll.manage'),
  key ~ '\.(view|export)$' OR key IN ('reports.finance', 'stock.availability_others', 'pos.shift.close_own'),
  key = 'company.export'
FROM k;

INSERT INTO app.permission_limits (key, permission_key, unit) VALUES
  ('pos.discount_max_pct', 'pos.discount', 'percent'),
  ('pos.cash_difference_max', 'pos.shift.close_own', 'money'),
  ('orders.refund_max', 'orders.refund', 'money'),
  ('reservations.extend_max_days', 'reservations.extend', 'days');

INSERT INTO app.sod_rules (permission_a, permission_b, level) VALUES
  ('reservations.record_collection', 'reservations.settle', 'both'),
  ('transfers.approve', 'transfers.create', 'same_document'),
  ('audit.approve', 'audit.count', 'same_document'),
  ('expenses.create', 'journal.post', 'same_document'),
  ('fx.approve', 'fx.enter', 'same_document'),
  ('payroll.approve', 'payroll.manage', 'same_document'),
  ('payments.disburse', 'procurement.manage_suppliers', 'same_document'),
  ('treasury.count', 'treasury.transfer', 'same_user'),
  ('rentals.assess_damage', 'rentals.forfeit_deposit', 'same_document'),
  ('stock_requests.create', 'stock_requests.respond', 'same_document');

INSERT INTO app.roles (id, key, name) VALUES
  ('00000000-0000-7000-9000-000000000001', 'owner', 'مالك'),
  ('00000000-0000-7000-9000-000000000002', 'company_manager', 'مدير شركة'),
  ('00000000-0000-7000-9000-000000000003', 'branch_manager', 'مدير فرع'),
  ('00000000-0000-7000-9000-000000000004', 'accountant', 'محاسب'),
  ('00000000-0000-7000-9000-000000000005', 'cashier', 'كاشير'),
  ('00000000-0000-7000-9000-000000000006', 'warehouse_keeper', 'أمين مخزن'),
  ('00000000-0000-7000-9000-000000000007', 'reservations_officer', 'مسؤول حجوزات'),
  ('00000000-0000-7000-9000-000000000008', 'courier_settler', 'مسوّي توصيل');

-- المالك: كل مبني. مفاتيح القدرات غير المبنية (صيدلية، تأجير، تكاملات) ومفاتيح المجموعة بلا قالب (K5).
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT '00000000-0000-7000-9000-000000000001', key FROM app.permissions
WHERE key !~ '^(pharmacy|rentals|leases|folios|nightaudit|integrations|channels|access|tracking|guests|group)\.';

-- مدير شركة ومحاسب وكاشير: قوائم src/core/rbac.js المقصودة، والزيادات بعد الفاصل | (R2-01 §7: قراءات ناقصة؛ RESERVATIONS-SPEC؛ R2-02B §5).
WITH seed (role, keys) AS (VALUES
  ('company_manager', 'catalog.view catalog.manage customers.view customers.manage orders.view orders.create orders.manage orders.refund invoices.create payments.collect
    inventory.view inventory.edit_catalog inventory.receive inventory.adjust transfers.create transfers.approve audit.count
    procurement.view procurement.manage_suppliers procurement.return logistics.view logistics.manage_partners expenses.create marketing.view marketing.manage
    pos.sell pos.shift.open pos.shift.close_own pos.shift.close_any pos.discount pos.exchange
    | branches.view invoices.view pos.view
    reservations.view reservations.create reservations.extend reservations.release reservations.handover reservations.record_collection
    stock.availability_others stock_requests.create stock_requests.respond'),
  ('branch_manager', 'catalog.view customers.view customers.manage orders.view orders.create orders.manage orders.refund invoices.view invoices.create payments.collect
    inventory.view inventory.receive inventory.adjust transfers.create transfers.approve audit.count procurement.view logistics.view expenses.create branches.view
    pos.view pos.sell pos.shift.open pos.shift.close_own pos.shift.close_any pos.discount pos.exchange
    reservations.view reservations.create reservations.extend reservations.release reservations.handover reservations.record_collection
    stock.availability_others stock_requests.create stock_requests.respond'),
  ('accountant', 'catalog.view customers.view orders.view orders.refund invoices.create payments.collect inventory.view audit.approve procurement.view procurement.return
    logistics.view logistics.settle reports.finance expenses.create journal.post journal.reverse payroll.view
    | branches.view invoices.view reservations.view'),
  ('cashier', 'catalog.view customers.view customers.manage orders.view orders.create inventory.view pos.sell pos.shift.open pos.shift.close_own
    | branches.view invoices.view pos.view stock.availability_others stock_requests.create'),
  ('warehouse_keeper', 'catalog.view inventory.view inventory.receive transfers.create audit.count stock.availability_others stock_requests.create stock_requests.respond'),
  ('reservations_officer', 'catalog.view customers.view customers.manage inventory.view branches.view
    reservations.view reservations.create reservations.extend reservations.release reservations.handover stock.availability_others stock_requests.create'),
  ('courier_settler', 'orders.view branches.view logistics.view logistics.settle reservations.view reservations.settle')
)
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id, x.key FROM seed s JOIN app.roles r ON r.key = s.role, regexp_split_to_table(btrim(s.keys), '\s+') AS x (key) WHERE x.key <> '|';

INSERT INTO app.role_limits (role_id, limit_key, value) VALUES
  ('00000000-0000-7000-9000-000000000001', 'pos.discount_max_pct', 100),
  ('00000000-0000-7000-9000-000000000002', 'pos.discount_max_pct', 15);

-- بعد البذور: FORCE يمنع المالك نفسه. ترحيل لاحق يضيف بذوراً يرفعه ويعيده في معاملته.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['permissions','permission_limits','sod_rules','roles','role_permissions','role_limits'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY authz_read ON app.%I FOR SELECT TO qayd_authz USING (true)', t);
    EXECUTE format('GRANT SELECT ON app.%I TO qayd_authz', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['permissions','permission_limits','sod_rules'] LOOP
    EXECUTE format('CREATE POLICY catalog_read ON app.%I FOR SELECT TO qayd_owner USING (true)', t);
  END LOOP;
  CREATE POLICY tenant ON app.roles FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));
  CREATE POLICY template_read ON app.roles FOR SELECT TO qayd_owner USING (company_id IS NULL AND (SELECT app.company_id()) IS NOT NULL);
  FOREACH t IN ARRAY ARRAY['role_permissions','role_limits'] LOOP
    -- الدور نفسه يحجبه RLS: شركتي أو قالب؛ والكتابة لدور شركتي فقط.
    EXECUTE format('CREATE POLICY role_read ON app.%I FOR SELECT TO qayd_owner USING (EXISTS (SELECT 1 FROM app.roles r WHERE r.id = role_id))', t);
    EXECUTE format('CREATE POLICY role_write ON app.%I FOR ALL TO qayd_owner USING (EXISTS (SELECT 1 FROM app.roles r WHERE r.id = role_id AND r.company_id = (SELECT app.company_id()))) WITH CHECK (EXISTS (SELECT 1 FROM app.roles r WHERE r.id = role_id AND r.company_id = (SELECT app.company_id())))', t);
  END LOOP;
END $$;
