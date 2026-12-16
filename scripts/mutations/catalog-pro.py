# طفرات الكتالوج الاحترافي (R6-4، K1–K18): كسر متعمد في سلسلة التعبئة (المحتوى 1، الأب اللاحق، الافتراضي المكرر، الوحدة الأساسية
# مستوىً)، وقفل الوحدة الأساسية (التعبئة، مسودة الفاتورة، المشغّل)، ووراثة التعبئة للمتغير الجديد وباركودها، والقاموس والحقول
# المخصصة (الاسم المكرر، نوع القائمة)، والاستيراد (البصمة، منع الحفظ مع الأخطاء، السعر السالب، الموجود بالاسم).
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/catalog-pro.py [رقم...]
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M89 = 'database/v2/migrations/0089_catalog_pro_engine.sql'
M90 = 'database/v2/migrations/0090_catalog_pro_card.sql'
M91 = 'database/v2/migrations/0091_catalog_pro_fields.sql'
M92 = 'database/v2/migrations/0092_catalog_pro_import.sql'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


CP = pg('catalog-pro')

MUTATIONS = [
    ('M1 مستوى فرعي بمحتوى 1 يُقبل (عامله يساوي أباه)', M90, [("'contains'), 0) IN (0, 1) THEN", "'contains'), 0) IN (0) THEN")], CP),
    ('M2 الأب يُقبل من مستوى لاحق', M90, [("NOT IN (SELECT generate_series(0, i - 1))", "NOT IN (SELECT generate_series(0, n - 1))")], CP),
    ('M3 أكثر من افتراضي للشراء يُقبل', M90, [("IF buys > 1 OR sells > 1 THEN", "IF sells > 1 THEN")], CP),
    ('M4 الوحدة الأساسية تُقبل مستوى تعبئة', M90, [("IF nm IS NULL OR app_private.norm_value(nm) = app_private.norm_value(pr.base_unit)\n", "IF nm IS NULL\n")], CP),
    ('M5 التعبئة لا تقفل الوحدة الأساسية', M89, [("RETURN 'packaging';", "RETURN NULL;")], CP),
    ('M6 مسودة فاتورة الشراء لا تقفل الوحدة الأساسية', M89, [("(VALUES ('purchase_invoices', 'd.body -> ''lines'''), ('purchase_orders'", "(VALUES ('purchase_orders'")], CP),
    ('M7 مشغّل القفل معطَّل (الأمر يعتمد عليه)', M89, [("IF NEW.base_unit IS DISTINCT FROM OLD.base_unit AND app_private.base_unit_lock(NEW.company_id, NEW.id) IS NOT NULL THEN", "IF false THEN")], CP),
    ('M8 المتغير الجديد لا يرث التعبئة (K9)', M90, [("      PERFORM app_private.copy_packaging(src, var, svc);", "      NULL;")], CP),
    ('M9 التعبئة الموروثة بلا باركود داخلي', M90, [("    IF NOT p_service THEN\n      INSERT INTO app.variant_barcodes", "    IF false THEN\n      INSERT INTO app.variant_barcodes")], CP),
    ('M10 اسم وحدة مكرر في القاموس يُقبل', M90, [("RAISE EXCEPTION 'unit name exists' USING ERRCODE = 'QDSTA', DETAIL = 'DUPLICATE_NAME';", "NULL;")], CP),
    ('M11 قيمة خارج خيارات القائمة تُقبل', M91, [(" OR (d.type = 'list' AND NOT d.options ? r.value_text) THEN", " THEN")], CP),
    ('M12 حفظ ملف تغيّر بعد المعاينة (البصمة)', M92, [("IF p ->> 'fingerprint' IS DISTINCT FROM fp THEN", "IF false THEN")], CP),
    ('M13 الحفظ يمضي رغم الأخطاء', M92, [("IF jsonb_array_length(errs) > 0 THEN", "IF false THEN")], CP),
    ('M14 السعر السالب يُقبل في الاستيراد', M92, [("(r ->> 'price')::numeric < 0 OR", "(r ->> 'price')::numeric < -1000 OR")], CP),
    ('M15 الصنف الموجود بالاسم لا يُتجاهل (K17)', M92, [("\n    UNION SELECT rw.r ->> 'key' FROM rw JOIN names ON names.key = rw.r ->> 'key')", ")")], CP),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-catalog-pro-{index:02d}.log'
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
