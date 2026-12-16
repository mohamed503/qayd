// محوّل Dinarix (C1): بلا اتصال حتى تصل وثائق المصدر؛ عندها يتغير هذا الملف واختباره وحدهما.
// المفتاح يصل من بيئة الخادم (DINARIX_API_KEY) عبر feed.js، ولا يُكتب في سجل ولا في القاعدة ولا في رد.
export const dinarix = {
  source: 'dinarix',
  /** @param {{ apiKey: string, signal?: AbortSignal }} _ @returns {Promise<{ asOf: string, quotes: { code: string, kind: 'currency' | 'metal', buy?: number | null, sell: number }[] }>} */
  async fetchDaily(_) {
    throw Object.assign(new Error('fx feed adapter not configured'), { code: 'FEED_NOT_CONFIGURED' });
  },
};
