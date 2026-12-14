-- R6-3 الجزء ج (1/2): قراءات التقارير المالية.
-- C-3 ميزان المراجعة الشجري بالمستوى، C-4 كشف الحساب برصيد جارٍ، C-6 المركز المالي بمدة سلف المستوى الثاني ومنع نطاق الفرع في الخادم،
-- C-7 أعمار الذمم كما في تاريخ سابق (غير مستحق منفصل عن 1–30، وتاريخ القيد أو الاستحقاق، والتخصيصات اللاحقة لا تُحسب).
SET LOCAL ROLE qayd_owner;

-- C-6: المدة من سلف المستوى الثاني -----------------------------------------------------------
-- محفز 0054 (t06_term) يورّث مدة الأب المباشر. إن كان الأب بلا مدة (حساب أقدم من 0054) يُبحث عن أقرب سلف له مدة.
CREATE OR REPLACE FUNCTION app_private.inherit_term() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  p record;
BEGIN
  IF NEW.parent_id IS NULL THEN
    NEW.term := NULL;
    RETURN NEW;
  END IF;
  SELECT x.term, x.parent_id INTO p FROM app.accounts x WHERE x.company_id = NEW.company_id AND x.id = NEW.parent_id;
  IF p.term IS NOT NULL THEN
    NEW.term := p.term;
  ELSIF p.parent_id IS NOT NULL THEN
    NEW.term := app_private.ancestor_term(NEW.company_id, NEW.parent_id);
  END IF;
  RETURN NEW;
END $$;

