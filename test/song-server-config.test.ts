import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MAIN = resolve(import.meta.dir, "../server/api/main.ts");

/** Everything the song server needs but the one setting under test. */
const BASE_ENV = {
  API_SECRET: "api-secret-for-the-test",
  PITCH_SECRET: "pitch-secret-for-the-test",
  PITCH_URL: "http://127.0.0.1:9",
};

describe("the song server's start", () => {
  test("refuses to start without ELEVENLABS_API_KEY, before it touches the disk or a port", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pitch-config-"));
    try {
      const data = join(dir, "data");
      const run = Bun.spawnSync({
        cmd: [process.execPath, MAIN],
        cwd: dir,
        env: { PATH: process.env["PATH"] ?? "", ...BASE_ENV, DATA_DIR: data, PORT: "1" },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      });
      const out = `${run.stdout.toString()}${run.stderr.toString()}`;
      expect(run.exitCode).toBe(1);
      expect(out).toContain("ELEVENLABS_API_KEY is not set");
      expect(out).not.toContain("listening");
      // It stopped before making the data folder.
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
