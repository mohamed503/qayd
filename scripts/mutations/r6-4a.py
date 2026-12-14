# طفرات R6-4 الجزء أ: كسر متعمد في فاتورة الشراء (رقم المورد وتطبيعه وسنته، إلزامه بإعداد المدير، التاريخ، السعر الفعلي وحده،
# الرمز في العكس، البونص في الكمية، الدفعة المقدمة، الحالة)، وفي محرك 0079 (نوع السعر، E7 بلا قاعدة) وفي أسباب الخادم.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-4a.py [رقم...]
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
M79 = 'database/v2/migrations/0079_purchases_a_engine.sql'
M80 = 'database/v2/migrations/0080_purchases_a_invoices.sql'
ERR = 'server/v2/errors.js'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


PA = pg('purchases-a')

MUTATIONS = [
    ('M1 رقم المورد المكرر يُرحَّل', M80, [("               AND x.no_year = d.no_year AND x.status = 'posted' AND x.id <> d.id) THEN", "               AND x.no_year = d.no_year AND x.status = 'posted' AND x.id <> d.id AND false) THEN")], PA),
    ('M2 التطبيع لا يوحّد حالة الأحرف', M80, [("  SELECT nullif(upper(regexp_replace(", "  SELECT nullif((regexp_replace(")], PA),
    ('M3 الترقيم السنوي لا يفصل السنوات', M80, [("                      THEN extract(year FROM d.doc_date)::smallint ELSE 0 END;", "                      THEN 0 ELSE 0 END;")], PA),
    ('M4 إلزام رقم المورد لا يُطبَّق', M80, [("    PERFORM app_private.invalid_why('supplier_no', 'SUPPLIER_NO_REQUIRED', NULL);", "    NULL;")], PA),
    ('M5 فاتورة بتاريخ مستقبلي تُرحَّل', M80, [("    PERFORM app_private.invalid_why('date', 'FUTURE_DATE', NULL);", "    NULL;")], PA),
    ('M6 السعر الفعلي فوق الحد بلا سبب', M80, [("        IF v_reason IS NULL OR char_length(v_reason) < 3 THEN\n          RAISE EXCEPTION 'actual rate deviates", "        IF false THEN\n          RAISE EXCEPTION 'actual rate deviates")], PA),
    ('M7 السعر الفعلي فوق الحد بلا رمز', M80, [("          RAISE EXCEPTION 'actual rate deviates % pct', v_dev USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_DEVIATION';\n        END IF;\n        PERFORM app_private.require_second_factor();", "          RAISE EXCEPTION 'actual rate deviates % pct', v_dev USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_DEVIATION';\n        END IF;")], PA),
    ('M8 العكس بلا رمز', M80, [("BEGIN\n  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_purchase_reverse(p_op, p, p_expected);", "BEGIN\n  RETURN app_private.do_purchase_reverse(p_op, p, p_expected);")], PA),
    ('M9 البونص لا يدخل المخزون', M80, [("    bq := ((x ->> 'qty')::numeric + (x ->> 'bonus')::numeric) * f;", "    bq := (x ->> 'qty')::numeric * f;")], PA),
    ('M10 الدفعة المقدمة تتجاوز الفاتورة', M80, [("  IF v_adv_total > v_total THEN\n    PERFORM app_private.invalid_why('advances', 'ADVANCE_EXCEEDS', NULL);", "  IF false THEN\n    PERFORM app_private.invalid_why('advances', 'ADVANCE_EXCEEDS', NULL);")], PA),
    ('M11 المرجع رسمي ولو وُجد الموازي', M80, [("        v_ref := (app_private.fx_rate_of(c, d.currency, v_at, 'market')).rate;", "        v_ref := (app_private.fx_rate_of(c, d.currency, v_at, 'official')).rate;")], PA),
    ('M12 سعر الصرف يتجاهل نوعه', M79, [("x.currency = p_currency AND x.rate_type = v_type AND x.status = 'approved'", "x.currency = p_currency AND x.status = 'approved'")], PA),
    ('M13 E7: نوع المشغّل بلا قاعدة يمر صامتاً', M79, [("  IF NOT EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type) THEN\n    RAISE EXCEPTION 'no stock posting rule for %', d.type", "  IF false THEN\n    RAISE EXCEPTION 'no stock posting rule for %', d.type")], PA),
    ('M14 سبب DUPLICATE_SUPPLIER_INVOICE لا يصل للواجهة', ERR, [("  'DUPLICATE_SUPPLIER_INVOICE', ", "  ")], PA),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-4a-{index:02d}.log'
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
