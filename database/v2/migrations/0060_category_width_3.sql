-- R6-1 T7 (قرار المالك عند موافقته على نموذج شجرة الفئات): ثلاثة أرقام لكل مستوى من الفئات بدل رقمين،
-- فيتسع كل أب لـ999 فئة: 002 ثم 002001 ثم 002001001. العدّادات لا تتغيّر (آخر رقم تحت كل أب كما هو)،
-- والرقم الموجود يُعاد بناؤه بحشو كل جزء من رقمين إلى ثلاثة، فيبقى الترتيب والتسلسل وانعدام الفجوات.
-- الرقم ثابت بعد الإدراج (t21_code)، فيُوقف هذا المشغّل لهذه المعاملة وحدها ثم يُعاد.
SET LOCAL ROLE qayd_owner;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['numbering_defaults', 'numbering_schemes', 'categories'] LOOP
    EXECUTE format('CREATE POLICY migrate_0060 ON app.%I FOR ALL TO qayd_owner USING (true) WITH CHECK (true)', t);
  END LOOP;

  UPDATE app.numbering_defaults SET width = 3 WHERE entity = 'category';
  UPDATE app.numbering_schemes SET width = 3 WHERE entity = 'category' AND width = 2;

  -- على مرحلتين كي لا يصطدم رقم جديد برقم قديم لم يُحوَّل بعد في الفهرس الفريد:
  -- 9 + القديم (أطواله فردية 3،5،7 ويبدأ بـ9، فلا يطابق قديماً ولا جديداً) ثم الجديد.
  ALTER TABLE app.categories DISABLE TRIGGER t21_code;
  UPDATE app.categories SET code = '9' || code WHERE char_length(code) = 2 * depth;
  UPDATE app.categories x SET code = (
    SELECT string_agg(lpad(m[1], 3, '0'), '' ORDER BY i) FROM regexp_matches(substr(x.code, 2), '(..)', 'g') WITH ORDINALITY AS s (m, i)
  ) WHERE x.code LIKE '9%' AND char_length(x.code) = 2 * x.depth + 1;
  ALTER TABLE app.categories ENABLE TRIGGER t21_code;

  FOREACH t IN ARRAY ARRAY['numbering_defaults', 'numbering_schemes', 'categories'] LOOP
    EXECUTE format('DROP POLICY migrate_0060 ON app.%I', t);
  END LOOP;
END $$;
