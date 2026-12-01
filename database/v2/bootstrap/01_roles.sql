-- أدوار العنقود (R3-01 §4). يشغّلها مدير العنقود مرة، وقابل للإعادة.
-- بلا كلمات مرور: تُضبط خارج Git.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['qayd_owner','qayd_context','qayd_auth','qayd_authz','qayd_migrator','qayd_app','qayd_worker','qayd_backup','qayd_support'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I', r);
    END IF;
    EXECUTE format('ALTER ROLE %I NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOLOGIN NOINHERIT', r);
  END LOOP;
END $$;

ALTER ROLE qayd_migrator LOGIN;
ALTER ROLE qayd_app      LOGIN CONNECTION LIMIT 30;
ALTER ROLE qayd_worker   LOGIN;
-- G3: بلا BYPASSRLS تخرج النسخة فارغة بنجاح كاذب.
ALTER ROLE qayd_backup   LOGIN BYPASSRLS;

GRANT qayd_owner   TO qayd_migrator WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
GRANT qayd_context TO qayd_migrator WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
GRANT qayd_auth    TO qayd_migrator WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
GRANT qayd_authz   TO qayd_migrator WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;

ALTER ROLE qayd_app SET lock_timeout = '2s';
ALTER ROLE qayd_app SET statement_timeout = '5s';
ALTER ROLE qayd_app SET idle_in_transaction_session_timeout = '10s';
-- G6: رمز الجلسة وسيط؛ لا يُكتب في سجل القاعدة.
ALTER ROLE qayd_app SET log_parameter_max_length = 0;
ALTER ROLE qayd_app SET log_parameter_max_length_on_error = 0;
