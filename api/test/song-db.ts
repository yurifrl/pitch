/**
 * How a test gets a database.
 *
 * The preload (`api/scripts/test-db-preload.ts`) makes a throwaway database,
 * migrates it and points the pool at it before the first test file runs, then
 * sets `PITCH_TEST_DB_URL` last of all. That variable is therefore the one
 * honest sign that the schema is really there, and the only thing a test file
 * has to look at.
 *
 * Without it the database-backed describes skip themselves rather than fail on
 * a developer's machine with no Postgres. A suite that silently tests nothing
 * is worse than a red build, so CI sets `PITCH_REQUIRE_TEST_DB=1` and the
 * preload throws instead of letting the skips through.
 */

import { getPool } from "../src/core/db";
import { pgSongs, type SongStore } from "../src/songs";

/** The throwaway database the preload made, or undefined when it could not. */
export const TEST_DB_URL = process.env["PITCH_TEST_DB_URL"];

export const DB_READY = TEST_DB_URL !== undefined;

/** An empty `songs` table and the store over it: where every database test starts. */
export async function freshSongs(): Promise<SongStore> {
  const pool = getPool();
  await pool.query("truncate songs");
  return pgSongs(pool);
}
