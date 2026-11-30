/**
 * محرك الباركود (Code128 / EAN-13) ورمز الاستجابة السريعة (QR — ISO/IEC 18004) النقي بصيغة SVG (STEP 98)
 * - صفر تبعيات خارجية (Zero Dependencies)
 * - حماية كاملة ضد XSS عبر escapeHtml
 * - صفر تسريب للبيانات الداخلية الحساسة (التكلفة/الهامش) داخل رموز QR
 * - دعم قوالب ملصقات الملابس والأحذية والحقائب + باركود وQR الفاتورة + QR موحّد للمتجر والصيانة والمواعيد والشحن وواتساب
 */

function createBarcodeError(code, message, statusCode = 400) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  err.status = statusCode;
  return err;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ======================== 1. Code128 (Code Set B) القياسي ========================

const CODE128_PATTERNS = Object.freeze([
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]);

const CODE128_START_B = 104;
const CODE128_STOP = 106;

/**
 * ترميز نص إلى تسلسل أشرطة Code128B مع حساب Checksum قياسي (Modulo 103)
 */
export function encodeCode128(rawCode) {
  const code = String(rawCode ?? '').trim();
  if (!code || code.length > 64) {
    throw createBarcodeError('INVALID_BARCODE_CHARS', 'الباركود يجب أن يكون بين 1 و64 حرفاً صالحاً', 400);
  }
  const values = [CODE128_START_B];
  let checksum = CODE128_START_B;

  for (let i = 0; i < code.length; i += 1) {
    const cc = code.charCodeAt(i);
    if (cc < 32 || cc > 126) {
      throw createBarcodeError('INVALID_BARCODE_CHARS', `يحتوي الباركود على حرف غير مدعوم في Code128B عند الموضع ${i + 1}`, 400);
    }
    const val = cc - 32;
    values.push(val);
    checksum += val * (i + 1);
  }

  const checkDigit = checksum % 103;
  values.push(checkDigit);
  values.push(CODE128_STOP);

  const widths = [];
  for (const v of values) {
    const pat = CODE128_PATTERNS[v];
    for (let j = 0; j < pat.length; j += 1) {
      widths.push(Number(pat[j]));
    }
  }
  const totalModules = widths.reduce((a, b) => a + b, 0);

  return {
    code,
    values,
    checkDigit,
    widths,
    totalModules,
  };
}

/**
 * توليد SVG نقي لباركود Code128 مع هامش هادئ (Quiet Zone = 10 modules)
 */
export function renderBarcodeSvg(rawCode, {
  barWidth = 2,
  height = 52,
  quietModules = 10,
  showText = true,
  fontSize = 12,
} = {}) {
  const enc = encodeCode128(rawCode);
  const bw = Math.max(1, Number(barWidth) || 2);
  const h = Math.max(24, Number(height) || 52);
  const qm = Math.max(10, Number(quietModules) || 10);
  const totalW = (enc.totalModules + qm * 2) * bw;
  const textH = showText ? Math.max(14, Number(fontSize) + 4) : 0;
  const totalH = h + textH + 4;

  let x = qm * bw;
  const rects = [];
  for (let i = 0; i < enc.widths.length; i += 1) {
    const w = enc.widths[i] * bw;
    if (i % 2 === 0) {
      rects.push(`<rect x="${x}" y="2" width="${w}" height="${h}" fill="#000"/>`);
    }
    x += w;
  }

  const caption = showText
    ? `<text x="${Math.round(totalW / 2)}" y="${h + textH}" text-anchor="middle" font-family="monospace" font-size="${Number(fontSize) || 12}" fill="#000">${escapeHtml(enc.code)}</text>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" role="img" aria-label="Barcode ${escapeHtml(enc.code)}"><rect width="100%" height="100%" fill="#fff"/>${rects.join('')}${caption}</svg>`;
}

export const generateCode128Svg = renderBarcodeSvg;

/**
 * التحقق القياسي من صحة باركود EAN-13 (13 رقماً + خانة التحقق GS1)
 */
export function validateEan13(rawCode) {
  const code = String(rawCode ?? '').trim();
  if (!/^\d{13}$/.test(code)) {
    return { valid: false, code, expectedCheckDigit: null, reason: 'EAN-13 يجب أن يتكون من 13 رقماً بالضبط' };
  }
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const d = Number(code[i]);
    sum += i % 2 === 0 ? d : d * 3;
  }
  const expected = (10 - (sum % 10)) % 10;
  const actual = Number(code[12]);
  return {
    valid: expected === actual,
    code,
    expectedCheckDigit: expected,
    actualCheckDigit: actual,
    reason: expected === actual ? null : `خانة التحقق غير مطابقة (المتوقع ${expected})`,
  };
}

