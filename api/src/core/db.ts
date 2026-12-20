/**
 * The connection to Postgres, and the one way to run a transaction on it.
 *
 * Nothing here reads the environment: an entrypoint — the server's `main.ts`,
 * or the test suite's preload — says which database this process talks to, and
 * everything else is handed a `Queryable`. That is what lets a test point the
 * same code at a throwaway database without a variable to unset afterwards.
 */

import { Pool, type PoolClient } from "pg";

export interface DbConfig {
  /** A `postgres://` connection string. */
  readonly connectionString: string;
}

/** Anything a query can be run on: the pool, or one client inside a transaction. */
export type Queryable = Pick<Pool | PoolClient, "query">;

let settings: DbConfig | null = null;
let shared: Pool | null = null;

/**
 * Point this process at a database. Saying the same thing twice is allowed —
 * the preload and a script may both do it — but a second, different database
 * is a mistake worth failing on, because the first one may already hold rows.
 */
export function configureDb(config: DbConfig): void {
  if (config.connectionString.length === 0) throw new Error("configureDb: a postgres connection string is required");
  if (settings !== null && settings.connectionString !== config.connectionString) {
    throw new Error("configureDb: this process is already talking to another database");
  }
  settings = config;
}

/** The pool, built on first use so importing this file connects to nothing. */
export function getPool(): Pool {
  if (shared !== null) return shared;
  if (settings === null) throw new Error("the database is not configured: the entrypoint must call configureDb() first");
  const pool = new Pool({
    connectionString: settings.connectionString,
    // Fail a connection attempt rather than hang when Postgres is down.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  // An idle client dying is not the fault of whoever queries next; log it and
  // let the pool replace it, instead of taking the process down.
  pool.on("error", (error) => process.stderr.write(`postgres pool: ${error.message}\n`));
  shared = pool;
  return pool;
}

/** Let go of the database: the server on shutdown, a test between suites. */
export async function closePool(): Promise<void> {
  const pool = shared;
  shared = null;
  settings = null;
  if (pool !== null) await pool.end();
}

/**
 * Run `fn` in one transaction on a client of its own: committed when it
 * returns, rolled back when it throws, and the client always released. When
 * the rollback itself fails the client is destroyed rather than returned to
 * the pool, and the original error is still the one raised — the later failure
 * says nothing the first one did not.
 */
export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch((failed: unknown) => {
      broken = failed instanceof Error ? failed : new Error(String(failed));
    });
    throw error;
  } finally {
    client.release(broken);
  }
}
