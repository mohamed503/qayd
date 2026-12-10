-- أوامر الإقفال وقائمته ومهام العامل والتقارير المالية (R5-07 §3–§4).
-- الإقفال: قفل الفترة الحصري ثم الترتيب ثم القائمة؛ بند مانع ⇒ CLOSE_BLOCKED (المعاملة كلها تُلغى، فحفظ النتيجة المانعة بأمر periods.check
-- أو بمهمة ledger.check). وإلا الحالة closed ولقطة حركة الفترة وختم الأستاذ. إعادة الفتح عبر بوابة الموافقة ومن الأحدث للأقدم.
-- التقارير: لقطات الفترات المقفلة كاملة داخل المدى + التجميع اليومي للأيام الباقية + ذيل السطور بعد علامة رقم المعاملة.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('periods.soft_close', 1, 'company', 'do_periods_soft_close', 'periods.close', 'company', 'high', false, false, false, 1, '{period}', true, NULL, NULL, '{}'),
  ('periods.check', 1, 'company', 'do_periods_check', 'periods.close', 'company', 'normal', false, false, false, 1, '{period}', true, NULL, NULL, '{}'),
  ('periods.close', 1, 'company', 'do_periods_close', 'periods.close', 'company', 'high', false, false, false, 1, '{period}', true, NULL, NULL, '{}'),
  ('periods.reopen', 1, 'company', 'do_periods_reopen', 'periods.reopen', 'company', 'high', true, false, false, 1, '{period,reason}', true, NULL, NULL, '{}'),
  ('periods.close_year', 1, 'company', 'do_periods_close_year', 'periods.close', 'company', 'high', false, false, false, 1, '{year}', true, NULL, NULL, '{}');
