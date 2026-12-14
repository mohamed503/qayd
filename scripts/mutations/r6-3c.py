# طفرات R6-3 الجزء ج: كسر متعمد في التقارير (الميزان الشجري، كشف الحساب برصيده الأول وجاريه ومركز التكلفة والمعكوس،
# المركز المالي ونطاق الفرع ووراثة المدة، أعمار الذمم كما في تاريخ) وفي تسوية المصرف (التكرار، المطابقة، الإنهاء بالرمز والفرق،
# إعادة الفتح، العملة، المعلّق المنقول، منع العكس) وفي أسباب الخادم.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-3c.py [رقم...]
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
M77 = 'database/v2/migrations/0077_accounting_c_reports.sql'
M78 = 'database/v2/migrations/0078_accounting_c_bank_reconciliation.sql'
ERR = 'server/v2/errors.js'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


AC = pg('accounting-c')

MUTATIONS = [
    ('M1 المركز المالي يقبل نطاق الفرع', M77, [("  IF NOT app_private.scope_is_all('reports.finance') THEN\n    RAISE EXCEPTION 'balance sheet needs company scope'", "  IF false THEN\n    RAISE EXCEPTION 'balance sheet needs company scope'")], AC),
    ('M2 الحساب الجديد لا يرث مدة سلفه', M77, [('  IF p.term IS NOT NULL THEN\n    NEW.term := p.term;\n  ELSIF p.parent_id IS NOT NULL THEN', '  IF false THEN\n    NEW.term := p.term;\n  ELSIF false THEN')], AC),
    ('M3 الميزان لا يقص الشجرة بالمستوى', M77, [('  WHERE t.level <= v_level', '  WHERE t.level <= 10')], AC),
    ('M4 الرصيد الجاري بلا رصيد أول المدة', M77, [('        (v_open + sum(l.amount) OVER (ORDER BY', '        (sum(l.amount) OVER (ORDER BY')], AC),
    ('M5 رصيد أول المدة يتجاهل مركز التكلفة', M77, [("AND (v_all OR l.branch_id = ANY (v_branches))\n    AND (p_cost_center IS NULL OR l.cost_center_id = p_cost_center);", 'AND (v_all OR l.branch_id = ANY (v_branches));')], AC),
    ('M6 القيد المعكوس لا يُعلَّم', M77, [("(e.kind = 'reversal' OR EXISTS (SELECT 1 FROM app.journal_entries r", "(e.kind = 'reversal' OR false AND EXISTS (SELECT 1 FROM app.journal_entries r")], AC),
    ('M7 يوم الاستحقاق يُعدّ متأخراً', M77, [('FILTER (WHERE op.age <= 0)', 'FILTER (WHERE op.age < 0)'), ('FILTER (WHERE op.age BETWEEN 1 AND 30)', 'FILTER (WHERE op.age BETWEEN 0 AND 30)')], AC),
    ('M8 الأعمار تطرح تخصيصاً بعد التاريخ', M77, [('        WHERE e.d <= v_as_of AND (CASE', '        WHERE (CASE')], AC),
    ('M9 مرجع مكرر يُستورد ثانية', M78, [('      skipped := skipped + 1;\n      CONTINUE;', '      skipped := skipped + 1;')], AC),
    ('M10 المطابقة بمجموع غير متساوٍ', M78, [("  IF v_st <> v_bk THEN\n    PERFORM app_private.invalid_why('lines', 'BANK_MATCH_SUM'", "  IF false THEN\n    PERFORM app_private.invalid_why('lines', 'BANK_MATCH_SUM'")], AC),
    ('M11 المطابقة التلقائية بنافذة أوسع', M78, [('abs(b.entry_date - s.txn_date) <= 3', 'abs(b.entry_date - s.txn_date) <= 5')], AC),
    ('M12 الإنهاء بلا رمز', M78, [("BEGIN\n  PERFORM app_private.require_second_factor();\n  r := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');", "BEGIN\n  r := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');")], AC),
    ('M13 الإنهاء مع سطور غير مطابقة', M78, [("  IF s.unrecorded_count > 0 THEN\n    RAISE EXCEPTION 'unmatched lines'", "  IF false THEN\n    RAISE EXCEPTION 'unmatched lines'")], AC),
    ('M14 الإنهاء بفرق غير صفري', M78, [("  IF s.diff <> 0 THEN\n    RAISE EXCEPTION 'difference'", "  IF false THEN\n    RAISE EXCEPTION 'difference'")], AC),
    ('M15 إعادة فتح تسوية ليست الأخيرة', M78, [("    RAISE EXCEPTION 'not latest' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_NOT_LATEST';\n  END IF;", '    NULL;\n  END IF;')], AC),
    ('M16 رصيد أول الكشف يُعدَّل في تسوية تالية', M78, [("  IF p ? 'opening_balance' AND NOT v_first THEN", "  IF false THEN")], AC),
    ('M17 خزينة بعملة أجنبية تُقبل', M78, [("    PERFORM app_private.invalid_why('treasury', 'BANK_FOREIGN_CURRENCY', NULL);", '    NULL;')], AC),
    ('M18 المطابَق في تسوية سابقة يظهر ثانية', M78, [('WHERE r.company_id = p_company AND r.id = p_rec AND (ml.journal_line_id IS NULL OR ml.reconciliation_id = r.id)', 'WHERE r.company_id = p_company AND r.id = p_rec')], AC),
    ('M19 القيد المطابَق يُعكس', M78, [("  IF v_status IS NOT NULL THEN\n    RAISE EXCEPTION 'entry matched in bank reconciliation'", "  IF false THEN\n    RAISE EXCEPTION 'entry matched in bank reconciliation'")], AC),
    ('M20 سبب BANK_DIFF لا يصل للواجهة', ERR, [("'BANK_UNMATCHED_LINES', 'BANK_DIFF', ", "'BANK_UNMATCHED_LINES', ")], AC),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-3c-{index:02d}.log'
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
