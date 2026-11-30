-- تصنيف كل FK: هل يخدمه فهرس؟ (full = كل أعمدته في بداية فهرس كامل، prefix = أول عمود فقط، partial = فهرس جزئي كامل الأعمدة)
WITH fk AS (
  SELECT c.oid, c.conrelid, c.conname, c.conkey, c.confrelid, c.confdeltype
  FROM pg_constraint c WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
), ix AS (
  SELECT f.oid,
    bool_or(i.indpred IS NULL AND (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(f.conkey)] @> f.conkey) AS is_full,
    bool_or(i.indpred IS NOT NULL AND (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(f.conkey)] @> f.conkey) AS is_partial,
    bool_or(i.indpred IS NULL AND (string_to_array(i.indkey::text, ' ')::int2[])[1] = ANY (f.conkey)) AS is_prefix
  FROM fk f LEFT JOIN pg_index i ON i.indrelid = f.conrelid AND i.indisvalid GROUP BY f.oid
), cls AS (
  SELECT fk.*, CASE WHEN is_full THEN 'full' WHEN is_partial THEN 'partial' WHEN is_prefix THEN 'prefix' ELSE 'none' END AS kind
  FROM fk JOIN ix USING (oid)
)
SELECT kind, count(*) AS fks, string_agg(conrelid::regclass || '.' || conname, ', ' ORDER BY conrelid::regclass::text) FILTER (WHERE kind = 'none') AS names
FROM cls GROUP BY kind ORDER BY kind;
