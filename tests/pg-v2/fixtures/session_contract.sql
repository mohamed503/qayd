-- بديل اختباري لعقد R3-2. قواعد مؤقتة فقط؛ ممنوع في database/v2 (T16).
CREATE SCHEMA test_fixture;
CREATE TABLE test_fixture.sessions (token_hash bytea PRIMARY KEY, user_id uuid, session_id uuid, revoked boolean);
CREATE TABLE test_fixture.memberships (company_id uuid, user_id uuid, active boolean, PRIMARY KEY (company_id, user_id));
GRANT USAGE ON SCHEMA test_fixture TO qayd_context;
GRANT SELECT ON ALL TABLES IN SCHEMA test_fixture TO qayd_context;

SET ROLE qayd_context;
CREATE OR REPLACE FUNCTION app_private.resolve_session(p_token bytea) RETURNS TABLE (user_id uuid, session_id uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT s.user_id, s.session_id FROM test_fixture.sessions s
    WHERE s.token_hash = sha256(p_token) AND NOT s.revoked;
END $$;
CREATE OR REPLACE FUNCTION app_private.membership_active(p_company uuid, p_user uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM test_fixture.memberships m
    WHERE m.company_id = p_company AND m.user_id = p_user AND m.active);
END $$;
RESET ROLE;
