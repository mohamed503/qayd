-- مجموعتان، 3 شركات (1 و2 في مجموعة، و3 موقوفة)، لكل شركة فرعان ونشاطان و4 مخازن ونقطتا بيع. u1 مالك الثلاث، وu2 في الأولى.
DO $$
DECLARE
  p text := '00000000-0000-7000-8000-';
  n int;
  i int;
  c uuid;
BEGIN
  FOR i IN 1..2 LOOP
    INSERT INTO app.users (id, display_name) VALUES ((p || lpad((900000 + i)::text, 12, '0'))::uuid, 'مستخدم ' || i);
    INSERT INTO app.user_identities (id, user_id, provider, subject, verified_at)
    VALUES ((p || lpad((910000 + i)::text, 12, '0'))::uuid, (p || lpad((900000 + i)::text, 12, '0'))::uuid, 'email', 'u' || i || '@seed.test', now());
  END LOOP;
  INSERT INTO app.company_groups (id, name) VALUES
    ((p || lpad('1', 12, '0'))::uuid, 'مجموعة 1'), ((p || lpad('2', 12, '0'))::uuid, 'مجموعة 2');
  FOR n IN 1..3 LOOP
    c := (p || lpad((n * 1000)::text, 12, '0'))::uuid;
    INSERT INTO app.companies (id, group_id, name, status, base_currency, timezone)
    VALUES (c, (p || lpad((CASE WHEN n < 3 THEN 1 ELSE 2 END)::text, 12, '0'))::uuid, 'شركة ' || n,
            CASE WHEN n = 3 THEN 'suspended' ELSE 'active' END, 'LYD', 'Africa/Tripoli');
    FOR i IN 1..2 LOOP
      INSERT INTO app.branches (id, company_id, code, name, is_default)
      VALUES ((p || lpad((n * 1000 + 10 + i)::text, 12, '0'))::uuid, c, 'B' || i, 'فرع ' || i, i = 1);
      INSERT INTO app.activities (id, company_id, code, name, sector_key)
      VALUES ((p || lpad((n * 1000 + 20 + i)::text, 12, '0'))::uuid, c, 'A' || i, 'نشاط ' || i, 'clothing');
    END LOOP;
    INSERT INTO app.branch_activities (company_id, branch_id, activity_id)
    VALUES (c, (p || lpad((n * 1000 + 11)::text, 12, '0'))::uuid, (p || lpad((n * 1000 + 21)::text, 12, '0'))::uuid);
    FOR i IN 1..4 LOOP
      INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind)
      VALUES ((p || lpad((n * 1000 + 30 + i)::text, 12, '0'))::uuid, c,
              (p || lpad((n * 1000 + 10 + CASE WHEN i = 2 THEN 2 ELSE 1 END)::text, 12, '0'))::uuid,
              'W' || i, 'مخزن ' || i, (ARRAY['sales','sales','central','damaged'])[i]);
    END LOOP;
    FOR i IN 1..2 LOOP
      INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id)
      VALUES (c, (p || lpad((n * 1000 + 10 + i)::text, 12, '0'))::uuid, (p || lpad((n * 1000 + 30 + i)::text, 12, '0'))::uuid);
      INSERT INTO app.pos_registers (id, company_id, branch_id, default_warehouse_id, code, name)
      VALUES ((p || lpad((n * 1000 + 40 + i)::text, 12, '0'))::uuid, c, (p || lpad((n * 1000 + 10 + i)::text, 12, '0'))::uuid,
              (p || lpad((n * 1000 + 30 + i)::text, 12, '0'))::uuid, 'R' || i, 'نقطة ' || i);
    END LOOP;
    INSERT INTO app.company_memberships (id, company_id, user_id) VALUES ((p || lpad((n * 1000 + 51)::text, 12, '0'))::uuid, c, (p || lpad('900001', 12, '0'))::uuid);
    INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by)
    VALUES ((p || lpad((n * 1000 + 61)::text, 12, '0'))::uuid, c, (p || lpad((n * 1000 + 51)::text, 12, '0'))::uuid, '00000000-0000-7000-9000-000000000001', (p || lpad('900001', 12, '0'))::uuid);
  END LOOP;
  INSERT INTO app.company_memberships (id, company_id, user_id) VALUES
    ((p || lpad('1052', 12, '0'))::uuid, (p || lpad('1000', 12, '0'))::uuid, (p || lpad('900002', 12, '0'))::uuid);
END $$;
-- R5-01: كل شركة بدفترها من القالب العام (كما يفعل create_company_rows).
SELECT app_private.apply_accounting_template(id, 'general', NULL) FROM app.companies ORDER BY id;