-- مدة الحساب: مدته، وإلا مدة أقرب سلف له مدة (وأعلاها المستوى الثاني). NULL للإيراد والمصروف وحقوق الملكية.
CREATE FUNCTION app_private.ancestor_term(p_company uuid, p_account uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  WITH RECURSIVE up AS (
    SELECT a.id, a.parent_id, a.term, 0 AS k FROM app.accounts a WHERE a.company_id = p_company AND a.id = p_account
    UNION ALL
    SELECT x.id, x.parent_id, x.term, up.k + 1 FROM up JOIN app.accounts x ON x.company_id = p_company AND x.id = up.parent_id
    WHERE up.term IS NULL AND up.k < 10
  )
  SELECT up.term FROM up WHERE up.term IS NOT NULL ORDER BY up.k LIMIT 1
$$;

-- ملء المدة للحسابات القائمة التي لها سلف بمدة (الأصول والالتزامات فقط). المحفز t22_term يمنع تغيير المدة، فيُعطَّل هنا فقط.
ALTER TABLE app.accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounts DISABLE TRIGGER t22_term;
UPDATE app.accounts a SET term = app_private.ancestor_term(a.company_id, a.parent_id)
WHERE a.term IS NULL AND a.parent_id IS NOT NULL AND a.type IN ('asset', 'liability')
  AND app_private.ancestor_term(a.company_id, a.parent_id) IS NOT NULL;
ALTER TABLE app.accounts ENABLE TRIGGER t22_term;
ALTER TABLE app.accounts FORCE ROW LEVEL SECURITY;

-- شجرة الحسابات بمستوى كل حساب وسلفه في المستوى الثاني
CREATE FUNCTION app_private.account_tree(p_company uuid)
RETURNS TABLE (id uuid, parent_id uuid, level integer, root_id uuid, level2_id uuid)
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  WITH RECURSIVE t AS (
    SELECT a.id, a.parent_id, 1 AS level, a.id AS root_id, NULL::uuid AS level2_id
    FROM app.accounts a WHERE a.company_id = p_company AND a.parent_id IS NULL
    UNION ALL
    SELECT x.id, x.parent_id, t.level + 1, t.root_id, CASE WHEN t.level = 1 THEN x.id ELSE t.level2_id END
    FROM t JOIN app.accounts x ON x.company_id = p_company AND x.parent_id = t.id
    WHERE t.level < 10
  )
  SELECT t.id, t.parent_id, t.level, t.root_id, t.level2_id FROM t
$$;

-- C-3: ميزان المراجعة الشجري -----------------------------------------------------------------
-- كل حساب حتى المستوى p_level له حركة فيه أو في فروعه، بأرصدة تجمع فروعه كلها. الإجمالي = مجموع حسابات المستوى الأول.
-- الرصيد موقّع (مدين موجب). from فارغ ⇒ من البداية بلا رصيد أول، to فارغ ⇒ اليوم.
CREATE FUNCTION app.report_trial_balance_tree(p_from date, p_to date, p_branch uuid, p_level integer, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, type text, level integer, parent_id uuid, is_posting boolean,
  opening numeric(18,3), debit numeric(18,3), credit numeric(18,3), closing numeric(18,3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean;
  v_branches uuid[];
  v_from date;
  v_to date;
  v_level integer := coalesce(p_level, 4);
  v_after_code text;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  IF v_level < 1 OR v_level > 10 THEN
    PERFORM app_private.invalid('level');
  END IF;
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
  WITH RECURSIVE o AS (SELECT * FROM app_private.ledger_movement(c, '-infinity'::date, v_from - 1, v_all, v_branches, p_branch) WHERE p_from IS NOT NULL),
  m AS (SELECT * FROM app_private.ledger_movement(c, v_from, v_to, v_all, v_branches, p_branch)),
  leaf AS (
    SELECT a.id, coalesce(o.debit - o.credit, 0) AS op, coalesce(m.debit, 0) AS dr, coalesce(m.credit, 0) AS cr
    FROM app.accounts a LEFT JOIN o ON o.account_id = a.id LEFT JOIN m ON m.account_id = a.id
    WHERE a.company_id = c AND (o.account_id IS NOT NULL OR m.account_id IS NOT NULL)
  ),
  anc AS (
    SELECT leaf.id AS leaf_id, a.id AS node, a.parent_id FROM leaf JOIN app.accounts a ON a.company_id = c AND a.id = leaf.id
    UNION ALL
    SELECT anc.leaf_id, x.id, x.parent_id FROM anc JOIN app.accounts x ON x.company_id = c AND x.id = anc.parent_id
  ),
  agg AS (
    SELECT anc.node, sum(leaf.op) AS op, sum(leaf.dr) AS dr, sum(leaf.cr) AS cr
    FROM anc JOIN leaf ON leaf.id = anc.leaf_id GROUP BY anc.node
  )
  SELECT a.id, a.code, a.name, a.type, t.level, a.parent_id, a.is_posting,
    agg.op::numeric(18,3), agg.dr::numeric(18,3), agg.cr::numeric(18,3), (agg.op + agg.dr - agg.cr)::numeric(18,3)
  FROM agg
  JOIN app.accounts a ON a.company_id = c AND a.id = agg.node
  JOIN app_private.account_tree(c) t ON t.id = a.id
  WHERE t.level <= v_level
    AND (v_after_code IS NULL OR (a.code, a.id) > (v_after_code, p_after))
  ORDER BY a.code, a.id
  LIMIT 5001;
END $$;

-- C-4: كشف الحساب ------------------------------------------------------------------------------
-- حساب ترحيلي أو تجميعي (يشمل فروعه). أول صف (رقمه رقم الحساب) رصيد أول المدة، ثم السطور برقم القيد ومصدره والرصيد الجاري.
-- مرشح مركز التكلفة يحصر السطور ورصيد أول المدة معاً. الصفحة التالية تحمل الرصيد الجاري لأنه يُحسب على المدى كله قبل التصفح.
CREATE FUNCTION app.report_account_statement(p_account uuid, p_from date, p_to date, p_branch uuid, p_cost_center uuid, p_after uuid)
RETURNS TABLE (id uuid, row_kind text, entry_id uuid, line_no smallint, entry_date date, number text, entry_kind text, source_type text, source_id uuid,
  description text, account_id uuid, account_code text, account_name text, branch_id uuid, cost_center_id uuid, cost_center_name text,
  debit numeric(18,3), credit numeric(18,3), balance numeric(18,3), opening numeric(18,3), reversed boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean;
  v_branches uuid[];
  v_from date;
  v_to date;
  v_set uuid[];
  v_open numeric(18,3);
  v_after_date date;
  v_after_entry uuid;
  v_after_line smallint;
  acc app.accounts;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  v_all := app_private.scope_is_all('reports.finance');
  IF NOT v_all THEN
    v_branches := app_private.scope_branches('reports.finance');
    IF p_branch IS NOT NULL AND NOT (p_branch = ANY (v_branches)) THEN RETURN; END IF;
  END IF;
  SELECT * INTO acc FROM app.accounts a WHERE a.company_id = c AND a.id = p_account;
  IF acc.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  v_from := coalesce(p_from, '-infinity'::date);
  SELECT coalesce(p_to, (now() AT TIME ZONE x.timezone)::date) INTO v_to FROM app.companies x WHERE x.id = c;
  WITH RECURSIVE d AS (
    SELECT acc.id AS id
    UNION ALL
    SELECT x.id FROM d JOIN app.accounts x ON x.company_id = c AND x.parent_id = d.id
  ) SELECT array_agg(d.id) INTO v_set FROM d;
  SELECT coalesce(sum(l.amount), 0) INTO v_open
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.account_id = ANY (v_set) AND l.book = 'main' AND l.entry_date < v_from
    AND (p_branch IS NULL OR l.branch_id = p_branch) AND (v_all OR l.branch_id = ANY (v_branches))
    AND (p_cost_center IS NULL OR l.cost_center_id = p_cost_center);
  IF p_after IS NOT NULL AND p_after <> acc.id THEN
    SELECT l.entry_date, l.entry_id, l.line_no INTO v_after_date, v_after_entry, v_after_line
    FROM app.journal_lines l WHERE l.company_id = c AND l.id = p_after AND l.account_id = ANY (v_set);
    IF v_after_date IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  SELECT acc.id, 'opening'::text, NULL::uuid, NULL::smallint, CASE WHEN p_from IS NOT NULL THEN v_from - 1 END, NULL::text, NULL::text, NULL::text, NULL::uuid,
    NULL::text, acc.id, acc.code, acc.name, NULL::uuid, NULL::uuid, NULL::text,
    greatest(v_open, 0)::numeric(18,3), greatest(-v_open, 0)::numeric(18,3), v_open, v_open, false
  WHERE p_after IS NULL
  UNION ALL
  SELECT * FROM (
    SELECT w.id, 'line'::text, w.entry_id, w.line_no, w.entry_date, w.number, w.kind, w.source_type, w.source_id, w.description,
      w.account_id, w.code, w.name, w.branch_id, w.cost_center_id, w.cc_name, w.debit, w.credit, w.balance, v_open, w.reversed
    FROM (
      SELECT l.id, l.entry_id, l.line_no, l.entry_date, app_private.document_number(e.branch_id, 'journal', e.year, e.no) AS number, e.kind,
        e.source_type, e.source_id, coalesce(l.memo, e.description, e.reason) AS description, l.account_id, a.code, a.name, l.branch_id,
        l.cost_center_id, cc.name AS cc_name,
        greatest(l.amount, 0)::numeric(18,3) AS debit, greatest(-l.amount, 0)::numeric(18,3) AS credit,
        (v_open + sum(l.amount) OVER (ORDER BY l.entry_date, l.entry_id, l.line_no))::numeric(18,3) AS balance,
        (e.kind = 'reversal' OR EXISTS (SELECT 1 FROM app.journal_entries r WHERE r.company_id = c AND r.reverses_id = e.id)) AS reversed
      FROM app.journal_lines l
      JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
      JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
      LEFT JOIN app.cost_centers cc ON cc.company_id = l.company_id AND cc.id = l.cost_center_id
      WHERE l.company_id = c AND l.account_id = ANY (v_set) AND l.book = 'main' AND l.entry_date >= v_from AND l.entry_date <= v_to
        AND (p_branch IS NULL OR l.branch_id = p_branch) AND (v_all OR l.branch_id = ANY (v_branches))
        AND (p_cost_center IS NULL OR l.cost_center_id = p_cost_center)
    ) w
    WHERE v_after_date IS NULL OR (w.entry_date, w.entry_id, w.line_no) > (v_after_date, v_after_entry, v_after_line)
    ORDER BY w.entry_date, w.entry_id, w.line_no
    LIMIT 201
  ) z;
END $$;

-- C-6 وتعديل المالك 2: المركز المالي للشركة كلها فقط. مستخدم بنطاق فرع يُرفض في الخادم (FORBIDDEN، السبب COMPANY_SCOPE_REQUIRED).
-- المدة من الحساب أو أقرب سلف له مدة، ومعها سلف المستوى الثاني ليُجمَّع تحته في الواجهة.
DROP FUNCTION app.report_balance_sheet(date, uuid);
CREATE FUNCTION app.report_balance_sheet(p_as_of date, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, type text, section text, term text, balance numeric(18,3), term_total numeric(18,3),
  level2_id uuid, level2_code text, level2_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_to date;
  v_after_code text;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  IF NOT app_private.scope_is_all('reports.finance') THEN
    RAISE EXCEPTION 'balance sheet needs company scope' USING ERRCODE = 'insufficient_privilege', DETAIL = 'COMPANY_SCOPE_REQUIRED';
  END IF;
  SELECT coalesce(p_as_of, (now() AT TIME ZONE x.timezone)::date) INTO v_to FROM app.companies x WHERE x.id = c;
  IF p_after IS NOT NULL THEN
    SELECT a.code INTO v_after_code FROM app.accounts a WHERE a.company_id = c AND a.id = p_after;
    IF v_after_code IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  WITH m AS (SELECT * FROM app_private.ledger_movement(c, '-infinity'::date, v_to, true, NULL, NULL)),
  b AS (
    SELECT a.id, a.code, a.name, a.type, coalesce(a.term, app_private.ancestor_term(c, a.id)) AS term, m.debit - m.credit AS net, t.level2_id,
      EXISTS (SELECT 1 FROM app.account_determination d JOIN app.posting_roles r ON r.key = d.role
              WHERE d.company_id = c AND d.account_id = a.id AND cardinality(r.account_types) > 1) AS signed
    FROM app.accounts a JOIN m ON m.account_id = a.id JOIN app_private.account_tree(c) t ON t.id = a.id
    WHERE a.company_id = c AND m.debit - m.credit <> 0
  ),
  s AS (
    SELECT b.id, b.code, b.name, b.type, CASE WHEN b.type IN ('asset', 'liability') THEN b.term END AS term, b.level2_id,
      CASE WHEN b.type IN ('income', 'expense') THEN 'profit'
           WHEN b.signed THEN CASE WHEN b.net > 0 THEN 'asset' ELSE 'liability' END
           ELSE b.type END AS section,
      (CASE WHEN b.type IN ('income', 'expense') THEN -b.net
            WHEN b.signed THEN abs(b.net)
            WHEN b.type = 'asset' THEN b.net
            ELSE -b.net END)::numeric(18,3) AS balance
    FROM b
  ),
  w AS (SELECT s.*, sum(s.balance) OVER (PARTITION BY s.section, s.term)::numeric(18,3) AS term_total FROM s)
  SELECT w.id, w.code, w.name, w.type, w.section, w.term, w.balance, w.term_total, w.level2_id, l2.code, l2.name
  FROM w LEFT JOIN app.accounts l2 ON l2.company_id = c AND l2.id = w.level2_id
  WHERE v_after_code IS NULL OR (w.code, w.id) > (v_after_code, p_after)
  ORDER BY w.code, w.id
  LIMIT 501;
END $$;

-- C-7 وتعديل المالك 1: أعمار الذمم كما في تاريخ ----------------------------------------------------
-- البند يدخل إن كان تاريخ قيده ≤ التاريخ. المفتوح كما في التاريخ = الأصل − ما خُصِّص منه بتخصيص تاريخه ≤ التاريخ
-- (تاريخ التخصيص = أحدث تاريخي البندين وتاريخ قيده، أو يوم إنشائه إن لم يكن له قيد)، وفك التخصيص يعيد ما أنقصه.
-- العمر = التاريخ − (الاستحقاق، وإلا تاريخ القيد): ≤ 0 غير مستحق. المدينة موجبة للذمم المدينة، والدائنة موجبة للدائنة.
-- ledger: رصيد حسابات الذمم من نوعها في الأستاذ كما في التاريخ وبالنطاق نفسه، فيطابقه مجموع العمود total.
CREATE FUNCTION app.report_aging(p_kind text, p_as_of date, p_after uuid)
RETURNS TABLE (id uuid, name text, not_due numeric(18,3), d1_30 numeric(18,3), d31_60 numeric(18,3), d61_90 numeric(18,3), d90_plus numeric(18,3),
  total numeric(18,3), items integer, ledger numeric(18,3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
  v_as_of date;
  v_tz text;
  v_sign integer;
  v_ledger numeric(18,3);
BEGIN
  PERFORM app_private.require_any('reports.finance');
  p_kind := coalesce(p_kind, 'receivable'); -- بلا نوع ⇒ الذمم المدينة (المسار يرفض غير النوعين)
  IF p_kind NOT IN ('receivable', 'payable') THEN
    RETURN;
  END IF;
  v_sign := CASE p_kind WHEN 'receivable' THEN 1 ELSE -1 END;
  SELECT * INTO s FROM app_private.read_scope('{reports.finance}');
  SELECT x.timezone, coalesce(p_as_of, (now() AT TIME ZONE x.timezone)::date) INTO v_tz, v_as_of FROM app.companies x WHERE x.id = c;
  SELECT coalesce(sum(m.debit - m.credit), 0) * v_sign INTO v_ledger
  FROM app_private.ledger_movement(c, '-infinity'::date, v_as_of, s.is_all, s.branches, NULL) m
  JOIN app.accounts a ON a.company_id = c AND a.id = m.account_id AND a.control_kind = p_kind;
  RETURN QUERY
  WITH it AS (
    SELECT o.id, o.party_id, o.side, o.original, coalesce(o.due_date, l.entry_date) AS due, l.entry_date
    FROM app.open_items o
    JOIN app.journal_lines l ON l.company_id = o.company_id AND l.entry_id = o.entry_id AND l.line_no = o.line_no
    JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id AND a.control_kind = p_kind
    WHERE o.company_id = c AND l.entry_date <= v_as_of AND (s.is_all OR l.branch_id = ANY (s.branches))
  ),
  base AS ( -- ما ينقصه كل تخصيص من البند المدين (bd) والدائن (bk) بالعملة الأساسية، كما في allocate_items
    SELECT al.id, al.debit_item_id, al.credit_item_id, al.kind, al.undoes_id,
      CASE WHEN al.fx_diff >= 0 THEN al.amount - al.fx_diff ELSE al.amount END AS bd,
      CASE WHEN al.fx_diff >= 0 THEN al.amount ELSE al.amount + al.fx_diff END AS bk,
      coalesce(je.entry_date, (al.created_at AT TIME ZONE v_tz)::date) AS d
    FROM app.allocations al LEFT JOIN app.journal_entries je ON je.company_id = al.company_id AND je.id = al.entry_id
    WHERE al.company_id = c
  ),
  eff AS (
    SELECT x.debit_item_id, x.credit_item_id,
      CASE WHEN x.kind = 'unreconcile' THEN -u.bd ELSE x.bd END AS rd,
      CASE WHEN x.kind = 'unreconcile' THEN -u.bk ELSE x.bk END AS rk,
      greatest(x.d, ld.entry_date, lk.entry_date) AS d
    FROM base x
    LEFT JOIN base u ON u.id = x.undoes_id
    JOIN app.open_items di ON di.company_id = c AND di.id = x.debit_item_id
    JOIN app.journal_lines ld ON ld.company_id = c AND ld.entry_id = di.entry_id AND ld.line_no = di.line_no
    JOIN app.open_items ki ON ki.company_id = c AND ki.id = x.credit_item_id
    JOIN app.journal_lines lk ON lk.company_id = c AND lk.entry_id = ki.entry_id AND lk.line_no = ki.line_no
  ),
  op AS (
    SELECT it.party_id, v_as_of - it.due AS age,
      (CASE it.side WHEN 'debit' THEN 1 ELSE -1 END) * v_sign * (it.original - coalesce((
        SELECT sum(CASE WHEN it.side = 'debit' THEN e.rd ELSE e.rk END) FROM eff e
        WHERE e.d <= v_as_of AND (CASE WHEN it.side = 'debit' THEN e.debit_item_id ELSE e.credit_item_id END) = it.id), 0)) AS v
    FROM it
  )
  SELECT op.party_id, max(pa.name),
    coalesce(sum(op.v) FILTER (WHERE op.age <= 0), 0)::numeric(18,3),
    coalesce(sum(op.v) FILTER (WHERE op.age BETWEEN 1 AND 30), 0)::numeric(18,3),
    coalesce(sum(op.v) FILTER (WHERE op.age BETWEEN 31 AND 60), 0)::numeric(18,3),
    coalesce(sum(op.v) FILTER (WHERE op.age BETWEEN 61 AND 90), 0)::numeric(18,3),
    coalesce(sum(op.v) FILTER (WHERE op.age > 90), 0)::numeric(18,3),
    sum(op.v)::numeric(18,3), count(*) FILTER (WHERE op.v <> 0)::integer, v_ledger
  FROM op JOIN app.parties pa ON pa.company_id = c AND pa.id = op.party_id
  WHERE p_after IS NULL OR op.party_id > p_after
  GROUP BY op.party_id
  HAVING sum(op.v) <> 0 OR count(*) FILTER (WHERE op.v <> 0) > 0
  ORDER BY op.party_id
  LIMIT 1001;
END $$;

GRANT EXECUTE ON FUNCTION app.report_trial_balance_tree(date, date, uuid, integer, uuid), app.report_account_statement(uuid, date, date, uuid, uuid, uuid),
  app.report_balance_sheet(date, uuid), app.report_aging(text, date, uuid) TO qayd_app;
