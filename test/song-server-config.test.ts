import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MAIN = resolve(import.meta.dir, "../server/api/main.ts");

/** Everything the song server needs but the one setting under test. */
const BASE_ENV = {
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

  test("refuses to start without ELEVENLABS_API_KEY, before it touches the disk or a port", async () => {
    const { exitCode, out, left } = await start({});
    expect(exitCode).toBe(1);
    expect(out).toContain("ELEVENLABS_API_KEY is not set");
    expect(out).not.toContain("listening");
    // It stopped before making the data folder.
    expect(left).toEqual([]);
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
