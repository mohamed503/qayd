# طفرات R6-4 الجزء ب: كسر متعمد في أوامر الشراء وأذونات الاستلام (OVER_RECEIPT، RECEIPT_INVOICED، عكس الاستلام بلا رمز)،
# المطابقة الثلاثية (RECEIPT_QTY_EXCEEDED، MATCH_PRICE_DEVIATION، الترحيل بلا رمز)، التكاليف الإضافية (LC_NOT_CAPITALIZABLE،
# MEASURE_MISSING، MANUAL_SUM_MISMATCH، عكس التكاليف بلا رمز)، ومرتجع المشتريات (RETURN_EXCEEDS، INVOICE_HAS_RETURNS،
# INVOICE_HAS_LANDED_COSTS، عكس المرتجع بلا رمز)، وأسباب الخادم.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-4b.py [رقم...]
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M82 = 'database/v2/migrations/0082_purchases_b_po_gr.sql'
M83 = 'database/v2/migrations/0083_purchases_b_landed_costs.sql'
M84 = 'database/v2/migrations/0084_purchases_b_returns.sql'
ERR = 'server/v2/errors.js'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


PB = pg('purchases-b')

MUTATIONS = [
    ('M1 تجاوز كمية أمر الشراء يُقبل (OVER_RECEIPT)', M82, [("        RAISE EXCEPTION 'over receipt on order line %', ol.line_no USING ERRCODE = 'QDSTA', DETAIL = 'OVER_RECEIPT';", "        NULL;")], PB),
    ('M2 عكس استلام مفوتر يُقبل (RECEIPT_INVOICED)', M82, [("    RAISE EXCEPTION 'receipt already invoiced' USING ERRCODE = 'QDSTA', DETAIL = 'RECEIPT_INVOICED';", "    NULL;")], PB),
    ('M3 عكس أذن الاستلام بلا رمز MFA', M82, [("  PERFORM app_private.require_second_factor();\n  d := app_private.guard_gr", "  d := app_private.guard_gr")], PB),
    ('M4 تجاوز كمية الاستلام المجمّعة في الفاتورة يُقبل (RECEIPT_QTY_EXCEEDED)', M82, [("        RAISE EXCEPTION 'invoice qty exceeds uninvoiced receipt qty' USING ERRCODE = 'QDSTA', DETAIL = 'RECEIPT_QTY_EXCEEDED';", "        NULL;")], PB),
    ('M5 انحراف سعر المطابقة الثلاثية يمر بلا سبب (MATCH_PRICE_DEVIATION)', M82, [("          RAISE EXCEPTION '3-way match price deviation % pct', v_ldev USING ERRCODE = 'QDSTA', DETAIL = 'MATCH_PRICE_DEVIATION';", "          NULL;")], PB),
    ('M6 تكلفة غير قابلة للرسملة تُرحّل (LC_NOT_CAPITALIZABLE)', M83, [("      RAISE EXCEPTION 'landed cost type % is not capitalizable under IAS 2', ct.code USING ERRCODE = 'QDSTA', DETAIL = 'LC_NOT_CAPITALIZABLE';", "      NULL;")], PB),
    ('M7 توزيع بالوزن بلا وزن مسجل يمر (MEASURE_MISSING)', M83, [("            RAISE EXCEPTION 'variant missing weight_kg' USING ERRCODE = 'QDSTA', DETAIL = 'MEASURE_MISSING';", "            NULL;")], PB),
    ('M8 توزيع يدوي بمجموع مخالف يمر (MANUAL_SUM_MISMATCH)', M83, [("        RAISE EXCEPTION 'manual allocation sum % <> line base %', v_m_sum, v_amt_base USING ERRCODE = 'QDSTA', DETAIL = 'MANUAL_SUM_MISMATCH';", "        NULL;")], PB),
    ('M9 عكس سند التكاليف بلا رمز MFA', M83, [("  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_lc_reverse", "  RETURN app_private.do_lc_reverse")], PB),
    ('M10 مرتجع يتجاوز الكمية المتبقية يُرحّل (RETURN_EXCEEDS)', M84, [("      RAISE EXCEPTION 'return qty exceeds remaining invoice qty' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_EXCEEDS';", "      NULL;")], PB),
    ('M11 عكس فاتورة عليها مرتجع مرحّل يُقبل (INVOICE_HAS_RETURNS)', M84, [("    RAISE EXCEPTION 'invoice has posted purchase returns' USING ERRCODE = 'QDSTA', DETAIL = 'INVOICE_HAS_RETURNS';", "    NULL;")], PB),
    ('M12 عكس فاتورة عليها تكاليف إضافية مرحّلة يُقبل (INVOICE_HAS_LANDED_COSTS)', M84, [("    RAISE EXCEPTION 'invoice has posted landed costs' USING ERRCODE = 'QDSTA', DETAIL = 'INVOICE_HAS_LANDED_COSTS';", "    NULL;")], PB),
    ('M13 عكس مرتجع المشتريات بلا رمز MFA', M84, [("  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_purchase_return_reverse", "  RETURN app_private.do_purchase_return_reverse")], PB),
    ('M14 سبب MATCH_PRICE_DEVIATION لا يصل للواجهة', ERR, [("'MATCH_PRICE_DEVIATION', ", "")], PB),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-4b-{index:02d}.log'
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
