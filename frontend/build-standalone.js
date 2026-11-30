/**
 * سكريبت بناء النسخة التشغيلية المستقلة (`npm run build:standalone`)
 * — يولّد ويضمّن CSS مضغوطاً لجميع كلاسات Tailwind المستخدمة في frontend/index.html (بدون CDN)
 * — يضمّن ملف التوكنز المركزي frontend/design-system/tokens.css داخل `<style id="qayd-design-tokens">`
 * — يتحقق من تغطية 100% من الكلاسات ثم يبني النسخة المستقلة dist/mashroui-min-beiti-v2.html
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileOfflineTailwind } from './tailwind-offline-compiler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcHtml = path.join(__dirname, 'index.html');
const tokensCssPath = path.join(__dirname, 'design-system', 'tokens.css');
const distDir = path.join(rootDir, 'dist');
const distHtml = path.join(distDir, 'mashroui-min-beiti-v2.html');

if (!fs.existsSync(srcHtml)) {
  console.error('ERROR: frontend/index.html not found');
  process.exit(1);
}

let html = fs.readFileSync(srcHtml, 'utf8');
// Remove any existing tokens block before compiling Tailwind so main <style> stays first
html = html.replace(/\s*<style id="qayd-design-tokens">[\s\S]*?<\/style>/, '');

const compiled = compileOfflineTailwind(html);
if (compiled.missing.length > 0) {
  console.error(`ERROR: Uncompiled Tailwind classes found (${compiled.missing.length}): ${compiled.missing.join(', ')}`);
  process.exit(1);
}

const styleTag = `<style id="tw-offline-compiled">${compiled.css}</style>`;
if (/<style id="tw-offline-compiled">[\s\S]*?<\/style>/.test(html)) {
  html = html.replace(/<style id="tw-offline-compiled">[\s\S]*?<\/style>/, styleTag);
} else {
  html = html.replace('<style>', `${styleTag}\n  <style>`);
}

let tokensBytes = 0;
if (fs.existsSync(tokensCssPath)) {
  const rawTokensCss = fs.readFileSync(tokensCssPath, 'utf8');
  const compactTokensCss = rawTokensCss
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
  tokensBytes = Buffer.byteLength(compactTokensCss, 'utf8');
  const tokensTag = `<style id="qayd-design-tokens">${compactTokensCss}</style>`;
  // Inject right before </head> so main <style> remains first for tailwind-offline-compiler
  html = html.replace('</head>', `  ${tokensTag}\n</head>`);
}

fs.writeFileSync(srcHtml, html, 'utf8');
fs.mkdirSync(distDir, { recursive: true });
fs.copyFileSync(srcHtml, distHtml);
console.log(`Compiled ${compiled.compiledCount} Tailwind utilities offline (${Buffer.byteLength(compiled.css, 'utf8')} bytes CSS)`);
if (tokensBytes > 0) {
  console.log(`Injected QAYD design tokens offline (${tokensBytes} bytes CSS -> #qayd-design-tokens)`);
}
console.log(`Built standalone app successfully: ${distHtml} (${fs.statSync(distHtml).size} bytes)`);