// ======================== 2. مولّد QR Code القياسي (ISO/IEC 18004, Level M, Versions 1..10) ========================

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGf256() {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j += 1) {
      rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
    }
    rem[ecCount - 1] = gfMul(gen[ecCount], factor);
  }
  return rem;
}

// جدول مواصفات QR Level M للإصدارات 1..10 (ISO/IEC 18004 Table 9)
// [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCoords]
const QR_M_SPECS = Object.freeze([
  null,
  [1, 26, 10, 1, 16, 0, 0, []],
  [2, 44, 16, 1, 28, 0, 0, [6, 18]],
  [3, 70, 26, 1, 44, 0, 0, [6, 22]],
  [4, 100, 18, 2, 32, 0, 0, [6, 26]],
  [5, 134, 24, 2, 43, 0, 0, [6, 30]],
  [6, 172, 16, 4, 27, 0, 0, [6, 34]],
  [7, 196, 18, 4, 31, 0, 0, [6, 22, 38]],
  [8, 242, 22, 2, 38, 2, 39, [6, 24, 42]],
  [9, 292, 22, 3, 36, 2, 37, [6, 26, 46]],
  [10, 346, 26, 4, 43, 1, 44, [6, 28, 50]],
]);

// معلومات الإصدار (18 بت BCH) للإصدارات 7..10
const QR_VERSION_BITS = Object.freeze({
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
});

// معلومات التنسيق (15 بت BCH مقنّعة بـ 0x5412) لمستوى التصحيح M (00) مع القناع 0 (000) -> 0x5412
// صيغة M=00, Mask 0..7:
const QR_FORMAT_BITS_M = Object.freeze([
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
]);

function selectQrVersionM(byteLen) {
  for (let v = 1; v <= 10; v += 1) {
    const [, , , g1b, g1d, g2b, g2d] = QR_M_SPECS[v];
    const totalDataBytes = g1b * g1d + g2b * g2d;
    const headerBits = 4 + (v <= 9 ? 8 : 16); // Byte mode (4) + char count
    const capacityBytes = Math.floor((totalDataBytes * 8 - headerBits) / 8);
    if (byteLen <= capacityBytes) return v;
  }
  return -1;
}

