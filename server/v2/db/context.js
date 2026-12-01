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
  const client = await pool.connect();
  let broken;
  const onError = (err) => { broken = err; };
  client.on('error', onError);
  try {
    await client.query(readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
    let row;
    try {
      ({ rows: [row] } = await client.query(
        'SELECT user_id, session_id, company_status FROM app.begin_context($1, $2)', [token, companyId]));
    } catch (err) {
      throw err.code === '28000' ? new ContextDeniedError() : err;
    }
    const result = await work(client, {
      userId: row.user_id, sessionId: row.session_id, companyStatus: row.company_status,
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
