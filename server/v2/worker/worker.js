// العامل (R2-03 §8): إيجار ثم إرسال خارج أي معاملة ثم تثبيت. مرة على الأقل. يعمل داخل الخادم عند الإطلاق ويُفصل بالقياس.
import { newToken, sha256 } from '../auth/tokens.js';
import { MAIL } from './mail.js';
import { runFeed } from '../integrations/fx-feed/feed.js';

const errorCode = (err) => {
  const c = String(err?.code || err?.name || 'ERROR').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 40);
  return c || 'ERROR';
};

// مهام دورية تنفذها القاعدة نفسها بدفعات؛ true = بقي المزيد.
const JOBS = {
  'audit.seal': 'SELECT app.worker_seal_audit() AS more',
  'auth.purge': 'SELECT app.worker_purge_auth() AS more',
  'operations.purge': 'SELECT app.worker_purge_operations() AS more',
  'outbox.purge': 'SELECT app.worker_purge_outbox() AS more',
  'reservations.expire': 'SELECT app.worker_expire_reservations() AS more',
  'stock_requests.expire': 'SELECT app.worker_expire_requests() AS more',
  // الأستاذ (R5-07): التجميع اليومي حتى العلامة، والختم بالسلسلة، وفحص قائمة الإقفال
  'ledger.daily_totals': 'SELECT app.worker_ledger_daily_totals() AS more',
  'ledger.seal': 'SELECT app.worker_ledger_seal() AS more',
  'ledger.check': 'SELECT app.worker_ledger_check() AS more',
};

// مهام بمؤشر: الدالة تعيد المؤشر التالي أو null عند نهاية الدورة؛ والمؤشر يعود فارغاً للدورة القادمة.
const CURSOR_JOBS = {
  'stock.check': 'SELECT app.worker_check_stock($1::jsonb) AS next',
};

export class Worker {
  /** fxFeed: { apiKey, adapter } — المفتاح من بيئة الخادم وحدها (C2)، ولا يُسجَّل. */
  /** @param {{ pool: import('pg').Pool, origin: string, mailer: { send: Function }, log?: Function, jobs?: object, topics?: object, batch?: number, perLane?: number, leaseSeconds?: number, pollMs?: number, sendTimeoutMs?: number, fxFeed?: { apiKey?: string, adapter?: object } }} o */
  constructor({ pool, origin, mailer, log = () => {}, jobs = {}, topics = {}, batch = 50, perLane = 10, leaseSeconds = 60, pollMs = 2000, sendTimeoutMs = 30000, fxFeed = {} }) {
    Object.assign(this, { pool, origin, mailer, log, batch, perLane, leaseSeconds, pollMs, sendTimeoutMs });
    this.jobs = { ...Object.fromEntries(Object.entries(JOBS).map(([k, sql]) => [k, (j) => this.#batches(sql, j)])),
      ...Object.fromEntries(Object.entries(CURSOR_JOBS).map(([k, sql]) => [k, (j) => this.#cursor(sql, j)])),
      // سعر الموازي (R6-4 ج): مرة في اليوم، والفشل لقطة برمزها لا استثناء
      'fx.feed_fetch': async () => { await runFeed({ pool: this.pool, apiKey: fxFeed.apiKey, adapter: fxFeed.adapter, log: this.log }); }, ...jobs };
    // الإرسال أطول من الإيجار = إرسال مزدوج.
    if (sendTimeoutMs >= leaseSeconds * 1000) throw new Error('WORKER_LEASE');
    // تنبيه الأستاذ (ختم مكسور أو بند إقفال مانع): سجل خطأ للمراقبة، والرسالة مرجع فقط
    this.topics = { ...Object.fromEntries(Object.keys(MAIL).map((t) => [t, (m) => this.#mail(m)])),
      'ledger.alert': async (m) => { this.log({ level: 'error', event: 'ledger_alert', company_id: m.company_id, entity_id: m.entity_id }); return 'sent'; },
      // R6-6: الإيصال يُطبع من المتصفح؛ الحدث مرجع للفاتورة فقط ولا قناة إرسال بعد
      'sales.receipt': async () => 'cancelled', ...topics };
    this.after = null;
    this.running = null;
    this.stopped = false;
  }

  /** دفعة بعد دفعة، مع تمديد الإيجار. */
  async #batches(sql, j) {
    while ((await this.pool.query(sql)).rows[0].more === true) await j.step(j.cursor);
  }

  async #cursor(sql, j) {
    let c = j.cursor && Object.keys(j.cursor).length ? j.cursor : {};
    for (;;) {
      const { rows: [{ next }] } = await this.pool.query(sql, [JSON.stringify(c)]);
      c = next ?? {};
      await j.step(c);
      if (!next) return;
    }
  }

  async #mail(m) {
    const [t, t2] = [newToken(), newToken()];
    const { rows: [{ contact }] } = await this.pool.query('SELECT app.worker_mail_prepare($1, $2, $3, $4) AS contact', [m.id, m.lease_id, sha256(t), sha256(t2)]);
    if (!contact) return 'cancelled';
    const [subject, text] = MAIL[m.topic](this.origin, t, t2);
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('send timeout'), { code: 'SEND_TIMEOUT', unknown: true })), this.sendTimeoutMs);
    });
    try {
      await Promise.race([this.mailer.send({ to: contact, subject, text }), timeout]);
    } finally {
      clearTimeout(timer);
    }
    return 'sent';
  }

  async #deliver(m) {
    let outcome;
    let code = null;
    try {
      if (!Object.hasOwn(this.topics, m.topic)) throw Object.assign(new Error('no handler'), { code: 'NO_HANDLER' });
      outcome = await this.topics[m.topic](m);
    } catch (err) {
      outcome = err.unknown === true ? 'unknown' : 'failed';
      code = errorCode(err);
    }
    const { rows: [{ status }] } = await this.pool.query('SELECT app.worker_finish($1, $2, $3, $4) AS status', [m.id, m.lease_id, outcome, code]);
    const dead = status === 'dead' || status === 'review';
    if (outcome !== 'sent' || dead) {
      this.log({ level: dead ? 'error' : 'info', event: dead ? 'outbox_dead' : 'outbox_retry', message_id: m.id, topic: m.topic, company_id: m.company_id, attempt: m.attempt, outcome, code, status });
    }
  }

