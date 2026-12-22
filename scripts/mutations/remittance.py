# طفرات R6-9 التوريد وتسوية شركات التوصيل وكشف الحساب والاستثناءات (الترحيلات 0113–0116):
# كسر متعمد في الترحيلات 0115–0116 يجب أن يُسقط remittance.test.mjs بنسبة 100%:
# منع تسوية الشحنة مرتين، فصل العمولة والرسوم، منع صافي سالب، قيد مقاصة المطالبات،
# تعليم السطور المسوّاة، فتح الاستثناءات عند التسوية، منع الإغلاق الصامت للعجز،
# فصل المهام (SoD) على شطب العجز وإيراد الزيادة، منع إلغاء كشف مرحّل، قيد تحصيل التعويض،
# منع تكرار حدث التتبع، تعليق الحدث خارج الترتيب، وبندا التوريد في قائمة الإقفال.
# التشغيل من جذر المشروع:  python3 -I -X utf8 scripts/mutations/remittance.py [رقم...]
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M113 = 'database/v2/migrations/0113_remittance_core.sql'
M115 = 'database/v2/migrations/0115_remittance_commands.sql'
M116 = 'database/v2/migrations/0116_remittance_reads.sql'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


TT = pg('remittance')

MUTATIONS = [
    ('M1 السماح بتسوية نفس الشحنة مرتين في كشفين مختلفين', M115, [
        ("  IF EXISTS (\n    SELECT 1 FROM app.remittance_lines rl\n    JOIN app.remittance_lines prev ON prev.company_id = rl.company_id AND prev.shipment_id = rl.shipment_id AND prev.settled\n    WHERE rl.company_id = c AND rl.remittance_id = rem.id AND rl.match_status IN ('matched', 'short', 'over')\n  ) THEN",
         '  IF false THEN'),
    ], TT),
    ('M2 طرح العمولة صامتاً من العهدة بدل ترحيلها في مصروف التوصيل', M115, [
        ("      'net', rem.net_amount,\n      'commission', rem.commission,\n      'fees', rem.fees,\n      'gross', rem.gross_amount,",
         "      'net', rem.net_amount,\n      'commission', 0,\n      'fees', 0,\n      'gross', rem.net_amount,"),
    ], TT),
    ('M3 تجاوز قيد مقاصة المطالبات الأكبر من رصيد المطالبات عند إنشاء الكشف', M115, [
        ('    IF v_claim_offset > v_claims_bal THEN',
         '    IF false THEN'),
    ], TT),
    ('M4 السماح بصافي توريد سالب', M115, [
        ('  IF v_net < 0 THEN',
         '  IF false THEN'),
    ], TT),
    ('M5 إسقاط تعليم السطور كمُسوّاة (settled = true) عند التسوية', M115, [
        ("  UPDATE app.remittance_lines SET settled = true\n  WHERE company_id = c AND remittance_id = rem.id AND match_status IN ('matched', 'short', 'over');",
         '  -- mutation: skip settled flag'),
    ], TT),
    ('M6 إسقاط فتح سجل الاستثناءات عند تسوية كشف يحوي فروقات', M115, [
        ("    WHERE x.company_id = c AND x.remittance_id = rem.id AND x.match_status <> 'matched'",
         "    WHERE x.company_id = c AND x.remittance_id = rem.id AND false"),
    ], TT),
    ('M7 السماح بإغلاق العجز صامتاً عبر resolve_exception بدل شطبه', M115, [
        ("  IF exc.kind = 'short' THEN\n    PERFORM app_private.invalid_why('action', 'SHORT_MUST_USE_WRITEOFF', NULL);\n  END IF;",
         "  IF false THEN\n    PERFORM app_private.invalid_why('action', 'SHORT_MUST_USE_WRITEOFF', NULL);\n  END IF;"),
    ], TT),
    ('M8 تعطيل فصل المهام (SoD) عند شطب العجز', M115, [
        ("  PERFORM app_private.sod_check_document('courier.short.writeoff', 'courier.remittance.record', rem.created_by, v_reason);",
         '  -- mutation: skip SoD on short writeoff'),
    ], TT),
    ('M9 تعطيل فصل المهام (SoD) عند إثبات الزيادة كإيراد آخر', M115, [
        ("    PERFORM app_private.sod_check_document('courier.over.income', 'courier.remittance.record', rem.created_by, v_reason);",
         '    -- mutation: skip SoD on over income'),
    ], TT),
    ('M10 السماح بإلغاء كشف توريد مرحّل (كسر الحارس والقادح معاً)', M115, [
        (M115,
         "  IF rem.status <> 'draft' THEN\n    RAISE EXCEPTION 'remittance is sealed' USING ERRCODE = 'QDSTA', DETAIL = 'REMITTANCE_SEALED';\n  END IF;",
         "  IF false THEN\n    RAISE EXCEPTION 'remittance is sealed' USING ERRCODE = 'QDSTA', DETAIL = 'REMITTANCE_SEALED';\n  END IF;"),
        (M113,
         "  IF OLD.status IN ('settled', 'cancelled') THEN",
         "  IF false THEN"),
    ], TT),
    ('M11 السماح بتحصيل تعويض فقد أكبر من رصيد المطالبات', M115, [
        ("  IF v_amount > v_claims_bal THEN\n    PERFORM app_private.invalid_why('amount', 'CLAIM_COLLECT_EXCEEDS_BALANCE', NULL);\n  END IF;",
         "  IF false THEN\n    PERFORM app_private.invalid_why('amount', 'CLAIM_COLLECT_EXCEEDS_BALANCE', NULL);\n  END IF;"),
    ], TT),
    ('M12 كسر منع التكرار في سجل أحداث التوصيل (event_id)', M115, [
        ("  IF ex.id IS NOT NULL THEN\n    PERFORM app_private.record_company_event(c, app.user_id(), 'courier_event_duplicate', ex.id);\n    RETURN app_private.res('courier_event', ex.id, 1);\n  END IF;",
         "  IF false THEN\n    RETURN app_private.res('courier_event', ex.id, 1);\n  END IF;"),
    ], TT),
    ('M13 إسقاط تعليق حدث التسليم الوارد قبل خروج الشحنة للتوصيل', M115, [
        ("      v_status := 'held';\n      v_held_reason := 'بانتظار تسجيل خروج الشحنة للتوصيل';",
         "      v_status := 'applied';\n      v_applied_at := now();"),
    ], TT),
    ('M14 إسقاط بندي التوريد من قائمة فحص الإقفال', M116, [
        ("  check_item := 'remittance_drafts'; check_status := 'ok'; check_detail := jsonb_build_object('count', v_cnt, 'info', true);\n  RETURN NEXT;",
         '  -- mutation: omit remittance_drafts'),
    ], TT),
]


def digest(b):
    return hashlib.sha256(b).hexdigest()


def run(index, name, rel, edits, cmd):
    files = {}
    for e in edits:
        f, old, new = e if len(e) == 3 else (rel, *e)
        path = ROOT / f
        if path not in files:
            files[path] = [path.read_bytes(), path.read_bytes().decode('utf-8')]
        n = files[path][1].count(old)
        if n != 1:
            return f'{name}: نص الطفرة وُجد {n} مرة (المطلوب 1) — لم تُشغَّل', False
        files[path][1] = files[path][1].replace(old, new, 1)
    try:
        for path, (_, text) in files.items():
            path.write_bytes(text.encode('utf-8'))
        t0 = time.time()
        r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, encoding='utf-8', errors='replace')
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-remittance-{index:02d}.log'
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(r.stdout + r.stderr, encoding='utf-8')
        killed = r.returncode != 0
        return f"{name}: {'قُتلت ✓' if killed else 'نجت ✗'} ({time.time() - t0:.0f}s، رمز الخروج {r.returncode})", killed
    finally:
        for path, (original, _) in files.items():
            path.write_bytes(original)
            assert digest(path.read_bytes()) == digest(original), f'{path} لم يُستعد!'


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