-- K8: الملف المحاسبي يقبل tax_regime ليرفض غير none بـ422 (لا 500 من قيد CHECK)
DO $$
DECLARE n integer;
BEGIN
  UPDATE app.command_types SET payload_keys = payload_keys || '{tax_regime}'::text[] WHERE type = 'accounting.set_profile' AND NOT ('tax_regime' = ANY (payload_keys));
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'accounting.set_profile not extended (% rows)', n; END IF;
END $$;
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.entity_of(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
    WHEN p_action IN ('member_invited', 'invitation_revoked') THEN 'invitation'
    WHEN p_action IN ('role_granted', 'role_revoked') THEN 'role_grant'
    WHEN p_action LIKE 'role\_%' THEN 'role'
    WHEN p_action LIKE 'exception\_%' THEN 'permission_exception'
    WHEN p_action LIKE 'ownership\_%' THEN 'ownership_offer'
    WHEN p_action LIKE 'group\_%' THEN 'group_grant'
    WHEN p_action LIKE 'transfer\_%' THEN 'company_transfer'
    WHEN p_action LIKE 'sod\_%' OR p_action = 'company_created' THEN 'company'
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action IN ('variant_updated', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_request\_%' THEN 'stock_request'
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
    WHEN p_action LIKE 'stock\_writedown\_%' THEN 'stock_writedown'
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'count\_%' THEN 'count'
    WHEN p_action LIKE 'lot\_%' THEN 'lot'
    WHEN p_action LIKE 'substitution\_%' THEN 'substitution_group'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    WHEN p_action LIKE 'account\_%' THEN 'account'
    WHEN p_action LIKE 'cost\_center\_%' THEN 'cost_center'
    WHEN p_action LIKE 'dimension\_%' THEN 'dimension_definition'
    WHEN p_action LIKE 'accounting\_%' THEN 'accounting_profile'
    WHEN p_action = 'determination_set' THEN 'account_determination'
    WHEN p_action LIKE 'rule\_set\_%' THEN 'posting_rule_set'
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action LIKE 'fiscal\_year\_%' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    WHEN p_action LIKE 'party\_%' THEN 'party'
    WHEN p_action LIKE 'treasury\_transfer\_%' THEN 'treasury_transfer'
    WHEN p_action LIKE 'treasury\_%' THEN 'treasury'
    WHEN p_action LIKE 'payment\_%' THEN 'payment'
    WHEN p_action = 'allocation_recorded' THEN 'allocation'
    WHEN p_action = 'receivable_written_off' THEN 'open_item'
    WHEN p_action = 'credit_allowance_set' THEN 'credit_allowance'
    WHEN p_action = 'fx_policy_set' THEN 'fx_rate_policy'
    WHEN p_action = 'fx_revalued' THEN 'fx_revaluation'
    WHEN p_action LIKE 'fx\_rate\_%' THEN 'fx_rate'
    WHEN p_action LIKE 'approval\_policy\_%' THEN 'approval_policy'
    WHEN p_action LIKE 'approval\_%' THEN 'approval_request'
    WHEN p_action LIKE 'expense\_%' THEN 'expense'
    WHEN p_action LIKE 'payroll\_%' THEN 'payroll_run'
    WHEN p_action = 'advance_granted' THEN 'employee_advance'
    WHEN p_action LIKE 'period\_%' THEN 'period'
    ELSE 'membership' END
$$;

-- الملف المحاسبي (نسخة 0042 كاملة + tax_regime): الضريبة معطّلة، فغير none ⇒ 422
CREATE OR REPLACE FUNCTION app_private.do_accounting_set_profile(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  pr app.accounting_profiles;
BEGIN
  PERFORM app_private.require('accounting.rules.manage');
  SELECT * INTO pr FROM app.accounting_profiles x WHERE x.company_id = c FOR UPDATE;
  IF pr.company_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF pr.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = pr.version::text;
  END IF;
  IF p ? 'tax_regime' AND p -> 'tax_regime' <> 'null'::jsonb AND (p ->> 'tax_regime') IS DISTINCT FROM 'none' THEN
    PERFORM app_private.invalid('tax_regime');
  END IF;
  IF p ? 'fiscal_start_month' AND (p ->> 'fiscal_start_month')::smallint IS DISTINCT FROM pr.fiscal_start_month
     AND EXISTS (SELECT 1 FROM app.fiscal_years y WHERE y.company_id = c) THEN
    RAISE EXCEPTION 'fiscal year already exists' USING ERRCODE = 'QDSTA', DETAIL = 'FISCAL_YEAR_EXISTS';
  END IF;
  IF p ? 'rounding_cap' AND (jsonb_typeof(p -> 'rounding_cap') <> 'number' OR (p ->> 'rounding_cap')::numeric < 0.001 OR (p ->> 'rounding_cap')::numeric > 1) THEN
    PERFORM app_private.invalid('rounding_cap');
  END IF;
  UPDATE app.accounting_profiles x SET
    fiscal_start_month = coalesce((p ->> 'fiscal_start_month')::smallint, x.fiscal_start_month),
    rounding_cap = coalesce(app_private.money_arg(p -> 'rounding_cap', 'rounding_cap'), x.rounding_cap)
  WHERE x.company_id = c;
  PERFORM app_private.record_company_event(c, app.user_id(), 'accounting_profile_set', c);
  RETURN app_private.res('accounting_profile', c, pr.version + 1);
END $$;

-- أدوات -------------------------------------------------------------------
-- تاريخ من نص أو NULL (حمولة طلب قديمة قد تحمل تاريخاً غير تقويمي)
CREATE FUNCTION app_private.safe_date(p text) RETURNS date
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NULL OR p !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RETURN NULL;
  END IF;
  RETURN p::date;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END $$;

-- حركة كل حساب في مدى: لقطات الفترات المقفلة الواقعة كلها داخل المدى، والتجميع اليومي لبقية الأيام،
-- وذيل السطور بعد العلامة (posted_txid ≥ built_through_txid) لبقية الأيام. عبارة واحدة ⇒ لقطة واحدة متسقة مع العلامة.
CREATE FUNCTION app_private.ledger_movement(p_company uuid, p_from date, p_to date, p_all boolean, p_branches uuid[], p_branch uuid)
RETURNS TABLE (account_id uuid, debit numeric, credit numeric)
LANGUAGE plpgsql STABLE SET plan_cache_mode = force_custom_plan SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  -- العلامة قيمة معلومة للمخطِّط (لا استعلاماً فرعياً): الذيل قليل فيُقرأ بفهرس posted_txid لا بمسح السطور.
  -- force_custom_plan: الخطة العامة المخبأة بعد خمس مرات تنسى القيمة فتعود لمسح السطور (قياس perf-ledger)
  v_mark xid8 := coalesce((SELECT w.built_through_txid FROM app.ledger_watermarks w WHERE w.company_id = p_company), '0'::xid8);
BEGIN
  RETURN QUERY
  WITH cp AS (
    SELECT p.id, p.start_date, p.end_date FROM app.periods p
    WHERE p.company_id = p_company AND p.status = 'closed' AND p.start_date >= p_from AND p.end_date <= p_to
  ), src AS (
    SELECT b.account_id, b.debit, b.credit
    FROM app.period_balances b JOIN cp ON cp.id = b.period_id
    WHERE b.company_id = p_company AND (p_branch IS NULL OR b.branch_id = p_branch) AND (p_all OR b.branch_id = ANY (p_branches))
    UNION ALL
    SELECT d.account_id, d.debit, d.credit
    FROM app.account_daily_totals d
    WHERE d.company_id = p_company AND d.day >= p_from AND d.day <= p_to
      AND (p_branch IS NULL OR d.branch_id = p_branch) AND (p_all OR d.branch_id = ANY (p_branches))
      AND NOT EXISTS (SELECT 1 FROM cp WHERE d.day >= cp.start_date AND d.day <= cp.end_date)
    UNION ALL
    SELECT l.account_id, greatest(l.amount, 0), greatest(-l.amount, 0)
    FROM app.journal_entries e JOIN app.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
    WHERE e.company_id = p_company AND e.book = 'main' AND e.posted_txid >= v_mark
      AND l.entry_date >= p_from AND l.entry_date <= p_to
      AND (p_branch IS NULL OR l.branch_id = p_branch) AND (p_all OR l.branch_id = ANY (p_branches))
      AND NOT EXISTS (SELECT 1 FROM cp WHERE l.entry_date >= cp.start_date AND l.entry_date <= cp.end_date)
  )
  SELECT s.account_id, sum(s.debit)::numeric, sum(s.credit)::numeric FROM src s GROUP BY s.account_id;
END $$;

-- بصمة سطور القيود في مدى أرقام معاملات
CREATE FUNCTION app_private.seal_digest(p_company uuid, p_from xid8, p_to xid8, OUT entries integer, OUT digest text)
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT count(DISTINCT e.id)::integer,
    md5(coalesce(string_agg(concat_ws(':', e.id, l.line_no, l.account_id, l.amount, l.amount_tx, l.currency, l.branch_id, l.entry_date),
      ',' ORDER BY e.id, l.line_no), ''))
  FROM app.journal_entries e JOIN app.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
  WHERE e.company_id = p_company AND e.posted_txid >= p_from AND e.posted_txid < p_to
$$;

-- ختم ما لم يُختم من قيود مكتملة (أرقام معاملاتها < أقدم معاملة جارية): سلسلة hash = md5(previous_hash || digest)
CREATE FUNCTION app_private.ledger_seal(p_company uuid, p_period uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_to xid8 := pg_snapshot_xmin(pg_current_snapshot());
  v_from xid8;
  v_prev text;
  v_seq integer;
  d record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ledger_seal:' || p_company::text, 0));
  SELECT s.to_txid, s.hash, s.seq INTO v_from, v_prev, v_seq FROM app.ledger_seals s WHERE s.company_id = p_company ORDER BY s.seq DESC LIMIT 1;
  v_from := coalesce(v_from, '0'::xid8);
  IF v_to <= v_from THEN
    RETURN NULL;
  END IF;
  SELECT * INTO d FROM app_private.seal_digest(p_company, v_from, v_to);
  IF d.entries = 0 THEN
    RETURN NULL;
  END IF;
  v_seq := coalesce(v_seq, 0) + 1;
  INSERT INTO app.ledger_seals (company_id, id, seq, period_id, from_txid, to_txid, entries, digest, hash)
  VALUES (p_company, app_private.new_id(), v_seq, p_period, v_from, v_to, d.entries, d.digest, md5(coalesce(v_prev, '') || d.digest));
  RETURN v_seq;
END $$;

-- أول ختم مكسور (بصمة سطوره تغيّرت أو السلسلة انقطعت)، أو NULL
CREATE FUNCTION app_private.verify_ledger_seals(p_company uuid) RETURNS integer
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s record;
  d record;
  v_prev text := '';
BEGIN
  FOR s IN SELECT x.seq, x.from_txid, x.to_txid, x.entries, x.digest, x.hash FROM app.ledger_seals x WHERE x.company_id = p_company ORDER BY x.seq LOOP
    SELECT * INTO d FROM app_private.seal_digest(p_company, s.from_txid, s.to_txid);
    IF d.digest <> s.digest OR d.entries <> s.entries OR s.hash <> md5(v_prev || s.digest) THEN
      RETURN s.seq;
    END IF;
    v_prev := s.hash;
  END LOOP;
  RETURN NULL;
END $$;

-- قائمة الإقفال (R5-07 §3.1). صريحة الشركة لتعمل من الأمر (qayd_owner بسياق) ومن العامل (qayd_ops).
CREATE FUNCTION app_private.close_checklist(p_company uuid, p_period uuid)
RETURNS TABLE (check_item text, check_status text, check_detail jsonb)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_start date;
  v_end date;
  v_cur text;
  v_tz text;
  v_bad jsonb;
  v_num numeric;
BEGIN
  SELECT p.start_date, p.end_date INTO v_start, v_end FROM app.periods p WHERE p.company_id = p_company AND p.id = p_period;
  IF v_start IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.base_currency, x.timezone INTO v_cur, v_tz FROM app.companies x WHERE x.id = p_company;

  -- قيد غير متوازن في الفترة (لا يقع؛ القادح المؤجل يمنعه)
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT e.id FROM app.journal_entries e
    CROSS JOIN LATERAL (SELECT count(*) AS n, coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l WHERE l.company_id = e.company_id AND l.entry_id = e.id) t
    WHERE e.company_id = p_company AND e.entry_date >= v_start AND e.entry_date <= v_end AND (t.n < 2 OR t.s <> 0) LIMIT 20) z;
  check_item := 'unbalanced_entry'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('entries', v_bad);
  RETURN NEXT;

  -- ميزان المراجعة حتى نهاية الفترة
  SELECT coalesce(sum(l.amount), 0) INTO v_num FROM app.journal_lines l WHERE l.company_id = p_company AND l.book = 'main' AND l.entry_date <= v_end;
  check_item := 'trial_balance'; check_status := CASE WHEN v_num = 0 THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('sum', v_num);
  RETURN NEXT;

  -- DEC-09: قيمة كل مخزن = سطور حسابات المخزون بمخزنه
  SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', z.w, 'stock', z.sv, 'ledger', z.lv)), '[]') INTO v_bad FROM (
    SELECT coalesce(s.w, j.w) AS w, coalesce(s.v, 0) AS sv, coalesce(j.v, 0) AS lv
    FROM (SELECT b.warehouse_id AS w, sum(b.value) AS v FROM app.stock_balances b WHERE b.company_id = p_company GROUP BY 1) s
    FULL JOIN (SELECT l.warehouse_id AS w, sum(l.amount) AS v FROM app.journal_lines l
               JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
               WHERE l.company_id = p_company AND l.book = 'main' AND a.control_kind = 'inventory' GROUP BY 1) j ON j.w = s.w
    WHERE coalesce(s.v, 0) <> coalesce(j.v, 0) LIMIT 20) z;
  check_item := 'inventory'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('warehouses', v_bad);
  RETURN NEXT;

  -- رصيد كل خزينة نقد = سطورها على حسابها
  SELECT coalesce(jsonb_agg(jsonb_build_object('treasury_id', z.t, 'balance', z.b, 'ledger', z.l)), '[]') INTO v_bad FROM (
    SELECT b.treasury_id AS t, b.balance AS b, coalesce((SELECT sum(l.amount) FROM app.journal_lines l
        WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id AND l.book = 'main'), 0) AS l
    FROM app.treasury_balances b JOIN app.treasuries x ON x.company_id = b.company_id AND x.id = b.treasury_id
    WHERE b.company_id = p_company) z WHERE z.b <> z.l;
  check_item := 'treasury'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('treasuries', v_bad);
  RETURN NEXT;

  -- رصيد كل طرف = سطوره = صافي بنوده المفتوحة
  SELECT coalesce(jsonb_agg(jsonb_build_object('party', z.p, 'account', z.a, 'balance', z.b, 'ledger', z.l, 'open', z.o)), '[]') INTO v_bad FROM (
    SELECT b.party_id AS p, b.account_id AS a, b.balance AS b,
      coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = b.company_id AND l.party_id = b.party_id AND l.account_id = b.account_id AND l.book = 'main'), 0) AS l,
      coalesce((SELECT sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) FROM app.open_items o
        WHERE o.company_id = b.company_id AND o.party_id = b.party_id AND o.account_id = b.account_id), 0) AS o
    FROM app.party_balances b WHERE b.company_id = p_company) z WHERE z.b <> z.l OR z.b <> z.o;
  check_item := 'party'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('parties', v_bad);
  RETURN NEXT;

  -- مستند مخزون بقيمة بلا قيد (حتى نهاية الفترة)، أو قيد مصدره مستند مخزون غير موجود
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT d.id FROM app.stock_documents d
    WHERE d.company_id = p_company AND (d.occurred_at AT TIME ZONE v_tz)::date <= v_end
      AND NOT EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.id)
      AND CASE
        WHEN d.reverses_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.reverses_id)
        WHEN EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'move') THEN
          EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id GROUP BY m.warehouse_id HAVING sum(m.value_delta) <> 0)
        WHEN EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type) THEN
          EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id AND m.value_delta <> 0)
        ELSE false END
    UNION ALL
    SELECT e.id FROM app.journal_entries e
    WHERE e.company_id = p_company AND e.source_type = 'stock_document'
      AND NOT EXISTS (SELECT 1 FROM app.stock_documents d WHERE d.company_id = e.company_id AND d.id = e.source_id)
    LIMIT 20) z;
  check_item := 'document_entry'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('documents', v_bad);
  RETURN NEXT;

  -- طلب موافقة معلق لعملية تاريخها في الفترة (تاريخ الحمولة، وإلا يوم الطلب). طلب إعادة فتح ليس عملية في الفترة.
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT r.id FROM app.approval_requests r
    WHERE r.company_id = p_company AND r.status = 'pending' AND r.operation <> 'periods.reopen'
      AND coalesce(app_private.safe_date(r.payload ->> 'date'), (r.created_at AT TIME ZONE v_tz)::date) >= v_start
      AND coalesce(app_private.safe_date(r.payload ->> 'date'), (r.created_at AT TIME ZONE v_tz)::date) <= v_end
    LIMIT 20) z;
  check_item := 'pending_approval'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('requests', v_bad);
  RETURN NEXT;

  -- ورديات POS: لا جدول ورديات في v2 بعد (R6) ⇒ لم يثبت
  check_item := 'open_shift'; check_status := 'ok'; check_detail := jsonb_build_object('proven', false, 'note', 'no POS shifts in v2 yet');
  RETURN NEXT;

  -- تحويل خزائن مرسل لم يُستلم، أُرسل حتى نهاية الفترة
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT t.id FROM app.treasury_transfers t
    WHERE t.company_id = p_company AND t.status = 'sent' AND (t.created_at AT TIME ZONE v_tz)::date <= v_end LIMIT 20) z;
  check_item := 'treasury_transit'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('transfers', v_bad);
  RETURN NEXT;

  -- خزينة أو بند نقدي بعملة أجنبية بلا إعادة تقييم بتاريخ نهاية الفترة
  IF NOT EXISTS (SELECT 1 FROM app.fx_revaluations v WHERE v.company_id = p_company AND v.as_of = v_end) THEN
    SELECT coalesce(jsonb_agg(z.cur), '[]') INTO v_bad FROM (
      SELECT DISTINCT q.cur FROM (
        SELECT t.currency AS cur FROM app.treasuries t
        WHERE t.company_id = p_company AND t.currency <> v_cur
          AND EXISTS (SELECT 1 FROM app.journal_lines l WHERE l.company_id = t.company_id AND l.treasury_id = t.id AND l.entry_date <= v_end)
        UNION ALL
        SELECT o.currency FROM app.open_items o
        WHERE o.company_id = p_company AND o.currency <> v_cur AND o.monetary AND o.open > 0) q) z;
  ELSE
    v_bad := '[]';
  END IF;
  check_item := 'revaluation'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('currencies', v_bad);
  RETURN NEXT;

  -- معلومة لا مانع: قيمة مخازن العبور
  SELECT coalesce(sum(b.value), 0) INTO v_num FROM app.stock_balances b JOIN app.warehouses w ON w.company_id = b.company_id AND w.id = b.warehouse_id
  WHERE b.company_id = p_company AND w.kind = 'transit';
  check_item := 'stock_in_transit'; check_status := 'ok'; check_detail := jsonb_build_object('value', v_num, 'info', true);
  RETURN NEXT;