  /** دورة واحدة؛ تعيد عدد ما عولج. */
  async deliverOnce() {
    const { rows } = await this.pool.query('SELECT * FROM app.worker_claim($1, $2, make_interval(secs => $3), $4)', [this.batch, this.perLane, this.leaseSeconds, this.after]);
    if (rows.length === 0) { this.after = null; return 0; }
    this.after = rows.at(-1).lane;
    // رسائل المفتاح الواحد لا تُستأجر معاً أصلاً، فالتوازي لا يخلط ترتيباً.
    for (let i = 0; i < rows.length; i += 5) await Promise.all(rows.slice(i, i + 5).map((m) => this.#deliver(m)));
    return rows.length;
  }

  async jobOnce() {
    const { rows: [j] } = await this.pool.query('SELECT * FROM app.worker_job_claim(make_interval(secs => $1))', [this.leaseSeconds]);
    if (!j) return false;
    let code = null;
    try {
      if (!Object.hasOwn(this.jobs, j.kind)) throw Object.assign(new Error('no handler'), { code: 'NO_HANDLER' });
      let op = j.operation_id;
      await this.jobs[j.kind]({
        cursor: j.cursor, companyId: j.company_id, get operationId() { return op; },
        /** بعد أمر الدفعة. إيجار ضاع ⇒ توقف. */
        step: async (cursor) => {
          const { rows: [{ next }] } = await this.pool.query('SELECT app.worker_job_step($1, $2, $3, make_interval(secs => $4)) AS next', [j.id, j.lease_id, JSON.stringify(cursor), this.leaseSeconds]);
          if (!next) throw Object.assign(new Error('lease lost'), { code: 'LEASE_LOST' });
          op = next;
        },
      });
    } catch (err) {
      code = errorCode(err);
      this.log({ level: 'error', event: 'job_failed', job_id: j.id, kind: j.kind, code });
    }
    await this.pool.query('SELECT app.worker_job_finish($1, $2, $3, $4)', [j.id, j.lease_id, code === null, code]);
    return true;
  }

  /** حتى لا يبقى مستحق. */
  async drain() {
    while (await this.deliverOnce() > 0); // eslint-disable-line no-empty
    while (await this.jobOnce()); // eslint-disable-line no-empty
  }

  start() {
    const loop = async () => {
      while (!this.stopped) {
        let n = 0;
        try {
          n = await this.deliverOnce();
          await this.jobOnce();
        } catch (err) {
          this.log({ level: 'error', event: 'worker_failed', code: errorCode(err) });
        }
        // دفعة كاملة ⇒ فوراً؛ وإلا استطلاع (لا LISTEN: transaction pooling لا يدعمه).
        if (n < this.batch) await new Promise((r) => { this.wake = r; setTimeout(r, this.pollMs).unref?.(); });
      }
    };
    this.running = loop();
  }

  async stop() {
    this.stopped = true;
    this.wake?.();
    await this.running;
  }
}
