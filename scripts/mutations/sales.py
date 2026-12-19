# طفرات R6-6 المبيعات (قاعدة R6-HANDOFF §4): كسر متعمد في الترحيلات 0098–0101 يجب أن يُسقط sales.test.mjs.
# بصمة التسعير، أرجل الدفع (الزيادة والنقص والآجل بلا زبون)، حد الائتمان في الكاشير والمكتب وسبب التجاوز، مدة السداد،
# التقريب، تحرير الهبوط، المندوب بالتاريخ، تسليم الحجز مرة واحدة، الطباعة والإيصال لنقطة البيع نفسها، Z الحقيقي،
# ختم الفاتورة المرحّلة، والإيصال في outbox.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/sales.py [رقم...]
# (QAYD_PG2_CMD يستبدل «npm run test:pg2 --» إن لزم، مثلاً لتشغيله بـNode 24.)
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M98 = 'database/v2/migrations/0098_sales_core.sql'
M99 = 'database/v2/migrations/0099_sales_posting.sql'
M100 = 'database/v2/migrations/0100_sales_commands.sql'
M101 = 'database/v2/migrations/0101_sales_reads.sql'
# R6-7: نسخ أحدث من دوال البيع (رجل رصيد الزبون والاستبدال وصافي التخفيض وبنود Z) في 0103–0105؛ الطفرات تكسر النسخة الفعّالة.
M103 = 'database/v2/migrations/0103_returns_posting.sql'
M104 = 'database/v2/migrations/0104_returns_commands.sql'
M105 = 'database/v2/migrations/0105_returns_reads.sql'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


ST = pg('sales')

MUTATIONS = [
    ('M1 البيع بلا مطابقة بصمة التسعير', M104, [("  v_in := app_private.sales_lines_arg(v_cart -> 'lines');\n\n  -- السعر من الخادم، وأي فرق عن تسعير الشاشة ⇒ QUOTE_STALE (تُعاد الشاشة للتسعير)\n  SELECT * INTO q FROM app.pos_quote_cart(v_cart, r.id);\n  IF coalesce(p ->> 'fingerprint', '') <> q.fingerprint THEN", "  v_in := app_private.sales_lines_arg(v_cart -> 'lines');\n\n  -- السعر من الخادم، وأي فرق عن تسعير الشاشة ⇒ QUOTE_STALE (تُعاد الشاشة للتسعير)\n  SELECT * INTO q FROM app.pos_quote_cart(v_cart, r.id);\n  IF false THEN")], ST),
    ('M2 البطاقة والآجل فوق الإجمالي', M104, [('  IF v_card + v_credit + v_sc + v_exc > q.total THEN', '  IF false THEN')], ST),
    ('M3 آجل بلا زبون', M104, [('  IF (v_credit > 0 OR v_sc > 0) AND v_customer IS NULL THEN', '  IF false THEN')], ST),
    ('M4 نقد أقل من المطلوب', M104, [('  IF v_tendered < v_cash - v_exc THEN', '  IF false THEN')], ST),
    ('M5 الكاشير يتجاوز حد الائتمان بلا موافقة', M104, [("      IF cu.excess > 0 THEN\n        PERFORM app_private.sales_gate('credit_over_limit'", "      IF false THEN\n        PERFORM app_private.sales_gate('credit_over_limit'")], ST),
    ('M6 المكتب يتجاوز الحد بلا طلب تجاوز', M100, [("    IF NOT coalesce(p_override, false) THEN\n      RAISE EXCEPTION 'credit limit exceeded'", "    IF false THEN\n      RAISE EXCEPTION 'credit limit exceeded'")], ST),
    ('M7 تجاوز الحد بلا سبب', M100, [("    PERFORM app_private.require('sales.credit_override', p_branch);\n    IF char_length(btrim(coalesce(current_setting('app.op_reason', true), ''))) < 3 THEN", "    PERFORM app_private.require('sales.credit_override', p_branch);\n    IF false THEN")], ST),
    ('M8 مدة سداد الزبون تُهمل', M104, [('      v_due := v_date + coalesce(cu.terms, st.default_payment_terms_days);', '      v_due := v_date + st.default_payment_terms_days;')], ST),
    ('M9 النقد لا يُقرَّب', M104, [('ELSE app.cash_round(v_part, st.rounding_step, st.rounding_mode) END;', 'ELSE v_part END;')], ST),
    ('M10 الهبوط لا يُحرَّر بالبيع', M103, [('          v_release := v_release + v_rel;', '          v_release := v_release + 0;')], ST),
    ('M11 المندوب الحالي لا مندوب التاريخ', M98, [('AND a.valid_from <= p_date AND (a.valid_to IS NULL OR a.valid_to > p_date)', 'AND a.valid_to IS NULL')], ST),
    ('M12 الحجز يُسلَّم مرتين', M100, [("  IF rs.hold_status NOT IN ('held', 'confirmed') THEN", '  IF false THEN')], ST),
    ('M13 إعادة طباعة فاتورة نقطة أخرى', M100, [("AND x.register_id = s.register_id AND x.status = 'posted' FOR UPDATE;", "AND x.status = 'posted' FOR UPDATE;")], ST),
    ('M14 الإيصال لنقطة أخرى', M101, [("AND x.id = p_invoice AND x.register_id = r.id AND x.status = 'posted';", "AND x.id = p_invoice AND x.status = 'posted';")], ST),
    ('M15 فرق التقريب في Z صفر', M105, [("'rounding', z.rounding,", "'rounding', 0,")], ST),
    ('M16 الفاتورة المرحّلة تُعدَّل', M98, [("  IF OLD.status = 'posted' AND (to_jsonb(NEW)", "  IF false AND (to_jsonb(NEW)")], ST),
    ('M17 الإيصال لا يُرسل إلى outbox', M104, [("  PERFORM app_private.enqueue(c, 'sales.receipt', v_id::text, v_id, p_op);", '')], ST),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-sales-{index:02d}.log'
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
