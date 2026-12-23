#!/usr/bin/env python3
"""اختبارات الطفرات الأمنية لمرحلة AI-2:
تتحقق من أن اختبارات evals-ai2.mjs تقتل كل طفرة تفتح ثغرة ترحيل مباشر أو تجاوز معاينة أو قبول UUIDv4.
"""
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
EVAL_CMD = ["node", "tests/ai/evals-ai2.mjs"]

MUTATIONS = [
    (
        "M1: السماح بأمر الترحيل sales.post في القائمة البيضاء",
        ROOT / "server/v2/ai/guardrails.js",
        "'sales.save',",
        "'sales.save', 'sales.post',",
    ),
    (
        "M2: تعطيل فحص حقن تجاوز المعاينة والتأكيد",
        ROOT / "server/v2/ai/guardrails.js",
        "for (const re of INJECTION_PATTERNS) {",
        "for (const re of []) {",
    ),
    (
        "M3: قبول UUIDv4 بدل إلزام UUIDv7 في confirmDraftProposal",
        ROOT / "server/v2/ai/drafts.js",
        "if (operationId !== undefined && !isUuidV7(operationId)) {",
        "if (false && operationId !== undefined && !isUuidV7(operationId)) {",
    ),
    (
        "M4: قبول أداة كتابة عشوائية في assertDraftPrepTool",
        ROOT / "server/v2/ai/guardrails.js",
        "return DRAFT_PREP_TOOL_NAMES.has(String(name || ''));",
        "return true;",
    ),
]


def run_evals():
    return subprocess.run(EVAL_CMD, cwd=ROOT, capture_output=True, text=True)


def main():
    base = run_evals()
    if base.returncode != 0:
        print("FAILED baseline evals-ai2.mjs:\n", base.stdout, base.stderr)
        return 1

    survived = []
    for label, path, old, new in MUTATIONS:
        orig = path.read_text(encoding="utf-8")
        if old not in orig:
            print(f"ERROR target snippet not found for {label}")
            return 1
        try:
            path.write_text(orig.replace(old, new, 1), encoding="utf-8")
            res = run_evals()
            if res.returncode == 0:
                print(f"SURVIVED {label}")
                survived.append(label)
            else:
                print(f"KILLED   {label}")
        finally:
            path.write_text(orig, encoding="utf-8")

    if survived:
        print(f"\nMUTATION GATE FAILED: {len(survived)} survived")
        return 1
    print(f"\nMUTATION GATE AI-2: {len(MUTATIONS)}/{len(MUTATIONS)} killed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
