-- السياق الموقّع (R2-06 §6، R3-01 §7).
SET LOCAL ROLE qayd_context;

-- ينشئ مخزن المفتاح ومفتاحاً نشطاً إن غابا (تثبيت أول، أو بعد استعادة نسخة لا تحوي المفتاح).
CREATE FUNCTION app_private.ensure_context_key() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  CREATE SCHEMA IF NOT EXISTS app_secret;
  CREATE TABLE IF NOT EXISTS app_secret.context_keys (
    kid        integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    secret     bytea NOT NULL CHECK (octet_length(secret) = 32),
    active     boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    retired_at timestamptz,
    CHECK (active = (retired_at IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS context_keys_one_active ON app_secret.context_keys (active) WHERE active;
  INSERT INTO app_secret.context_keys (secret, active)
  SELECT ext.gen_random_bytes(32), true
  WHERE NOT EXISTS (SELECT 1 FROM app_secret.context_keys WHERE active);
END $$;

-- القديم يتحقق ولا يوقّع، حتى يُزال بعد دقيقة.
CREATE FUNCTION app_private.rotate_context_key() RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE new_kid integer;
BEGIN
  UPDATE app_secret.context_keys SET active = false, retired_at = clock_timestamp() WHERE active;
  INSERT INTO app_secret.context_keys (secret, active) VALUES (ext.gen_random_bytes(32), true) RETURNING kid INTO new_kid;
  RETURN new_kid;
END $$;

CREATE FUNCTION app_private.purge_context_keys() RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE n integer;
BEGIN
  DELETE FROM app_secret.context_keys WHERE retired_at < clock_timestamp() - interval '1 minute';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

SELECT app_private.ensure_context_key();

-- مربوط بعملية الاتصال ووقت بدء المعاملة (لا xid: يعمل على نسخة القراءة ولا يستهلك رقماً).
CREATE FUNCTION app_private.context_mac(p_message text, p_kid integer) RETURNS text
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_secret bytea;
BEGIN
  SELECT secret INTO v_secret FROM app_secret.context_keys WHERE kid = p_kid;
  IF v_secret IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN encode(ext.hmac(
    convert_to(p_message || '|' || pg_backend_pid()::text || '|'
      || ((extract(epoch FROM transaction_timestamp()) * 1000000)::bigint)::text, 'UTF8'),
    v_secret, 'sha256'), 'hex');
END $$;

CREATE FUNCTION app_private.sign_context(p_company uuid, p_user uuid, p_session uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_kid integer;
  v_message text;
BEGIN
  SELECT kid INTO v_kid FROM app_secret.context_keys WHERE active;
  IF v_kid IS NULL OR p_company IS NULL OR p_user IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000';
  END IF;
  v_message := concat_ws('|', 'v1', v_kid, p_company, p_user, p_session);
  PERFORM set_config('app.ctx', v_message || '|' || app_private.context_mac(v_message, v_kid), true);
END $$;

-- NULL لأي شيء غير موقّع صحيحاً؛ لا خطأ ولا تحويل نوع قبل التحقق.
CREATE FUNCTION app_private.read_context() RETURNS text[]
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_raw text := current_setting('app.ctx', true);
  p text[];
  v_mac text;
BEGIN
  IF v_raw IS NULL OR length(v_raw) NOT BETWEEN 1 AND 300 THEN
    RETURN NULL;
  END IF;
  p := string_to_array(v_raw, '|');
  IF cardinality(p) <> 6 OR p[1] <> 'v1' OR p[2] !~ '^[0-9]{1,9}$' THEN
    RETURN NULL;
  END IF;
  v_mac := app_private.context_mac(array_to_string(p[1:5], '|'), p[2]::integer);
  IF v_mac IS NULL OR v_mac <> p[6] THEN
    RETURN NULL;
  END IF;
  RETURN p[3:5];
END $$;

-- عقد R3-2: مغلق حتى تُبنى الجلسات والعضويات. R3-2 يستبدل الجسمين بالتوقيع نفسه.
CREATE FUNCTION app_private.resolve_session(p_token bytea) RETURNS TABLE (user_id uuid, session_id uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN;
END $$;

CREATE FUNCTION app_private.membership_active(p_company uuid, p_user uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN false;
END $$;

-- خروج واحد لكل فشل: النص والرمز والسطر نفسه، فلا يُعرف هل الشركة موجودة.
CREATE FUNCTION app.begin_context(p_token bytea, p_company uuid,
  OUT user_id uuid, OUT session_id uuid, OUT company_status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_user uuid;
  v_session uuid;
  v_status text;
  v_member boolean;
  v_current text[] := app_private.read_context();
BEGIN
  IF octet_length(p_token) = 32 THEN
    SELECT s.user_id, s.session_id INTO v_user, v_session FROM app_private.resolve_session(p_token) s;
  END IF;
  v_member := app_private.membership_active(p_company, v_user);
  SELECT c.status INTO v_status FROM app.companies c WHERE c.id = p_company;

  IF v_user IS NULL OR v_session IS NULL
     OR v_member IS NOT TRUE
     OR v_status IS NULL OR v_status NOT IN ('active', 'read_only')
     OR (v_current IS NOT NULL AND v_current[1:2] IS DISTINCT FROM ARRAY[p_company::text, v_user::text])
     OR NOT EXISTS (SELECT 1 FROM app_secret.context_keys WHERE active)
  THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000';
  END IF;

  PERFORM app_private.sign_context(p_company, v_user, v_session);
  user_id := v_user;
  session_id := v_session;
  company_status := v_status;
END $$;

CREATE FUNCTION app.company_id() RETURNS uuid
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN (app_private.read_context())[1]::uuid;
END $$;

CREATE FUNCTION app.user_id() RETURNS uuid
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN (app_private.read_context())[2]::uuid;
END $$;

CREATE FUNCTION app.session_id() RETURNS uuid
LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN (app_private.read_context())[3]::uuid;
END $$;

GRANT EXECUTE ON FUNCTION app.begin_context(bytea, uuid) TO qayd_app;
GRANT EXECUTE ON FUNCTION app.company_id(), app.user_id(), app.session_id() TO qayd_app, qayd_owner;
