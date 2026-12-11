import { describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseRunOptions, runSurvey, UsageError } from "../scripts/cli";

const ROOT = resolve(import.meta.dir, "..");

/**
 * Every file and folder under `root`, minus what a test run may legitimately
 * change: `node_modules`, git's own bookkeeping, and `out/` where this program
 * is allowed to write. Comparing two of these is how the test proves nothing
 * landed outside `--out`.
 */
async function treeOf(root: string): Promise<string[]> {
  const found: string[] = [];
  const skip = new Set(["node_modules", ".git", "out"]);
  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const path = join(directory, entry.name);
      found.push(relative(root, path) + (entry.isDirectory() ? "/" : ""));
      if (entry.isDirectory()) await walk(path);
    }
  }
  await walk(root);
  return found.sort();
}

describe("a --from run", () => {
  test("prints both tables and writes the six files inside --out, nowhere else", async () => {
    const outDir = resolve(ROOT, "out", `cli-test-${process.pid}`);
    const before = await treeOf(ROOT);
    try {
      const options = parseRunOptions(["--from", "fixtures/song", "--out", outDir]);
      const { results, reports } = await runSurvey({ options, env: {} });

      expect(results.map((result) => result.service)).toEqual(["elevenlabs", "openrouter"]);

      // The printed table: one row per syllable, with the time and the confidence.
      expect(reports[0]).toContain("song — elevenlabs — 36 syllables, 4 lines, pt, 0.55 min");
      expect(reports[0]).toContain("cost: $0.0018");
      expect(reports[0]).toContain("cê           1.50     2.00  1.00");
      expect(reports[1]).toContain("song — openrouter — 36 syllables");
      // The word the transcription missed has no measured time, so it is flagged.
      expect(reports[1]).toContain("2 syllables below 0.5");
      expect(reports[1]).toContain("sa           3.00     3.75  0.00  ?");
      expect(reports[1]).toContain("cost: $0.0002 — summed from usage.cost");

      const written = results.flatMap((result) => result.files);
      expect(written).toHaveLength(6);
      for (const path of written) {
        expect(path.startsWith(`${outDir}/`)).toBe(true);
      }
      expect(written.map((path) => path.slice(outDir.length + 1)).sort()).toEqual([
        "elevenlabs.clicks.wav",
        "elevenlabs.raw.json",
        "elevenlabs.timing.json",
        "openrouter.clicks.wav",
        "openrouter.raw.json",
        "openrouter.timing.json",
      ]);
      // Nothing outside --out changed, created or deleted.
      expect(await treeOf(ROOT)).toEqual(before);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("replaying the saved answer twice gives the same syllables", async () => {
    const outDir = resolve(ROOT, "out", `cli-twice-${process.pid}`);
    try {
      const options = parseRunOptions(["--from", "fixtures/song", "--out", outDir]);
      const first = await runSurvey({ options, env: {} });
      const second = await runSurvey({ options, env: {} });
      expect(second.reports).toEqual(first.reports);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});

describe("parseRunOptions", () => {
  test("refuses a run with neither a song nor a saved folder", () => {
    expect(() => parseRunOptions(["--lyrics", "song.txt"])).toThrow(UsageError);
  });

  test("refuses to write into the committed fixtures", () => {
    expect(() => parseRunOptions(["--from", "fixtures/song", "--out", "fixtures/song"])).toThrow(
      /inside the committed fixtures/,
    );
  });

  test("takes the lyrics from the saved folder when none are given", () => {
    const options = parseRunOptions(["--from", "fixtures/song"]);
    expect(options.lyricsPath).toBe(resolve("fixtures/song/lyrics.txt"));
    expect(options.outDir).toBe(resolve("out/song"));
  });

  test("requires a key name but never reads one here", () => {
    expect(() => parseRunOptions(["--audio", "song.mp3", "--lyrics", "song.txt"])).not.toThrow();
  });
});

describe("a live run", () => {
  test("refuses a missing key before it creates the out folder or reads the song", async () => {
    const name = `cli-test-keys-${process.pid}`;
    const outDir = resolve(ROOT, "out", name);
    const options = parseRunOptions([
      "--audio",
      "no-such-file.mp3",
      "--lyrics",
      "fixtures/song/lyrics.txt",
      "--out",
      outDir,
    ]);
    const before = await treeOf(ROOT);
    const error = await runSurvey({ options, env: {} }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(UsageError);
    expect((error as Error).message).toContain("ELEVENLABS_API_KEY");
    // The refusal comes first: the song was never read and no folder was made.
    expect(await treeOf(ROOT)).toEqual(before);
    const created = await readdir(resolve(ROOT, "out")).catch(() => [] as string[]);
    expect(created).not.toContain(name);
  });
});