function buildQrCodewords(utf8Bytes, version) {
  const [, , ecPerBlock, g1b, g1d, g2b, g2d] = QR_M_SPECS[version];
  const totalDataBytes = g1b * g1d + g2b * g2d;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(utf8Bytes.length, version <= 9 ? 8 : 16);
  for (const b of utf8Bytes) pushBits(b, 8);

  const maxBits = totalDataBytes * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j += 1) v = (v << 1) | bits[i + j];
    dataBytes.push(v);
  }
  const padCycle = [0xec, 0x11];
  let pIdx = 0;
  while (dataBytes.length < totalDataBytes) {
    dataBytes.push(padCycle[pIdx % 2]);
    pIdx += 1;
  }

  // تقسيم إلى كتل وحساب Reed-Solomon
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < g1b; i += 1) {
    const chunk = dataBytes.slice(offset, offset + g1d);
    offset += g1d;
    blocks.push({ data: chunk, ec: rsComputeEc(chunk, ecPerBlock) });
  }
  for (let i = 0; i < g2b; i += 1) {
    const chunk = dataBytes.slice(offset, offset + g2d);
    offset += g2d;
    blocks.push({ data: chunk, ec: rsComputeEc(chunk, ecPerBlock) });
  }

  // تشابك (Interleaving) الكتل
  const result = [];
  const maxDataLen = Math.max(g1d, g2d);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const b of blocks) {
      if (i < b.data.length) result.push(b.data[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (const b of blocks) result.push(b.ec[i]);
  }
  return result;
}

/**
 * ترميز نص/رابط إلى مصفوفة QR مربعة (ISO/IEC 18004 Level M)
 */
export function encodeQrMatrix(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text) {
    throw createBarcodeError('INVALID_QR_PAYLOAD', 'محتوى رمز QR لا يمكن أن يكون فارغاً', 400);
  }
  const utf8Bytes = Array.from(Buffer.from(text, 'utf8'));
  const version = selectQrVersionM(utf8Bytes.length);
  if (version === -1) {
    throw createBarcodeError('INVALID_QR_PAYLOAD', 'محتوى رمز QR يتجاوز الحد الأقصى الآمن للمسح (213 بايت)', 400);
  }

  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark =
          inOuter &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFunc(rr, cc, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const alignCoords = QR_M_SPECS[version][7];
  for (const rCenter of alignCoords) {
    for (const cCenter of alignCoords) {
      if (isFunc[rCenter][cCenter]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(rCenter + dr, cCenter + dc, dark);
        }
      }
    }
  }

  // Reserve Format info + Dark module
  setFunc(size - 8, 8, true);
  for (let i = 0; i < 9; i += 1) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false);
    setFunc(size - 1 - i, 8, false);
  }

  // Version info (V7+)
  if (version >= 7) {
    const vBits = QR_VERSION_BITS[version];
    for (let i = 0; i < 18; i += 1) {
      const bit = Boolean((vBits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits in zigzag with Mask 0: (r + c) % 2 === 0
  const codewords = buildQrCodewords(utf8Bytes, version);
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let colOff = 0; colOff < 2; colOff += 1) {
        const c = right - colOff;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        // Apply Mask 0
        if ((r + c) % 2 === 0) bit ^= 1;
        modules[r][c] = bit;
      }
    }
    upward = !upward;
  }

  // Write Format Info for Level M, Mask 0
  const fmtBits = QR_FORMAT_BITS_M[0];
  for (let i = 0; i <= 5; i += 1) setFunc(8, i, Boolean((fmtBits >>> (14 - i)) & 1));
  setFunc(8, 7, Boolean((fmtBits >>> 8) & 1));
  setFunc(8, 8, Boolean((fmtBits >>> 7) & 1));
  setFunc(7, 8, Boolean((fmtBits >>> 6) & 1));
  for (let i = 9; i < 15; i += 1) setFunc(14 - i, 8, Boolean((fmtBits >>> (14 - i)) & 1));

  for (let i = 0; i < 8; i += 1) setFunc(8, size - 1 - i, Boolean((fmtBits >>> i) & 1));
  for (let i = 0; i < 7; i += 1) setFunc(size - 7 + i, 8, Boolean((fmtBits >>> (14 - i)) & 1));

  return {
    version,
    size,
    errorCorrection: 'M',
    quietZone: 4,
    matrix: modules,
  };
}

/**
 * توليد SVG نقي لرمز QR مع هامش هادئ إلزامي (Quiet Zone >= 4 modules)
 */
