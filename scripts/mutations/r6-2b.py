# طفرات R6-2 الجزء ب: كسر متعمد في البراند والمستوى الرابع والقطع المختارة في المناقلة وجرد الدفعات والقطع والتخفيض وقراءات 0067 وإصلاحات 0068 و0069 يجب أن يُسقط اختباراً.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-2b.py [رقم...]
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
M64 = 'database/v2/migrations/0064_brands_filters_category_level4.sql'
M65 = 'database/v2/migrations/0065_inventory_part_b_transfers.sql'
M66 = 'database/v2/migrations/0066_inventory_part_b_counts_writedown.sql'
M67 = 'database/v2/migrations/0067_inventory_part_b_request_read.sql'
M68 = 'database/v2/migrations/0068_inventory_part_b_browser_fixes.sql'
M69 = 'database/v2/migrations/0069_transit_warehouse_auto.sql'
ERR = 'server/v2/errors.js'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


IB = pg('inventory-b')
BR = pg('brands')
PR = pg('products')
MUTATIONS = [
    ('B1 المستوى الخامس مقبول', M64, [("CHECK (depth BETWEEN 1 AND 4)", "CHECK (depth BETWEEN 1 AND 5)"), ("NEW.depth > 4 THEN", "NEW.depth > 5 THEN")], PR),
    ('B2 تصفية البراند معطّلة', M64, [("AND p.brand_id = CASE WHEN p_brand <> 'none' THEN lower(p_brand)::uuid END", "AND true")], BR),
    ('B3 «بلا براند» تعرض كل الأصناف', M64, [("(p_brand = 'none' AND p.brand_id IS NULL)", "(p_brand = 'none')")], BR),
    ('B4 القطعة تُختار من غير مخزن المصدر', M65, [("u.disposition <> 'stock' OR u.warehouse_id <> tr.from_warehouse_id", "u.disposition <> 'stock'")], IB),
    ('B5 القطعة في تحويلين معاً', M65, [("x.unit_id = su AND x.state IN ('picked', 'sent')) THEN", "x.unit_id = su AND false) THEN")], IB),
    ('B6 الجرد الحي يقبل الصنف المتتبع', M66, [("IF pol = 'live' AND EXISTS", "IF false AND EXISTS")], IB),
    ('B7 القطعة في مخزن آخر تُبلَّغ كمجهولة', M66, [("DETAIL = 'SERIAL_ELSEWHERE:' || coalesce(u.warehouse_id::text, 'transit') || ':' || left(se, 64);", "DETAIL = 'SERIAL_UNKNOWN:' || left(se, 64);")], IB),
    ('B8 التخفيض بلا جلسة بالرمز', M66, [("IF NOT app_private.session_mfa(app.session_id()) THEN", "IF false THEN")], IB),
    ('B9 التخفيض بلا إعادة تحقق حديثة', M66, [("  END IF;\n  PERFORM app_private.require_fresh();\nEND $$;", "  END IF;\nEND $$;")], IB),
    ('B10 الجرد غير أعمى للعادّ', M68, [("CASE WHEN can_see_exp THEN l.expected_qty END", "l.expected_qty")], IB),
    ('B11 سطر الجرد بلا بطاقة الصنف', M68, [("    app_private.variant_card(l.variant_id, NULL)\n  FROM app.count_lines", "    NULL::jsonb\n  FROM app.count_lines")], IB),
    ('B12 سطر الطلب بلا اسم الصنف ووحدته', M67, [(" || app_private.variant_card(l.variant_id, NULL) ORDER BY l.line_no", " ORDER BY l.line_no")], IB),
    ('B13 سبب «الجرد المتتبع يلزمه التجميد» مخفي عن الواجهة', ERR, [("['TRACKED_COUNT_NEEDS_FREEZE', 'REQUEST_LIMIT',", "['REQUEST_LIMIT',")], IB),
    ('B14 مخزن القطعة لا يُعرض للواجهة', ERR, [("{ code, details: { reason, warehouse: rest[0], serial: rest.slice(1).join(':') } }", "{ code, details: { reason, serial: rest.slice(1).join(':') } }")], IB),
    ('B15 جلسة جرد مجهولة تُقرأ قائمة فارغة بدل 404', M68, [("    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';\n  END IF;\n  can_see_exp", "    RETURN;\n  END IF;\n  can_see_exp")], IB),
    ('B16 الفرع الذي لا يشارك يرجع 404 غامضاً', M68, [("USING ERRCODE = 'QDSTA', DETAIL = 'BRANCH_NOT_SHARING';", "USING ERRCODE = 'P0002';")], IB),
    ('B17 فرع بلا مخزن طريق يرفض أول مناقلة', M69, [("    IF n = 0 THEN\n      w := app_private.new_id();", "    IF false THEN\n      w := app_private.new_id();")], IB),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-2b-{index:02d}.log'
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
