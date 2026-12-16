# طفرات R6-5 أساس نقطة البيع (قاعدة R6-HANDOFF §4): كسر متعمد في الترحيلات 0093–0097 يجب أن يُسقط pos-foundation.test.mjs.
# الوردية والدرج (درج واحد، الإغلاق الأعمى، ترحيل الفرق، سقف التعليق، منع الإقفال)، نطاق المشغّل، رمز الموافقة
# (مرة واحدة، الصلاحية، البصمة ونقطة البيع، الطالب لا يعتمد نفسه)، سقف الخصم، أولوية القوائم، المنتهية، الكرتونة المشتقة،
# التقريب لصالح الزبون، والإيداع فوق رصيد الدرج.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/pos-foundation.py [رقم...]
# (QAYD_PG2_CMD يستبدل «npm run test:pg2 --» إن لزم، مثلاً لتشغيله بـNode 24.)
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M93 = 'database/v2/migrations/0093_pos_keys_settings.sql'
M94 = 'database/v2/migrations/0094_pos_operator_scope.sql'
M95 = 'database/v2/migrations/0095_pos_policies_approvals.sql'
M96 = 'database/v2/migrations/0096_pos_shifts.sql'
M97 = 'database/v2/migrations/0097_price_lists.sql'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


PF = pg('pos-foundation')

MUTATIONS = [
    ('M1 وردية ثانية على الدرج نفسه', M96,
     [("WHERE x.company_id = c AND x.register_id = r.id AND x.status <> 'closed') THEN", "WHERE x.company_id = c AND x.register_id = r.id AND false) THEN"),
      ('CREATE UNIQUE INDEX pos_shifts_one_per_register ON', 'CREATE INDEX pos_shifts_one_per_register ON')], PF),
    ('M2 الكاشير يرى المتوقع قبل الإغلاق', M96, [("WHEN p_supervisor THEN app_private.pos_drawer_book(s.treasury_id) END,", "WHEN true THEN app_private.pos_drawer_book(s.treasury_id) END,")], PF),
    ('M3 فرق العد لا يُرحَّل', M96, [('  IF p_diff <> 0 THEN\n    PERFORM app_private.ledger_post(', '  IF false THEN\n    PERFORM app_private.ledger_post(')], PF),
    ('M4 الفرق فوق السقف يُقفل بلا تعليق', M96, [('OR abs(s.close_difference) <= app_private.pos_shift_cap(s.branch_id, s.register_id)', 'OR true')], PF),
    ('M5 وردية مفتوحة لا تمنع إقفال الفترة', M96, [("WHERE s.company_id = c AND s.status <> 'closed' AND (s.opened_at AT TIME ZONE x.timezone)::date <= per.end_date) THEN", 'WHERE false) THEN')], PF),
    ('M6 المشغّل ينفّذ أي أمر', M94, [('  IF NOT ct.operator_ok THEN', '  IF false THEN')], PF),
    ('M7 رمز الموافقة يُستعمل مرتين', M95, [("  ELSIF t.used_at IS NOT NULL THEN\n    RAISE EXCEPTION 'approval used'", "  ELSIF false THEN\n    RAISE EXCEPTION 'approval used'")], PF),
    ('M8 الرمز لا ينتهي بعد 120 ثانية', M95, [('  ELSIF t.expires_at <= now() THEN', '  ELSIF false THEN')], PF),
    ('M9 الرمز لا يُربط بالبصمة ونقطة البيع', M95, [('t.register_id <> p_register OR t.fingerprint <> p_fp OR p_value > t.value', 'p_value > t.value')], PF),
    ('M10 الطالب يعتمد نفسه', M95, [('  ELSIF t.requested_by = app.user_id() THEN', '  ELSIF false THEN')], PF),
    ('M11 سقف الخصم الأكبر لا الأصغر', M95, [("least(app_private.effective_limit('pos.discount_max_pct'", "greatest(app_private.effective_limit('pos.discount_max_pct'")], PF),
    ('M12 قائمة الفرع قبل قائمة الزبون', M97, [("WHEN 'customer' THEN 1 WHEN 'branch' THEN 2", "WHEN 'customer' THEN 2 WHEN 'branch' THEN 1")], PF),
    ('M13 القائمة المنتهية تُطبَّق', M97, [('AND (x.ends_on IS NULL OR x.ends_on >= p_date)', 'AND true')], PF),
    ('M14 سعر الكرتونة المشتق بلا عامل', M97, [('CASE WHEN m.rnk >= 3 THEN round(m.item_price * v_factor, 3)', 'CASE WHEN m.rnk >= 3 THEN round(m.item_price, 3)')], PF),
    ('M15 التقريب «لصالح الزبون» يقرّب للأقرب', M93, [("    WHEN p_mode = 'customer' THEN", '    WHEN false THEN')], PF),
    ('M16 إيداع أكثر مما في الدرج', M96, [('  IF v_amt > app_private.pos_drawer_book(d.id) THEN', '  IF false THEN')], PF),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-pos-foundation-{index:02d}.log'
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
