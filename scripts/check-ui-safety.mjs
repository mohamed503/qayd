#!/usr/bin/env node
// فحص أمان الواجهة الجديدة (R6-0 T8): يفشل إن وجد في frontend/app/** ما يفتح باب XSS أو يجلب من أصل آخر:
// innerHTML/outerHTML/insertAdjacentHTML/document.write، eval/new Function/setTimeout بنص، سمات on…= وscript/style
// مضمّنة في HTML، وأي رابط http(s):// في HTML أو CSS أو JS. التعليقات لا تُفحص (فيها «بلا innerHTML» وروابط رخص)،
// ومعرّفات فضاء أسماء XML (w3.org) ليست روابط. الاستثناء الوحيد الآخر مكتوب أدناه بالملف والنص حرفياً.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const XML_NAMESPACES = new Set([
  'http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml', 'http://www.w3.org/1999/xlink', 'http://www.w3.org/2000/xmlns/',
]);
// نص داخل رسالة تحذير في GSAP (console.warn)، لا يُجلب. أي رابط جديد في أي ملف يفشل.
const ALLOWED_URLS = [{ file: 'vendor/gsap/gsap-core.js', url: 'https://gsap.com' }];

const CODE_RULES = [
  { id: 'html-sink', re: /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/, why: 'إدخال HTML نصي (استعمل h() من dom.js)' },
  { id: 'document-write', re: /\bdocument\s*\.\s*write(?:ln)?\s*\(/, why: 'document.write' },
  { id: 'eval', re: /(?<![\w$.])eval\s*\(/, why: 'eval' },
  { id: 'new-function', re: /\bnew\s+Function\s*\(/, why: 'new Function' },
  { id: 'string-timer', re: /\bset(?:Timeout|Interval)\s*\(\s*['"`]/, why: 'مؤقّت بنص (يُقيَّم كـeval)' },
];
const HTML_RULES = [
  { id: 'inline-handler', re: /<[^>]*\son[a-z]+\s*=/i, why: 'سمة معالج مضمّنة on…=' },
  { id: 'inline-script', re: /<script\b(?![^>]*\bsrc\s*=)[^>]*>/i, why: 'سكربت مضمّن بلا src' },
  { id: 'inline-style', re: /<style\b/i, why: 'وسم style مضمّن' },
  { id: 'style-attr', re: /<[^>]*\sstyle\s*=/i, why: 'سمة style مضمّنة (يمنعها CSP)' },
];
const URL_RE = /\bhttps?:\/\/[^\s'"`)<>]+/gi;

/** يحذف تعليقات JS/CSS مع إبقاء طول السطور (لأرقام سطور صحيحة). `//` بعد «:» جزء من رابط لا تعليق. */
export function stripComments(text, kind) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  let out = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  if (kind === 'js') out = out.replace(/(^|[^:\\])\/\/[^\n]*/g, (m, pre) => pre + blank(m.slice(pre.length)));
  if (kind === 'html') out = out.replace(/<!--[\s\S]*?-->/g, blank);
  return out;
}

function kindOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.js' || ext === '.mjs') return 'js';
  if (ext === '.css') return 'css';
  if (ext === '.html' || ext === '.htm') return 'html';
  return null;
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/** يعيد قائمة المخالفات [{file, line, rule, why, text}] لكل ملف نصي تحت root. */
export function scan(root) {
  const problems = [];
  for (const abs of walk(root)) {
    const kind = kindOf(abs);
    if (!kind) continue;
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const clean = stripComments(fs.readFileSync(abs, 'utf8'), kind);
    const lines = clean.split('\n');
    const rules = kind === 'html' ? [...CODE_RULES, ...HTML_RULES] : kind === 'js' ? CODE_RULES : [];
    lines.forEach((line, i) => {
      for (const r of rules) if (r.re.test(line)) problems.push({ file: rel, line: i + 1, rule: r.id, why: r.why, text: line.trim().slice(0, 120) });
      for (const m of line.matchAll(URL_RE)) {
        const url = m[0].replace(/[.,;]+$/, '');
        if (XML_NAMESPACES.has(url)) continue;
        if (ALLOWED_URLS.some((a) => a.file === rel && a.url === url)) continue;
        problems.push({ file: rel, line: i + 1, rule: 'external-url', why: 'رابط خارجي (كل شيء من أصل الخادم نفسه)', text: url });
      }
    });
  }
  return problems;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'frontend', 'app'));
  const problems = scan(root);
  if (problems.length) {
    console.error(`فحص أمان الواجهة: ${problems.length} مخالفة في ${root}`);
    for (const p of problems) console.error(`  ${p.file}:${p.line} [${p.rule}] ${p.why}: ${p.text}`);
    process.exit(1);
  }
  console.log(`فحص أمان الواجهة: لا مخالفات (${root}).`);
}
