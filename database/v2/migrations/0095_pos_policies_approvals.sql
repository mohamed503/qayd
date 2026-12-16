-- R6-5 (3/5): سياسات أفعال الكاشير لكل دور، ورمز موافقة لحظي لمرة واحدة مدته 120 ثانية مربوط ببصمة السياق.
-- الصف الغائب يأخذ قيمة القالب (pos_policy_default). الموافق غير الطالب، وسقفه يغطي القيمة.
-- إصدار الرمز: من جلسة المشرف الكاملة (pos.issue_approval، الرمز يعود له فيمليه) أو بـPIN المشرف على جهاز الكاشير نفسه.
SET LOCAL ROLE qayd_owner;

CREATE FUNCTION app_private.pos_actions() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT '{line_discount,invoice_discount,manual_price,below_cost,void_cart,open_drawer,reprint,close_difference,cash_move,credit_over_limit,return_without_invoice}'::text[]
$$;

-- 1. السياسات ----------------------------------------------------------------------------------------------------
CREATE TABLE app.pos_action_policies (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  role_id    uuid NOT NULL REFERENCES app.roles (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  action     text NOT NULL CHECK (action = ANY (app_private.pos_actions())),
  mode       text NOT NULL CHECK (mode IN ('allow', 'deny', 'cap', 'approval')),
  cap        numeric(18,3) CHECK (cap >= 0),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, role_id, action),
  CHECK ((mode = 'cap') = (cap IS NOT NULL))
);
CREATE INDEX pos_action_policies_role_idx ON app.pos_action_policies (role_id);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.pos_action_policies FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.pos_action_policies FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'role_id', 'action', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.pos_action_policies FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.pos_action_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pos_action_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.pos_action_policies FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- القالب: المدير يُسمح له، والكاشير يحتاج موافقة للخصم والسعر اليدوي والبيع تحت التكلفة وفتح الدرج وفرق الإقفال،
-- وحركة النقد حتى 500، وإلغاء السلة وإعادة الطباعة مسموحان. غيرهما من الأدوار: موافقة.
CREATE FUNCTION app_private.pos_policy_default(p_role_key text, p_action text, OUT mode text, OUT cap numeric)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN p_role_key IN ('owner', 'company_manager', 'branch_manager') THEN 'allow'
    WHEN p_role_key = 'cashier' AND p_action IN ('void_cart', 'reprint') THEN 'allow'
    WHEN p_role_key = 'cashier' AND p_action = 'cash_move' THEN 'cap'
    ELSE 'approval' END,
    CASE WHEN p_role_key = 'cashier' AND p_action = 'cash_move' THEN 500.000 END
$$;

-- سياسة المستخدم على نقطة البيع: مجموع أدواره الفعالة التي تغطيها. allow > cap (الأكبر) > approval > deny؛ المالك allow.
CREATE FUNCTION app_private.pos_policy_for(p_user uuid, p_register uuid, p_action text, OUT mode text, OUT cap numeric)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_member uuid;
  v_branch uuid;
BEGIN
  SELECT m.id INTO v_member FROM app.company_memberships m WHERE m.company_id = c AND m.user_id = p_user AND m.status = 'active';
  IF v_member IS NULL THEN
    mode := 'deny';
    RETURN;
  END IF;
  IF app_private.is_owner_member(c, v_member) THEN
    mode := 'allow';
    RETURN;
  END IF;
  SELECT r.branch_id INTO v_branch FROM app.pos_registers r WHERE r.company_id = c AND r.id = p_register;
  SELECT CASE WHEN bool_or(z.mode = 'allow') THEN 'allow' WHEN bool_or(z.mode = 'cap') THEN 'cap' WHEN bool_or(z.mode = 'approval') THEN 'approval' ELSE 'deny' END,
    max(z.cap) FILTER (WHERE z.mode = 'cap')
  INTO mode, cap
  FROM (
    SELECT coalesce(p.mode, d.mode) AS mode, CASE WHEN p.role_id IS NOT NULL THEN p.cap ELSE d.cap END AS cap
    FROM app.role_grants g
    JOIN app.roles r ON r.id = g.role_id AND r.status = 'active'
    LEFT JOIN app.pos_action_policies p ON p.company_id = c AND p.role_id = g.role_id AND p.action = p_action
    CROSS JOIN LATERAL app_private.pos_policy_default(r.key, p_action) d
    WHERE g.company_id = c AND g.membership_id = v_member AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
      AND (g.register_id IS NULL OR g.register_id = p_register) AND (g.branch_id IS NULL OR g.branch_id = v_branch)) z;
  mode := coalesce(mode, 'deny');
END $$;

