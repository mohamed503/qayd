/**
 * STEP 107: محرك البحث المفهرس الموحّد وطابور الإشعارات (Data Structures Engine)
 * - Exact Lookup: Hash Map O(1) للباركود وSKU وأرقام الفواتير والطلبيات والهواتف
 * - Prefix Autocomplete: Trie (شجرة حروف) O(k) مع تطبيع العربية (نظير unaccent في Odoo)
 * - Substring / Mid-word Search: Trigram Inverted Index (نظير pg_trgm GIN في PostgreSQL)
 * - Notifications Center: FIFO Queue + Dedupe Set O(1)
 * - Recent Actions / Quick Back: LIFO Stack O(1)
 */

const ARABIC_DIACRITICS_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

export function normalizeArabicText(input = '') {
  return String(input || '')
    .replace(ARABIC_DIACRITICS_RE, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractTokens(text = '') {
  const norm = normalizeArabicText(text);
  if (!norm) return [];
  return norm.split(/[\s\-_/.,:;()\[\]{}|+]+/).filter((t) => t.length > 0);
}

export function extractTrigrams(token = '') {
  if (!token || token.length < 3) return token ? [token] : [];
  const out = [];
  for (let i = 0; i <= token.length - 3; i += 1) {
    out.push(token.slice(i, i + 3));
  }
  return out;
}

class TrieNode {
  constructor() {
    this.children = new Map();
    this.docIds = [];
    this._seen = new Set();
  }
  addDoc(docId, maxPerNode = 150) {
    if (this._seen.has(docId)) return;
    if (this.docIds.length >= maxPerNode) return;
    this._seen.add(docId);
    this.docIds.push(docId);
  }
}

export class TenantSearchEngine {
  constructor({ maxTrieDocsPerNode = 150 } = {}) {
    this.maxTrieDocsPerNode = maxTrieDocsPerNode;
    this.docs = [];
    this.exactMap = new Map();     // HashMap O(1): exact key -> Set<docIdx>
    this.trieRoot = new TrieNode(); // Prefix Trie O(k)
    this.trigramMap = new Map();   // Inverted Trigram Index (GIN-style)
    this.builtAt = Date.now();
  }

  _addExact(rawKey, docIdx) {
    const k = normalizeArabicText(rawKey);
    if (!k) return;
    let bucket = this.exactMap.get(k);
    if (!bucket) {
      bucket = new Set();
      this.exactMap.set(k, bucket);
    }
    bucket.add(docIdx);
  }

  _addTrieWord(word, docIdx) {
    if (!word) return;
    let node = this.trieRoot;
    const limit = Math.min(word.length, 24);
    for (let i = 0; i < limit; i += 1) {
      const ch = word[i];
      let next = node.children.get(ch);
      if (!next) {
        next = new TrieNode();
        node.children.set(ch, next);
      }
      next.addDoc(docIdx, this.maxTrieDocsPerNode);
      node = next;
    }
  }

  _addTrigrams(word, docIdx) {
    if (!word || word.length < 3) return;
    const tris = extractTrigrams(word);
    for (let i = 0; i < tris.length; i += 1) {
      const tg = tris[i];
      let bucket = this.trigramMap.get(tg);
      if (!bucket) {
        bucket = new Set();
        this.trigramMap.set(tg, bucket);
      }
      bucket.add(docIdx);
    }
  }

  addDocument(doc) {
    const docIdx = this.docs.length;
    const clean = {
      id: String(doc.id ?? docIdx),
      type: String(doc.type || 'item'),
      title: String(doc.title || ''),
      subtitle: String(doc.subtitle || ''),
      code: String(doc.code || ''),
      tab: doc.tab || 'command',
      sub: doc.sub || '',
      meta: doc.meta || null,
      exactKeys: Array.isArray(doc.exactKeys) ? doc.exactKeys : [],
      searchText: String(doc.searchText || `${doc.title || ''} ${doc.subtitle || ''} ${doc.code || ''}`),
    };
    this.docs.push(clean);

    // 1) Hash Map exact keys (O(1))
    if (clean.code) this._addExact(clean.code, docIdx);
    if (clean.id) this._addExact(clean.id, docIdx);
    for (let i = 0; i < clean.exactKeys.length; i += 1) {
      if (clean.exactKeys[i]) this._addExact(clean.exactKeys[i], docIdx);
    }

    // 2) Prefix Trie + Trigram Inverted Index
    const tokens = extractTokens(clean.searchText);
    const uniqueTokens = new Set(tokens);
    for (const tok of uniqueTokens) {
      this._addTrieWord(tok, docIdx);
      this._addTrigrams(tok, docIdx);
    }
    return docIdx;
  }

  lookupExact(rawKey, { allowedTypes = null, limit = 20 } = {}) {
    const k = normalizeArabicText(rawKey);
    if (!k) return [];
    const bucket = this.exactMap.get(k);
    if (!bucket || !bucket.size) return [];
    const out = [];
    for (const idx of bucket) {
      const d = this.docs[idx];
      if (!d) continue;
      if (allowedTypes && !allowedTypes.has(d.type)) continue;
      out.push({ ...d, score: 100, matchKind: 'exact' });
      if (out.length >= limit) break;
    }
    return out;
  }

  _trieLookup(prefix) {
    let node = this.trieRoot;
    for (let i = 0; i < prefix.length; i += 1) {
      node = node.children.get(prefix[i]);
      if (!node) return null;
    }
    return node.docIds;
  }

  _trigramLookup(token) {
    if (token.length < 3) return null;
    const tris = extractTrigrams(token);
    if (!tris.length) return null;
    const sets = [];
    for (let i = 0; i < tris.length; i += 1) {
      const b = this.trigramMap.get(tris[i]);
      if (!b || !b.size) return null;
      sets.push(b);
    }
    // Sort smallest posting list first for fastest intersection (GIN optimization)
    sets.sort((a, b) => a.size - b.size);
    const result = [];
    for (const docIdx of sets[0]) {
      let ok = true;
      for (let s = 1; s < sets.length; s += 1) {
        if (!sets[s].has(docIdx)) { ok = false; break; }
      }
      if (ok) {
        // Verify normalized substring match to eliminate false trigram positives
        if (normalizeArabicText(this.docs[docIdx].searchText).includes(token)) {
          result.push(docIdx);
        }
      }
    }
    return result;
  }

  search(rawQuery, { types = null, allowedTypes = null, limit = 20 } = {}) {
    const qNorm = normalizeArabicText(rawQuery);
    if (!qNorm) return [];

    const typeFilter = Array.isArray(types) && types.length ? new Set(types) : null;
    const isAllowed = (d) => {
      if (allowedTypes && !allowedTypes.has(d.type)) return false;
      if (typeFilter && !typeFilter.has(d.type)) return false;
      return true;
    };

    const scores = new Map(); // docIdx -> { score, matchKind }
    const addScore = (idx, pts, kind) => {
      const prev = scores.get(idx);
      if (!prev || pts > prev.score) {
        scores.set(idx, { score: pts, matchKind: kind });
      }
    };

    // Tier 1: O(1) Hash Map exact match on full query
    const exactBucket = this.exactMap.get(qNorm);
    if (exactBucket) {
      for (const idx of exactBucket) {
        if (isAllowed(this.docs[idx])) addScore(idx, 100, 'exact');
      }
    }

    // Tier 2 & 3: Token-level Trie prefix + Trigram inverted intersection
    const tokens = extractTokens(qNorm);
    if (tokens.length === 1) {
      const tok = tokens[0];
      const trieIds = this._trieLookup(tok);
      if (trieIds) {
        for (let i = 0; i < trieIds.length; i += 1) {
          const idx = trieIds[i];
          if (isAllowed(this.docs[idx])) addScore(idx, 75, 'prefix');
        }
      }
      if (scores.size < limit && tok.length >= 3) {
        const tgIds = this._trigramLookup(tok);
        if (tgIds) {
          for (let i = 0; i < tgIds.length; i += 1) {
            const idx = tgIds[i];
            if (isAllowed(this.docs[idx])) addScore(idx, 45, 'trigram');
          }
        }
      }
    } else if (tokens.length > 1) {
      // Multi-token AND intersection across Trie + Trigram
      const tokenSets = [];
      for (const tok of tokens) {
        const matched = new Set();
        const exactTok = this.exactMap.get(tok);
        if (exactTok) exactTok.forEach((id) => matched.add(id));
        const trieIds = this._trieLookup(tok);
        if (trieIds) trieIds.forEach((id) => matched.add(id));
        if (tok.length >= 3) {
          const tgIds = this._trigramLookup(tok);
          if (tgIds) tgIds.forEach((id) => matched.add(id));
        }
        if (!matched.size) return Array.from(scores.entries()).slice(0, limit).map(([idx, s]) => ({ ...this.docs[idx], ...s }));
        tokenSets.push(matched);
      }
      tokenSets.sort((a, b) => a.size - b.size);
      for (const idx of tokenSets[0]) {
        if (!isAllowed(this.docs[idx])) continue;
        let allHit = true;
        for (let s = 1; s < tokenSets.length; s += 1) {
          if (!tokenSets[s].has(idx)) { allHit = false; break; }
        }
        if (allHit) addScore(idx, 80, 'multi_token');
      }
    }

    const ranked = [];
    for (const [idx, info] of scores.entries()) {
      const d = this.docs[idx];
      ranked.push({
        id: d.id,
        type: d.type,
        title: d.title,
        subtitle: d.subtitle,
        code: d.code,
        tab: d.tab,
        sub: d.sub,
        meta: d.meta,
        score: info.score,
        matchKind: info.matchKind,
      });
    }
    ranked.sort((a, b) => b.score - a.score);
    return ranked.slice(0, limit);
  }

  buildFromState(state = {}) {
    // 1) Products & Variants
    for (const p of state.menuItems || []) {
      const pCode = p.barcode || p.sku || '';
      this.addDocument({
        id: p.id,
        type: 'product',
        title: p.name,
        subtitle: `${Number(p.price || 0).toFixed(3)} د.ل · مخزون: ${p.stock ?? '—'}`,
        code: pCode,
        tab: 'store',
        sub: 'front',
        exactKeys: [p.barcode, p.sku, p.id].filter(Boolean),
        searchText: `${p.name || ''} ${p.category || ''} ${p.sku || ''} ${p.barcode || ''}`,
        meta: { productId: p.id, price: p.price, stock: p.stock },
      });
      if (Array.isArray(p.variants)) {
        for (const v of p.variants) {
          const attrs = Object.values(v.attributes || {}).join(' / ') || v.label || '';
          this.addDocument({
            id: v.id,
            type: 'variant',
            title: `${p.name} (${attrs || v.sku || 'متغير'})`,
            subtitle: `SKU: ${v.sku || '—'} · ${Number(v.price ?? p.price ?? 0).toFixed(3)} د.ل · مخزون: ${v.stock ?? 0}`,
            code: v.barcode || v.sku || '',
            tab: 'store',
            sub: 'front',
            exactKeys: [v.barcode, v.sku, v.id].filter(Boolean),
            searchText: `${p.name || ''} ${attrs} ${v.sku || ''} ${v.barcode || ''}`,
            meta: { productId: p.id, variantId: v.id, sku: v.sku, price: v.price ?? p.price, stock: v.stock },
          });
        }
      }
    }

    // 2) Inventory Items
    for (const inv of state.inventory || []) {
      this.addDocument({
        id: inv.id,
        type: 'inventory',
        title: inv.name,
        subtitle: `رصيد: ${inv.qty ?? 0} ${inv.unit || ''} · كلفة: ${Number(inv.unitCost || 0).toFixed(3)} د.ل`,
        code: inv.sku || inv.barcode || '',
        tab: 'ops',
        sub: 'inventory',
        exactKeys: [inv.barcode, inv.sku, inv.id].filter(Boolean),
        searchText: `${inv.name || ''} ${inv.unit || ''} ${inv.sku || ''} ${inv.barcode || ''}`,
        meta: { inventoryItemId: inv.id, qty: inv.qty, unitCost: inv.unitCost },
      });
    }

    // 3) Invoices
    for (const inv of state.invoices || []) {
      const no = inv.invoiceNo || inv.id;
      const cust = inv.customerName || inv.customer || 'عميل';
      this.addDocument({
        id: inv.id,
        type: 'invoice',
        title: `فاتورة ${no} — ${cust}`,
        subtitle: `${Number(inv.total ?? inv.amount ?? 0).toFixed(3)} د.ل · ${inv.date || ''} · ${inv.status || ''}`,
        code: no,
        tab: 'finance',
        sub: 'invoices',
        exactKeys: [no, inv.id, inv.customerPhone].filter(Boolean),
        searchText: `${no} ${cust} ${inv.item || ''} ${inv.customerPhone || ''}`,
        meta: { invoiceId: inv.id, invoiceNo: no, total: inv.total ?? inv.amount, status: inv.status },
      });
    }

    // 4) Bookings / Orders
    for (const b of state.bookings || []) {
      const no = b.orderNo || b.id;
      this.addDocument({
        id: b.id,
        type: 'order',
        title: `طلبية ${no} — ${b.customer || 'عميل'}`,
        subtitle: `${b.items || ''} · ${Number(b.total || 0).toFixed(3)} د.ل`,
        code: no,
        tab: 'ops',
        sub: 'orders',
        exactKeys: [no, b.id, b.phone].filter(Boolean),
        searchText: `${no} ${b.customer || ''} ${b.items || ''} ${b.phone || ''} ${b.city || ''}`,
        meta: { orderId: b.id, orderNo: no, status: b.status },
      });
    }

    // 5) Suppliers
    for (const sup of state.suppliers || []) {
      this.addDocument({
        id: sup.id,
        type: 'supplier',
        title: sup.name,
        subtitle: `مورد · ${sup.phone || 'بدون هاتف'}`,
        code: sup.phone || '',
        tab: 'ops',
        sub: 'suppliers',
        exactKeys: [sup.phone, sup.id].filter(Boolean),
        searchText: `${sup.name || ''} ${sup.phone || ''} ${sup.category || ''}`,
        meta: { supplierId: sup.id },
      });
    }

    // 6) CRM Leads / Customers
    for (const lead of state.leads || []) {
      this.addDocument({
        id: lead.id,
        type: 'customer',
        title: lead.name,
        subtitle: `عميل · ${lead.phone || 'بدون هاتف'}`,
        code: lead.phone || '',
        tab: 'growth',
        sub: 'crm',
        exactKeys: [lead.phone, lead.id].filter(Boolean),
        searchText: `${lead.name || ''} ${lead.phone || ''} ${lead.city || ''}`,
        meta: { customerId: lead.id },
      });
    }

    // 7) Repair Tickets
    for (const rep of state.repairTickets || []) {
      this.addDocument({
        id: rep.id,
        type: 'repair',
        title: `تذكرة صيانة ${rep.ticketNo || rep.id} — ${rep.customerName || ''}`,
        subtitle: `${rep.deviceBrandModel || rep.deviceType || ''} · ${rep.serialOrImei || ''}`,
        code: rep.ticketNo || rep.serialOrImei || '',
        tab: 'ops',
        sub: 'repairs',
        exactKeys: [rep.ticketNo, rep.serialOrImei, rep.customerPhone, rep.id].filter(Boolean),
        searchText: `${rep.ticketNo || ''} ${rep.customerName || ''} ${rep.deviceBrandModel || ''} ${rep.serialOrImei || ''}`,
        meta: { ticketId: rep.id },
      });
    }

    this.builtAt = Date.now();
    return this;
  }
}

/**
 * طابور الإشعارات الذكي (FIFO Queue + O(1) Dedupe Set)
 */
export class NotificationQueue {
  constructor(maxSize = 100) {
    this.maxSize = maxSize;
    this._items = [];
    this._head = 0;
    this._keys = new Set();
  }

  enqueue(notif) {
    const key = String(notif.dedupeKey || notif.id || '');
    if (key && this._keys.has(key)) return false;
    if (key) this._keys.add(key);
    this._items.push({
      id: notif.id || key || `n-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      dedupeKey: key,
      severity: notif.severity || 'info', // critical | warn | info
      category: notif.category || 'system',
      title: String(notif.title || ''),
      message: String(notif.message || ''),
      tab: notif.tab || 'command',
      sub: notif.sub || '',
      createdAt: notif.createdAt || new Date().toISOString(),
      read: Boolean(notif.read),
    });
    if (this.length > this.maxSize) this.dequeue();
    return true;
  }

  dequeue() {
    if (this.length === 0) return null;
    const item = this._items[this._head];
    this._head += 1;
    if (item?.dedupeKey) this._keys.delete(item.dedupeKey);
    if (this._head > 50 && this._head * 2 >= this._items.length) {
      this._items = this._items.slice(this._head);
      this._head = 0;
    }
    return item;
  }

  get length() {
    return this._items.length - this._head;
  }

  toArray() {
    return this._items.slice(this._head);
  }
}

/**
 * مكدّس تاريخ الأوامر السريعة (LIFO Stack O(1))
 */
export class RecentHistoryStack {
  constructor(maxSize = 15) {
    this.maxSize = maxSize;
    this._stack = [];
  }

  push(entry) {
    const key = String(entry.id || entry.title || '');
    this._stack = this._stack.filter((x) => String(x.id || x.title || '') !== key);
    this._stack.push({ ...entry, ts: Date.now() });
    if (this._stack.length > this.maxSize) this._stack.shift();
  }

  pop() {
    return this._stack.pop() || null;
  }

  listMostRecent() {
    return [...this._stack].reverse();
  }
}

export function buildNotificationsFromState(state = {}, { isStaff = false } = {}) {
  const q = new NotificationQueue(80);

  // 1) Low / Out-of-stock Inventory
  for (const inv of state.inventory || []) {
    const qty = Number(inv.qty || 0);
    const minQty = Number(inv.minQty ?? inv.reorderLevel ?? 5);
    if (qty <= 0) {
      q.enqueue({
        dedupeKey: `inv-out:${inv.id}`,
        severity: 'critical',
        category: 'inventory',
        title: `نفاد مخزون: ${inv.name}`,
        message: `الرصيد الحالي 0 ${inv.unit || ''} — يلزم إعادة التوريد فوراً`,
        tab: 'ops',
        sub: 'inventory',
      });
    } else if (qty <= minQty) {
      q.enqueue({
        dedupeKey: `inv-low:${inv.id}`,
        severity: 'warn',
        category: 'inventory',
        title: `مخزون منخفض: ${inv.name}`,
        message: `المتبقي ${qty} ${inv.unit || ''} (الحد الأدنى ${minQty})`,
        tab: 'ops',
        sub: 'inventory',
      });
    }
  }

  // 2) Orphan Variants (products with variants where >50% are out of stock and remaining have <=2)
  for (const p of state.menuItems || []) {
    if (!Array.isArray(p.variants) || p.variants.length < 2) continue;
    const outCount = p.variants.filter((v) => Number(v.stock || 0) <= 0).length;
    const lowOrphans = p.variants.filter((v) => Number(v.stock || 0) > 0 && Number(v.stock || 0) <= 2);
    if (outCount >= Math.ceil(p.variants.length / 2) && lowOrphans.length > 0) {
      q.enqueue({
        dedupeKey: `orphan:${p.id}`,
        severity: 'warn',
        category: 'variants',
        title: `متغيرات يتيمة: ${p.name}`,
        message: `${outCount} من أصل ${p.variants.length} مقاسات/متغيرات نافدة وبقي ${lowOrphans.length} متغير بكمية ضئيلة`,
        tab: 'store',
        sub: 'front',
      });
    }
  }

  // 3) Unpaid / Overdue Invoices (hidden from staff if restricted)
  if (!isStaff) {
    for (const inv of state.invoices || []) {
      if (inv.status === 'void' || inv.status === 'paid') continue;
      const rem = Number(inv.remaining ?? Math.max(0, Number(inv.total ?? inv.amount ?? 0) - Number(inv.paid ?? 0)));
      if (rem > 0.001) {
        q.enqueue({
          dedupeKey: `inv-due:${inv.id}`,
          severity: 'info',
          category: 'finance',
          title: `فاتورة مستحقة التحصيل: ${inv.invoiceNo || inv.id}`,
          message: `العميل ${inv.customerName || inv.customer || '—'} · المتبقي ${rem.toFixed(3)} د.ل`,
          tab: 'finance',
          sub: 'invoices',
        });
      }
    }
  }

  // 4) Open POS Shifts > 12 hours
  const nowMs = Date.now();
  for (const sh of state.posShifts || []) {
    if (sh.status !== 'open') continue;
    const openedMs = Date.parse(sh.openedAt || '');
    const hrs = Number.isFinite(openedMs) ? (nowMs - openedMs) / 3_600_000 : 0;
    if (hrs >= 12) {
      q.enqueue({
        dedupeKey: `shift-open:${sh.id}`,
        severity: 'warn',
        category: 'pos',
        title: `وردية كاشير مفتوحة منذ ${Math.floor(hrs)} ساعة`,
        message: `الوردية ${sh.shiftNo || sh.id} ما زالت مفتوحة — يُنصح بإغلاقها وجرد الصندوق`,
        tab: 'pos',
        sub: '',
      });
    }
  }

  const list = q.toArray();
  const sevOrder = { critical: 0, warn: 1, info: 2 };
  list.sort((a, b) => (sevOrder[a.severity] ?? 3) - (sevOrder[b.severity] ?? 3));
  return {
    notifications: list,
    unreadCount: list.filter((n) => !n.read).length,
    queueLength: q.length,
  };
}
