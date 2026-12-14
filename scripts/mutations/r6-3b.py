# طفرات R6-3 الجزء ب: كسر متعمد في السندات وعكسها وسطر التسوية، والتحويل في الطريق، وصرف العملة بسعر تاريخ المستند وحد الانحراف،
# وعكس المصروف، وسداد السلف، وإلغاء اعتماد المسير، والرمز على كل ذلك، ومسودات السندات وقوائم البحث وأسباب الخادم.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-3b.py [رقم...]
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
M74 = 'database/v2/migrations/0074_accounting_b_engine.sql'
M75 = 'database/v2/migrations/0075_accounting_b_treasury_payroll.sql'
M76 = 'database/v2/migrations/0076_accounting_b_drafts_reads.sql'
ERR = 'server/v2/errors.js'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


AB = pg('accounting-b')
RD = pg('reads')

MUTATIONS = [
    ('M1 عكس السند بلا رمز', M74, [('BEGIN\n  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_payments_reverse(', 'BEGIN\n  RETURN app_private.do_payments_reverse(')], AB),
    ('M2 العكس لا يفكّ التخصيص', M74, [("    PERFORM app_private.unreconcile(p_op, coalesce(v_items, '{}'), v_date, v_reason);\n    FOR e IN", '    FOR e IN')], AB),
    ('M3 التسوية تزيد عن الباقي', M74, [("    PERFORM app_private.invalid_why('adjustment', 'ADJUSTMENT_EXCEEDS', NULL);", '    NULL;')], AB),
    ('M4 التسوية بلا فاتورة', M74, [("      PERFORM app_private.invalid_why('adjustment', 'ADJUSTMENT_NEEDS_INVOICE', NULL);", '      NULL;')], AB),
    ('M5 التحويل المقفل يُلغى ثانية', M75, [("  IF tr.status <> 'sent' THEN\n    RAISE EXCEPTION 'transfer is %'", "  IF false THEN\n    RAISE EXCEPTION 'transfer is %'")], AB),
    ('M6 المرسل يرفض تحويله', M75, [("    IF tr.sent_by = app.user_id() THEN\n      RAISE EXCEPTION 'separation of duties: treasury.transfer x treasury.count'", "    IF false THEN\n      RAISE EXCEPTION 'separation of duties: treasury.transfer x treasury.count'")], AB),
    ('M7 صرف العملة بلا رمز', M75, [('BEGIN\n  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_treasury_exchange(', 'BEGIN\n  RETURN app_private.do_treasury_exchange(')], AB),
    ('M8 صرف العملة بسعر اليوم لا بتاريخ المستند', M75, [('  v_at := app_private.doc_rate_at(v_date);\n  SELECT x.base_currency INTO v_base', '  v_at := now()::text;\n  SELECT x.base_currency INTO v_base')], AB),
    ('M9 حد الانحراف لا يُفحص', M75, [('  IF v_dev > coalesce(', '  IF false AND v_dev > coalesce(')], AB),
    ('M10 صرف العملة بالعملة نفسها', M75, [('  IF t.currency = f.currency THEN', '  IF false THEN')], AB),
    ('M11 عكس المصروف بلا رمز', M75, [('BEGIN\n  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_expenses_reverse(', 'BEGIN\n  RETURN app_private.do_expenses_reverse(')], AB),
    ('M12 عكس المصروف بتاريخ قبله', M75, [('  IF v_date < e.expense_date THEN', '  IF false THEN')], AB),
    ('M13 سداد السلفة يتجاوز رصيدها', M75, [('  IF v_amt > app_private.advance_available(v_emp) THEN', '  IF false THEN')], AB),
    ('M14 إلغاء اعتماد المسير بلا رمز', M75, [('BEGIN\n  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_payroll_unapprove(', 'BEGIN\n  RETURN app_private.do_payroll_unapprove(')], AB),
    ('M15 المسودة المرحّلة تُعدّل', M76, [("  IF d.status <> 'draft' THEN", '  IF false THEN')], AB),
    ('M16 جسم المسودة يقبل الفرع أو الاتجاه', M76, [(" OR k IN ('branch', 'date', 'direction')", '')], AB),
    ('M17 البحث يتجاهل النص', M76, [("  SELECT p_q IS NULL OR btrim(p_q) = '' OR EXISTS", '  SELECT true OR EXISTS')], AB),
    ('M18 المسودة المرحّلة تبقى في القائمة', M76, [(" AND d.status <> 'posted' AND ar.status", ' AND ar.status')], AB),
    ('M19 الخادم يسقط سبب التحويل المقفل', ERR, [("'TRANSFER_RECEIVED', 'TRANSFER_CLOSED', ", "'TRANSFER_RECEIVED', ")], AB),
    ('M20 قائمة السندات تقبل صلاحية غير معلنة', M76, [("read_scope('{payments.collect,payments.disburse,reports.finance}');\n  IF p_kind IS NOT NULL AND p_kind NOT IN ('receipt'", "read_scope('{payments.collect,payments.disburse,reports.finance,catalog.view}');\n  IF p_kind IS NOT NULL AND p_kind NOT IN ('receipt'")], RD),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-3b-{index:02d}.log'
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
