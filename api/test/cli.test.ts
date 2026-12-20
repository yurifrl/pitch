import { describe, expect, test } from "bun:test";
import { mkdir, readdir, rm } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { parseRunOptions, runSurvey, UsageError } from "../scripts/cli";
import { writeWav } from "../../shared/src/wav";
import { elevenLabsTiming, savedElevenLabs } from "../src/timing/elevenlabs";
import type { LyricTimer } from "../src/timing/types";

const ROOT = resolve(import.meta.dir, "..");

/**
 * Every file and folder under `root`, minus what a test run may legitimately
 * change: `node_modules`, git's own bookkeeping, and `out/` where this program
 * is allowed to write. Comparing two of these is how the test proves nothing
 * landed outside `--out`.
 */
async function treeOf(root: string): Promise<string[]> {
  const found: string[] = [];
  const skip: Record<string, true> = { "node_modules": true, ".git": true, "out": true };
  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (skip[entry.name] === true) continue;
      const path = join(directory, entry.name);
      found.push(relative(root, path) + (entry.isDirectory() ? "/" : ""));
      if (entry.isDirectory()) await walk(path);
    }
  }
  await walk(root);
  return found.sort();
}

describe("a --from run", () => {
  test("prints the table and writes the three files inside --out, nowhere else", async () => {
    const outDir = resolve(ROOT, "out", `cli-test-${process.pid}`);
    const before = await treeOf(ROOT);
    try {
      const options = parseRunOptions(["--from", "fixtures/song", "--out", outDir]);
      const { result, report } = await runSurvey({ options, env: {} });

      // The printed table: one row per syllable, with the time and the confidence.
      expect(report).toContain("song — elevenlabs — 40 syllables, 3 lines, pt, 0.79 min");
      expect(report).toContain("cost: $0.0026");
      // A real answer: the first line's syllables come from the service's own
      // character rows, so "Na" starts where the service heard the "N".
      expect(report).toContain("Na          31.14    31.42  1.00");

      expect(result.files).toHaveLength(3);
      for (const path of result.files) {
        expect(path.startsWith(`${outDir}/`)).toBe(true);
      }
      expect(result.files.map((path) => path.slice(outDir.length + 1)).sort()).toEqual([
        "elevenlabs.clicks.wav",
        "elevenlabs.raw.json",
        "elevenlabs.timing.json",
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
      expect(second.report).toEqual(first.report);
      expect(second.result.timed).toEqual(first.result.timed);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("refuses a saved answer that names no language, unless --language does", async () => {
    const fromDir = resolve(ROOT, "out", `cli-nolang-src-${process.pid}`);
    const outDir = resolve(ROOT, "out", `cli-nolang-${process.pid}`);
    await mkdir(fromDir, { recursive: true });
    try {
      const saved = (await Bun.file(resolve(ROOT, "fixtures/song/elevenlabs.raw.json")).json()) as Record<
        string,
        unknown
      >;
      await Bun.write(
        resolve(fromDir, "elevenlabs.raw.json"),
        JSON.stringify({ ...saved, language: null }),
      );
      await Bun.write(resolve(fromDir, "lyrics.txt"), Bun.file(resolve(ROOT, "fixtures/song/lyrics.txt")));

      let error: unknown;
      try {
        await runSurvey({ options: parseRunOptions(["--from", fromDir, "--out", outDir]), env: {} });
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(UsageError);
      expect((error as Error).message).toContain("--language");
      // The refusal comes before the folder exists, let alone a file in it.
      expect(await readdir(outDir).then(() => "created", () => "absent")).toBe("absent");

      // Naming the language by hand is enough.
      const named = parseRunOptions(["--from", fromDir, "--out", outDir, "--language", "pt"]);
      const { report } = await runSurvey({ options: named, env: {} });
      expect(report).toContain("3 lines, pt,");
    } finally {
      await rm(fromDir, { recursive: true, force: true });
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

  test("carries no service choice: ElevenLabs is the one timer", () => {
    expect("services" in parseRunOptions(["--from", "fixtures/song"])).toBe(false);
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

  test("saves the lyrics it was given, so its own folder replays without them", async () => {
    const liveDir = resolve(ROOT, "out", `cli-live-${process.pid}`);
    const replayDir = resolve(ROOT, "out", `cli-live-replay-${process.pid}`);
    const audioPath = resolve(liveDir, "song.wav");
    const lyricsPath = resolve(liveDir, "words.txt");
    try {
      await mkdir(liveDir, { recursive: true });
      // One second of silence; the length is stated below, so no ffprobe.
      await writeWav(audioPath, new Int16Array(8000), 8000);
      await Bun.write(lyricsPath, "la la\n");

      // The service's answer, without the service: the same document a live run
      // saves, folded the same way.
      const saved = savedElevenLabs("pt", 1, {
        characters: [
          { text: "l", start: 0, end: 0.1 },
          { text: "a", start: 0.1, end: 0.2 },
          { text: " ", start: 0.2, end: 0.25 },
          { text: "l", start: 0.25, end: 0.35 },
          { text: "a", start: 0.35, end: 0.45 },
        ],
        words: [
          { text: "la", start: 0, end: 0.2 },
          { text: " ", start: 0.2, end: 0.25 },
          { text: "la", start: 0.25, end: 0.45 },
        ],
      });
      const timer: LyricTimer = {
        name: "elevenlabs",
        model: "forced-alignment",
        time: async () => elevenLabsTiming(saved, { language: "pt", durationSeconds: 1 }),
      };

      const options = parseRunOptions([
        "--audio", audioPath,
        "--lyrics", lyricsPath,
        "--out", liveDir,
      ]);
      const live = await runSurvey({
        options,
        env: { ELEVENLABS_API_KEY: "test" },
        timer,
        durationSeconds: 1,
      });
      expect(live.result.files.map((file) => basename(file))).toContain("lyrics.txt");

      // No --lyrics this time: the replay finds the file the live run wrote.
      const replay = await runSurvey({
        options: parseRunOptions(["--from", liveDir, "--out", replayDir]),
        env: {},
      });
      expect(replay.result.timed.phrases).toEqual(live.result.timed.phrases);
    } finally {
      await rm(liveDir, { recursive: true, force: true });
      await rm(replayDir, { recursive: true, force: true });
    }
  });
});
