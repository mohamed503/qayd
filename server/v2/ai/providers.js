// محوّل مزوّدي الذكاء الاصطناعي الموحّد (AI-1 + AI-3):
// يقبل Gemini وChatGPT (OpenAI) وClaude (Anthropic) سواء مجاني أو مدفوع،
// إضافةً إلى أي خادم متوافق مع واجهة OpenAI (مثل Ollama أو OpenRouter أو Groq)،
// مع دعم تمرير صور الفواتير والإيصالات للنماذج الداعمة للرؤية — اتصال HTTP مباشر بصفر تبعيات.

export const DEFAULT_MODELS = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  openai_compat: 'llama-3.3-70b-versatile',
};

const TIMEOUT_MS = 25000;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB

export function providerSupportsImages(provider) {
  return provider === 'gemini' || provider === 'openai' || provider === 'anthropic';
}

export function validateImageAttachment(image) {
  if (image === undefined || image === null) return null;
  if (typeof image !== 'object' || Array.isArray(image)) {
    const err = new Error('AI_IMAGE_INVALID');
    err.code = 'AI_IMAGE_INVALID';
    throw err;
  }
  const mimeType = String(image.mimeType || '').trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    const err = new Error('AI_IMAGE_MIME_UNSUPPORTED');
    err.code = 'AI_IMAGE_MIME_UNSUPPORTED';
    throw err;
  }
  const raw = String(image.data || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!raw || !/^[A-Za-z0-9+/]+=*$/.test(raw)) {
    const err = new Error('AI_IMAGE_INVALID');
    err.code = 'AI_IMAGE_INVALID';
    throw err;
  }
  const approxBytes = Math.floor((raw.length * 3) / 4) - (raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0);
  if (approxBytes <= 0 || approxBytes > MAX_IMAGE_BYTES) {
    const err = new Error('AI_IMAGE_TOO_LARGE');
    err.code = 'AI_IMAGE_TOO_LARGE';
    throw err;
  }
  return { mimeType, data: raw, bytes: approxBytes };
}

async function fetchJson(url, init, fetchImpl = globalThis.fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 200) }; }
    if (!res.ok) {
      const err = new Error(`PROVIDER_HTTP_${res.status}`);
      err.code = res.status === 401 || res.status === 403 ? 'AI_AUTH_FAILED' : res.status === 429 ? 'AI_RATE_LIMIT' : 'AI_PROVIDER_ERROR';
      err.status = res.status;
      throw err;
    }
    return json;
  } catch (e) {
    if (e.name === 'AbortError') {
      const err = new Error('AI_TIMEOUT');
      err.code = 'AI_TIMEOUT';
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function isBlockedHost(host, port) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (!h) return true;
  if (
    h === 'metadata.google.internal'
    || h === 'metadata.goog'
    || h === '0.0.0.0'
    || h === '::'
    || h === '100.100.100.200'
    || h.endsWith('.internal')
    || h.endsWith('.local')
  ) return true;
  // السماح فقط لمنفذ Ollama المحلي 11434 على loopback، وحظر بقية المنافذ المحلية (PostgreSQL/Redis/API)
  if (h === 'localhost' || h === '::1' || /^127\./.test(h)) {
    return port !== '11434';
  }
  // حظر IPv4 الخاصة وLink-Local وCGNAT وIPv4-mapped IPv6
  const v4 = h.startsWith('::ffff:') ? h.slice(7) : h;
  if (/^(10\.|169\.254\.|192\.168\.|0\.)/.test(v4)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(v4)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(v4)) return true;
  // حظر IPv6 الخاصة وLink-Local وEC2 metadata
  if (/^(fc|fd|fe[89ab])[0-9a-f]{0,2}:/.test(h)) return true;
  return false;
}

export function validateBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch {
    const err = new Error('AI_BASE_URL_INVALID'); err.code = 'AI_BASE_URL_INVALID'; throw err;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) {
    const err = new Error('AI_BASE_URL_BLOCKED'); err.code = 'AI_BASE_URL_BLOCKED'; throw err;
  }
  if (isBlockedHost(u.hostname, u.port)) {
    const err = new Error('AI_BASE_URL_BLOCKED'); err.code = 'AI_BASE_URL_BLOCKED'; throw err;
  }
  return u.origin + u.pathname.replace(/\/+$/, '');
}

export async function callProvider({ provider, model, baseUrl, apiKey, system, userMessage, image = null, maxTokens = 600, fetchImpl = globalThis.fetch }) {
  const m = model || DEFAULT_MODELS[provider] || DEFAULT_MODELS.gemini;
  const img = image ? validateImageAttachment(image) : null;

  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;
    const parts = [{ text: userMessage }];
    if (img) parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
    const data = await fetchJson(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': String(apiKey || ''),
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0, maxOutputTokens: maxTokens },
      }),
    }, fetchImpl);
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim() || '';
    const usage = data.usageMetadata || {};
    return {
      text,
      tokensIn: Number(usage.promptTokenCount || 0),
      tokensOut: Number(usage.candidatesTokenCount || 0),
    };
  }

  if (provider === 'openai' || provider === 'openai_compat') {
    const root = provider === 'openai'
      ? 'https://api.openai.com/v1'
      : validateBaseUrl(baseUrl);
    if (!root) {
      const err = new Error('AI_BASE_URL_REQUIRED');
      err.code = 'AI_BASE_URL_REQUIRED';
      throw err;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const userContent = img
      ? [
        { type: 'text', text: userMessage },
        { type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } },
      ]
      : userMessage;
    const data = await fetchJson(`${root}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: m,
        temperature: 0,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userContent },
        ],
      }),
    }, fetchImpl);
    const text = data.choices?.[0]?.message?.content?.trim() || '';
    const usage = data.usage || {};
    return {
      text,
      tokensIn: Number(usage.prompt_tokens || 0),
      tokensOut: Number(usage.completion_tokens || 0),
    };
  }

  if (provider === 'anthropic') {
    const userContent = img
      ? [
        { type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } },
        { type: 'text', text: userMessage },
      ]
      : userMessage;
    const data = await fetchJson('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': String(apiKey || ''),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: m,
        max_tokens: maxTokens,
        temperature: 0,
        system,
        messages: [{ role: 'user', content: userContent }],
      }),
    }, fetchImpl);
    const text = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
    const usage = data.usage || {};
    return {
      text,
      tokensIn: Number(usage.input_tokens || 0),
      tokensOut: Number(usage.output_tokens || 0),
    };
  }

  const err = new Error('AI_PROVIDER_UNSUPPORTED');
  err.code = 'AI_PROVIDER_UNSUPPORTED';
  throw err;
}

export async function testProviderConnection({ provider, model, baseUrl, apiKey, fetchImpl = globalThis.fetch }) {
  const res = await callProvider({
    provider,
    model,
    baseUrl,
    apiKey,
    system: 'أجب بكلمة واحدة فقط: متصل',
    userMessage: 'اختبار الاتصال',
    maxTokens: 16,
    fetchImpl,
  });
  return { ok: true, reply: res.text.slice(0, 40), tokensIn: res.tokensIn, tokensOut: res.tokensOut };
}
