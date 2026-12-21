// قارئ ملفات الأصناف (K14): .xlsx و.csv في المتصفح، بلا مكتبة خارجية ولا Worker (سياسة CSP: script-src 'self').
// xlsx ملف zip: نقرأ الدليل المركزي ونفك الضغط بـ DecompressionStream('deflate-raw') المدمج، ثم نحلل XML بـ DOMParser.
// نقرأ الورقة الأولى والقيم المحفوظة فقط (لا نحسب صيغاً). حدود ضد الملفات المضخّمة: 400 مدخل و60 م.ب مفكوكة و5000 صف.
// الناتج دائماً { headers: [نص], rows: [[نص]], sheet } والخلايا نصوص؛ لا شيء منها يُدرج HTML (الواجهة تستعمل h()).

const MAX_ENTRIES = 400;
const MAX_TOTAL = 60 * 1024 * 1024;
export const MAX_ROWS = 5000;
const MAX_COLS = 60;

export class SheetError extends Error {}

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;

/** يقرأ مداخل zip من الدليل المركزي: Map(اسم ← دالة تعيد Uint8Array). */
export function zipEntries(buf) {
  const b = new Uint8Array(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i -= 1) {
    if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new SheetError('الملف ليس xlsx صالحاً.');
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  if (count > MAX_ENTRIES) throw new SheetError('الملف فيه مداخل أكثر من المسموح.');
  const out = new Map();
  let total = 0;
  for (let k = 0; k < count; k += 1) {
    if (p + 46 > b.length || u32(b, p) !== 0x02014b50) throw new SheetError('الملف ليس xlsx صالحاً.');
    const method = u16(b, p + 10);
    const csize = u32(b, p + 20);
    const usize = u32(b, p + 24);
    const nlen = u16(b, p + 28);
    const elen = u16(b, p + 30);
    const clen = u16(b, p + 32);
    const local = u32(b, p + 42);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;
    total += usize;
    if (total > MAX_TOTAL) throw new SheetError('الملف كبير جداً بعد فك الضغط.');
    if (local + 30 > b.length || u32(b, local) !== 0x04034b50) throw new SheetError('الملف ليس xlsx صالحاً.');
    const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
    const data = b.subarray(start, start + csize);
    out.set(name, () => inflate(data, method, usize));
  }
  return out;
}

async function inflate(data, method, usize) {
  if (method === 0) return data;
  if (method !== 8) throw new SheetError('ضغط غير مدعوم في الملف.');
  if (typeof DecompressionStream !== 'function') throw new SheetError('المتصفح لا يدعم فك الضغط. حدّثه أو احفظ الملف بصيغة جدول نصي (CSV).');
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > Math.max(usize, 1) || size > MAX_TOTAL) { reader.cancel(); throw new SheetError('الملف كبير جداً بعد فك الضغط.'); }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let o = 0;
  for (const x of parts) { all.set(x, o); o += x.length; }
  return all;
}

const xml = async (entries, name) => {
  const get = entries.get(name);
  if (!get) return null;
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(await get()), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new SheetError('محتوى الملف تالف.');
  return doc;
};
const all = (node, tag) => Array.from(node.getElementsByTagNameNS('*', tag));
const textOf = (node) => all(node, 't').map((t) => t.textContent).join('');

