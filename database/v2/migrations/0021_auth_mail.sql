-- بريد الدخول والدعوة عبر outbox (R3-02 H4، R3-04 L6): الرسالة تُصف في معاملة سببها، وتُبنى وقت الإرسال، ورمزها يولد في العامل.
SET LOCAL ROLE qayd_auth;

-- المكان الوحيد الذي يسجل حدث الحساب هو الذي يصف رسالته: لا إشعار بلا حدث ولا حدث ينسى إشعاره.
CREATE OR REPLACE FUNCTION app_private.log_security(p_user uuid, p_session uuid, p_kind text) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_id uuid := app_private.new_id();
  v_topic text := CASE p_kind
    WHEN 'login_attack_alert' THEN 'mail.attack'
    WHEN 'password_changed' THEN 'mail.changed'
    WHEN 'password_reset' THEN 'mail.changed'
    WHEN 'mfa_enabled' THEN 'mail.mfa_on'
    WHEN 'mfa_disabled' THEN 'mail.mfa_off'
    WHEN 'mfa_reset_requested' THEN 'mail.mfa_reset'
    WHEN 'mfa_reset_confirmed' THEN 'mail.mfa_reset_on' END;
BEGIN
  INSERT INTO app.security_events (id, user_id, session_id, kind) VALUES (v_id, p_user, p_session, p_kind);
  IF v_topic IS NOT NULL THEN
    -- إشعار أمني لا ينتظر إشعاراً قبله متعثراً: مفتاح لكل حدث.
    PERFORM app_private.enqueue(NULL, v_topic, 'event:' || v_id, p_user, NULL);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app.auth_request_email(p_purpose text, p_email text, p_token_hash bytea, p_to_key bytea) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_user uuid := app_private.identity_user(p_email);
  v_active boolean := coalesce((SELECT status = 'active' FROM app.users WHERE id = v_user), false);
  v_id uuid;
  send text;
BEGIN
  -- سقف العنوان البريدي صامت: رد مختلف يكشف أنه مطلوب سابقاً.
  IF app_private.window_hit('mail_to', p_to_key, 5, interval '1 hour') > 0 THEN
    RETURN 'none';
  END IF;
  send := CASE WHEN p_purpose = 'verify' AND v_user IS NULL THEN 'verify'
               WHEN p_purpose = 'verify' AND v_active THEN 'exists'
               WHEN p_purpose = 'reset' AND v_active THEN 'reset'
               ELSE 'none' END;
  IF send = 'exists' THEN
    PERFORM app_private.enqueue(NULL, 'mail.exists', 'event:' || app_private.new_id(), v_user, NULL);
  END IF;
  IF send NOT IN ('verify', 'reset') THEN
    RETURN send;
  END IF;
  INSERT INTO app.email_tokens AS t (id, token_hash, purpose, user_id, contact, expires_at)
  VALUES (app_private.new_id(), p_token_hash, p_purpose, CASE WHEN send = 'reset' THEN v_user END, p_email,
          now() + CASE WHEN send = 'reset' THEN interval '15 minutes' ELSE interval '24 hours' END)
  ON CONFLICT (purpose, contact) WHERE used_at IS NULL
  DO UPDATE SET token_hash = excluded.token_hash, user_id = excluded.user_id, created_at = now(), expires_at = excluded.expires_at
  RETURNING t.id INTO v_id;
  PERFORM app_private.enqueue(NULL, 'mail.' || send, 'token:' || v_id, v_id, NULL);
  RETURN send;
END $$;

-- لحظة الإرسال: يُفحص أنها ما زالت لازمة، وتُثبت بصمة الرمز الجديد، ويُعاد العنوان. contact فارغ = تُلغى الرسالة.
CREATE FUNCTION app.worker_mail_prepare(p_id uuid, p_lease uuid, p_hash bytea, p_hash2 bytea, OUT contact text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE o app.outbox;
BEGIN
  SELECT * INTO o FROM app.outbox x WHERE x.id = p_id AND x.lease_id = p_lease AND x.status = 'pending';
  IF o.id IS NULL OR octet_length(p_hash) IS DISTINCT FROM 32 OR octet_length(p_hash2) IS DISTINCT FROM 32 THEN
    RETURN;
  END IF;
  IF o.topic IN ('mail.verify', 'mail.reset') THEN
    -- إعادة المحاولة لا تمد عمر طلب قديم: ساعة للاستعادة ويوم للتأكيد من الطلب.
    IF o.created_at > now() - (CASE o.topic WHEN 'mail.reset' THEN interval '1 hour' ELSE interval '24 hours' END) THEN
      UPDATE app.email_tokens t SET token_hash = p_hash, created_at = now(),
        expires_at = now() + CASE o.topic WHEN 'mail.reset' THEN interval '15 minutes' ELSE interval '24 hours' END
      WHERE t.id = o.entity_id AND t.used_at IS NULL
        AND (t.user_id IS NULL OR EXISTS (SELECT 1 FROM app.users u WHERE u.id = t.user_id AND u.status = 'active'))
      RETURNING t.contact INTO contact;
    END IF;
  ELSIF o.topic = 'mail.invitation' THEN
    UPDATE app.invitations i SET token_hash = p_hash
    WHERE i.id = o.entity_id AND i.company_id = o.company_id AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
      AND EXISTS (SELECT 1 FROM app.companies c WHERE c.id = i.company_id AND c.status = 'active')
    RETURNING i.contact INTO contact;
    -- سقف العنوان الواحد من كل الشركات (المحاولة الأولى وحدها تُعدّ)
    IF contact IS NOT NULL AND o.attempts = 1 AND app_private.window_hit('mail_to', sha256(convert_to('invitation|' || contact, 'UTF8')), 5, interval '1 hour') > 0 THEN
      contact := NULL;
    END IF;
  ELSE
    IF o.topic = 'mail.mfa_reset' THEN
      UPDATE app.mfa_reset_requests r SET confirm_hash = p_hash, cancel_hash = p_hash2
      WHERE r.user_id = o.entity_id AND r.closed_at IS NULL AND r.effective_at IS NULL AND r.requested_at > now() - interval '24 hours';
      IF NOT FOUND THEN
        RETURN;
      END IF;
    END IF;
    SELECT i.subject INTO contact FROM app.user_identities i JOIN app.users u ON u.id = i.user_id AND u.status = 'active'
    WHERE i.user_id = o.entity_id AND i.provider = 'email';
  END IF;
END $$;

CREATE FUNCTION app.worker_purge_auth() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$ SELECT app_private.purge_auth() $$;
GRANT EXECUTE ON FUNCTION app.worker_mail_prepare(uuid, uuid, bytea, bytea), app.worker_purge_auth() TO qayd_worker;

CREATE OR REPLACE FUNCTION app_private.post_restore() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.sessions SET revoked_at = now(), revoke_reason = 'restore' WHERE revoked_at IS NULL;
  DELETE FROM app.login_devices;
  UPDATE app.email_tokens SET used_at = now() WHERE used_at IS NULL;
  DELETE FROM app.mfa_recovery_codes;
  UPDATE app.mfa_reset_requests SET closed_at = now(), outcome = 'cancelled' WHERE closed_at IS NULL;
  UPDATE app.invitations SET revoked_at = now() WHERE used_at IS NULL AND revoked_at IS NULL;
  UPDATE app.ownership_offers SET cancelled_at = now() WHERE accepted_at IS NULL AND cancelled_at IS NULL;
  UPDATE app.company_transfers SET status = 'cancelled', closed_at = now() WHERE status = 'pending';
  PERFORM app_private.ops_post_restore();
END $$;
