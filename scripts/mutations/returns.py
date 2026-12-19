# طفرات R6-7 المرتجع (قاعدة R6-HANDOFF §4): كسر متعمد في الترحيلات 0102–0105 يجب أن يُسقط returns.test.mjs.
# قفل سطر الفاتورة، توزيع خصم الرأس، الرد نقداً عن آجل، تقريب الرصيد، المهلة، علم السطر لا الصنف، قطعة من فاتورة أخرى،
# الدخول لمخزن الفحص، عكس التحرير، E7، قفل الرصيد (ضابط 1)، رد البطاقة نقداً، بلا فاتورة رصيد فقط، كمية الفحص،
# فرع الاستلام (ضابط 2)، وراثة الفئة (ضابط 3)، والمرتجع النقدي في Z.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/returns.py [رقم...]
# (QAYD_PG2_CMD يستبدل «npm run test:pg2 --» إن لزم، مثلاً لتشغيله بـNode 24.)
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M102 = 'database/v2/migrations/0102_returns_core.sql'
M103 = 'database/v2/migrations/0103_returns_posting.sql'
M104 = 'database/v2/migrations/0104_returns_commands.sql'
M105 = 'database/v2/migrations/0105_returns_reads.sql'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


RT = pg('returns')

MUTATIONS = [
    ('M1 بلا قفل سطور الفاتورة', M103, [('      ORDER BY l.line_no FOR UPDATE;', '      ORDER BY l.line_no;')], RT),
    ('M2 نصيب خصم الرأس بلا تراكم (يضيع باقي التقريب)', M103, [('      v_sh := app_private.pro_rata(v_share, v_after, il.base_qty) - app_private.pro_rata(v_share, v_before, il.base_qty);',
                                                         '      v_sh := round(v_share * v_bq / il.base_qty, 3);')], RT),
    ('M3 الرد نقداً عن آجل غير مسدد', M104, [('    v_credit := least(v_total, v_open);', '    v_credit := 0;')], RT),
    ('M4 تقريب رصيد الزبون', M104, [('    v_sc := v_out;', '    v_sc := CASE WHEN p_round AND st.rounding_step IS NOT NULL AND v_out > 0 THEN app.cash_round(v_out, st.rounding_step, st.rounding_mode) ELSE v_out END;')], RT),
    ('M5 بلا فحص المهلة', M104, [("    v_late := greatest(0, (p_date - inv.doc_date) - CASE WHEN p_cart_total IS NULL THEN pol.return_days ELSE pol.exchange_days END);", '    v_late := 0;')], RT),
    ('M6 علم الصنف الحالي بدل علم السطر', M103, [('      IF NOT il.returnable THEN', '      IF NOT app_private.variant_returnable(il.variant_id) THEN')], RT),
    ('M7 قبول قطعة من فاتورة أخرى', M103, [("          IF v_unit IS NULL OR NOT (v_sold ? v_unit::text) OR v_unit = ANY (v_units)", '          IF v_unit IS NULL OR v_unit = ANY (v_units)')], RT),
    ('M8 الدخول للمخزن البيعي بدل الفحص', M104, [("    'warehouse', r.default_warehouse_id, 'quarantine', app_private.branch_quarantine(c, s.branch_id), 'register', r.id, 'shift', s.id,\n    'date', v_date, 'cash_treasury', s.treasury_id, 'note'",
                                                  "    'warehouse', r.default_warehouse_id, 'quarantine', r.default_warehouse_id, 'register', r.id, 'shift', s.id,\n    'date', v_date, 'cash_treasury', s.treasury_id, 'note'")], RT),
    ('M9 بلا عكس التحرير', M103, [('      IF v_relv > 0 THEN\n        SELECT coalesce(sum(l.base_qty), 0)', '      IF false THEN\n        SELECT coalesce(sum(l.base_qty), 0)')], RT),
    ('M10 مرتجع البيع ليس مستنداً مالكاً (E7)', M103, [("UPDATE app.stock_movement_types SET posted_by = 'owner_document' WHERE key = 'sale_return';", '')], RT),
    ('M11 بلا قفل رصيد الزبون (ضابط 1)', M104, [("    ORDER BY x.created_at, x.id FOR UPDATE OF x LOOP\n    v := v + o.open_tx;", '    ORDER BY x.created_at, x.id LOOP\n    v := v + o.open_tx;'),
                                                 ("    ORDER BY x.created_at, x.id FOR UPDATE OF x LOOP\n    EXIT WHEN v_left <= 0;", '    ORDER BY x.created_at, x.id LOOP\n    EXIT WHEN v_left <= 0;')], RT),
    ('M12 رد البطاقة نقداً بلا سياسة', M104, [('    v_excess := greatest(0, least(v_cash_exact, v_before + v_cash_exact - v_paid));', '    v_excess := 0;')], RT),
    ('M13 بلا فاتورة يُرد نقداً', M104, [("    IF v_method = 'cash' THEN\n      PERFORM app_private.invalid_why('refund', 'NO_INVOICE_CREDIT_ONLY', NULL);", "    IF false THEN\n      PERFORM app_private.invalid_why('refund', 'NO_INVOICE_CREDIT_ONLY', NULL);")], RT),
    ('M14 فحص أكثر من المرتجع', M104, [('  IF v_done + v_qty > rl.base_qty THEN', '  IF false THEN')], RT),
    ('M15 فرع المستند فرع الفاتورة لا فرع الاستلام (ضابط 2)', M104, [("  RETURN app_private.return_commit(p_op, v_prep || jsonb_build_object('id', app_private.new_id(), 'channel', 'pos', 'branch', s.branch_id,\n    'warehouse', r.default_warehouse_id, 'quarantine', app_private.branch_quarantine(c, s.branch_id), 'register', r.id, 'shift', s.id,\n    'date', v_date, 'cash_treasury', s.treasury_id, 'note'",
        "  RETURN app_private.return_commit(p_op, v_prep || jsonb_build_object('id', app_private.new_id(), 'channel', 'pos', 'branch', (SELECT i.branch_id FROM app.sales_invoices i WHERE i.company_id = c AND i.id = (v_prep ->> 'invoice')::uuid),\n    'warehouse', r.default_warehouse_id, 'quarantine', app_private.branch_quarantine(c, s.branch_id), 'register', r.id, 'shift', s.id,\n    'date', v_date, 'cash_treasury', s.treasury_id, 'note'")], RT),
    ('M16 الصنف لا يرث من الفئة (ضابط 3)', M102, [('  SELECT coalesce((SELECT pr.returnable FROM pr), NOT EXISTS (SELECT 1 FROM up WHERE NOT up.returnable))', '  SELECT coalesce((SELECT pr.returnable FROM pr), true)')], RT),
    ('M17 المرتجع النقدي في Z صفر', M105, [("'cashSales', z.cash, 'cashReturns', (SELECT coalesce(sum(r.cash), 0) FROM app.sales_returns r WHERE r.company_id = s.company_id AND r.shift_id = s.id AND r.status = 'posted'),",
                                         "'cashSales', z.cash, 'cashReturns', 0,")], RT),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-returns-{index:02d}.log'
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
