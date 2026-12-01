-- عقد R3-1 على الجداول الحقيقية (R3-02 §4): أعمدة محددة لـ qayd_context.
SET LOCAL ROLE qayd_owner;
GRANT SELECT (id, user_id, token_hash, pending_mfa, expires_at, last_seen_at, revoked_at) ON app.sessions TO qayd_context;
GRANT SELECT (id, status) ON app.users TO qayd_context;
GRANT SELECT (company_id, user_id, status) ON app.company_memberships TO qayd_context;
CREATE POLICY context_bootstrap ON app.sessions FOR SELECT TO qayd_context USING (true);
CREATE POLICY context_bootstrap ON app.users FOR SELECT TO qayd_context USING (true);
CREATE POLICY context_bootstrap ON app.company_memberships FOR SELECT TO qayd_context USING (true);

SET LOCAL ROLE qayd_context;
CREATE OR REPLACE FUNCTION app_private.resolve_session(p_token bytea) RETURNS TABLE (user_id uuid, session_id uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT s.user_id, s.id FROM app.sessions s JOIN app.users u ON u.id = s.user_id AND u.status = 'active'
  WHERE s.token_hash = sha256(p_token) AND NOT s.pending_mfa
    AND app_private.session_live(s.revoked_at, s.expires_at, s.last_seen_at);
END $$;

CREATE OR REPLACE FUNCTION app_private.membership_active(p_company uuid, p_user uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM app.company_memberships m
    WHERE m.company_id = p_company AND m.user_id = p_user AND m.status = 'active');
END $$;
