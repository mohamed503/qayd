# طفرات R6-8 الطلبات والعربون والتوصيل (قاعدة R6-HANDOFF §4): كسر متعمد في الترحيلات 0106–0110 (وقادح سطر الحساب في 0044) يجب أن يُسقط
# orders.test.mjs أو shipments.test.mjs: طرف سطر العهدة، ودور المندوب عليه، والعربون التزام، ومهلة المصادرة، والإغلاق بعربون، والتسليم الجزئي،
# والخصم التراكمي، ورسم الشركة الأصيلة، والراجع إلى الفحص، والفقد بلا إلزام، والتحصيل السالب، والدمج بتاريخ مرحّل، وضوابط المالك C1–C3.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/orders.py [رقم...]
# (QAYD_PG2_CMD يستبدل «npm run test:pg2 --» إن لزم، مثلاً لتشغيله بـNode 24.)
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M044 = 'database/v2/migrations/0044_parties_treasuries.sql'
M079 = 'database/v2/migrations/0079_purchases_a_engine.sql'
M106 = 'database/v2/migrations/0106_orders_core.sql'
M107 = 'database/v2/migrations/0107_orders_posting.sql'
M108 = 'database/v2/migrations/0108_orders_commands.sql'
M109 = 'database/v2/migrations/0109_shipments_commands.sql'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


OT = pg('orders')
ST = pg('shipments')

MUTATIONS = [
    # M1 يكسر الطبقتين معاً (قادح السطر في 0044 وطرف السياق في ledger_post الأخير 0079)، فكل واحدة تحمي الأخرى وحدها
    ('M1 سطر العهدة بلا طرف يُقبل', M044, [(M079, "    ELSIF v_acc_ctl = ANY ('{receivable,payable,custody}'::text[]) THEN", "    ELSIF v_acc_ctl = ANY ('{receivable,payable}'::text[]) THEN"), ("  IF (coalesce(a.control_kind = ANY ('{receivable,payable,custody}'::text[]), false)) IS DISTINCT FROM (NEW.party_id IS NOT NULL) THEN",
                                          "  IF (coalesce(a.control_kind = ANY ('{receivable,payable}'::text[]), false)) IS DISTINCT FROM (NEW.party_id IS NOT NULL) AND a.control_kind IS DISTINCT FROM 'custody' THEN")], ST),
    ('M2 بلا فحص دور courier على سطر العهدة والمطالبات', M107, [("     AND NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = NEW.company_id AND r.party_id = NEW.party_id AND r.role = 'courier' AND r.status = 'active') THEN",
                                                              '     AND false THEN')], ST),
    ('M3 العربون إلى الإيراد بدل الالتزام', M108, [("  v_entry := app_private.ledger_post(p_op, 'deposit_received', 'order_deposit', r.id, v_date, r.branch_id, jsonb_build_object('amount', v_amt), '{}',",
                                                 "  v_entry := app_private.ledger_post(p_op, 'deposit_forfeited', 'order_deposit', r.id, v_date, r.branch_id, jsonb_build_object('amount', v_amt), '{}',")], OT),
    ('M4 المصادرة بلا شرط المهلة', M108, [('  IF r.created_at + make_interval(hours => v_hours) > now() AND NOT app_private.order_refused(r.id) THEN', '  IF false THEN')], OT),
    ('M5 الإغلاق مع عربون مفتوح', M106, [("  IF NEW.stage = 'closed' AND OLD.stage <> 'closed' AND NEW.deposit_balance > 0 THEN", '  IF false THEN')], OT),
    ('M6 التسليم الجزئي يعترف بالشحنة كلها', M109, [("  v_pick jsonb := app_private.shipment_pick(s.id, p -> 'lines');\n  x jsonb;\n  l app.shipment_lines;\n  v_in jsonb := '[]';",
                                                   "  v_pick jsonb := app_private.shipment_pick(s.id, NULL);\n  x jsonb;\n  l app.shipment_lines;\n  v_in jsonb := '[]';")], ST),
    ('M7 خصم الطلب بلا تراكم (آخر جزء لا يأخذ الباقي)', M109, [('  v_disc := app_private.pro_rata(r.order_discount, v_before + v_now, v_total_gross) - app_private.pro_rata(r.order_discount, v_before, v_total_gross);',
                                                             '  v_disc := round(r.order_discount * v_now / v_total_gross, 3);')], ST),
    ('M8 رسم شركة أصيلة إلى إيراد التوصيل', M109, [("  v_fee := CASE WHEN pr.delivery_principal = 'store' THEN s.delivery_fee ELSE 0 END;", '  v_fee := r.delivery_fee;')], ST),
    ('M9 الراجع إلى المخزن البيعي بدل الفحص', M109, [('  q := app_private.branch_quarantine(c, s0.branch_id);', '  q := s0.warehouse_id;')], ST),
    ('M10 الفقد بمندوب غير ملزم إلى المطالبات', M109, [("  v_liable := pr.liable_for_loss OR coalesce((p ->> 'acknowledged')::boolean, false);", '  v_liable := true;')], ST),
    ('M11 تحصيل سالب في الاستبدال', M109, [("  v_sc := least(coalesce(app_private.money_arg(p -> 'store_credit', 'store_credit'), 0), v_total - v_dep);",
                                          "  v_sc := coalesce(app_private.money_arg(p -> 'store_credit', 'store_credit'), 0);")], ST),
    ('M12 دمج طرف عليه مستند مرحّل', M108, [("    RAISE EXCEPTION 'party has posted history' USING ERRCODE = 'QDSTA', DETAIL = 'MERGE_POSTED';", '    NULL;')], OT),
    ('M13 (C1) بلا استبعاد مخازن المناديب من طريق الفرع', M106, [('    AND NOT EXISTS (SELECT 1 FROM app.courier_profiles cp WHERE cp.company_id = x.company_id AND cp.transit_warehouse_id = x.id);\n  IF n = 0 THEN',
                                                                  '    AND true;\n  IF n = 0 THEN'),
                                                                 ('      AND NOT EXISTS (SELECT 1 FROM app.courier_profiles cp WHERE cp.company_id = x.company_id AND cp.transit_warehouse_id = x.id);\n    IF n = 0 THEN',
                                                                  '      AND true;\n    IF n = 0 THEN')], ST),
    ('M14 (C2) المطالبات بلا نوع رقابة', M107, [("UPDATE app.posting_roles SET control_kind = 'custody' WHERE key = 'courier_claims';", '')], ST),
    ('M15 (C3) أرجل sales_book الجديدة بلا coalesce', M107, [("      'deposit', coalesce((p_m ->> 'deposit')::numeric, 0), 'cod', coalesce((p_m ->> 'cod')::numeric, 0),",
                                                           "      'deposit', (p_m ->> 'deposit')::numeric, 'cod', (p_m ->> 'cod')::numeric,")], OT),
    ('M16 (C3) courier_delivery يرحّلها القادح (تكلفة مرتين، E7)', M107, [("UPDATE app.stock_movement_types SET posted_by = 'owner_document' WHERE key = 'courier_delivery';",
                                                                          "UPDATE app.stock_movement_types SET posted_by = 'trigger' WHERE key = 'courier_delivery';")], ST),
]

def digest(b):
    return hashlib.sha256(b).hexdigest()


def run(index, name, rel, edits, cmd):
    # التعديل (قديم، جديد) على ملف الطفرة، أو (ملف، قديم، جديد) على ملف آخر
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-orders-{index:02d}.log'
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
