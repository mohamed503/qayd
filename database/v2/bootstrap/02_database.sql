-- إعداد كل قاعدة qayd_v2* (R3-01 §4). يشغّله مدير العنقود، وقابل للإعادة.
DO $$
DECLARE d text := current_database();
BEGIN
  IF d !~ '^qayd_v2' THEN
    RAISE EXCEPTION 'refusing to bootstrap database %', d;
  END IF;
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', d);
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO qayd_migrator, qayd_app, qayd_worker, qayd_backup', d);
  EXECUTE format('GRANT CREATE ON DATABASE %I TO qayd_owner, qayd_context', d);
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA IF NOT EXISTS ext;
CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA ext;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA ext;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ext FROM PUBLIC;
GRANT USAGE ON SCHEMA ext TO qayd_context, qayd_owner;
GRANT EXECUTE ON FUNCTION ext.hmac(bytea, bytea, text), ext.gen_random_bytes(integer) TO qayd_context;