END $$;

-- تشغيل القائمة وحفظ نتيجتها؛ يعيد معرّف التشغيل وعدد البنود المانعة
CREATE FUNCTION app_private.save_close_checks(p_company uuid, p_period uuid, OUT run_id uuid, OUT blocked integer)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  run_id := app_private.new_id();
  INSERT INTO app.close_checks (company_id, id, run_id, period_id, item, status, detail)
  SELECT p_company, app_private.new_id(), run_id, p_period, k.check_item, k.check_status, k.check_detail
  FROM app_private.close_checklist(p_company, p_period) k;
  SELECT count(*)::integer INTO blocked FROM app.close_checks x WHERE x.company_id = p_company AND x.run_id = save_close_checks.run_id AND x.status = 'blocked';
END $$;

-- الإقفال الداخلي (للأمر ولإقفال السنة): L6 حصري ← الفترة ← الترتيب ← القائمة ← الحالة ← اللقطة ← الختم
CREATE FUNCTION app_private.close_period(p_op uuid, p_period uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  per app.periods;
  v_blocked text;
  v_ver integer;
BEGIN
  PERFORM app_private.lock_period_exclusive(c);
  SELECT * INTO per FROM app.periods p WHERE p.company_id = c AND p.id = p_period FOR UPDATE;
  IF per.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF per.status = 'closed' THEN
    RAISE EXCEPTION 'period already closed' USING ERRCODE = 'QDSTA', DETAIL = 'PERIOD_CLOSED';
  END IF;
  IF EXISTS (SELECT 1 FROM app.periods p WHERE p.company_id = c AND p.start_date < per.start_date AND p.status <> 'closed') THEN
    RAISE EXCEPTION 'a previous period is open' USING ERRCODE = 'QDSTA', DETAIL = 'PREVIOUS_OPEN';
  END IF;
  SELECT string_agg(k.check_item, ',' ORDER BY k.check_item) INTO v_blocked
  FROM app_private.close_checklist(c, per.id) k WHERE k.check_status = 'blocked';
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'close blocked: %', v_blocked USING ERRCODE = 'QDSTA', DETAIL = 'CLOSE_BLOCKED';
  END IF;
  PERFORM app_private.save_close_checks(c, per.id);
  UPDATE app.periods p SET status = 'closed' WHERE p.company_id = c AND p.id = per.id RETURNING p.version INTO v_ver;
  INSERT INTO app.period_balances (company_id, period_id, account_id, branch_id, debit, credit, seal)
  SELECT c, per.id, l.account_id, l.branch_id, sum(greatest(l.amount, 0)), sum(greatest(-l.amount, 0)),
    md5(concat_ws('|', per.id, l.account_id, l.branch_id, sum(greatest(l.amount, 0)), sum(greatest(-l.amount, 0))))
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.book = 'main' AND l.entry_date >= per.start_date AND l.entry_date <= per.end_date
  GROUP BY l.account_id, l.branch_id;
  PERFORM app_private.ledger_seal(c, per.id);
  PERFORM app_private.record_company_event(c, app.user_id(), 'period_closed', per.id);
  RETURN v_ver;
END $$;

-- قيد إقفال السنة (استثناء معلن من «كل قيد من حدث وقاعدة»): كل حساب إيراد ومصروف برصيده المعكوس لكل فرع، والفرق على حساب
-- الدور المعلَّم closes_year بالاشتقاق. بتاريخ آخر يوم في السنة داخل الفترة 12، ويمر بقادح التوازن نفسه.
CREATE FUNCTION app_private.ledger_year_close(p_op uuid, p_year uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  y app.fiscal_years;
  v_period uuid;
  v_role text;
  v_cur text;
  v_lines jsonb := '[]'::jsonb;
  v_sum numeric(18,3) := 0;
  v_hdr uuid;
  v_no bigint;
  v_seq smallint;
  v_acc uuid;
  v_entry uuid := app_private.new_id();
  r record;
  i integer := 0;
BEGIN
  SELECT * INTO y FROM app.fiscal_years x WHERE x.company_id = c AND x.id = p_year;
  SELECT p.id INTO v_period FROM app.periods p WHERE p.company_id = c AND p.fiscal_year_id = y.id AND p.start_date <= y.end_date AND p.end_date >= y.end_date;
  SELECT r2.key INTO v_role FROM app.posting_roles r2 WHERE r2.closes_year;
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;
  FOR r IN
    SELECT l.branch_id, l.account_id, sum(l.amount) AS s
    FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = c AND l.book = 'main' AND l.entry_date >= y.start_date AND l.entry_date <= y.end_date
      AND a.type IN ('income', 'expense')
    GROUP BY l.branch_id, l.account_id
    HAVING sum(l.amount) <> 0
    ORDER BY l.branch_id, l.account_id
  LOOP
    i := i + 1;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('line_no', i, 'account_id', r.account_id, 'branch_id', r.branch_id, 'amount', -r.s));
    v_hdr := coalesce(v_hdr, r.branch_id);
  END LOOP;
  IF i = 0 THEN
    RETURN NULL;
  END IF;
  -- الفرق لكل فرع على حساب الدور المعلَّم
  FOR r IN SELECT (x ->> 'branch_id')::uuid AS b, sum((x ->> 'amount')::numeric) AS s FROM jsonb_array_elements(v_lines) x GROUP BY 1 HAVING sum((x ->> 'amount')::numeric) <> 0 ORDER BY 1 LOOP
    v_acc := app_private.resolve_account(c, v_role, y.end_date, r.b);
    IF v_acc IS NULL THEN
      RAISE EXCEPTION 'no account for year close' USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNT_FOR_ROLE';
    END IF;
    i := i + 1;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('line_no', i, 'account_id', v_acc, 'branch_id', r.b, 'amount', -r.s));
  END LOOP;
  IF i > 500 THEN
    RAISE EXCEPTION 'year close needs % lines', i USING ERRCODE = 'QDSTA', DETAIL = 'YEAR_CLOSE_TOO_LARGE';
  END IF;
  SELECT coalesce(sum((x ->> 'amount')::numeric), 0) INTO v_sum FROM jsonb_array_elements(v_lines) x;
  IF v_sum <> 0 THEN
    RAISE EXCEPTION 'year close unbalanced' USING ERRCODE = 'check_violation';
  END IF;
  v_no := app_private.next_document_no(v_hdr, 'journal', extract(year FROM y.end_date)::int);
  SELECT coalesce(max(e.entry_seq), 0)::smallint + 1 INTO v_seq FROM app.journal_entries e WHERE e.company_id = c AND e.operation_id = p_op;
  INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq,
    source_type, source_id, description, reason)
  VALUES (c, v_entry, 'main', 'closing', v_hdr, extract(year FROM y.end_date)::smallint, v_no, y.end_date, v_period, app.user_id(), p_op, v_seq,
    'fiscal_year', y.id, 'إقفال السنة المالية', 'إقفال السنة المالية');
  INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id)
  SELECT c, v_entry, (x ->> 'line_no')::smallint, 'main', y.end_date, (x ->> 'account_id')::uuid, (x ->> 'amount')::numeric(18,3),
    v_cur, (x ->> 'amount')::numeric(18,6), 1, (x ->> 'branch_id')::uuid
  FROM jsonb_array_elements(v_lines) x;
  RETURN v_entry;
