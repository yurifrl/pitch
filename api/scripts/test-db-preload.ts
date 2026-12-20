/**
 * What the suite runs against: a throwaway Postgres database of its own.
 *
 * Bun loads this before the first test file (`api/bunfig.toml`). It creates a
 * database named after this checkout and the migrations in it, applies the
 * schema and hands it to `configureDb`, so a test never has to know where the
 * database is and can never touch the one `task dev:api` uses.
 *
 * Folding the migrations' content into the name means editing a migration in
 * place gets a fresh database instead of a stale schema, and folding the
 * checkout path in means two worktrees never fight over one.
 *
 * With no Postgres running, the database-backed tests skip and the rest of the
 * suite runs — except under `PITCH_REQUIRE_TEST_DB=1`, which CI sets, because
 * a suite that quietly tests nothing is worse than a red build.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import pg from "pg";

import { configureDb, getPool } from "../src/core/db";
import { runMigrations } from "../src/core/migrate";

const DEFAULT_BASE = "postgres://postgres:postgres@localhost:55433";

function base(): string {
  return (process.env["PITCH_TEST_PG_BASE"]?.trim() || DEFAULT_BASE).replace(/\/+$/, "");
}

/** This checkout and this schema, in eight hex characters. */
function fingerprint(): string {
  const root = join(import.meta.dir, "..", "..");
  const migrations = join(import.meta.dir, "..", "db", "migrations");
  const hash = createHash("sha256").update(root);
  for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
    hash.update(file).update(readFileSync(join(migrations, file)));
  }
  return hash.digest("hex").slice(0, 8);
}

async function createDatabase(name: string): Promise<void> {
  const admin = new pg.Client({ connectionString: `${base()}/postgres`, connectionTimeoutMillis: 3_000 });
  await admin.connect();
  try {
    const existing = await admin.query("select 1 from pg_database where datname = $1", [name]);
    // The name is ours, not a caller's, and `create database` takes no
    // parameter — quoting the identifier is the whole protection there is.
    if (existing.rowCount === 0) await admin.query(`create database "${name.replace(/"/g, '""')}"`);
  } finally {
    await admin.end();
  }
}

const name = process.env["PITCH_TEST_DB"]?.trim() || `pitch_test_${fingerprint()}`;

try {
  const url = `${base()}/${name}`;
  await createDatabase(name);
  configureDb({ connectionString: url });
  await runMigrations(getPool());
  // One run starts from nothing; what a test leaves behind is its own to clear.
  await getPool().query("truncate songs");
  // The one sign a test file reads (`api/test/song-db.ts`): set last, so it
  // means the schema is in place, not merely that a server answered.
  process.env["PITCH_TEST_DB_URL"] = url;
} catch (error) {
  const why = error instanceof Error ? error.message : String(error);
  if (process.env["PITCH_REQUIRE_TEST_DB"] === "1") {
    throw new Error(`PITCH_REQUIRE_TEST_DB=1 but the test database is not ready: ${why}`);
  }
  process.stderr.write(`no test database (${why}); the database-backed tests will skip\n`);
}
