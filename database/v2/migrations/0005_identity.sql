-- الهوية وكلمة المرور (R2-01 §4، R2-06 §4، R3-02 §4–6).
SET LOCAL ROLE qayd_auth;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

SET LOCAL ROLE qayd_owner;
GRANT USAGE, CREATE ON SCHEMA app, app_private TO qayd_auth;

-- UUIDv7 لصفوف تنشئها دوال القاعدة نفسها.
CREATE FUNCTION app_private.new_id() RETURNS uuid
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid())
    PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
    FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid
$$;
GRANT EXECUTE ON FUNCTION app_private.new_id() TO qayd_auth;

CREATE TABLE app.users (
  id           uuid PRIMARY KEY,
  display_name text NOT NULL CHECK (display_name = btrim(display_name) AND char_length(display_name) BETWEEN 1 AND 120),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.users FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.users FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('id', 'created_at');

-- subject يصل مطبَّعاً من التطبيق (NFKC، صغير، مشذّب).
CREATE TABLE app.user_identities (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  provider    text NOT NULL CHECK (provider IN ('email')),
  subject     text NOT NULL CHECK (subject = lower(btrim(subject)) AND char_length(subject) BETWEEN 3 AND 254 AND subject ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  verified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);
CREATE INDEX user_identities_user_idx ON app.user_identities (user_id);

-- verifier = SHA-256(ناتج KDF): القيمة المخزنة لا تصلح للدخول.
CREATE TABLE app.password_credentials (
  user_id     uuid PRIMARY KEY REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  scheme      text NOT NULL CHECK (scheme IN ('argon2id', 'scrypt_argon2id')),
  salt        bytea NOT NULL CHECK (octet_length(salt) = 16),
  legacy_salt text,
  memory_kib  integer NOT NULL CHECK (memory_kib BETWEEN 64 AND 1048576),
  passes      smallint NOT NULL CHECK (passes BETWEEN 1 AND 20),
  parallelism smallint NOT NULL CHECK (parallelism BETWEEN 1 AND 16),
  pepper_kid  smallint NOT NULL CHECK (pepper_kid > 0),
  verifier    bytea NOT NULL CHECK (octet_length(verifier) = 32),
  changed_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((scheme = 'scrypt_argon2id') = (legacy_salt IS NOT NULL))
);
CREATE INDEX password_credentials_legacy_idx ON app.password_credentials (user_id) WHERE scheme = 'scrypt_argon2id';

CREATE TABLE app.email_tokens (
  id         uuid PRIMARY KEY,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  purpose    text NOT NULL CHECK (purpose IN ('verify', 'reset')),
  user_id    uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  contact    text NOT NULL CHECK (char_length(contact) BETWEEN 3 AND 254),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  CHECK ((purpose = 'reset') = (user_id IS NOT NULL))
);
CREATE UNIQUE INDEX email_tokens_one_open ON app.email_tokens (purpose, contact) WHERE used_at IS NULL;
CREATE INDEX email_tokens_user_idx ON app.email_tokens (user_id) WHERE user_id IS NOT NULL;
