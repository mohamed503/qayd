// مهمة fx.feed_fetch (C1–C5): تجلب مرة في اليوم بعد 06:00 طرابلس، تفحص الرد، تحفظه في كاش المنصة، ثم تقترح لكل شركة.
// لا ترمي أبداً بسبب المصدر: الفشل يُحفظ لقطةً برمز الخطأ وحده (لا نص ولا مفتاح)، والمهمة تنتهي بنجاح فتعود بعد 30 دقيقة.
import { dinarix } from './dinarix.js';

const CODE = /^[A-Z]{3}$/;
const METALS = new Set(['XAU', 'XAG', 'XPT', 'XPD']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const price = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e10;
const errorCode = (err) => String(err?.code || 'FEED_ERROR').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 40) || 'FEED_ERROR';

/** فحص الرد قبل الحفظ: الرمز ^[A-Z]{3}$، والنوع، والسعر موجب، ولا تكرار؛ والمعدن لا يكون عملة. */
export function validateFeed(r) {
  if (!r || typeof r !== 'object' || typeof r.asOf !== 'string' || !DATE.test(r.asOf) || Number.isNaN(Date.parse(`${r.asOf}T00:00:00Z`))) return null;
  if (!Array.isArray(r.quotes) || r.quotes.length === 0 || r.quotes.length > 500) return null;
  const seen = new Set();
  const quotes = [];
  for (const q of r.quotes) {
    if (!q || typeof q !== 'object' || typeof q.code !== 'string' || !CODE.test(q.code) || seen.has(q.code)) return null;
    const kind = METALS.has(q.code) ? 'metal' : q.kind;
    if (kind !== 'currency' && kind !== 'metal') return null;
    if (!price(q.sell) || (q.buy !== undefined && q.buy !== null && !price(q.buy))) return null;
    seen.add(q.code);
    quotes.push({ code: q.code, kind, buy: q.buy ?? null, sell: q.sell });
  }
  return { status: 'ok', as_of: r.asOf, quotes };
}

/**
 * دورة واحدة. now يُمرَّر في الاختبار فقط.
 * @param {{ pool: import('pg').Pool, adapter?: { source: string, fetchDaily: Function }, apiKey?: string, now?: Date, timeoutMs?: number, log?: Function }} o
 * @returns {Promise<{ status: string, proposals: number } | null>} null = لم يحن الجلب
 */
export async function runFeed({ pool, adapter = dinarix, apiKey, now = new Date(), timeoutMs = 20000, log = () => {} }) {
  const at = now.toISOString();
  const { rows: [{ due }] } = await pool.query('SELECT app.worker_fx_feed_due($1, $2) AS due', [adapter.source, at]);
  if (!due) return null;
  let payload;
  if (!apiKey) payload = { status: 'no_key' };
  else {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      payload = validateFeed(await adapter.fetchDaily({ apiKey, signal: ac.signal })) ?? { status: 'failed', error_code: 'FEED_INVALID' };
    } catch (err) {
      const code = ac.signal.aborted ? 'FEED_TIMEOUT' : errorCode(err);
      payload = code === 'FEED_NOT_CONFIGURED' ? { status: 'not_configured' } : { status: 'failed', error_code: code };
    } finally {
      clearTimeout(timer);
    }
  }
  const { rows: [{ r: { id, status } }] } = await pool.query('SELECT app.worker_fx_feed_store($1, $2, $3) AS r', [adapter.source, at, JSON.stringify(payload)]);
  let proposals = 0;
  if (status === 'ok') proposals = (await pool.query('SELECT app.worker_fx_feed_propose($1) AS n', [id])).rows[0].n;
  if (status !== 'ok' && status !== 'unchanged') log({ level: status === 'failed' ? 'error' : 'info', event: 'fx_feed', source: adapter.source, status, code: payload.error_code ?? null });
  return { status, proposals };
}
