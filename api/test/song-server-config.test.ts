import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DB_READY, TEST_DB_URL } from "./song-db";

const MAIN = resolve(import.meta.dir, "../src/main.ts");

/**
 * A database for the server to open. The throwaway one when the suite has it;
 * otherwise an address nothing answers on, which is enough for every setting
 * read before the first connection.
 */
const DATABASE_URL = TEST_DB_URL ?? "postgres://pitch:pitch@127.0.0.1:5432/pitch";

/** Everything the song server needs but the one setting under test. */
const BASE_ENV = {
  DATABASE_URL,
  PITCH_SECRET: "pitch-secret-for-the-test",
  PITCH_URL: "http://127.0.0.1:9",
};

describe("the song server's start", () => {
  /** Runs main.ts in an empty folder with `env`, and says what it printed and left behind. */
  async function start(env: Record<string, string>): Promise<{ exitCode: number | null; out: string; left: string[] }> {
    const dir = await mkdtemp(join(tmpdir(), "pitch-config-"));
    try {
      const run = Bun.spawnSync({
        cmd: [process.execPath, MAIN],
        cwd: dir,
        env: { PATH: process.env["PATH"] ?? "", ...BASE_ENV, DATA_DIR: join(dir, "data"), PORT: "1", ...env },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      });
      return { exitCode: run.exitCode, out: `${run.stdout.toString()}${run.stderr.toString()}`, left: await readdir(dir) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  test("refuses to start without DATABASE_URL: the songs live there, not in the process", async () => {
    const { exitCode, out, left } = await start({ DATABASE_URL: "" });
    expect(exitCode).toBe(1);
    expect(out).toContain("DATABASE_URL is not set");
    expect(out).not.toContain("listening");
    expect(left).toEqual([]);
  });

  test("refuses to start without ELEVENLABS_API_KEY, before it touches the disk or a port", async () => {
    const { exitCode, out, left } = await start({});
    expect(exitCode).toBe(1);
    expect(out).toContain("ELEVENLABS_API_KEY is not set");
    expect(out).not.toContain("listening");
    // It stopped before making the data folder.
    expect(left).toEqual([]);
  });

  // A boot that reaches the port has opened the database and migrated it first.
  describe.skipIf(!DB_READY)("the piano service, optional", () => {
    /**
     * Boots with a port already taken, so the server logs its whole start and
     * then fails to bind instead of staying up.
     */
    async function boot(env: Record<string, string>): Promise<string> {
      const taken = Bun.serve({ port: 0, fetch: () => new Response("taken") });
      try {
        const { exitCode, out } = await start({ ELEVENLABS_API_KEY: "sk-piano-test", PORT: String(taken.port), ...env });
        // It got as far as the port: everything the boot says was said.
        expect(exitCode).toBe(1);
        expect(out).toContain(String(taken.port));
        return out;
      } finally {
        taken.stop(true);
      }
    }

    test("without PIANO_URL and PIANO_SECRET it starts with the piano off, and says why once", async () => {
      const out = await boot({});
      expect(out.match(/the piano is off/g)).toHaveLength(1);
      expect(out).toContain("the piano is off, PIANO_URL and PIANO_SECRET are not set");
    });

    test("an address without its secret is off too, and names the missing one", async () => {
      const out = await boot({ PIANO_URL: "http://127.0.0.1:9" });
      expect(out).toContain("the piano is off, PIANO_SECRET is not set");
    });

    test("with both set it says nothing about the piano being off", async () => {
      const out = await boot({ PIANO_URL: "http://127.0.0.1:9", PIANO_SECRET: "piano-secret-for-the-test" });
      expect(out).not.toContain("the piano is off");
      expect(out.includes("piano-secret-for-the-test")).toBe(false);
    });
  });

  test("refuses a CORS origin written other than as a browser sends it, and never prints the key", async () => {
    const key = "sk-config-test-not-to-be-printed";
    const { exitCode, out, left } = await start({ ELEVENLABS_API_KEY: key, CORS_ORIGINS: "http://localhost:8081, http://localhost:8082/" });
    expect(exitCode).toBe(1);
    expect(out).toContain("CORS_ORIGINS");
    expect(out).toContain("http://localhost:8082");
    expect(out.includes(key)).toBe(false);
    expect(left).toEqual([]);
  });
});
