# طفرات R6-2 الجزء أ: كسر متعمد في الباركود الداخلي والوحدات ومسودات أول المدة والقراءات يجب أن يُسقط اختباراً.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-2a.py [رقم...]
# QAYD_PG2_CMD (اختياري): أمر يأخذ بادئة ملف الاختبار بدل «npm run test:pg2 --» (مثل qt في بيئة السحابة).
# الملف يُعاد لأصله بايتاً ببايت في finally، ويُتحقق من ذلك بالبصمة.
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M = 'database/v2/migrations/0063_inventory_part_a.sql'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


IA = pg('inventory-a')
MUTATIONS = [
    ('M1 رقم التحقق EAN-13 بوزن خاطئ', M, [("CASE WHEN i % 2 = 0 THEN 3 ELSE 1 END", "CASE WHEN i % 2 = 0 THEN 1 ELSE 3 END")], IA),
    ('M2 الباركود الداخلي لا يتخطى المستعمل', M, [("    EXIT WHEN NOT EXISTS (SELECT 1 FROM app.variant_barcodes x WHERE x.company_id = c AND x.barcode = b);", "    EXIT;")], IA),
    ('M3 الخدمة تأخذ باركوداً داخلياً', M, [("     AND (SELECT x.kind FROM app.products x WHERE x.company_id = c AND x.id = p_product) <> 'service' THEN", "     THEN")], IA),
    ('M4 معامل الوحدة 1 مقبول', M, [("        PERFORM app_private.invalid('units');", "        NULL;")], IA),
    ('M5 المخزن التالف يقبل أول المدة', M, [("  IF NOT (SELECT x.is_sellable AND x.status = 'active' FROM app.warehouses x WHERE x.company_id = c AND x.id = w) THEN", "  IF false THEN")], IA),
    ('M6 بلا فحص النسخة', M, [("OR (p_version::text)::numeric <> d.version THEN", "OR false THEN")], IA),
    ('M7 المسودة المرحّلة تُعدَّل', M, [("  IF d.status <> 'draft' THEN", "  IF false THEN")], IA),
    ('M8 تاريخ العملية لا يُطابق تاريخ المسودة', M, [("  IF op_date IS DISTINCT FROM d.doc_date THEN", "  IF false THEN")], IA),
    ('M9 الترحيل بلا تكلفة', M, [("    IF x -> 'cost' = 'null'::jsonb THEN\n      PERFORM app_private.invalid('cost');", "    IF false THEN\n      PERFORM app_private.invalid('cost');")], IA),
    ('M10 الوحدة لا تُحوَّل إلى الأساسية', M, [("    bq := (x ->> 'qty')::numeric * f;", "    bq := (x ->> 'qty')::numeric;")], IA),
    ('M11 القيمة بالتقريب مرة واحدة على المجموع', M, [("'value', (cur ->> 'value')::numeric + round((x ->> 'qty')::numeric * (x ->> 'cost')::numeric, 3),", "'value', (cur ->> 'value')::numeric + round((x ->> 'qty')::numeric * (x ->> 'cost')::numeric, 1),")], IA),
    ('M12 أول المدة مرتين لنفس الصنف والمخزن', M, [("WHERE (r ->> 'seq')::bigint > 1) THEN", "WHERE false) THEN")], IA),
    ('M13 الأرصدة بلا فحص المخزن', M, [("    WHERE s.company_id = c AND s.variant_id = v.id AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)\n      AND app_private.can('inventory.view', NULL, s.warehouse_id, NULL, app_private.activity_list(p.activity_id))) x",
       "    WHERE s.company_id = c AND s.variant_id = v.id AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)\n      AND true) x")], IA),
    ('M14 ترقيم الحركات بلا شرط after', M, [("    AND (p_after IS NULL OR app_private.movement_key(m.document_id, m.line_no) < p_after)", "    AND true")], IA),
    ('M15 تصفية الحركات بالنوع معطّلة', M, [("AND (p_type IS NULL OR d.type = p_type)", "AND true")], IA),
    ('M16 الكاشير يرى فواتير أول المدة', 'server/v2/authz/registry.js',
     [("'/api/v2/companies/{id}/opening-stock': { permissions: ['inventory.adjust']", "'/api/v2/companies/{id}/opening-stock': { permissions: ['catalog.view']")], IA),
]


def digest(b):
    return hashlib.sha256(b).hexdigest()


def run(index, name, rel, edits, cmd):
    path = ROOT / rel
    original = path.read_bytes()
    text = original.decode('utf-8')
    for old, new in edits:
        n = text.count(old)
        if n != 1:
            return f'{name}: نص الطفرة وُجد {n} مرة (المطلوب 1) — لم تُشغَّل', False
        text = text.replace(old, new, 1)
    try:
        path.write_bytes(text.encode('utf-8'))
        t0 = time.time()
        r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, encoding='utf-8', errors='replace')
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-2a-{index:02d}.log'
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(r.stdout + r.stderr, encoding='utf-8')
        killed = r.returncode != 0
        return f"{name}: {'قُتلت ✓' if killed else 'نجت ✗'} ({time.time() - t0:.0f}s، رمز الخروج {r.returncode})", killed
    finally:
        path.write_bytes(original)
        assert digest(path.read_bytes()) == digest(original), f'{rel} لم يُستعد!'


def main():
    picks = {int(a) for a in sys.argv[1:]} or set(range(1, len(MUTATIONS) + 1))
    results = []
    for i, m in enumerate(MUTATIONS, start=1):
        if i not in picks:
            continue
        line, killed = run(i, *m)
        print(line, flush=True)
        results.append(killed)
    print(f'\nالمجموع: {sum(results)}/{len(results)} قُتلت')
    sys.exit(0 if all(results) else 1)


if __name__ == '__main__':
    main()
