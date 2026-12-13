# طفرات R6-3 الجزء أ: كسر متعمد في قاعدة القيد اليدوي (0041) وأسبابه، والتحقق بالرمز، ومسودات القيد والافتتاح، وتوليد مفتاح البُعد وإلغاء إلزامه، وتمرير الخادم للأسباب يجب أن يُسقط اختباراً.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-3a.py [رقم...]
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
M70 = 'database/v2/migrations/0070_accounting_a_reasons_mfa.sql'
M71 = 'database/v2/migrations/0071_accounting_a_journal_drafts.sql'
M72 = 'database/v2/migrations/0072_accounting_a_opening_drafts.sql'
M73 = 'database/v2/migrations/0073_accounting_a_release_dimension.sql'
ERR = 'server/v2/errors.js'
READS = 'server/v2/authz/registry.js'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


AA = pg('accounting-a')
RD = pg('reads')

MUTATIONS = [
    ('M1 الحساب الرقابي مقبول', M70, [("OR v_acc_row.status <> 'active' OR v_acc_row.control_kind IS NOT NULL THEN", "OR v_acc_row.status <> 'active' THEN")], AA),
    ('M2 سبب التجميعي خاطئ', M70, [("WHEN NOT v_acc_row.is_posting THEN 'GROUP_ACCOUNT'", "WHEN NOT v_acc_row.is_posting THEN 'ACCOUNT_INACTIVE'")], AA),
    ('M3 قفل الفرع بلا سببه', M70, [("HINT = 'BRANCH_LOCKED'", "HINT = 'PERIOD_CLOSED'")], AA),
    ('M4 الإقفال المبدئي يمنع اليدوي', M70, [("(v.status = 'soft_closed' AND p_kind = 'event')", "(v.status = 'soft_closed')")], AA),
    ('M5 ترحيل القيد بلا رمز', M70, [('BEGIN\n  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_journal_post(', 'BEGIN\n  RETURN app_private.do_journal_post(')], AA),
    ('M6 العكس بلا رمز', M70, [('BEGIN\n  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_journal_reverse(', 'BEGIN\n  RETURN app_private.do_journal_reverse(')], AA),
    ('M7 إقفال السنة بلا رمز', M70, [('BEGIN\n  PERFORM app_private.require_second_factor();\n  RETURN app_private.do_periods_close_year(', 'BEGIN\n  RETURN app_private.do_periods_close_year(')], AA),
    ('M8 ترحيل المسودة بلا رمز', M71, [('  PERFORM app_private.require_second_factor();\n', '')], AA),
    ('M9 المسودة المرحّلة تُرحّل ثانية', M71, [("    RAISE EXCEPTION 'draft already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';", '    NULL;')], AA),
    ('M10 المفتاح المولّد يبدأ من 0', M70, [("v_key := 'dim_' || v_n;", "v_key := 'dim_' || (v_n - 1);")], AA),
    ('M11 الافتتاح لا يعيد رقم السطر', M72, [("ELSE v_detail END) || ':' || n;", 'ELSE v_detail END);')], AA),
    ('M12 الافتتاح لا يفتح السنة الماضية', M72, [('    WHILE v_target < v_first LOOP', '    WHILE false LOOP')], AA),
    ('M13 الخادم يسقط رقم السطر', ERR, [('details: { reason: m[1], ...(m[2] ? { line: Number(m[2]) } : {}) }', 'details: { reason: m[1] }')], AA),
    ('M14 الخادم يسقط السبب المحاسبي', ERR, [('return { code, details: { reason: m ? m[1] : detail, ...(m?.[2] ? { line: Number(m[2]) } : {}) } };', 'return { code, details: { reason: detail } };')], AA),
    ('M15 ميزان المسودة لا يُفحص', M70, [("    PERFORM app_private.invalid_why('lines', 'UNBALANCED', NULL);", '    NULL;')], AA),
    ('M16 مسودة الافتتاح يقرؤها من لا يملك', READS, [("'/api/v2/companies/{id}/opening-drafts': { permissions: ['accounting.rules.manage', 'reports.finance']", "'/api/v2/companies/{id}/opening-drafts': { permissions: ['reports.finance']")], RD),
    ('M17 حذف قاعدة البُعد مسموح خارج الأمر', M73, [("  IF TG_OP = 'DELETE' AND current_setting('app.releasing_dimension', true) = 'on' THEN", "  IF TG_OP = 'DELETE' THEN")], AA),
    ('M18 إلغاء ما ليس إلزامياً يمر بصمت', M73, [("    PERFORM app_private.invalid_why('dimension', 'DIMENSION_NOT_REQUIRED', NULL);\n", "")], AA),
    ('M19 الإلغاء يُسقط كل أبعاد الحساب', M73, [("  DELETE FROM app.account_dimension_rules r WHERE r.company_id = c AND r.account_id = v_acc AND r.definition_id = v_def;", "  DELETE FROM app.account_dimension_rules r WHERE r.company_id = c AND r.account_id = v_acc;")], AA),
    ('M20 الإلغاء لا يُسجَّل في التدقيق', M73, [("  PERFORM app_private.record_company_event(c, app.user_id(), 'account_dimension_released', v_acc);", "  PERFORM app_private.record_company_event(c, app.user_id(), 'account_dimension_required', v_acc);")], AA),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-3a-{index:02d}.log'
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
