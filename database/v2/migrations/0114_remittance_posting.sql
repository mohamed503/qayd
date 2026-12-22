-- R6-9 التوريد وتسوية شركات التوصيل وكشف الحساب والاستثناءات (2/4):
-- أحداث الترحيل المحاسبي في القالبين (v1 وv2) مع برهان البذور — بلا أرقام حسابات ثابتة.
--   1. courier_remittance_settled: D net (treasury) + D commission (delivery_expense) + D fees (delivery_expense)
--                                  = C gross (courier_clearing) + C claim_offset (courier_claims)
--   2. courier_short_writeoff:     D amount (courier_loss) / C amount (courier_clearing)
--   3. courier_over_refund:        D amount (courier_clearing) / C amount (treasury)
--   4. courier_over_income:        D amount (courier_clearing) / C amount (other_income)
--   5. courier_claim_collected:    D amount (treasury) / C amount (courier_claims)
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;

INSERT INTO app.accounting_event_types (key, name, capability) VALUES
  ('courier_remittance_settled', 'تسوية كشف توريد مندوب أو شركة توصيل', 'sales'),
  ('courier_short_writeoff', 'شطب عجز توريد توصيل', 'sales'),
  ('courier_over_refund', 'رد زيادة توريد توصيل', 'sales'),
  ('courier_over_income', 'إثبات زيادة توريد كإيراد آخر', 'sales'),
  ('courier_claim_collected', 'تحصيل تعويض فقد أو تلف من شركة توصيل', 'sales');

INSERT INTO app.accounting_event_sources (event_key, key, kind, "values") VALUES
  ('courier_remittance_settled', 'net', 'amount', '{}'),
  ('courier_remittance_settled', 'commission', 'amount', '{}'),
  ('courier_remittance_settled', 'fees', 'amount', '{}'),
  ('courier_remittance_settled', 'gross', 'amount', '{}'),
  ('courier_remittance_settled', 'claim_offset', 'amount', '{}'),
  ('courier_short_writeoff', 'amount', 'amount', '{}'),
  ('courier_over_refund', 'amount', 'amount', '{}'),
  ('courier_over_income', 'amount', 'amount', '{}'),
  ('courier_claim_collected', 'amount', 'amount', '{}');

-- متطابقة القيد المركّب: gross = net + commission + fees - claim_offset
INSERT INTO app.accounting_event_identities (event_key, amount_key, term_key, coefficient) VALUES
  ('courier_remittance_settled', 'gross', 'net', 1),
  ('courier_remittance_settled', 'gross', 'commission', 1),
  ('courier_remittance_settled', 'gross', 'fees', 1),
  ('courier_remittance_settled', 'gross', 'claim_offset', -1);

INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', v, e
FROM generate_series(1, 2) AS v,
     unnest(ARRAY[
       'courier_remittance_settled',
       'courier_short_writeoff',
       'courier_over_refund',
       'courier_over_income',
       'courier_claim_collected'
     ]) AS e;

INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', v, x.event, x.line, x.grp, CASE x.side WHEN 'D' THEN 'debit' ELSE 'credit' END, x.amount, x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('courier_remittance_settled', 1, 1, 'D', 'net', 'treasury'),
  ('courier_remittance_settled', 2, 1, 'D', 'commission', 'delivery_expense'),
  ('courier_remittance_settled', 3, 1, 'D', 'fees', 'delivery_expense'),
  ('courier_remittance_settled', 4, 1, 'C', 'gross', 'courier_clearing'),
  ('courier_remittance_settled', 5, 1, 'C', 'claim_offset', 'courier_claims'),
  ('courier_short_writeoff', 1, 1, 'D', 'amount', 'courier_loss'),
  ('courier_short_writeoff', 2, 1, 'C', 'amount', 'courier_clearing'),
  ('courier_over_refund', 1, 1, 'D', 'amount', 'courier_clearing'),
  ('courier_over_refund', 2, 1, 'C', 'amount', 'treasury'),
  ('courier_over_income', 1, 1, 'D', 'amount', 'courier_clearing'),
  ('courier_over_income', 2, 1, 'C', 'amount', 'other_income'),
  ('courier_claim_collected', 1, 1, 'D', 'amount', 'treasury'),
  ('courier_claim_collected', 2, 1, 'C', 'amount', 'courier_claims')
) AS x (event, line, grp, side, amount, role)
JOIN app.posting_roles r ON r.key = x.role
CROSS JOIN generate_series(1, 2) AS v;

ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;

-- برهان البذور: كل الأحداث الخمسة متوازنة وسليمة في القالبين v1 وv2، وكل دور له حساب، والأقفال تطابق control_kind
DO $$
DECLARE
  t record;
  bad text;
BEGIN
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s
           WHERE s.event_key IN (
             'courier_remittance_settled', 'courier_short_writeoff',
             'courier_over_refund', 'courier_over_income', 'courier_claim_collected'
           ) LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key), '[]'::jsonb);
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % % is invalid (%)', t.template_key, t.version, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM app.template_rule_sets s WHERE s.event_key IN (
        'courier_remittance_settled', 'courier_short_writeoff',
        'courier_over_refund', 'courier_over_income', 'courier_claim_collected')) <> 10 THEN
    RAISE EXCEPTION 'R6-9 rule sets count mismatch';
  END IF;
  IF (SELECT count(*) FROM app.template_rule_lines WHERE template_key = 'general' AND version = 2)
     <> (SELECT count(*) FROM app.template_rule_lines WHERE template_key = 'general' AND version = 1) THEN
    RAISE EXCEPTION 'templates v1 and v2 differ';
  END IF;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE NOT EXISTS (SELECT 1 FROM app.template_role_accounts r
             WHERE r.template_key = l.template_key AND r.version = l.version AND r.role = l.role)) THEN
    RAISE EXCEPTION 'template role without account';
  END IF;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l JOIN app.posting_roles r ON r.key = l.role WHERE l.locked IS DISTINCT FROM (r.control_kind IS NOT NULL)) THEN
    RAISE EXCEPTION 'locked lines differ from control roles';
  END IF;
END $$;
