// محدد معدل طلبات المساعد الذكي في الذاكرة مع تنظيف تلقائي لمنع تسرب الذاكرة (Batch 2).
const AI_RATE_BUCKETS = new Map();

export function checkAiRateLimit(key, limit, windowMs, now = Date.now()) {
  if (AI_RATE_BUCKETS.size > 5000) {
    for (const [k, v] of AI_RATE_BUCKETS) {
      if (now - v.start >= v.windowMs) AI_RATE_BUCKETS.delete(k);
    }
    if (AI_RATE_BUCKETS.size > 5000) AI_RATE_BUCKETS.clear();
  }
  const cur = AI_RATE_BUCKETS.get(key);
  if (!cur || now - cur.start >= windowMs) {
    AI_RATE_BUCKETS.set(key, { count: 1, start: now, windowMs });
    return { ok: true, remaining: limit - 1 };
  }
  if (cur.count >= limit) {
    const retryAfter = Math.max(1, Math.ceil((windowMs - (now - cur.start)) / 1000));
    return { ok: false, retryAfter };
  }
  cur.count += 1;
  return { ok: true, remaining: limit - cur.count };
}
