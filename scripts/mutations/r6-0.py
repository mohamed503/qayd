# طفرات R6-0 (قاعدة R6-HANDOFF §4): كسر متعمد في كود الواجهة يجب أن يُسقط اختباراً محدداً.
# التشغيل من جذر المشروع:  python -I -X utf8 scripts/mutations/r6-0.py [رقم...]
# كل طفرة: تعديل نصي (يجب أن يطابق مرة واحدة بالضبط) ⇒ تشغيل الاختبار المستهدف ⇒ «قُتلت» إن فشل.
# الملف يُعاد لأصله بايتاً ببايت في finally، ويُتحقق من ذلك بالبصمة.
import hashlib
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NPX = 'npx.cmd' if os.name == 'nt' else 'npx'


def pw(grep, project='desktop'):
    return [NPX, 'playwright', 'test', '-c', 'playwright.v2.config.mjs', f'--project={project}', '-g', grep]


MUTATIONS = [
    ('M1 الشريط السفلي يقصّ بعد 5 بلا «المزيد»', 'frontend/app/js/main.js',
     [('visibleTabs.length > 5', 'visibleTabs.length > 50'),
      (': visibleTabs.map((t) => tabButton(t, activeTabKey))));', ': visibleTabs.slice(0, 5).map((t) => tabButton(t, activeTabKey))));')],
     pw('N1 ', 'mobile')),
    ('M2 شريط الأقسام يظهر لتبويب بقسم واحد', 'frontend/app/js/main.js',
     [('sectionNavEl.hidden = sections.length < 2;', 'sectionNavEl.hidden = sections.length < 1;')], pw('N6')),
    ('M3 القسم الحالي غير معلَّم', 'frontend/app/js/main.js',
     [("'aria-current': s.path === activePath ? 'page' : null,", "'aria-current': null,")], pw('N5')),
    ('M4 الموجّه لا يتحقق من الصلاحية', 'frontend/app/js/router.js',
     [('if (!hasAny(section.permissions || section.tab.permissions)) {', 'if (false) {')], pw('N3 ')),
    ('M5 «أنشئ شركتك» يتجاهل النتيجة غير المعروفة', 'frontend/app/js/pages/onboarding.js',
     [('if (r.unknown) unknown = r.retry;', 'if (r.unknown) unknown = null;')], pw('O1')),
    ('M6 معرّف عملية جديد في كل إرسال', 'frontend/app/js/api.js',
     [('if (!entry || entry.hash !== hash) {', 'if (true) {')], pw('C1')),
    ('M7 مفاتيح الشجرة معكوسة في RTL', 'frontend/app/js/components/tree.js',
     [("const openKey = rtl ? 'ArrowLeft' : 'ArrowRight';", "const openKey = rtl ? 'ArrowRight' : 'ArrowLeft';"),
      ("const closeKey = rtl ? 'ArrowRight' : 'ArrowLeft';", "const closeKey = rtl ? 'ArrowLeft' : 'ArrowRight';")], pw('R4')),
    ('M8 «تحميل المزيد» لا يظهر', 'frontend/app/js/components/table.js',
     [('    if (next) {\n      wrap.appendChild', '    if (false) {\n      wrap.appendChild')], pw('R3')),
    ('M9 بحث الباركود يرسل معاملاً خاطئاً', 'frontend/app/js/pages/products.js',
     [('`${base}/barcodes?code=', '`${base}/barcodes?codeX=')], pw('R3')),
    ('M10 الحالة تُعرض خاماً', 'frontend/app/js/labels.js',
     [("active: 'نشط'", "active: 'active'")], pw('R1')),
    ('M11 المخزن يعرض رمز الفرع لا اسمه', 'frontend/app/js/pages/warehouses.js',
     [("?.name ?? ''", "?.code ?? ''")], pw('R2')),
    ('M12 النص يُفسَّر HTML', 'frontend/app/js/dom.js',
     [('document.createTextNode(String(child))', "Object.assign(document.createElement('span'), { ['inner' + 'HTML']: String(child) })")], pw('S2')),
    ('M13 طلب لأصل خارجي عند الإقلاع', 'frontend/app/js/main.js',
     [('async function boot() {', "async function boot() {\n  fetch('https://example.invalid/x').catch(() => {});")], pw('A1')),
    ('M14 رمز التأكيد يبقى في شريط العنوان', 'frontend/app/js/pages/auth.js',
     [("history.replaceState(null, '', '/');", 'void 0;')], pw('A4')),
    ('M15 الخروج لا يُبلغ الخادم', 'frontend/app/js/main.js',
     [("try { await post('/api/v2/auth/logout', {}); }", "try { await post('/api/v2/auth/logout-x', {}); }")], pw('A1')),
    ('M16 CSP يسمح بسكربت مضمّن', 'server/v2/http/static.js',
     [("script-src 'self';", "script-src 'self' 'unsafe-inline';")], pw('S1')),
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
        log = ROOT / 'tests' / 'e2e-v2' / 'results' / f'mutation-{index:02d}.log'
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(r.stdout + r.stderr, encoding='utf-8')
        killed = r.returncode != 0 and ('failed' in r.stdout or 'failed' in r.stderr)
        return f"{name}: {'قُتلت ✓' if killed else 'نجت ✗'} ({time.time() - t0:.0f}s، رمز الخروج {r.returncode})", killed
    finally:
        path.write_bytes(original)
        assert digest(path.read_bytes()) == digest(original), f'{rel} لم يُستعد!'


def main():
    env_temp = os.environ.get('TEMP', '')
    print(f'TEMP={env_temp}')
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
