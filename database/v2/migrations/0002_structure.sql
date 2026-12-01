-- الهيكل (R2-01 §4، R3-01 §5–6).
SET LOCAL ROLE qayd_owner;

CREATE FUNCTION app_private.touch_row() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.version := 1;
  ELSE
    NEW.version := OLD.version + 1;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- الأعمدة الممنوع تغييرها تُمرَّر وسائط.
CREATE FUNCTION app_private.guard_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c text;
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
BEGIN
  FOREACH c IN ARRAY TG_ARGV LOOP
    IF (o -> c) IS DISTINCT FROM (n -> c) THEN
      RAISE EXCEPTION 'column %.% is immutable', TG_TABLE_NAME, c USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE FUNCTION app_private.check_timezone() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  -- الشكل يمنع صيغ POSIX (UTC+3) التي تقبلها القاعدة لأي اسم؛ والتحويل الفعلي يثبت الوجود (pg_timezone_names بطيئة جداً).
  IF NEW.timezone !~ '^(UTC|Etc/GMT(\+([1-9]|1[0-2])|-([1-9]|1[0-4]))|[A-Z][A-Za-z]+(/[A-Za-z_-]+){1,2})$' THEN
    RAISE EXCEPTION 'unknown timezone' USING ERRCODE = '23514';
  END IF;
  BEGIN
    PERFORM now() AT TIME ZONE NEW.timezone;
  EXCEPTION WHEN invalid_parameter_value THEN
    RAISE EXCEPTION 'unknown timezone' USING ERRCODE = '23514';
  END;
  RETURN NEW;
END $$;

CREATE TABLE app.company_groups (
  id         uuid PRIMARY KEY,
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.companies (
  id            uuid PRIMARY KEY,
  group_id      uuid NOT NULL REFERENCES app.company_groups (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name          text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'read_only', 'suspended', 'archived')),
  base_currency text NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  timezone      text NOT NULL,
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX companies_group_idx ON app.companies (group_id, id);

CREATE TABLE app.activities (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code       text NOT NULL CHECK (code = btrim(code) AND char_length(code) BETWEEN 1 AND 32),
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  sector_key text NOT NULL CHECK (sector_key ~ '^[a-z][a-z0-9_]{1,39}$'),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX activities_code_key ON app.activities (company_id, lower(code));

CREATE TABLE app.branches (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code       text NOT NULL CHECK (code = btrim(code) AND char_length(code) BETWEEN 1 AND 32),
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  is_default boolean NOT NULL DEFAULT false,
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK (NOT is_default OR status = 'active')
);
CREATE UNIQUE INDEX branches_code_key ON app.branches (company_id, lower(code));
CREATE UNIQUE INDEX branches_one_default ON app.branches (company_id) WHERE is_default;

CREATE TABLE app.branch_activities (
  company_id  uuid NOT NULL,
  branch_id   uuid NOT NULL,
  activity_id uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, branch_id, activity_id),
  FOREIGN KEY (company_id, branch_id)   REFERENCES app.branches (company_id, id)   ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, activity_id) REFERENCES app.activities (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX branch_activities_activity_idx ON app.branch_activities (company_id, activity_id, branch_id);

CREATE TABLE app.warehouses (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  home_branch_id uuid NOT NULL,
  code           text NOT NULL CHECK (code = btrim(code) AND char_length(code) BETWEEN 1 AND 32),
  name           text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  kind           text NOT NULL CHECK (kind IN ('sales', 'central', 'transit', 'quarantine', 'damaged')),
  is_sellable    boolean NOT NULL GENERATED ALWAYS AS (kind IN ('sales', 'central')) STORED,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version        integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, id, is_sellable),
  FOREIGN KEY (company_id, home_branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX warehouses_code_key ON app.warehouses (company_id, lower(code));
CREATE INDEX warehouses_home_branch_idx ON app.warehouses (company_id, home_branch_id, id);

-- sellable ثابتة true: المفتاح الأجنبي يمنع البيع من مخزن غير بيعي ويمنع تحويل نوعه وهو مربوط.
CREATE TABLE app.branch_warehouses (
  company_id   uuid NOT NULL,
  branch_id    uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  priority     smallint NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 1000),
  sellable     boolean NOT NULL DEFAULT true CHECK (sellable),
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, branch_id, warehouse_id),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id, sellable)
    REFERENCES app.warehouses (company_id, id, is_sellable) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX branch_warehouses_warehouse_idx ON app.branch_warehouses (company_id, warehouse_id, sellable, branch_id);

CREATE TABLE app.pos_registers (
  id                   uuid PRIMARY KEY,
  company_id           uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  branch_id            uuid NOT NULL,
  default_warehouse_id uuid NOT NULL,
  code                 text NOT NULL CHECK (code = btrim(code) AND char_length(code) BETWEEN 1 AND 32),
  name                 text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version              integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, branch_id, default_warehouse_id)
    REFERENCES app.branch_warehouses (company_id, branch_id, warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX pos_registers_code_key ON app.pos_registers (company_id, lower(code));
CREATE INDEX pos_registers_branch_idx ON app.pos_registers (company_id, branch_id, default_warehouse_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_groups','companies','activities','branches','warehouses','branch_warehouses','pos_registers'] LOOP
    EXECUTE format('CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.touch_row()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['activities','branches','warehouses','pos_registers'] LOOP
    EXECUTE format('CREATE TRIGGER t20_identity BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(''id'', ''company_id'', ''created_at'')', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['company_groups','companies'] LOOP
    EXECUTE format('CREATE TRIGGER t20_identity BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(''id'', ''created_at'')', t);
  END LOOP;
END $$;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.branch_warehouses FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'branch_id', 'warehouse_id', 'created_at');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.branch_activities FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'branch_id', 'activity_id', 'created_at');
CREATE TRIGGER t30_timezone BEFORE INSERT OR UPDATE OF timezone ON app.companies FOR EACH ROW
  EXECUTE FUNCTION app_private.check_timezone();
