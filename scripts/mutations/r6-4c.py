# طفرات R6-4 الجزء ج: كسر متعمد في تغذية Dinarix (المعادن في الإعداد، الجلب قبل 06:00، الشركة المعطَّلة، إحلال المقترح،
# سعر البيع، غياب المفتاح)، وتكلفة الإحلال (التكاليف الإضافية، حد التنبيه ونطاقه)، والتقارير، ومفاتيح المشتريات الوظيفية
# (أمين المخزن: المسودة لا الترحيل، الاستلام بمنح مخزن، قراءة المرتجعات)، ومصفوفة الصلاحيات في الواجهة.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-4c.py [رقم...]
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M85 = 'database/v2/migrations/0085_purchases_c_fx_feed.sql'
M86 = 'database/v2/migrations/0086_purchases_c_replacement.sql'
M87 = 'database/v2/migrations/0087_purchases_c_reports.sql'
M88 = 'database/v2/migrations/0088_purchases_c_permissions.sql'
FEED = 'server/v2/integrations/fx-feed/feed.js'
REG = 'server/v2/authz/registry.js'
MATRIX = 'frontend/app/js/permission-matrix.js'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


PC = pg('purchases-c')

MUTATIONS = [
    ('M1 المعادن تُقبل في عملات الإعداد', M85, [("\n                  OR (e #>> '{}') IN ('XAU', 'XAG', 'XPT', 'XPD')) THEN", ") THEN")], PC),
    ('M2 الجلب قبل 06:00 طرابلس', M85, [(">= time '06:00'", ">= time '00:00'")], PC),
    ('M3 الشركة المعطَّلة تتلقى مقترحات', M85, [("WHERE coalesce(fs.enabled, true) AND", "WHERE true AND")], PC),
    ('M4 المقترح الأقدم المعلّق لا يُرفض عند وصول أحدث', M85, [("x.source = 'dinarix' AND x.status = 'pending' RETURNING x.id", "x.source = 'dinarix' AND false RETURNING x.id")], PC),
    ('M5 المقترح بسعر الشراء لا البيع', M85, [("SELECT co.id AS company_id, q.code, q.sell, pol.max_deviation_pct", "SELECT co.id AS company_id, q.code, coalesce(q.buy, q.sell) AS sell, pol.max_deviation_pct")], PC),
    ('M6 غياب المفتاح يُسجَّل فشلاً لا no_key', FEED, [("if (!apiKey) payload = { status: 'no_key' };", "if (!apiKey) payload = { status: 'failed', error_code: 'NO_KEY' };")], PC),
    ('M7 تكلفة الإحلال تُسقط التكاليف الإضافية', M86, [("round(z.u_tx * z.used + coalesce(z.lc_unit, 0), 3)", "round(z.u_tx * z.used, 3)")], PC),
    ('M8 حد تنبيه الهامش من الإعداد يُتجاهل', M86, [("coalesce((x.settings ->> 'margin_alert_pct')::numeric, 25) INTO v_pct", "25 INTO v_pct")], PC),
    ('M9 حد التنبيه فوق 100 يُقبل', M86, [("(v_s ->> 'margin_alert_pct')::numeric NOT BETWEEN 0 AND 100))", "(v_s ->> 'margin_alert_pct')::numeric NOT BETWEEN 0 AND 1000))")], PC),
    ('M10 المستلَم غير المفوتر يحسب القيمة كاملة لا المتبقية', M87, [("round(l.value_base * (l.qty - l.invoiced_qty) / l.qty, 3)", "round(l.value_base, 3)")], PC),
    ('M11 أمين المخزن يرحّل المرتجع (الربط في أنواع الأوامر)', M88, [("WHEN type IN ('purchase_returns.save', 'purchase_returns.delete') THEN", "WHEN type IN ('purchase_returns.save', 'purchase_returns.delete', 'purchase_returns.post') THEN")], PC),
    ('M12 حفظ الاستلام يشترط الفرع فيُمنع أمين المخزن (C10)', M88, [("PERFORM app_private.require('procurement.receive', NULL, v_wh);", "PERFORM app_private.require('procurement.receive', v_branch, v_wh);")], PC),
    ('M13 قائمة المرتجعات لا تُفتح لمسودة أمين المخزن', M88, [("p_after uuid)\nRETURNS TABLE (id uuid, status text, number text, doc_date date, invoice_id uuid, invoice_number text, supplier_id uuid, supplier_name text,\n  currency text, total_tx numeric, total_base numeric, warehouse_id uuid, branch_id uuid, created_at timestamptz, version integer)\nLANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$\nDECLARE c uuid := app.company_id();\nBEGIN\n  IF NOT app_private.has_any_scope('{procurement.view,procurement.return,procurement.return_draft}') THEN",
      "p_after uuid)\nRETURNS TABLE (id uuid, status text, number text, doc_date date, invoice_id uuid, invoice_number text, supplier_id uuid, supplier_name text,\n  currency text, total_tx numeric, total_base numeric, warehouse_id uuid, branch_id uuid, created_at timestamptz, version integer)\nLANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$\nDECLARE c uuid := app.company_id();\nBEGIN\n  IF NOT app_private.has_any_scope('{procurement.view,procurement.return}') THEN")], PC),
    ('M14 مصفوفة الواجهة تخالف القاعدة (أمين المخزن بلا مسودة المرتجع)', MATRIX, [("  warehouse_keeper: ['procurement.receive', 'procurement.return_draft'],", "  warehouse_keeper: ['procurement.receive'],")], PC),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-r6-4c-{index:02d}.log'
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
