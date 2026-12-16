// معاملة واحدة بسياق شركة موقّع (R3-01 §7). غير موصولة بـ server/index.js في R3-1.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ContextDeniedError extends Error {
  constructor() {
    super('context denied');
    this.name = 'ContextDeniedError';
    this.code = 'CONTEXT_DENIED';
  }
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ token: Buffer, companyId: string, readOnly?: boolean }} request
 * @param {(client: import('pg').PoolClient, context: { userId: string, sessionId: string, companyStatus: string }) => Promise<any>} work
 */
export async function withCompanyContext(pool, { token, companyId, readOnly = false }, work) {
  if (!Buffer.isBuffer(token) || token.length !== 32 || !UUID.test(String(companyId))) {
    throw new ContextDeniedError();
  }
  return inContext(pool, readOnly, 'SELECT user_id, session_id, company_status FROM app.begin_context($1, $2)', [token, companyId], work);
}

/**
 * R6-5: سياق مشغّل نقطة البيع (رمز الجهاز + رمز الـPIN). نقطة البيع من الجهاز لا من الطلب، وأوامره pos.* المعلّمة فقط (QDOPS).
 * @param {import('pg').Pool} pool
 * @param {{ pos: Buffer, operator: Buffer, readOnly?: boolean }} request
 */
export async function withOperatorContext(pool, { pos, operator, readOnly = false }, work) {
  if (!Buffer.isBuffer(pos) || pos.length !== 32 || !Buffer.isBuffer(operator) || operator.length !== 32) {
    throw new ContextDeniedError();
  }
  return inContext(pool, readOnly, 'SELECT user_id, session_id, company_status, company_id, register_id FROM app.begin_operator_context($1, $2)', [pos, operator], work);
}

async function inContext(pool, readOnly, sql, params, work) {
  const client = await pool.connect();
  let broken;
  const onError = (err) => { broken = err; };
  client.on('error', onError);
  try {
    await client.query(readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
    let row;
    try {
      ({ rows: [row] } = await client.query(sql, params));
    } catch (err) {
      throw err.code === '28000' ? new ContextDeniedError() : err;
    }
    const result = await work(client, {
      userId: row.user_id, sessionId: row.session_id, companyStatus: row.company_status, companyId: row.company_id, registerId: row.register_id,
    });
    const commit = await client.query('COMMIT');
    // COMMIT على معاملة فاشلة يعيد ROLLBACK بلا خطأ.
    if (commit.command !== 'COMMIT') throw new Error('TRANSACTION_ABORTED');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      broken = rollbackErr;
    }
    throw err;
  } finally {
    client.removeListener('error', onError);
    client.release(broken);
  }
}
