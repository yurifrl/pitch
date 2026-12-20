/**
 * The schema, applied at boot.
 *
 * Every `.sql` file in `api/db/migrations` runs once, in filename order — that
 * is what the zero-padded `NNNN_` prefix is for — each in its own transaction,
 * with its name written to `schema_migrations` in the same transaction. A file
 * that fails leaves no row, so the next boot tries it again and nothing half
 * applied is ever recorded as done.
 *
 * Two servers booting at once take an advisory lock first, so the second one
 * waits and then finds nothing left to do.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Pool } from "pg";

import { withTransaction } from "./db";

const MIGRATIONS_DIR = join(import.meta.dir, "..", "..", "db", "migrations");

/** Any number would do; it only has to be the same one in every pitch server. */
const MIGRATE_LOCK_KEY = 7_204_002;

export async function runMigrations(pool: Pool, log: (line: string) => void = () => {}): Promise<void> {
  const lock = await pool.connect();
  try {
    await lock.query("select pg_advisory_lock($1)", [MIGRATE_LOCK_KEY]);
    await applyMigrations(pool, log);
  } finally {
    await lock.query("select pg_advisory_unlock($1)", [MIGRATE_LOCK_KEY]).catch(() => undefined);
    lock.release();
  }
}

async function applyMigrations(pool: Pool, log: (line: string) => void): Promise<void> {
  await pool.query("create table if not exists schema_migrations (filename text primary key, applied_at timestamptz not null default now())");
  const done = await pool.query<{ filename: string }>("select filename from schema_migrations");
  const applied = new Set(done.rows.map((row) => row.filename));

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    try {
      await withTransaction(pool, async (client) => {
        await client.query(sql);
        await client.query("insert into schema_migrations (filename) values ($1)", [file]);
      });
    } catch (error) {
      throw new Error(`migration ${file} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    log(`migrated ${file}`);
  }
}
