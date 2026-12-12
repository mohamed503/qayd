# طفرات R6-1 (R6-01-PLAN T9): كسر متعمد في الترقيم والدليل والهاتف والأوامر يجب أن يُسقط اختباراً محدداً.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-1.py [رقم...]
# كل طفرة: تعديل نصي (يجب أن يطابق مرة واحدة بالضبط) ⇒ تشغيل الاختبار المستهدف ⇒ «قُتلت» إن فشل.
# الملف يُعاد لأصله بايتاً ببايت في finally، ويُتحقق من ذلك بالبصمة.
# الطفرات 14–16 في الخطة (الواجهة) تنتظر الشاشات واختبارات المتصفح (R6-1b).
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M = 'database/v2/migrations/'


def pg(prefix):
    return [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


MUTATIONS = [
    ('M1 next_code بلا قفل (قراءة ثم كتابة)', M + '0053_numbering.sql',
     [("  END IF;\n  UPDATE app.code_counters c SET last_no = c.last_no + 1\n  WHERE c.company_id = p_company AND c.entity = p_entity AND c.scope_id = p_scope AND c.last_no < (10::bigint ^ w)::bigint - 1\n  RETURNING c.last_no INTO v;\n",
       "  END IF;\n  SELECT c.last_no + 1 INTO v FROM app.code_counters c WHERE c.company_id = p_company AND c.entity = p_entity AND c.scope_id = p_scope AND c.last_no < (10::bigint ^ w)::bigint - 1;\n  PERFORM pg_sleep(0.002);\n  UPDATE app.code_counters c SET last_no = v WHERE c.company_id = p_company AND c.entity = p_entity AND c.scope_id = p_scope AND v IS NOT NULL;\n")],
     pg('numbering')),
    ('M2 فحص الامتلاء محذوف', M + '0053_numbering.sql',
     [("c.last_no < (10::bigint ^ w)::bigint - 1\n  RETURNING c.last_no INTO v;\n  IF v IS NULL THEN", "true\n  RETURNING c.last_no INTO v;\n  IF v IS NULL THEN"),
      ("c.last_no < (10::bigint ^ w)::bigint - 1\n    RETURNING c.last_no INTO v;", "true\n    RETURNING c.last_no INTO v;")],
     pg('numbering')),
    ('M3 العدّاد يقفز (+2)', M + '0053_numbering.sql',
     [("  END IF;\n  UPDATE app.code_counters c SET last_no = c.last_no + 1\n", "  END IF;\n  UPDATE app.code_counters c SET last_no = c.last_no + 2\n"),
      ("IF NEW.last_no <> (CASE TG_OP WHEN 'INSERT' THEN 0 ELSE OLD.last_no + 1 END) THEN", "IF NEW.last_no < (CASE TG_OP WHEN 'INSERT' THEN 0 ELSE OLD.last_no + 1 END) THEN")],
     pg('numbering')),
    ('M4 حراسة العدّاد تسمح بالقفز', M + '0053_numbering.sql',
     [("IF NEW.last_no <> (CASE TG_OP WHEN 'INSERT' THEN 0 ELSE OLD.last_no + 1 END) THEN", "IF NEW.last_no < (CASE TG_OP WHEN 'INSERT' THEN 0 ELSE OLD.last_no + 1 END) THEN")],
     pg('numbering')),
    ('M5 الرقم الصريح المخالف يُقبل', M + '0055_numbered_commands.sql',
     [('  IF NEW.code IS NOT NULL AND NEW.code <> v THEN', '  IF false THEN')], pg('numbering')),
    # «حساب تحت أب ترحيلي» طفرة مكافئة: مشغّل الجدول في 0039 يرفضه أيضاً، فاستُبدلت بهذه
    ('M6 ابن جذر الأصول بلا مدة مقبول', M + '0055_numbered_commands.sql',
     [("  IF (pa.parent_id IS NULL AND pa.type IN ('asset', 'liability')) <> (p ? 'term') THEN", '  IF false THEN')], pg('accounting')),
    ('M7 المدة لا تُورث', M + '0054_chart_v2.sql',
     [('  IF p.term IS NOT NULL THEN\n    NEW.term := p.term;', '  IF false THEN\n    NEW.term := p.term;')], pg('chart-v2')),
    ('M8 قفزة في القالب v2', M + '0054_chart_v2.sql',
     [("('1101004', 'مقبوضات قيد التحصيل', '1101', NULL, '1160')", "('1101005', 'مقبوضات قيد التحصيل', '1101', NULL, '1160')")], pg('chart-v2')),
    ('M9 المركز المالي بلا فصل المدة', M + '0054_chart_v2.sql',
     [('OVER (PARTITION BY s.section, s.term)', 'OVER (PARTITION BY s.section)')], pg('chart-v2')),
    ('M10 e164 لا يحوّل الأرقام العربية', M + '0057_phone_e164.sql',
     [("translate(btrim(p), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')", 'btrim(p)')], pg('phone')),
    ('M11 تكرار الهاتف بلا تحذير', M + '0057_phone_e164.sql',
     [("THEN '{\"warnings\": [\"phone_duplicate\"]}'::jsonb ELSE", "THEN '{}'::jsonb ELSE")], pg('phone')),
    ('M12 اختصار الفرع قابل للتعديل', M + '0056_document_numbers.sql',
     [('  ELSIF NEW.doc_prefix IS DISTINCT FROM OLD.doc_prefix THEN', '  ELSIF false THEN')], pg('docnumber')),
    ('M13 نقطة بيع بلا فحص ربط المخزن', M + '0058_org_commands.sql',
     [('  IF NOT EXISTS (SELECT 1 FROM app.branch_warehouses x', '  IF false AND NOT EXISTS (SELECT 1 FROM app.branch_warehouses x')], pg('org')),
    ('M14 الرقم المقروء بخمس خانات', M + '0056_document_numbers.sql',
     [("ELSE lpad(p_no::text, 6, '0') END", "ELSE lpad(p_no::text, 5, '0') END")], pg('docnumber')),
    ('M15 المخزن البيعي لا يُربط بفرعه', M + '0058_org_commands.sql',
     [("  IF p ->> 'kind' IN ('sales', 'central') THEN", '  IF false THEN')], pg('org')),
    ('M16 التحذير لا يصل إلى الرد', 'server/v2/commands/run.js',
     [('const { warnings = [], ...result } = row.result ?? {};', 'const { warnings: _w, ...result } = row.result ?? {}; const warnings = [];')], pg('phone')),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-1-{index:02d}.log'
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
