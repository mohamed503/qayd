-- حد الشركة (R2-01 §6، R3-01 §8).
SET LOCAL ROLE qayd_owner;

DO $$
DECLARE
  t text;
  k text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_groups','companies','activities','branches','branch_activities','warehouses','branch_warehouses','pos_registers'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    -- company_groups بلا سياسة: رفض كامل حتى عضويات المجموعة (R3-3).
    CONTINUE WHEN t = 'company_groups';
    k := CASE WHEN t = 'companies' THEN 'id' ELSE 'company_id' END;
    EXECUTE format(
      'CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (%I = (SELECT app.company_id())) WITH CHECK (%I = (SELECT app.company_id()))',
      t, k, k);
    EXECUTE format('GRANT SELECT ON app.%I TO qayd_app', t);
  END LOOP;
END $$;

-- begin_context يحتاج حالة الشركة قبل وجود سياق: عمودان فقط.
CREATE POLICY context_bootstrap ON app.companies FOR SELECT TO qayd_context USING (true);
GRANT SELECT (id, status) ON app.companies TO qayd_context;
