import 'server-only';
import pg from 'pg';

// Type parsers: numeric -> float, int8 -> int, date -> raw 'YYYY-MM-DD' (never shifted by time zone).
pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
pg.types.setTypeParser(1082, (v) => v);

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

const POOL_VERSION = 4;
const g = globalThis as unknown as { __ecvPool?: pg.Pool; __ecvPoolVer?: number };

function sslConfig(): pg.PoolConfig['ssl'] {
  if (process.env.DATABASE_SSL === 'disable') return false;
  // Supabase's pooler certificate chains to Supabase's own CA. Set DATABASE_SSL_CA to its PEM
  // (Project settings -> Database -> SSL) to verify it; otherwise the link is encrypted, unverified.
  const ca = process.env.DATABASE_SSL_CA;
  return ca ? { ca: ca.replace(/\\n/g, '\n'), rejectUnauthorized: true } : { rejectUnauthorized: false };
}

function pool(): pg.Pool {
  if (g.__ecvPool && g.__ecvPoolVer !== POOL_VERSION) {
    void g.__ecvPool.end().catch(() => {});
    g.__ecvPool = undefined;
  }
  if (!g.__ecvPool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    g.__ecvPool = new pg.Pool({
      connectionString: url,
      max: 10,
      ssl: sslConfig(),
      statement_timeout: 15_000,
      // Client-side cap slightly above statement_timeout so a stalled TCP socket cannot wedge a pool slot for minutes.
      query_timeout: 20_000,
      // WAN TLS handshakes to the DB server take ~2-5 s cold; keep warm connections long enough for clicks, short of NAT drops.
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 25_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    g.__ecvPoolVer = POOL_VERSION;
    g.__ecvPool.on('error', (e) => console.error('pg pool error', e.message));
  }
  return g.__ecvPool;
}

const DEAD_SOCKET_RE = /connection terminated unexpectedly|econnreset|epipe|etimedout|socket hang up|not queryable/i;

function isDeadSocketError(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.message} ${e.cause instanceof Error ? e.cause.message : ''}` : String(e);
  return !/connection timeout/i.test(msg) && DEAD_SOCKET_RE.test(msg);
}

interface CheckedOutClient {
  client: pg.PoolClient;
  broken: () => boolean;
  markBroken: () => void;
  cleanup: () => void;
}

async function openTx(begin: string, userId: number | null): Promise<CheckedOutClient> {
  const uid = userId === null ? '' : String(userId);
  for (let attempt = 0; attempt < 2; attempt++) {
    let client: pg.PoolClient | null = null;
    let socketBroken = false;
    // pg-pool detaches its own 'error' listener while a client is checked out, so attach one here to avoid uncaughtException on ECONNRESET/ETIMEDOUT.
    const onError = (err: Error) => {
      socketBroken = true;
      console.error('pg client error', err.message);
    };
    try {
      client = await pool().connect();
      client.on('error', onError);
      await client.query(begin);
      // Transaction-local (third arg true): safe on the Supabase transaction pooler (port 6543).
      await client.query("SELECT set_config('app.user_id', $1, true)", [uid]);
      return {
        client,
        broken: () => socketBroken,
        markBroken: () => { socketBroken = true; },
        cleanup: () => { client?.removeListener('error', onError); },
      };
    } catch (e) {
      if (client) {
        client.removeListener('error', onError);
        client.release(true);
      }
      if (attempt === 0 && isDeadSocketError(e)) continue;
      throw e;
    }
  }
  throw new Error('unreachable');
}

async function runTxOnce<T>(begin: string, userId: number | null, fn: (q: Query) => Promise<T>): Promise<T> {
  const tx = await openTx(begin, userId);
  const { client } = tx;
  // One connection runs one statement at a time. Pages call q() from Promise.all, so chain every
  // statement here instead of handing pg overlapping client.query() calls (deprecated in pg 8,
  // removed in pg 9). COMMIT and ROLLBACK join the same chain, so they wait for queries in flight.
  let tail: Promise<unknown> = Promise.resolve();
  const run = (text: string, params?: unknown[]) => {
    const next = tail.then(() => client.query(text, params));
    tail = next.catch(() => {});
    return next;
  };
  const q: Query = async <T>(text: string, params?: unknown[]) => (await run(text, params)).rows as T[];
  try {
    const out = await fn(q);
    await run('COMMIT');
    return out;
  } catch (e) {
    if (isDeadSocketError(e)) tx.markBroken();
    await run('ROLLBACK').catch(() => { tx.markBroken(); });
    throw e;
  } finally {
    tx.cleanup();
    client.release(tx.broken());
  }
}

async function inTransaction<T>(begin: string, userId: number | null, fn: (q: Query) => Promise<T>): Promise<T> {
  try {
    return await runTxOnce(begin, userId, fn);
  } catch (e) {
    if (begin === 'BEGIN READ ONLY' && isDeadSocketError(e)) {
      return await runTxOnce(begin, userId, fn);
    }
    throw e;
  }
}

/** Read-only transaction scoped to a user; RLS sees app.user_id. */
export function withUser<T>(userId: number, fn: (q: Query) => Promise<T>): Promise<T> {
  return inTransaction('BEGIN READ ONLY', userId, fn);
}

/** Read-write transaction scoped to a user. The only writable table is dashboard_config. */
export function withUserWrite<T>(userId: number, fn: (q: Query) => Promise<T>): Promise<T> {
  return inTransaction('BEGIN', userId, fn);
}

/** No user: for login (app_auth_lookup) and the health check only. RLS hides all tenant data. */
export function anonymous<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  return inTransaction('BEGIN READ ONLY', null, fn);
}

/** No user, read-write: only for the login lockout functions (app_login_failed / app_login_succeeded). */
export function anonymousWrite<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  return inTransaction('BEGIN', null, fn);
}