export function renderQrSvg(rawText, { moduleSize = 4, quietZone = 4, ariaLabel = 'QR Code' } = {}) {
  const qr = encodeQrMatrix(rawText);
  const ms = Math.max(2, Number(moduleSize) || 4);
  const qz = Math.max(4, Number(quietZone) || 4);
  const dim = (qr.size + qz * 2) * ms;
  const paths = [];

  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.matrix[r][c]) {
        paths.push(`M${(c + qz) * ms},${(r + qz) * ms}h${ms}v${ms}h-${ms}z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges" role="img" aria-label="${escapeHtml(ariaLabel)}"><rect width="100%" height="100%" fill="#fff"/><path d="${paths.join('')}" fill="#000"/></svg>`;
}

export const generateQrSvg = renderQrSvg;

// ======================== 3. رموز الفاتورة والـ QR الموحّد لـ 7 جهات (صفر تسريب للتكلفة/الهامش) ========================

/**
 * بناء نص QR آمن للفاتورة بدون أي تسريب للتكلفة أو هامش الربح
 */
export function buildInvoiceQrPayload(invoice = {}, { storeName = '', baseUrl = '', storeSlug = '', currency = 'LYD' } = {}) {
  const invNo = String(invoice.invoiceNo || invoice.orderNo || invoice.id || '').trim();
  if (!invNo) {
    throw createBarcodeError('INVALID_QR_PAYLOAD', 'رقم الفاتورة مطلوب لتوليد رمز QR', 400);
  }
  const cleanStore = String(storeName || 'Store').trim().slice(0, 40);
  const cleanDate = String(invoice.date || invoice.createdAt || '').slice(0, 10);
  const total = Number(invoice.total ?? invoice.amount ?? 0).toFixed(3);
  const curr = String(invoice.currency || currency || 'LYD').trim().toUpperCase().slice(0, 6);
  const status = String(invoice.status || 'issued').trim().slice(0, 16);

  if (baseUrl && storeSlug) {
    const cleanBase = String(baseUrl).replace(/\/+$/, '');
    return `${cleanBase}/store/${encodeURIComponent(storeSlug)}?inv=${encodeURIComponent(invNo)}`;
  }
  return `INV:${invNo}|S:${cleanStore}|D:${cleanDate}|T:${total} ${curr}|ST:${status}`;
}

/**
 * حزمة باركود + QR جاهزة للطباعة على الفاتورة الحرارية أو A4
 */
export function buildInvoiceCodesBundle(invoice = {}, opts = {}) {
  const invNo = String(invoice.invoiceNo || invoice.orderNo || invoice.id || '').trim();
  if (!invNo) {
    throw createBarcodeError('INVALID_BARCODE_CHARS', 'رقم الفاتورة مطلوب لتوليد باركود الفاتورة', 400);
  }
  const qrPayload = buildInvoiceQrPayload(invoice, opts);
  const barcodeSvg = renderBarcodeSvg(invNo, { barWidth: 2, height: 42, showText: true, fontSize: 11 });
  const qrSvg = renderQrSvg(qrPayload, { moduleSize: 3, quietZone: 4, ariaLabel: `Invoice QR ${invNo}` });

  return {
    invoiceNo: invNo,
    barcodeSvg,
    qrSvg,
    qrPayload,
  };
}

/**
 * محرك QR الموحّد لـ 7 جهات: store | product | invoice | order | repair | booking | whatsapp
 */
export function buildEntityQrBundle(type, payload = {}) {
  const kind = String(type || '').trim().toLowerCase();
  const baseUrl = String(payload.baseUrl || '').replace(/\/+$/, '');
  let qrPayload = '';
  let label = '';

  switch (kind) {
    case 'store': {
      const slug = String(payload.storeSlug || '').trim();
      if (!slug) throw createBarcodeError('INVALID_QR_PAYLOAD', 'رابط المتجر (storeSlug) مطلوب', 400);
      qrPayload = baseUrl ? `${baseUrl}/store/${encodeURIComponent(slug)}` : `/store/${encodeURIComponent(slug)}`;
      label = `متجر ${payload.storeName || slug}`;
      break;
    }
    case 'booking': {
      const slug = String(payload.storeSlug || '').trim();
      if (!slug) throw createBarcodeError('INVALID_QR_PAYLOAD', 'رابط المتجر مطلوب لـ QR حجز المواعيد', 400);
      qrPayload = baseUrl ? `${baseUrl}/store/${encodeURIComponent(slug)}#booking` : `/store/${encodeURIComponent(slug)}#booking`;
      label = `حجز موعد — ${payload.storeName || slug}`;
      break;
    }
    case 'product': {
      const slug = String(payload.storeSlug || '').trim();
      const ref = String(payload.barcode || payload.sku || payload.variantId || payload.productId || '').trim();
      if (!ref) throw createBarcodeError('INVALID_QR_PAYLOAD', 'معرّف المنتج أو الباركود مطلوب', 400);
      qrPayload = slug && baseUrl
        ? `${baseUrl}/store/${encodeURIComponent(slug)}?sku=${encodeURIComponent(ref)}`
        : `SKU:${ref}`;
      label = String(payload.name || ref).slice(0, 60);
      break;
    }
    case 'invoice': {
      const bundle = buildInvoiceCodesBundle(payload.invoice || payload, payload);
      return { type: 'invoice', label: `فاتورة ${bundle.invoiceNo}`, ...bundle };
    }
    case 'order': {
      const ordNo = String(payload.orderNo || payload.id || '').trim();
      if (!ordNo) throw createBarcodeError('INVALID_QR_PAYLOAD', 'رقم الطلبية مطلوب لملصق الشحن', 400);
      qrPayload = `ORD:${ordNo}`;
      label = `طلبية ${ordNo}`;
      const barcodeSvg = renderBarcodeSvg(ordNo, { barWidth: 2, height: 42, showText: true });
      const qrSvg = renderQrSvg(qrPayload, { moduleSize: 3, quietZone: 4, ariaLabel: label });
      return { type: 'order', code: ordNo, label, qrPayload, barcodeSvg, qrSvg };
    }
    case 'repair': {
      const ticketNo = String(payload.ticketNo || payload.id || '').trim();
      if (!ticketNo) throw createBarcodeError('INVALID_QR_PAYLOAD', 'رقم تذكرة الصيانة مطلوب', 400);
      const serial = String(payload.serial || payload.imei || '').trim().slice(0, 32);
      qrPayload = serial ? `REP:${ticketNo}|SN:${serial}` : `REP:${ticketNo}`;
      label = `تذكرة صيانة ${ticketNo}`;
      const barcodeSvg = renderBarcodeSvg(ticketNo, { barWidth: 2, height: 40, showText: true });
      const qrSvg = renderQrSvg(qrPayload, { moduleSize: 3, quietZone: 4, ariaLabel: label });
      return { type: 'repair', code: ticketNo, label, qrPayload, barcodeSvg, qrSvg };
    }
    case 'whatsapp': {
      const digits = String(payload.phone || '').replace(/[^\d]/g, '');
      if (!digits || digits.length < 7) throw createBarcodeError('INVALID_QR_PAYLOAD', 'رقم هاتف واتساب غير صالح', 400);
      const msg = payload.message ? `?text=${encodeURIComponent(String(payload.message).slice(0, 80))}` : '';
      qrPayload = `https://wa.me/${digits}${msg}`;
      label = `واتساب ${payload.storeName || digits}`;
      break;
    }
    default:
      throw createBarcodeError('INVALID_QR_PAYLOAD', `نوع QR غير مدعوم: ${type}`, 400);
  }

  const qrSvg = renderQrSvg(qrPayload, { moduleSize: 4, quietZone: 4, ariaLabel: label });
  return { type: kind, label, qrPayload, qrSvg };
}

// ======================== 4. قوالب ملصقات الملابس والأحذية والحقائب (حماية XSS كاملة) ========================

export function buildVariantLabelHtml(item = {}, {
  sizePreset = '50x30', // '40x25' | '50x30' | 'A4'
  includeQr = false,
  qrPayload = null,
  showPrice = true,
  showSku = true,
  showAttributes = true,
  currency = 'د.ل',
  storeName = '',
} = {}) {
  const code = String(item.barcode || item.sku || '').trim();
  if (!code) {
    throw createBarcodeError('INVALID_BARCODE_CHARS', 'الباركود أو SKU مطلوب لطباعة الملصق', 400);
  }

  const barcodeSvg = renderBarcodeSvg(code, {
    barWidth: sizePreset === '40x25' ? 1 : 2,
    height: sizePreset === '40x25' ? 28 : 38,
    showText: true,
    fontSize: sizePreset === '40x25' ? 9 : 11,
  });

  // في مقاس 40x25 الصغير نكتفي بالباركود لوضوح المسح ما لم يُطلب QR في المقاسات الأكبر
  const shouldRenderQr = Boolean(includeQr && sizePreset !== '40x25');
  const qrSvg = shouldRenderQr
    ? renderQrSvg(qrPayload || `SKU:${code}`, { moduleSize: 2, quietZone: 4, ariaLabel: `QR ${code}` })
    : '';

  const dims = sizePreset === '40x25' ? { w: '40mm', h: '25mm' } : sizePreset === 'A4' ? { w: '65mm', h: '38mm' } : { w: '50mm', h: '30mm' };
  const attrs = [item.size ? `المقاس: ${item.size}` : '', item.color ? `اللون: ${item.color}` : '', item.material ? `الخامة: ${item.material}` : '']
    .filter(Boolean)
    .join(' • ');

  const nameSafe = escapeHtml(item.name || item.label || code);
  const storeSafe = storeName ? `<div class="lbl-store">${escapeHtml(storeName)}</div>` : '';
  const attrsSafe = showAttributes && attrs ? `<div class="lbl-attrs">${escapeHtml(attrs)}</div>` : '';
  const skuSafe = showSku && item.sku ? `<span class="lbl-sku">${escapeHtml(item.sku)}</span>` : '';
  const priceSafe = showPrice && item.price !== undefined && item.price !== null
    ? `<span class="lbl-price">${escapeHtml(Number(item.price).toFixed(2))} ${escapeHtml(currency)}</span>`
    : '';

  return `<div class="barcode-label" style="width:${dims.w};min-height:${dims.h};padding:2mm;box-sizing:border-box;border:1px dashed #cbd5e1;font-family:sans-serif;direction:rtl;background:#fff;color:#000;display:flex;flex-direction:column;justify-content:space-between;">
  <div>${storeSafe}<div class="lbl-name" style="font-weight:700;font-size:11px;line-height:1.2;">${nameSafe}</div>${attrsSafe}</div>
  <div style="display:flex;align-items:center;justify-content:space-between;gap:2mm;margin-top:1mm;">
    <div style="flex:1;overflow:hidden;">${barcodeSvg}</div>
    ${qrSvg ? `<div style="width:14mm;height:14mm;flex-shrink:0;">${qrSvg}</div>` : ''}
  </div>
  <div style="display:flex;justify-content:space-between;font-size:10px;font-weight:700;margin-top:1mm;">${skuSafe}${priceSafe}</div>
</div>`;
}
