import { describe, expect, test } from "bun:test";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parsePitchOptions, runPitch } from "../scripts/pitch-run";
import { UsageError } from "../scripts/errors";

const ROOT = resolve(import.meta.dir, "..");

describe("a --from run", () => {
  test("builds the chart from the saved answer, writes it, and prints the notes", async () => {
    const outDir = resolve(ROOT, "out", `pitch-test-${process.pid}`);
    try {
      const options = parsePitchOptions(["--from", "fixtures/pitch", "--out", outDir]);
      const run = await runPitch({ options, env: {} });

      expect(run.files.map((file) => basename(file))).toEqual(["pitch.raw.json", "chart.json", "guide.wav"]);
      // 440 Hz is A4 and 523.25 Hz is C5, both inside a syllable.
      const notes = run.chart.phrases.flatMap((phrase) =>
        phrase.syllables.map((syllable) => syllable.notes.map((note) => note.midi)),
      );
      expect(notes).toEqual([[69], [72]]);
      expect(run.report).toContain("A4");
      expect(run.report).toContain("C5");
      expect(run.report).toContain("pitch: rmvpe on cpu");
      expect(run.report).toContain("2 syllables, 2 with a note, 2 notes, 201 frames (80 pitched)");

      const saved = (await Bun.file(resolve(outDir, "chart.json")).json()) as { version: number };
      expect(saved.version).toBe(1);
      expect((await Bun.file(resolve(outDir, "guide.wav")).size)).toBeGreaterThan(44);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("keeps the time the saved answer was measured, not the time of the replay", async () => {
    const outDir = resolve(ROOT, "out", `pitch-test-stamp-${process.pid}`);
    try {
      const saved = resolve(ROOT, "fixtures/pitch/pitch.raw.json");
      const options = parsePitchOptions(["--from", "fixtures/pitch", "--out", outDir]);
      const run = await runPitch({ options, env: {} });

      expect(run.chart.provider.builtAt).toBe((await stat(saved)).mtime.toISOString());
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("refuses a saved answer that is not the timing file's song", async () => {
    const fromDir = resolve(ROOT, "out", `pitch-test-dur-src-${process.pid}`);
    const outDir = resolve(ROOT, "out", `pitch-test-dur-${process.pid}`);
    await mkdir(fromDir, { recursive: true });
    try {
      const saved = (await Bun.file(resolve(ROOT, "fixtures/pitch/pitch.raw.json")).json()) as Record<
        string,
        unknown
      >;
      // The timing file was made from 2 s of audio; this answer says 99.
      await Bun.write(resolve(fromDir, "pitch.raw.json"), JSON.stringify({ ...saved, duration: 99 }));
      await Bun.write(
        resolve(fromDir, "elevenlabs.timing.json"),
        Bun.file(resolve(ROOT, "fixtures/pitch/elevenlabs.timing.json")),
      );

      const options = parsePitchOptions(["--from", fromDir, "--out", outDir]);
      const thrown = await runPitch({ options, env: {} }).catch((error: unknown) => error);
      expect(thrown).toBeInstanceOf(UsageError);
      expect((thrown as Error).message).toContain("not the same song");
      // The refusal comes before the folder exists.
      expect(await readdir(outDir).then(() => "created", () => "absent")).toBe("absent");
    } finally {
      await rm(fromDir, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("writes nothing when the timing file is not one", async () => {
    const outDir = resolve(ROOT, "out", `pitch-test-bad-${process.pid}`);
    try {
      const options = { ...parsePitchOptions(["--from", "fixtures/pitch", "--out", outDir]) };
      const broken = { ...options, timingPath: resolve(ROOT, "fixtures/pitch/pitch.raw.json") };
      await expect(runPitch({ options: broken, env: {} })).rejects.toThrow(/timing file/);
      expect(await readdir(outDir).then(() => "created", () => "absent")).toBe("absent");
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});

describe("a live run", () => {
  test("refuses a missing secret before it creates the out folder", async () => {
    const outDir = resolve(ROOT, "out", `pitch-test-live-${process.pid}`);
    const options = parsePitchOptions([
      "--audio", "song.mp3",
      "--timing", "fixtures/pitch/elevenlabs.timing.json",
      "--server", "https://pitch.example",
      "--out", outDir,
    ]);

    const thrown = await runPitch({ options, env: {} }).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(UsageError);
    expect((thrown as Error).message).toContain("PITCH_SECRET");
    expect(await readdir(outDir).then(() => "created", () => "absent")).toBe("absent");
  });
});

describe("parsePitchOptions", () => {
  test("needs a song or a saved folder", () => {
    expect(() => parsePitchOptions([])).toThrow(/--audio <song> to call the service, or --from/);
  });

  test("needs the service URL for a live run", () => {
    expect(() =>
      parsePitchOptions(["--audio", "song.mp3", "--timing", "out/song/elevenlabs.timing.json"]),
    ).toThrow(/--server/);
  });

  test("takes the timing and the answer from the saved folder", () => {
    const options = parsePitchOptions(["--from", "fixtures/pitch", "--out", "out/x"]);
    expect(options.timingPath).toBe(resolve("fixtures/pitch/elevenlabs.timing.json"));
    expect(options.server).toBeNull();
    expect(options.audioPath).toBeNull();
  });

  test("refuses to write into the committed fixtures", () => {
    expect(() => parsePitchOptions(["--from", "fixtures/pitch", "--out", "fixtures/pitch"])).toThrow(
      /inside the committed fixtures/,
    );
  });

  test("refuses a positional argument", () => {
    expect(() => parsePitchOptions(["--from", "fixtures/pitch", "song.mp3"])).toThrow(/unexpected argument/);
  });
});
