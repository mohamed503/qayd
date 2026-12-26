// حفظ وتقديم صور الأصناف بصيغة WebP فقط — معزولة لكل شركة ومخزّنة على القرص (لا ثنائيات في PostgreSQL).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withCompanyContext } from '../db/context.js';
import { COMMANDS } from '../commands/registry.js';
import { runCommand } from '../commands/run.js';
import { HttpError, readCookies } from './security.js';

export const MAX_PRODUCT_IMAGE_BYTES = 512 * 1024; // 512 KB بعد الضغط بصيغة WebP
const MEDIA_URL_RE = /^\/api\/v2\/media\/products\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-([0-9a-f]{16})\.webp)$/;

function isValidWebp(buf) {
  return buf.length > 12
    && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 // RIFF
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50; // WEBP
}

export function validateProductWebp(image) {
  if (!image || typeof image !== 'object' || Array.isArray(image)) {
    throw new HttpError(422, 'FIELD_INVALID');
  }
  const mimeType = String(image.mimeType || '').trim().toLowerCase();
  if (mimeType !== 'image/webp') {
    throw new HttpError(422, 'FIELD_INVALID');
  }
  const raw = String(image.data || '').replace(/^data:image\/webp;base64,/i, '').replace(/\s+/g, '');
  if (!raw || raw.length > Math.ceil(MAX_PRODUCT_IMAGE_BYTES * 1.4) + 16) {
    throw new HttpError(raw ? 413 : 422, raw ? 'BODY_TOO_LARGE' : 'FIELD_INVALID');
  }
  const buf = Buffer.from(raw, 'base64');
  if (buf.length > MAX_PRODUCT_IMAGE_BYTES) {
    throw new HttpError(413, 'BODY_TOO_LARGE');
  }
  if (!isValidWebp(buf)) {
    throw new HttpError(422, 'FIELD_INVALID');
  }
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  return { buf, hash };
}

function resolveMediaPath(mediaDir, companyId, fileName) {
  const root = path.resolve(mediaDir, 'products');
  const full = path.resolve(root, companyId, fileName);
  if (!full.startsWith(root + path.sep)) return null;
  return full;
}

async function unlinkIfPresent(mediaDir, url) {
  if (!url) return;
  const m = MEDIA_URL_RE.exec(url);
  if (!m) return;
  const full = resolveMediaPath(mediaDir, m[1], m[2]);
  if (!full) return;
  try {
    await fs.unlink(full);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

export async function saveProductImage({ pool, mediaDir, token, companyId, productId, image }) {
  const cid = String(companyId).toLowerCase();
  const pid = String(productId).toLowerCase();
  let validated = null;
  let nextUrl = null;
  let nextFile = null;

  if (image !== null) {
    validated = validateProductWebp(image);
    const fileName = `${pid}-${validated.hash}.webp`;
    nextUrl = `/api/v2/media/products/${cid}/${fileName}`;
    nextFile = resolveMediaPath(mediaDir, cid, fileName);
    if (!nextFile) throw new HttpError(422, 'FIELD_INVALID');
  }

  const opBytes = crypto.randomBytes(16);
  opBytes.writeUIntBE(Date.now(), 0, 6);
  opBytes[6] = (opBytes[6] & 0x0f) | 0x70;
  opBytes[8] = (opBytes[8] & 0x3f) | 0x80;
  const opHex = opBytes.toString('hex');
  const operationId = `${opHex.slice(0, 8)}-${opHex.slice(8, 12)}-${opHex.slice(12, 16)}-${opHex.slice(16, 20)}-${opHex.slice(20)}`;

  let written = false;
  let result;
  try {
    if (validated && nextFile) {
      await fs.mkdir(path.dirname(nextFile), { recursive: true });
      await fs.writeFile(nextFile, validated.buf);
      written = true;
    }
    const out = await runCommand(
      { pool, log: () => {} },
      {
        type: 'catalog.set_product_image',
        command: COMMANDS['catalog.set_product_image'],
        token,
        companyId: cid,
        body: { operationId, version: 1, payload: { product: pid, image_url: nextUrl } },
        requestId: crypto.randomUUID(),
      },
    );
    result = out.result;
  } catch (err) {
    if (written && nextFile) {
      await fs.unlink(nextFile).catch(() => {});
    }
    throw err;
  }

  if (result?.previous_image_url && result.previous_image_url !== result.image_url) {
    await unlinkIfPresent(mediaDir, result.previous_image_url).catch(() => {});
  }

  return { id: result.id, image_url: result.image_url };
}

export async function handleProductMedia(req, res, pathname, requestId, { pool, service, config }) {
  const baseHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Request-Id': requestId,
    ...(config.origin.startsWith('https://') ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  };

  const m = MEDIA_URL_RE.exec(pathname);
  if (!m) {
    res.writeHead(404, { ...baseHeaders, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  const [, companyId, fileName, hash] = m;
  const cookies = readCookies(req);
  let authorized = false;

  if (cookies.pos) {
    try {
      const pos = await service.devices.me(cookies.pos, cookies.operator);
      if (pos && String(pos.company_id).toLowerCase() === companyId) authorized = true;
    } catch {
      // سقطة آمنة إلى فحص جلسة المستخدم إن وُجدت
    }
  }
  if (!authorized && cookies.session) {
    try {
      await withCompanyContext(pool, { token: cookies.session, companyId, readOnly: true }, async () => true);
      authorized = true;
    } catch {
      authorized = false;
    }
  }

  if (!authorized) {
    res.writeHead(401, { ...baseHeaders, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  const etag = `"${hash}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, {
      ...baseHeaders,
      ETag: etag,
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    res.end();
    return;
  }

  const full = resolveMediaPath(config.mediaDir, companyId, fileName);
  if (!full) {
    res.writeHead(404, { ...baseHeaders, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  let buf;
  try {
    buf = await fs.readFile(full);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      res.writeHead(404, { ...baseHeaders, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    res.writeHead(500, { ...baseHeaders, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Type': 'image/webp',
    'Content-Length': buf.length,
    'Content-Disposition': 'inline',
    ETag: etag,
    'Cache-Control': 'private, max-age=31536000, immutable',
  });
  res.end(req.method === 'HEAD' ? undefined : buf);
}
