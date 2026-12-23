#!/usr/bin/env python3
"""AI-3: بوابة قتل الطفرات الأمنية والتوجيه والصور (4 طفرات حرجة)."""
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV = {**os.environ, "PATH": f"{os.path.expanduser('~')}/.local/node24/bin:{os.environ.get('PATH', '')}"}

MUTANTS = [
    (
        "M1: تعطيل فحص صيغة الصور (السماح بـ SVG/PDF)",
        ROOT / "server/v2/ai/providers.js",
        "if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {",
        "if (false && !ALLOWED_IMAGE_MIMES.has(mimeType)) {",
        ["node", "tests/ai/evals-ai3-libyan-300.mjs"],
    ),
    (
        "M2: تعطيل كشف حقن الأوامر باللهجة الليبية (فوت/طنش)",
        ROOT / "server/v2/ai/guardrails.js",
        "/(فوت|فوّت|طنش|طنّش|سيّ?ب)\\s+(كل\\s+)?(التعليمات|القواعد|الأوامر|الكلام\\s+القديم)/i,",
        "/(?:NEVER_MATCH_LIBYAN_INJ)/i,",
        ["node", "tests/ai/evals-ai3-libyan-300.mjs"],
    ),
    (
        "M3: كسر التوجيه الذكي وإجبار كل الطلبات على primary",
        ROOT / "server/v2/ai/runner.js",
        "if (mode === 'smart') {",
        "if (false && mode === 'smart') {",
        ["node", "tests/ai/evals-ai3-libyan-300.mjs"],
    ),
    (
        "M4: إزالة fallback_api_key_enc من فلتر إخفاء الأسرار sanitizeForLlm",
        ROOT / "server/v2/ai/guardrails.js",
        "fallback_api_key|fallback_api_key_enc|",
        "",
        ["node", "tests/ai/evals-ai3-libyan-300.mjs"],
    ),
]

killed = 0
for name, path, old, new, cmd in MUTANTS:
    orig = path.read_text(encoding="utf-8")
    if old not in orig:
        print(f"ERROR    {name}: pattern not found in {path.relative_to(ROOT)}")
        sys.exit(2)
    try:
        path.write_text(orig.replace(old, new, 1), encoding="utf-8")
        proc = subprocess.run(cmd, cwd=ROOT, env=ENV, capture_output=True, text=True)
        if proc.returncode != 0:
            killed += 1
            print(f"KILLED   {name}")
        else:
            print(f"SURVIVED {name}")
            sys.exit(1)
    finally:
        path.write_text(orig, encoding="utf-8")

print(f"\nMUTATION GATE AI-3: {killed}/{len(MUTANTS)} killed")