END $$;

-- المعالجات ----------------------------------------------------------------
CREATE FUNCTION app_private.do_periods_soft_close(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  per app.periods;
  v_ver integer;
BEGIN
  PERFORM app_private.require('periods.close');
  PERFORM app_private.lock_period_exclusive(c);
  SELECT * INTO per FROM app.periods x WHERE x.company_id = c AND x.id = (p ->> 'period')::uuid FOR UPDATE;
  IF per.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF per.status <> 'open' THEN
    RAISE EXCEPTION 'period is %', per.status USING ERRCODE = 'QDSTA', DETAIL = 'PERIOD_NOT_OPEN';
  END IF;
  UPDATE app.periods x SET status = 'soft_closed' WHERE x.company_id = c AND x.id = per.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'period_soft_closed', per.id);
  RETURN app_private.res('period', per.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_periods_check(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_period uuid;
  k record;
BEGIN
  PERFORM app_private.require('periods.close');
  SELECT x.id INTO v_period FROM app.periods x WHERE x.company_id = c AND x.id = (p ->> 'period')::uuid;
  IF v_period IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO k FROM app_private.save_close_checks(c, v_period);
  PERFORM app_private.record_company_event(c, app.user_id(), 'period_checked', v_period);
  RETURN app_private.res('close_check', k.run_id, 1);
END $$;

CREATE FUNCTION app_private.do_periods_close(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_period uuid := (p ->> 'period')::uuid;
  v_ver integer;
BEGIN
  PERFORM app_private.require('periods.close');
  v_ver := app_private.close_period(p_op, v_period);
  RETURN app_private.res('period', v_period, v_ver);
END $$;

-- إعادة الفتح: من الأحدث للأقدم، عبر بوابة الموافقة (R5-6)، وتحذف اللقطة. سنة مقفلة تعود مفتوحة.
CREATE FUNCTION app_private.do_periods_reopen(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  per app.periods;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_gate jsonb;
  v_ver integer;
BEGIN
  PERFORM app_private.require_actor('periods.reopen');
  IF v_reason IS NULL OR char_length(v_reason) < 3 OR char_length(v_reason) > 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  SELECT * INTO per FROM app.periods x WHERE x.company_id = c AND x.id = (p ->> 'period')::uuid;
  IF per.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF per.status <> 'closed' THEN
    RAISE EXCEPTION 'period is %', per.status USING ERRCODE = 'QDSTA', DETAIL = 'PERIOD_NOT_CLOSED';
  END IF;
  IF EXISTS (SELECT 1 FROM app.periods x WHERE x.company_id = c AND x.start_date > per.start_date AND x.status = 'closed') THEN
    RAISE EXCEPTION 'a later period is closed' USING ERRCODE = 'QDSTA', DETAIL = 'LATER_CLOSED';
  END IF;
  v_gate := app_private.approval_gate(p_op, 'periods.reopen', p, NULL, NULL, per.id);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  PERFORM app_private.lock_period_exclusive(c);
  PERFORM 1 FROM app.periods x WHERE x.company_id = c AND x.id = per.id FOR UPDATE;
  PERFORM set_config('app.reopen_period', per.id::text, true);
  DELETE FROM app.period_balances b WHERE b.company_id = c AND b.period_id = per.id;
  PERFORM set_config('app.reopen_period', '', true);
  UPDATE app.periods x SET status = 'open' WHERE x.company_id = c AND x.id = per.id RETURNING x.version INTO v_ver;
  UPDATE app.fiscal_years y SET status = 'open' WHERE y.company_id = c AND y.id = per.fiscal_year_id AND y.status = 'closed';
  PERFORM app_private.record_company_event(c, app.user_id(), 'period_reopened', per.id);
  RETURN app_private.res('period', per.id, v_ver);
END $$;

-- إقفال السنة (قرار محسوم): الفترات 1–11 مقفلة والفترة 12 soft_closed ⇒ قيد الإقفال في الفترة 12، ثم إقفالها بالإجراء نفسه، ثم السنة
CREATE FUNCTION app_private.do_periods_close_year(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  y app.fiscal_years;
  v_last uuid;
  v_ver integer;
BEGIN
  PERFORM app_private.require('periods.close');
  PERFORM app_private.lock_period_exclusive(c);
  SELECT * INTO y FROM app.fiscal_years x WHERE x.company_id = c AND x.id = (p ->> 'year')::uuid FOR UPDATE;
  IF y.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF y.status <> 'open' THEN
    RAISE EXCEPTION 'year is %', y.status USING ERRCODE = 'QDSTA', DETAIL = 'YEAR_CLOSED';
  END IF;
  SELECT p2.id INTO v_last FROM app.periods p2 WHERE p2.company_id = c AND p2.fiscal_year_id = y.id ORDER BY p2.no DESC LIMIT 1;
  IF EXISTS (SELECT 1 FROM app.periods p2 WHERE p2.company_id = c AND p2.fiscal_year_id = y.id AND p2.id <> v_last AND p2.status <> 'closed')
     OR NOT EXISTS (SELECT 1 FROM app.periods p2 WHERE p2.company_id = c AND p2.id = v_last AND p2.status = 'soft_closed') THEN
    RAISE EXCEPTION 'year is not ready to close' USING ERRCODE = 'QDSTA', DETAIL = 'YEAR_NOT_READY';
  END IF;
  PERFORM app_private.ledger_year_close(p_op, y.id);
  PERFORM app_private.close_period(p_op, v_last);
  UPDATE app.fiscal_years x SET status = 'closed' WHERE x.company_id = c AND x.id = y.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'fiscal_year_closed', y.id);
  RETURN app_private.res('fiscal_year', y.id, v_ver);
END $$;

-- القراءات -----------------------------------------------------------------
-- ميزان المراجعة: لكل حساب رصيد أول ومدين ودائن ورصيد آخر. from فارغ ⇒ من البداية، to فارغ ⇒ اليوم.
CREATE FUNCTION app.report_trial_balance(p_from date, p_to date, p_branch uuid, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, type text, opening numeric(18,3), debit numeric(18,3), credit numeric(18,3), closing numeric(18,3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean;
  v_branches uuid[];
  v_from date;
  v_to date;
  v_after_code text;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  v_all := app_private.scope_is_all('reports.finance');
  IF NOT v_all THEN
    v_branches := app_private.scope_branches('reports.finance');
    IF p_branch IS NOT NULL AND NOT (p_branch = ANY (v_branches)) THEN RETURN; END IF;
  END IF;
  v_from := coalesce(p_from, '-infinity'::date);
  SELECT coalesce(p_to, (now() AT TIME ZONE x.timezone)::date) INTO v_to FROM app.companies x WHERE x.id = c;
  IF v_to < v_from THEN RETURN; END IF;
  IF p_after IS NOT NULL THEN
    SELECT a.code INTO v_after_code FROM app.accounts a WHERE a.company_id = c AND a.id = p_after;
    IF v_after_code IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  WITH o AS (SELECT * FROM app_private.ledger_movement(c, '-infinity'::date, v_from - 1, v_all, v_branches, p_branch) WHERE p_from IS NOT NULL),
       m AS (SELECT * FROM app_private.ledger_movement(c, v_from, v_to, v_all, v_branches, p_branch))
  SELECT a.id, a.code, a.name, a.type,
    coalesce(o.debit - o.credit, 0)::numeric(18,3), coalesce(m.debit, 0)::numeric(18,3), coalesce(m.credit, 0)::numeric(18,3),
    (coalesce(o.debit - o.credit, 0) + coalesce(m.debit - m.credit, 0))::numeric(18,3)
  FROM app.accounts a
  LEFT JOIN o ON o.account_id = a.id
  LEFT JOIN m ON m.account_id = a.id
  WHERE a.company_id = c AND (o.account_id IS NOT NULL OR m.account_id IS NOT NULL)
    AND (v_after_code IS NULL OR (a.code, a.id) > (v_after_code, p_after))
  ORDER BY a.code, a.id
  LIMIT 501;
END $$;

-- الأرباح والخسائر بشجرة الحسابات: الإيراد دائن موجب، والمصروف مدين موجب؛ الأب يجمع أبناءه
CREATE FUNCTION app.report_profit_loss(p_from date, p_to date, p_branch uuid, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, type text, parent_id uuid, is_posting boolean, amount numeric(18,3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean;
  v_branches uuid[];
  v_from date;
  v_to date;
  v_after_code text;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  v_all := app_private.scope_is_all('reports.finance');
  IF NOT v_all THEN
    v_branches := app_private.scope_branches('reports.finance');
    IF p_branch IS NOT NULL AND NOT (p_branch = ANY (v_branches)) THEN RETURN; END IF;
  END IF;
  v_from := coalesce(p_from, '-infinity'::date);
  SELECT coalesce(p_to, (now() AT TIME ZONE x.timezone)::date) INTO v_to FROM app.companies x WHERE x.id = c;
  IF v_to < v_from THEN RETURN; END IF;
  IF p_after IS NOT NULL THEN
    SELECT a.code INTO v_after_code FROM app.accounts a WHERE a.company_id = c AND a.id = p_after;
    IF v_after_code IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  WITH RECURSIVE m AS (SELECT * FROM app_private.ledger_movement(c, v_from, v_to, v_all, v_branches, p_branch)),
  anc AS (
    SELECT a.id AS leaf, a.id AS node, a.parent_id FROM app.accounts a JOIN m ON m.account_id = a.id
    WHERE a.company_id = c AND a.type IN ('income', 'expense')
    UNION ALL
    SELECT anc.leaf, x.id, x.parent_id FROM anc JOIN app.accounts x ON x.company_id = c AND x.id = anc.parent_id
  )
  SELECT n.id, n.code, n.name, n.type, n.parent_id, n.is_posting,
    sum(CASE n.type WHEN 'income' THEN m.credit - m.debit ELSE m.debit - m.credit END)::numeric(18,3)
  FROM anc JOIN m ON m.account_id = anc.leaf JOIN app.accounts n ON n.company_id = c AND n.id = anc.node
  WHERE v_after_code IS NULL OR (n.code, n.id) > (v_after_code, p_after)
  GROUP BY n.id, n.code, n.name, n.type, n.parent_id, n.is_posting
  ORDER BY n.code, n.id
  LIMIT 501;
END $$;

-- المركز المالي حتى تاريخ: أصول = التزامات + حقوق ملكية + ربح غير مقفل (القسم profit). حساب دور موقّع (أنواعه أكثر من نوع،
-- مثل عهدة المندوب DEC-08) يُعرض أصلاً إن كان مديناً والتزاماً إن كان دائناً.
CREATE FUNCTION app.report_balance_sheet(p_as_of date, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, type text, section text, balance numeric(18,3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean;
  v_branches uuid[];
  v_to date;
  v_after_code text;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  v_all := app_private.scope_is_all('reports.finance');
  IF NOT v_all THEN v_branches := app_private.scope_branches('reports.finance'); END IF;
  SELECT coalesce(p_as_of, (now() AT TIME ZONE x.timezone)::date) INTO v_to FROM app.companies x WHERE x.id = c;
  IF p_after IS NOT NULL THEN
    SELECT a.code INTO v_after_code FROM app.accounts a WHERE a.company_id = c AND a.id = p_after;
    IF v_after_code IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  WITH m AS (SELECT * FROM app_private.ledger_movement(c, '-infinity'::date, v_to, v_all, v_branches, NULL)),
  b AS (
    SELECT a.id, a.code, a.name, a.type, m.debit - m.credit AS net,
      EXISTS (SELECT 1 FROM app.account_determination d JOIN app.posting_roles r ON r.key = d.role
              WHERE d.company_id = c AND d.account_id = a.id AND cardinality(r.account_types) > 1) AS signed
    FROM app.accounts a JOIN m ON m.account_id = a.id
    WHERE a.company_id = c AND m.debit - m.credit <> 0
  )
  SELECT b.id, b.code, b.name, b.type,
    CASE WHEN b.type IN ('income', 'expense') THEN 'profit'
         WHEN b.signed THEN CASE WHEN b.net > 0 THEN 'asset' ELSE 'liability' END
         ELSE b.type END,
    (CASE WHEN b.type IN ('income', 'expense') THEN -b.net
          WHEN b.signed THEN abs(b.net)
          WHEN b.type = 'asset' THEN b.net
          ELSE -b.net END)::numeric(18,3)
  FROM b
  WHERE v_after_code IS NULL OR (b.code, b.id) > (v_after_code, p_after)
  ORDER BY b.code, b.id
  LIMIT 501;
END $$;

-- حركة خزينة ورصيدها: سطورها على حسابها، مع الرصيد الأول والآخر للمدى
CREATE FUNCTION app.report_treasury(p_treasury uuid, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, entry_id uuid, line_no smallint, entry_date date, amount numeric(18,3), opening numeric(18,3), closing numeric(18,3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  t app.treasuries;
  v_from date;
  v_to date;
  v_open numeric(18,3);
  v_close numeric(18,3);
  v_after_date date;
  v_after_entry uuid;
  v_after_line smallint;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  SELECT * INTO t FROM app.treasuries x WHERE x.company_id = c AND x.id = p_treasury;
  IF t.id IS NULL OR NOT (app_private.scope_is_all('reports.finance') OR t.branch_id = ANY (app_private.scope_branches('reports.finance'))) THEN
    RETURN;
  END IF;
  v_from := coalesce(p_from, '-infinity'::date);
  SELECT coalesce(p_to, (now() AT TIME ZONE x.timezone)::date) INTO v_to FROM app.companies x WHERE x.id = c;
  SELECT coalesce(sum(l.amount) FILTER (WHERE l.entry_date < v_from), 0), coalesce(sum(l.amount) FILTER (WHERE l.entry_date <= v_to), 0)
  INTO v_open, v_close
  FROM app.journal_lines l WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.book = 'main';
  IF p_after IS NOT NULL THEN
    SELECT l.entry_date, l.entry_id, l.line_no INTO v_after_date, v_after_entry, v_after_line
    FROM app.journal_lines l WHERE l.company_id = c AND l.id = p_after AND l.treasury_id = t.id;
    IF v_after_date IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  SELECT l.id, l.entry_id, l.line_no, l.entry_date, l.amount, v_open, v_close
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.book = 'main'
    AND l.entry_date >= v_from AND l.entry_date <= v_to
    AND (v_after_date IS NULL OR (l.entry_date, l.entry_id, l.line_no) > (v_after_date, v_after_entry, v_after_line))
  ORDER BY l.entry_date, l.entry_id, l.line_no
  LIMIT 101;
END $$;

-- «موافقاتي»: ما أستطيع البت فيه الآن (المنطق نفسه لـcan_decide في list_approval_requests)
CREATE FUNCTION app.list_my_approvals(p_after uuid)
RETURNS TABLE (id uuid, operation text, amount numeric(18,3), branch_id uuid, document_id uuid, requested_by uuid, current_step smallint,
  deadline timestamptz, overdue boolean, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  me uuid := app.user_id();
  v_mode text;
BEGIN
  PERFORM app_private.require_member();
  IF NOT (app_private.can('approvals.manage') OR app_private.can('writeoff.approve') OR app_private.can('payroll.approve')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  SELECT x.sod_mode INTO v_mode FROM app.companies x WHERE x.id = c;
  RETURN QUERY
  SELECT r.id, r.operation, r.amount, r.branch_id, r.document_id, r.requested_by, r.current_step, r.deadline, r.deadline < now(), r.created_at, r.version
  FROM app.approval_requests r
  WHERE r.company_id = c AND r.status = 'pending' AND (p_after IS NULL OR r.id > p_after)
    AND (r.requested_by <> me OR v_mode = 'self_approval_logged')
    AND app_private.can((SELECT s.permission_key FROM app.approval_steps s WHERE s.company_id = c AND s.policy_id = r.policy_id AND s.step_no = r.current_step), r.branch_id)
    AND NOT EXISTS (SELECT 1 FROM app.approval_decisions d WHERE d.company_id = c AND d.request_id = r.id AND d.actor_id = me)
  ORDER BY r.id
  LIMIT 101;
END $$;

-- آخر نتيجة فحص لقائمة إقفال الفترة
CREATE FUNCTION app.read_close_checklist(p_period uuid, p_after uuid)
RETURNS TABLE (id uuid, run_id uuid, run_at timestamptz, item text, status text, detail jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_run uuid;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  SELECT k.run_id INTO v_run FROM app.close_checks k WHERE k.company_id = c AND k.period_id = p_period ORDER BY k.run_at DESC, k.id DESC LIMIT 1;
  IF v_run IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT k.id, k.run_id, k.run_at, k.item, k.status, k.detail FROM app.close_checks k
  WHERE k.company_id = c AND k.run_id = v_run AND (p_after IS NULL OR k.id > p_after)
  ORDER BY k.id
  LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION
  app.report_trial_balance(date, date, uuid, uuid),
  app.report_profit_loss(date, date, uuid, uuid),
  app.report_balance_sheet(date, uuid),
  app.report_treasury(uuid, date, date, uuid),
  app.list_my_approvals(uuid),
  app.read_close_checklist(uuid, uuid)
TO qayd_app;

-- مهام العامل (qayd_ops) ----------------------------------------------------
ALTER TABLE app.jobs NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.jobs (id, kind, every, next_operation_id) VALUES
  (app_private.new_id(), 'ledger.daily_totals', '1 hour', app_private.new_id()),
  (app_private.new_id(), 'ledger.seal', '1 hour', app_private.new_id()),
  (app_private.new_id(), 'ledger.check', '1 day', app_private.new_id());
ALTER TABLE app.jobs FORCE ROW LEVEL SECURITY;
GRANT EXECUTE ON FUNCTION app_private.close_checklist(uuid, uuid), app_private.save_close_checks(uuid, uuid), app_private.safe_date(text),
  app_private.seal_digest(uuid, xid8, xid8), app_private.ledger_seal(uuid, uuid), app_private.verify_ledger_seals(uuid),
  app_private.enqueue(uuid, text, text, uuid, uuid) TO qayd_ops;

SET LOCAL ROLE qayd_ops;
-- التجميع اليومي بلا طابور (A4): لكل شركة يضيف سطور القيود [العلامة القديمة، أقدم معاملة جارية) إلى أيامها، ثم يحرك العلامة.
-- كل رقم معاملة أقل من أقدم معاملة جارية مكتمل، فلا يُدرج بعدها قيد بأقل منه: القيد المتأخر (تاريخه قديم ورقمه جديد) يدخل ذيلاً ثم تجميعاً.
CREATE FUNCTION app.worker_ledger_daily_totals() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_new xid8 := pg_snapshot_xmin(pg_current_snapshot());
  r record;
BEGIN
  FOR r IN SELECT x.id, w.built_through_txid AS old FROM app.companies x LEFT JOIN app.ledger_watermarks w ON w.company_id = x.id ORDER BY x.id LOOP
    CONTINUE WHEN r.old IS NOT NULL AND r.old >= v_new;
    INSERT INTO app.account_daily_totals AS t (company_id, account_id, branch_id, day, debit, credit, built_at)
    SELECT r.id, l.account_id, l.branch_id, l.entry_date, sum(greatest(l.amount, 0)), sum(greatest(-l.amount, 0)), now()
    FROM app.journal_entries e JOIN app.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
    WHERE e.company_id = r.id AND e.book = 'main' AND e.posted_txid >= coalesce(r.old, '0'::xid8) AND e.posted_txid < v_new
    GROUP BY l.account_id, l.branch_id, l.entry_date
    ON CONFLICT (company_id, account_id, branch_id, day) DO UPDATE SET debit = t.debit + EXCLUDED.debit, credit = t.credit + EXCLUDED.credit, built_at = now();
    INSERT INTO app.ledger_watermarks AS w (company_id, built_through_txid, built_through_at) VALUES (r.id, v_new, now())
    ON CONFLICT (company_id) DO UPDATE SET built_through_txid = EXCLUDED.built_through_txid, built_through_at = now();
  END LOOP;
  RETURN false;
END $$;

-- إعادة البناء من الصفر لشركة (أداة تشغيل): يمسح التجميع والعلامة ثم يبني
CREATE FUNCTION app.worker_ledger_rebuild(p_company uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  DELETE FROM app.account_daily_totals t WHERE t.company_id = p_company;
  DELETE FROM app.ledger_watermarks w WHERE w.company_id = p_company;
  PERFORM app.worker_ledger_daily_totals();
END $$;

-- الختم: يتحقق من السلسلة أولاً؛ كسر ⇒ بند seal مانع وتنبيه ولا ختم جديد فوقه، وإلا يختم الجديد
CREATE FUNCTION app.worker_ledger_seal() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r record;
  v_bad integer;
  v_run uuid;
BEGIN
  FOR r IN SELECT x.id FROM app.companies x WHERE EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = x.id) ORDER BY x.id LOOP
    v_bad := app_private.verify_ledger_seals(r.id);
    IF v_bad IS NOT NULL THEN
      v_run := app_private.new_id();
      INSERT INTO app.close_checks (company_id, id, run_id, period_id, item, status, detail)
      VALUES (r.id, app_private.new_id(), v_run, NULL, 'seal', 'blocked', jsonb_build_object('seq', v_bad));
      PERFORM app_private.enqueue(r.id, 'ledger.alert', 'seal:' || r.id::text, v_run, NULL);
    ELSE
      PERFORM app_private.ledger_seal(r.id, NULL);
    END IF;
  END LOOP;
  RETURN false;
END $$;

-- الفحص الدوري: قائمة الإقفال للفترة الجارية (غير المقفلة) لكل شركة؛ بند مانع ⇒ تنبيه
CREATE FUNCTION app.worker_ledger_check() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r record;
  k record;
BEGIN
  FOR r IN SELECT x.id AS company, p.id AS period FROM app.companies x
    JOIN app.periods p ON p.company_id = x.id AND p.start_date <= (now() AT TIME ZONE x.timezone)::date AND p.end_date >= (now() AT TIME ZONE x.timezone)::date
    WHERE p.status <> 'closed' ORDER BY x.id LOOP
    SELECT * INTO k FROM app_private.save_close_checks(r.company, r.period);
    IF k.blocked > 0 THEN
      PERFORM app_private.enqueue(r.company, 'ledger.alert', 'check:' || r.period::text, k.run_id, NULL);
    END IF;
  END LOOP;
  RETURN false;
END $$;
GRANT EXECUTE ON FUNCTION app.worker_ledger_daily_totals(), app.worker_ledger_rebuild(uuid), app.worker_ledger_seal(), app.worker_ledger_check() TO qayd_worker;
SET LOCAL ROLE qayd_owner;
