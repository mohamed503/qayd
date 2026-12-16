// تنفيذ الأمر برحلة واحدة، وإعادة التعارض، وتمييز النتيجة المجهولة، وسطر سجل واحد (R2-03 §4، §13).
import { classify, OutcomeUnknownError, UnavailableError } from '../errors.js';

const RETRY = new Set(['40P01', '40001']);
const MAX_ATTEMPTS = 4; // الأولى و3 إعادات
const SQL = {
  company: 'SELECT replayed, result, lock_ms FROM app.run_command($1, $2, $3, $4, $5, $6, $7, $8, $9)',
  account: 'SELECT replayed, result, lock_ms FROM app.run_account_command($1, $2, $3, $4, $5, $6)',
  // R6-5: مشغّل نقطة البيع (رمز الجهاز + رمز الـPIN بدل الجلسة والشركة)
  operator: 'SELECT replayed, result, lock_ms FROM app.run_operator_command($1, $2, $3, $4, $5, $6, $7, $8, $9)',
};
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** جواب من القاعدة نفسها (رمز SQLSTATE) وليس انقطاعاً ولا إيقافاً لها. */
const answered = (err) => typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) && !/^(08|57P0)/.test(err.code) && err.severity !== undefined;

async function once(pool, sql, params, timeoutMs) {
  let client;
  try {
    client = await pool.connect();
  } catch (err) {
    throw Object.assign(new UnavailableError('no connection'), { cause: err });
  }
  let broken;
  const onError = (err) => { broken = err; };
  client.on('error', onError);
  try {
    // مهلة أطول لأمر بعينه (الاستيراد) على هذا الاتصال وحده، وتُعاد قبل إرجاعه للمجمع
    if (timeoutMs) await client.query(`SET statement_timeout = ${Number(timeoutMs)}`);
    return (await client.query(sql, params)).rows[0];
  } catch (err) {
    if (answered(err)) throw err;
    broken = err;
    throw Object.assign(new OutcomeUnknownError('no answer'), { cause: err });
  } finally {
    if (timeoutMs && !broken) await client.query('RESET statement_timeout').catch((err) => { broken = err; });
    client.removeListener('error', onError);
    client.release(broken);
  }
}

/**
 * @param {{ pool: import('pg').Pool, log: Function }} deps
 * @param {{ type: string, command: object, token: Buffer, companyId?: string, body: object, requestId: string, operator?: { pos: Buffer, operator: Buffer } }} request
 */
export async function runCommand({ pool, log }, { type, command, token, companyId, body, requestId, operator }) {
  const started = process.hrtime.bigint();
  const payload = JSON.stringify(body.payload);
  const sql = operator ? SQL.operator : SQL[command.scope];
  const params = operator
    ? [operator.pos, operator.operator, body.operationId, type, body.version, payload, body.expectedVersion ?? null, body.occurredAt ?? null, requestId]
    : command.scope === 'company'
      ? [token, companyId, body.operationId, type, body.version, payload, body.expectedVersion ?? null, body.occurredAt ?? null, requestId]
      : [token, body.operationId, type, body.version, payload, requestId];
  let attempts = 0;
  let dbMs = 0;
  let row = null;
  let code = 'OK';
  try {
    for (;;) {
      attempts += 1;
      const t = process.hrtime.bigint();
      try {
        row = await once(pool, sql, params, command.timeoutMs);
        break;
      } catch (err) {
        if (!RETRY.has(err.code) || attempts >= MAX_ATTEMPTS) throw err;
        await pause(10 * attempts + Math.random() * 20);
      } finally {
        dbMs += Number(process.hrtime.bigint() - t) / 1e6;
      }
    }
    // R6-1: تحذير لا يمنع (كتكرار الهاتف) يأتي في النتيجة ويُرفع إلى warnings؛ الإعادة تعيد المرجع وحده
    const { warnings = [], ...result } = row.result ?? {};
    return { operationId: body.operationId, status: 'committed', replayed: row.replayed, result: row.result === null ? null : result, warnings };
  } catch (err) {
    code = classify(err, { command: true }).code;
    throw err;
  } finally {
    const ms = (x) => Math.round(x * 1000) / 1000;
    log({ level: code === 'INTERNAL' ? 'error' : 'info', event: 'command', request_id: requestId, operation_id: body.operationId, type, company_id: companyId ?? null, code,
      replayed: row?.replayed ?? null, total_ms: ms(Number(process.hrtime.bigint() - started) / 1e6), db_ms: ms(dbMs), lock_wait_ms: row ? ms(Number(row.lock_ms)) : null, attempts });
  }
}
