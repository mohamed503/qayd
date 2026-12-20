# طفرات R6-8B تشغيل 3PL (قاعدة R6-HANDOFF §4): كسر متعمد في الترحيلات 0111–0112 يجب أن يُسقط 3pl.test.mjs:
# ضابط C1-B (استبعاد مخازن فحص 3PL من branch_quarantine)، شركة فقط لـ3PL، قفل التحويل للخلف، اختيار مخزن 3PL
# افتراضياً وفرضه (B2)، منع السيريال افتراضياً، منع pack/handover لـ3PL ومنع dispatch_tpl لـself (B1)،
# إلزام السيريال عند السماح به، توجيه راجع 3PL إلى quarantine_3pl_id، وحفظ فصل مهام الفقد عبر dispatched_by.
# التشغيل من جذر المشروع:  python3 -I -X utf8 scripts/mutations/3pl.py [رقم...]
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPM = 'npm.cmd' if os.name == 'nt' else 'npm'
M111 = 'database/v2/migrations/0111_3pl_core.sql'
M112 = 'database/v2/migrations/0112_3pl_commands.sql'


def pg(prefix):
    cmd = os.environ.get('QAYD_PG2_CMD')
    return [cmd, prefix] if cmd else [NPM, 'run', '--silent', 'test:pg2', '--', prefix]


TT = pg('3pl')

MUTATIONS = [
    ('M1 (C1-B) بلا استبعاد مخازن فحص 3PL من branch_quarantine', M111, [
        ('    AND NOT EXISTS (SELECT 1 FROM app.courier_profiles cp WHERE cp.company_id = x.company_id AND cp.quarantine_3pl_id = x.id);\n  IF n = 0 THEN',
         '    AND true;\n  IF n = 0 THEN'),
        ('      AND NOT EXISTS (SELECT 1 FROM app.courier_profiles cp WHERE cp.company_id = x.company_id AND cp.quarantine_3pl_id = x.id);\n    IF n = 0 THEN',
         '      AND true;\n    IF n = 0 THEN'),
    ], TT),
    ('M2 السماح بمندوب خاص (private) كـ3PL', M112, [
        ("  IF v_mode = '3pl' AND v_kind <> 'company' THEN",
         '  IF false THEN'),
    ], TT),
    ('M3 السماح بالرجوع من 3pl إلى self بعد إنشاء المخازن', M112, [
        ("    IF old.fulfillment_mode = '3pl' AND v_mode = 'self' THEN",
         '    IF false THEN'),
    ], TT),
    ('M4 (B2) orders.create لا يختار storage_warehouse_id افتراضياً لـ3PL', M112, [
        ("  IF w IS NULL AND nullif(p ->> 'courier', '') IS NOT NULL THEN",
         '  IF false THEN'),
    ], TT),
    ('M5 (B2) shipments.create يقبل مخزناً غير storage_warehouse_id لشحنة 3PL', M112, [
        ("  IF pr.fulfillment_mode = '3pl' AND r.warehouse_id IS DISTINCT FROM pr.storage_warehouse_id THEN",
         '  IF false THEN'),
    ], TT),
    ('M6 shipments.create يقبل صنفاً مسلسلاً في 3PL دون تفعيل serials_allowed', M112, [
        ("  IF pr.fulfillment_mode = '3pl' AND NOT pr.serials_allowed THEN",
         '  IF false THEN'),
    ], TT),
    ('M7 shipments.pack يقبل تجهيز شحنة 3PL بالباركود', M112, [
        ("  IF s.fulfillment_mode = '3pl' THEN\n    RAISE EXCEPTION '3pl shipment uses dispatch_3pl' USING ERRCODE = 'QDSTA', DETAIL = 'USE_3PL_DISPATCH';\n  END IF;\n  IF s.status NOT IN ('created', 'packed') THEN",
         "  IF false THEN\n    RAISE EXCEPTION '3pl shipment uses dispatch_3pl' USING ERRCODE = 'QDSTA', DETAIL = 'USE_3PL_DISPATCH';\n  END IF;\n  IF s.status NOT IN ('created', 'packed') THEN"),
    ], TT),
    ('M8 shipments.handover يقبل تسليم شحنة 3PL بكشف ورقي', M112, [
        ("    IF s.fulfillment_mode = '3pl' THEN\n      RAISE EXCEPTION '3pl shipment uses dispatch_3pl' USING ERRCODE = 'QDSTA', DETAIL = 'USE_3PL_DISPATCH';\n    END IF;\n    IF s.status <> 'packed' THEN",
         "    IF false THEN\n      RAISE EXCEPTION '3pl shipment uses dispatch_3pl' USING ERRCODE = 'QDSTA', DETAIL = 'USE_3PL_DISPATCH';\n    END IF;\n    IF s.status <> 'packed' THEN"),
    ], TT),
    ('M9 (B1) shipments.dispatch_tpl يقبل صرف شحنة self', M112, [
        ("  IF s.fulfillment_mode <> '3pl' THEN",
         '  IF false THEN'),
    ], TT),
    ('M10 shipments.dispatch_tpl يتجاوز إلزام رقم القطعة مع serials_allowed', M112, [
        ("      IF jsonb_array_length(v_units) <> l.qty THEN\n        RAISE EXCEPTION 'serial units required' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_REQUIRED';\n      END IF;",
         '      IF false THEN NULL; END IF;'),
    ], TT),
    ('M11 shipments.receive_return يوجّه راجع 3PL إلى مخزن فحص المحل بدل quarantine_3pl_id', M112, [
        ("  IF s0.fulfillment_mode = '3pl' THEN\n    SELECT cp.quarantine_3pl_id INTO q FROM app.courier_profiles cp WHERE cp.company_id = c AND cp.party_id = s0.courier_id;",
         "  IF s0.fulfillment_mode = '3pl' THEN\n    q := app_private.branch_quarantine(c, s0.branch_id);"),
    ], TT),
    ('M12 shipments.report_loss يسقط dispatched_by من فحص فصل المهام في 3PL', M112, [
        ("    coalesce((SELECT m.created_by FROM app.courier_manifests m WHERE m.company_id = c AND m.id = s.manifest_id), s.dispatched_by), v_reason);",
         "    (SELECT m.created_by FROM app.courier_manifests m WHERE m.company_id = c AND m.id = s.manifest_id), v_reason);"),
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
        log = ROOT / 'tests' / 'pg-v2' / 'results' / f'mutation-3pl-{index:02d}.log'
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