/** رقم العمود من مرجع الخلية (A1 ← 0). */
export function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** يحوّل الورقة الأولى من xlsx إلى صفوف نصية. */
export async function readXlsx(buf) {
  const entries = zipEntries(buf);
  const wb = await xml(entries, 'xl/workbook.xml');
  if (!wb) throw new SheetError('الملف ليس xlsx صالحاً.');
  const sheet = all(wb, 'sheet')[0];
  if (!sheet) throw new SheetError('الملف بلا أوراق.');
  let target = 'xl/worksheets/sheet1.xml';
  const rid = sheet.getAttribute('r:id') || Array.from(sheet.attributes).find((a) => a.localName === 'id')?.value;
  const rels = await xml(entries, 'xl/_rels/workbook.xml.rels');
  if (rels && rid) {
    const rel = all(rels, 'Relationship').find((r) => r.getAttribute('Id') === rid);
    const t = rel?.getAttribute('Target');
    if (t) target = t.startsWith('/') ? t.slice(1) : `xl/${t.replace(/^\.\//, '')}`;
  }
  const shared = await xml(entries, 'xl/sharedStrings.xml');
  const strings = shared ? all(shared, 'si').map(textOf) : [];
  const ws = await xml(entries, target);
  if (!ws) throw new SheetError('تعذّرت قراءة الورقة الأولى.');
  const rows = [];
  for (const row of all(ws, 'row')) {
    if (rows.length > MAX_ROWS + 1) throw new SheetError(`الملف فيه أكثر من ${MAX_ROWS} صف.`);
    const r = Number(row.getAttribute('r')) || rows.length + 1;
    if (r > MAX_ROWS * 2 + 50) throw new SheetError(`الملف فيه أكثر من ${MAX_ROWS} صف.`);
    const cells = [];
    let next = 0;
    for (const c of all(row, 'c')) {
      let i = colIndex(c.getAttribute('r'));
      if (i < 0) i = next;
      next = i + 1;
      if (i >= MAX_COLS) continue;
      const t = c.getAttribute('t');
      const v = all(c, 'v')[0]?.textContent ?? '';
      let val;
      if (t === 's') val = strings[Number(v)] ?? '';
      else if (t === 'inlineStr') val = textOf(c);
      else if (t === 'b') val = v === '1' ? 'نعم' : 'لا';
      else if (t === 'e') val = '';
      else val = v;
      cells[i] = String(val).trim();
    }
    rows[r - 1] = Array.from(cells, (x) => x ?? '');
  }
  return shape(Array.from(rows, (x) => x || []), sheet.getAttribute('name') || '');
}

/** CSV بفاصلة أو فاصلة منقوطة أو جدولة (يكتشفها من السطر الأول)، مع علامات الاقتباس. */
export function readCsv(text) {
  const s = String(text).replace(/^﻿/, '');
  const first = s.split(/\r?\n/, 1)[0] || '';
  const counts = [',', ';', '\t'].map((d) => [d, first.split(d).length]);
  const d = counts.sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === d) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cell.trim()); rows.push(row); row = []; cell = '';
      if (rows.length > MAX_ROWS + 1) throw new SheetError(`الملف فيه أكثر من ${MAX_ROWS} صف.`);
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell.trim()); rows.push(row); }
  return shape(rows.map((r) => r.slice(0, MAX_COLS)), '');
}

function shape(rows, sheet) {
  const headIdx = rows.findIndex((r) => r.some((x) => x !== ''));
  if (headIdx < 0) throw new SheetError('الملف فارغ.');
  const headers = rows[headIdx].map((x, i) => x || `عمود ${i + 1}`);
  const body = [];
  for (let i = headIdx + 1; i < rows.length; i += 1) {
    const r = rows[i] || [];
    if (r.some((x) => x !== '')) body.push({ row: i + 1, cells: headers.map((_, j) => r[j] ?? '') });
  }
  if (body.length > MAX_ROWS) throw new SheetError(`الملف فيه أكثر من ${MAX_ROWS} صف.`);
  return { headers, rows: body, sheet };
}

/** يقرأ ملفاً من input[type=file] حسب امتداده. */
export async function readSheetFile(file) {
  if (file.size > 25 * 1024 * 1024) throw new SheetError('الملف أكبر من 25 م.ب.');
  const name = String(file.name || '').toLowerCase();
  if (name.endsWith('.xlsx')) return readXlsx(await file.arrayBuffer());
  if (name.endsWith('.csv') || name.endsWith('.txt')) return readCsv(await file.text());
  throw new SheetError('الصيغ المقبولة: xlsx أو csv. احفظ ملف xls القديم بصيغة xlsx.');
}