-- 2. رموز الموافقة -------------------------------------------------------------------------------------------------
CREATE TABLE app.pos_approval_tokens (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  register_id    uuid NOT NULL,
  shift_id       uuid,
  action         text NOT NULL CHECK (action = ANY (app_private.pos_actions() || '{opening_difference}'::text[])),
  value          numeric(18,3) NOT NULL CHECK (value >= 0),
  fingerprint    bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
  requested_by   uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  code_hash      bytea CHECK (octet_length(code_hash) = 32),
  approved_by    uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  via            text CHECK (via IN ('pin', 'code')),
  issued_at      timestamptz,
  expires_at     timestamptz,
  used_at        timestamptz,
  used_operation uuid,
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, register_id) REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((code_hash IS NULL) = (approved_by IS NULL) AND (approved_by IS NULL) = (issued_at IS NULL) AND (issued_at IS NULL) = (expires_at IS NULL) AND (issued_at IS NULL) = (via IS NULL)),
  CHECK (expires_at IS NULL OR expires_at = issued_at + interval '120 seconds'),
  CHECK (approved_by IS DISTINCT FROM requested_by),
  CHECK (used_at IS NULL OR issued_at IS NOT NULL)
);
CREATE INDEX pos_approval_tokens_register_idx ON app.pos_approval_tokens (company_id, register_id);
CREATE INDEX pos_approval_tokens_requested_idx ON app.pos_approval_tokens (requested_by);
CREATE INDEX pos_approval_tokens_approved_idx ON app.pos_approval_tokens (approved_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.pos_approval_tokens FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.pos_approval_tokens FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'register_id', 'shift_id', 'action', 'value', 'fingerprint', 'requested_by', 'requested_at', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.pos_approval_tokens FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.pos_approval_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pos_approval_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.pos_approval_tokens FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- البصمة: sha256 لأجزاء مرتبة بفاصل ثابت (القيمة الفارغة رمز ∅ لا نص فارغ).
CREATE FUNCTION app_private.pos_fp(VARIADIC p text[]) RETURNS bytea
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT sha256(convert_to(array_to_string(p, '|', '∅'), 'UTF8')) $$;

-- بصمة السلة: الشركة ونقطة البيع والوردية والزبون وخصم الفاتورة والسطور مرتبة (متغير:وحدة:كمية:سعر:مصدر:خصم).
CREATE FUNCTION app.pos_cart_fingerprint(p_company uuid, p_register uuid, p_shift uuid, p_customer uuid, p_discount numeric, p_lines jsonb) RETURNS bytea
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.pos_fp('cart', p_company::text, p_register::text, p_shift::text, p_customer::text, trim_scale(coalesce(p_discount, 0))::text,
    (SELECT coalesce(string_agg(x.line, ';' ORDER BY x.line), '') FROM (
      SELECT concat_ws(':', l ->> 'variant', coalesce(l ->> 'unit', 'base'), trim_scale((l ->> 'qty')::numeric), trim_scale((l ->> 'price')::numeric),
        coalesce(l ->> 'source', ''), trim_scale(coalesce((l ->> 'discount')::numeric, 0))) AS line
      FROM jsonb_array_elements(coalesce(p_lines, '[]')) l) x))
$$;
GRANT EXECUTE ON FUNCTION app.pos_cart_fingerprint(uuid, uuid, uuid, uuid, numeric, jsonb) TO qayd_app;

-- سقف الموافق للفعل: الخصم بالنسبة، والفروق بالمال؛ غيرهما بلا سقف. الحد الصفري من الدور يعني «من الإعدادات».
CREATE FUNCTION app_private.pos_approver_cap(p_action text, p_branch uuid, p_register uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s app.pos_settings := app_private.pos_settings_of(app.company_id());
  v numeric;
BEGIN
  IF p_action IN ('line_discount', 'invoice_discount') THEN
    v := app_private.effective_limit('pos.approve_discount_max_pct', p_branch, NULL, p_register);
    RETURN CASE WHEN v > 0 THEN v ELSE s.approve_discount_max_pct END;
  ELSIF p_action IN ('close_difference', 'opening_difference') THEN
    v := app_private.effective_limit('pos.approve_cash_difference_max', p_branch, NULL, p_register);
    RETURN CASE WHEN v > 0 THEN v ELSE s.approve_cash_difference_max END;
  END IF;
  RETURN 'Infinity';
END $$;

-- 3. الإصدار: المشرف في السياق الحالي (جلسته أو PIN على الجهاز). الرمز لا يُخزَّن، بل بصمته مع رقم الطلب.
CREATE FUNCTION app_private.pos_issue_approval_core(p_request uuid, p_code_hash bytea, p_via text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  t app.pos_approval_tokens;
  v_branch uuid;
BEGIN
  SELECT * INTO t FROM app.pos_approval_tokens x WHERE x.company_id = c AND x.id = p_request FOR UPDATE;
  IF t.id IS NULL THEN
    PERFORM app_private.require_any('pos.approve');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT r.branch_id INTO v_branch FROM app.pos_registers r WHERE r.company_id = c AND r.id = t.register_id;
  PERFORM app_private.require('pos.approve', v_branch, NULL, t.register_id);
  IF t.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'approval used' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_USED';
  ELSIF t.code_hash IS NOT NULL THEN
    RAISE EXCEPTION 'approval issued' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_ISSUED';
  ELSIF t.requested_at < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'approval expired' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_EXPIRED';
  ELSIF t.requested_by = app.user_id() THEN
    RAISE EXCEPTION 'self approval' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_SELF';
  ELSIF t.value > app_private.pos_approver_cap(t.action, v_branch, t.register_id) THEN
    RAISE EXCEPTION 'over approver cap' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_OVER_CAP';
  END IF;
  IF octet_length(p_code_hash) IS DISTINCT FROM 32 THEN
    PERFORM app_private.invalid('codeHash');
  END IF;
  UPDATE app.pos_approval_tokens x SET code_hash = p_code_hash, approved_by = app.user_id(), via = p_via, issued_at = now(), expires_at = now() + interval '120 seconds'
  WHERE x.company_id = c AND x.id = t.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_approval_issued', t.id);
  RETURN app_private.res('pos_approval_token', t.id, 1);
END $$;
GRANT EXECUTE ON FUNCTION app_private.pos_issue_approval_core(uuid, bytea, text) TO qayd_auth;

CREATE FUNCTION app_private.do_pos_issue_approval(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF app_private.operator_register() IS NOT NULL THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  RETURN app_private.pos_issue_approval_core((p ->> 'request')::uuid, decode(p ->> 'codeHash', 'hex'), 'code');
END $$;

-- 4. الاستهلاك داخل الأمر المحمي: مرة واحدة، قبل انتهائه، للطالب نفسه، للفعل نفسه، لنقطة البيع والبصمة نفسيهما، وقيمة لا تزيد.
CREATE FUNCTION app_private.consume_approval(p_approval jsonb, p_action text, p_value numeric, p_fp bytea, p_register uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  t app.pos_approval_tokens;
  v_code text := p_approval ->> 'code';
BEGIN
  IF jsonb_typeof(p_approval) IS DISTINCT FROM 'object' OR coalesce(p_approval ->> 'request', '') !~ '^[0-9a-f-]{36}$' OR coalesce(v_code, '') !~ '^[0-9]{6}$' THEN
    PERFORM app_private.invalid('approval');
  END IF;
  SELECT * INTO t FROM app.pos_approval_tokens x WHERE x.company_id = c AND x.id = (p_approval ->> 'request')::uuid FOR UPDATE;
  IF t.id IS NULL OR t.requested_by <> app.user_id() OR t.action <> p_action THEN
    RAISE EXCEPTION 'approval invalid' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_INVALID';
  ELSIF t.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'approval used' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_USED';
  ELSIF t.code_hash IS NULL THEN
    RAISE EXCEPTION 'approval pending' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_PENDING';
  ELSIF t.expires_at <= now() THEN
    RAISE EXCEPTION 'approval expired' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_EXPIRED';
  ELSIF sha256(convert_to('pos-approval|' || t.id::text || '|' || v_code, 'UTF8')) <> t.code_hash THEN
    RAISE EXCEPTION 'approval invalid' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_INVALID';
  ELSIF t.register_id <> p_register OR t.fingerprint <> p_fp OR p_value > t.value THEN
    RAISE EXCEPTION 'approval context changed' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_CART_CHANGED';
  END IF;
  UPDATE app.pos_approval_tokens x SET used_at = now(), used_operation = nullif(current_setting('app.op', true), '')::uuid
  WHERE x.company_id = c AND x.id = t.id;
  RETURN t.id;
END $$;

-- البوابة: السياسة أولاً، ثم الرمز حين يلزم.
CREATE FUNCTION app_private.pos_gate(p_action text, p_value numeric, p_fp bytea, p_approval jsonb, p_register uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE pol record;
BEGIN
  SELECT * INTO pol FROM app_private.pos_policy_for(app.user_id(), p_register, p_action);
  IF pol.mode = 'allow' OR (pol.mode = 'cap' AND p_value <= pol.cap) THEN
    RETURN NULL;
  ELSIF pol.mode = 'deny' THEN
    RAISE EXCEPTION 'policy denied' USING ERRCODE = 'QDSTA', DETAIL = 'POLICY_DENIED';
  ELSIF p_approval IS NULL OR jsonb_typeof(p_approval) = 'null' THEN
    RAISE EXCEPTION 'approval required' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_REQUIRED';
  END IF;
  RETURN app_private.consume_approval(p_approval, p_action, p_value, p_fp, p_register);
END $$;

-- 5. PIN المشرف على جهاز الكاشير: تحقق كـ pin_complete بلا جلسة مشغّل، ثم الإصدار في سياق المشرف.
-- الخطأ بعد PIN صحيح لا يُلغي تصفير المحاولات: يُعاد سببه في reason.
SET LOCAL ROLE qayd_auth;
CREATE FUNCTION app.pos_pin_approve(p_pos bytea, p_operator bytea, p_membership uuid, p_derived bytea, p_request uuid, p_code_hash bytea,
  OUT ok boolean, OUT locked boolean, OUT reason text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d record;
  o record;
  p app.member_pins;
  v_user uuid;
BEGIN
  ok := false;
  locked := false;
  SELECT * INTO d FROM app_private.live_device(p_pos);
  SELECT * INTO o FROM app_private.live_operator(d.session_id, d.company_id, d.register_id, p_operator);
  IF d.session_id IS NULL OR d.register_id IS NULL OR o.session_id IS NULL THEN
    reason := 'DEVICE';
    RETURN;
  END IF;
  PERFORM 1 FROM app.auth_throttle t WHERE t.kind = 'pin_device' AND t.key_hash = sha256(uuid_send(d.device_id)) FOR UPDATE;
  SELECT * INTO p FROM app.member_pins x WHERE x.company_id = d.company_id AND x.membership_id = p_membership FOR UPDATE;
  IF p.membership_id IS NULL OR p.pending = 0 THEN
    reason := 'NO_CHALLENGE';
    RETURN;
  END IF;
  v_user := app_private.operator_allowed(d.company_id, d.register_id, p_membership);
  IF v_user IS NOT NULL AND p.locked_at IS NULL AND octet_length(p_derived) = 32 AND sha256(p_derived) = p.verifier THEN
    UPDATE app.member_pins x SET attempts = 0, pending = 0 WHERE x.company_id = p.company_id AND x.membership_id = p.membership_id;
    DELETE FROM app.auth_throttle t WHERE t.kind = 'pin_device' AND t.key_hash = sha256(uuid_send(d.device_id));
    BEGIN
      PERFORM app_private.sign_context(d.company_id, v_user, d.session_id);
      PERFORM app_private.pos_issue_approval_core(p_request, p_code_hash, 'pin');
      ok := true;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS reason = PG_EXCEPTION_DETAIL;
      reason := CASE WHEN SQLSTATE = 'QDSTA' THEN reason WHEN SQLSTATE = 'P0002' THEN 'NOT_FOUND' ELSE 'FORBIDDEN' END;
    END;
    RETURN;
  END IF;
  UPDATE app.member_pins x SET pending = p.pending - 1,
    locked_at = CASE WHEN p.attempts >= 5 AND p.pending = 1 THEN now() ELSE x.locked_at END
  WHERE x.company_id = p.company_id AND x.membership_id = p.membership_id
  RETURNING x.locked_at IS NOT NULL INTO locked;
  reason := 'PIN';
END $$;
GRANT EXECUTE ON FUNCTION app.pos_pin_approve(bytea, bytea, uuid, bytea, uuid, bytea) TO qayd_app;
SET LOCAL ROLE qayd_owner;

-- 6. ضبط السياسة -------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_pos_set_policy(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.roles;
  v_cap numeric;
  v_ver integer;
BEGIN
  PERFORM app_private.require('pos.policies.manage');
  SELECT * INTO r FROM app.roles x WHERE x.id = (p ->> 'role')::uuid AND (x.company_id IS NULL OR x.company_id = c) AND x.status = 'active';
  IF r.id IS NULL OR r.key = 'owner' THEN
    PERFORM app_private.invalid('role');
  END IF;
  IF NOT (p ->> 'action') = ANY (app_private.pos_actions()) THEN
    PERFORM app_private.invalid('action');
  END IF;
  IF (p ->> 'mode') = 'cap' THEN
    v_cap := app_private.parse_amount(p -> 'cap', 'cap');
  ELSIF p ? 'cap' AND jsonb_typeof(p -> 'cap') <> 'null' THEN
    PERFORM app_private.invalid('cap');
  END IF;
  INSERT INTO app.pos_action_policies AS x (company_id, role_id, action, mode, cap) VALUES (c, r.id, p ->> 'action', p ->> 'mode', v_cap)
  ON CONFLICT (company_id, role_id, action) DO UPDATE SET mode = EXCLUDED.mode, cap = EXCLUDED.cap, version = x.version + 1
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_policy_set', r.id);
  RETURN app_private.res('pos_action_policy', r.id, v_ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('pos.set_policy', 1, 'company', 'do_pos_set_policy', 'pos.policies.manage', 'company', 'normal', false, false, false, 1, '{role,action,mode,cap}', true, NULL, NULL, '{}'),
  ('pos.issue_approval', 1, 'company', 'do_pos_issue_approval', 'pos.approve', 'entity', 'normal', false, false, false, 1, '{request,codeHash}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 7. القراءات -------------------------------------------------------------------------------------------------------
-- جدول السياسات لكل دور يحمل pos.sell (القالب أو صف الشركة).
CREATE FUNCTION app.list_pos_policies()
RETURNS TABLE (role_id uuid, role_key text, role_name text, action text, mode text, cap numeric, custom boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('pos.policies.manage');
  RETURN QUERY SELECT r.id, r.key, r.name, a.action, coalesce(p.mode, d.mode), CASE WHEN p.role_id IS NOT NULL THEN p.cap ELSE d.cap END, p.role_id IS NOT NULL
  FROM app.roles r
  CROSS JOIN unnest(app_private.pos_actions()) a (action)
  CROSS JOIN LATERAL app_private.pos_policy_default(r.key, a.action) d
  LEFT JOIN app.pos_action_policies p ON p.company_id = c AND p.role_id = r.id AND p.action = a.action
  WHERE (r.company_id IS NULL OR r.company_id = c) AND r.status = 'active' AND r.key <> 'owner'
    AND EXISTS (SELECT 1 FROM app.role_permissions rp WHERE rp.role_id = r.id AND rp.permission_key = 'pos.sell')
  ORDER BY r.key, array_position(app_private.pos_actions(), a.action);
END $$;
GRANT EXECUTE ON FUNCTION app.list_pos_policies() TO qayd_app;

-- سياساتي على نقطة بيع، وسقف خصمي = أصغر (حد دوري pos.discount_max_pct، وحد المتجر).
CREATE FUNCTION app.read_my_pos_policies(p_register uuid)
RETURNS TABLE (policies jsonb, discount_cap numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_reg uuid := coalesce(app_private.operator_register(), p_register);
  v_branch uuid;
BEGIN
  SELECT r.branch_id INTO v_branch FROM app.pos_registers r WHERE r.company_id = c AND r.id = v_reg;
  IF v_branch IS NULL THEN
    PERFORM app_private.require_any('pos.sell');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT app_private.can('pos.sell', v_branch, NULL, v_reg) AND NOT app_private.can('pos.view', v_branch, NULL, v_reg) THEN
    PERFORM app_private.require('pos.sell', v_branch, NULL, v_reg);
  END IF;
  RETURN QUERY SELECT
    (SELECT jsonb_object_agg(a.action, jsonb_build_object('mode', f.mode, 'cap', f.cap))
     FROM unnest(app_private.pos_actions()) a (action) CROSS JOIN LATERAL app_private.pos_policy_for(app.user_id(), v_reg, a.action) f),
    least(app_private.effective_limit('pos.discount_max_pct', v_branch, NULL, v_reg), (app_private.pos_settings_of(c)).discount_max_pct);
END $$;
GRANT EXECUTE ON FUNCTION app.read_my_pos_policies(uuid) TO qayd_app;

-- طلبات الموافقة المنتظرة في نطاق pos.approve (آخر 10 دقائق)
CREATE FUNCTION app.list_pos_approval_requests(p_after uuid)
RETURNS TABLE (id uuid, register_id uuid, register text, action text, value numeric, requested_by text, requested_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('pos.approve');
  RETURN QUERY SELECT t.id, t.register_id, r.name, t.action, t.value, u.display_name, t.requested_at
  FROM app.pos_approval_tokens t
  JOIN app.pos_registers r ON r.company_id = t.company_id AND r.id = t.register_id
  JOIN app.users u ON u.id = t.requested_by
  WHERE t.company_id = c AND t.code_hash IS NULL AND t.requested_at > now() - interval '10 minutes' AND t.requested_by <> app.user_id()
    AND app_private.can('pos.approve', r.branch_id, NULL, r.id) AND (p_after IS NULL OR t.id > p_after)
  ORDER BY t.id LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.list_pos_approval_requests(uuid) TO qayd_app;
