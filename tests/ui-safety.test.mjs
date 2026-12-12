// R6-0 T8: scripts/check-ui-safety.mjs — الواجهة الحقيقية نظيفة، وكل نمط ممنوع يُزرع في نسخة مؤقتة يُكشف.
// تشغيل: node --test tests/ui-safety.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../scripts/check-ui-safety.mjs';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'frontend', 'app');

function withFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-ui-safety-'));
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
  try { return scan(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('U1 الواجهة الحقيقية frontend/app بلا مخالفات', () => {
  assert.deepEqual(scan(APP), []);
});

const FORBIDDEN = [
  ['js', 'html-sink', 'el.innerHTML = x;'],
  ['js', 'html-sink', 'el.outerHTML = x;'],
  ['js', 'html-sink', "el.insertAdjacentHTML('beforeend', x);"],
  ['js', 'document-write', 'document.write(x);'],
  ['js', 'eval', 'const y = eval(x);'],
  ['js', 'new-function', "const f = new Function('a', x);"],
  ['js', 'string-timer', "setTimeout('alert(1)', 10);"],
  ['js', 'string-timer', 'setInterval(`tick()`, 10);'],
  ['js', 'external-url', "fetch('https://evil.example/x');"],
  ['css', 'external-url', 'body { background: url(https://cdn.example/a.png); }'],
  ['html', 'inline-handler', '<button onclick="go()">x</button>'],
  ['html', 'inline-script', '<script>alert(1)</script>'],
  ['html', 'inline-style', '<style>body{}</style>'],
  ['html', 'style-attr', '<div style="color:red">x</div>'],
  ['html', 'external-url', '<link rel="stylesheet" href="https://cdn.example/x.css">'],
];

for (const [ext, rule, line] of FORBIDDEN) {
  test(`U2 يُكشف ${rule} في .${ext}: ${line}`, () => {
    const found = withFile(`js/mutant.${ext}`, `// ملف سليم قبل الطفرة\n${line}\n`);
    assert.ok(found.some((p) => p.rule === rule && p.line === 2), `لم يُكشف: ${JSON.stringify(found)}`);
  });
}

test('U3 طفرة في نسخة كاملة من الواجهة (سطر innerHTML في main.js) تُفشل الفحص', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-ui-safety-full-'));
  try {
    fs.cpSync(APP, dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'js', 'main.js'), '\ndocument.body.innerHTML = location.hash;\n');
    const found = scan(dir);
    assert.equal(found.length, 1);
    assert.equal(found[0].file, 'js/main.js');
    assert.equal(found[0].rule, 'html-sink');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const ALLOWED = [
  ['js', '// تعليق: بلا innerHTML ولا eval(x) ولا https://example.com'],
  ['js', '/* رخصة: https://gsap.com/standard-license */ const a = 1;'],
  ['js', "document.createElementNS('http://www.w3.org/2000/svg', 'svg');"],
  ['js', "const uri = `otpauth://totp/Qayd:${email}?secret=${s}`;"],
  ['js', 'setTimeout(() => go(), 10); obj.evaluate(1);'],
  ['html', '<script type="module" src="/js/main.js"></script>'],
  ['css', '/* https://example.com */ .a { color: var(--x); }'],
];
for (const [ext, line] of ALLOWED) {
  test(`U4 مسموح في .${ext}: ${line}`, () => {
    assert.deepEqual(withFile(`js/ok.${ext}`, `${line}\n`), []);
  });
}
