import { describe, expect, test } from "bun:test";
import { QueueFullError } from "../server/api/jobs";
import { TimingError } from "../timing/errors";
import type { TimingResult } from "../timing/types";
import { KEY, LIMITS, SONG_URL, chartOf, harness, timerThat } from "./song-fakes";

describe("a full run against fakes", () => {
  test("builds the fixture's chart, note for note", async () => {
    const { jobs, store } = await harness();
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla", title: "La" }, KEY);
    await jobs.idle();

    const view = jobs.get("j1");
    expect(view?.status).toBe("done");
    expect(view?.progress).toBe(1);
    expect(view?.files).toEqual({ video: "/songs/j1/video", chart: "/songs/j1/chart" });

    const chart = chartOf(store, "j1");

    expect(chart.version).toBe(1);
    expect(chart.source).toEqual({ id: "j1", title: "La", duration: 2 });
    expect(chart.language).toBe("pt");
    expect(chart.provider.name).toBe("elevenlabs");
    expect(chart.phrases.map((phrase) => phrase.syllables.map((syllable) => syllable.notes.map((note) => note.midi)))).toEqual([
      [[69]],
      [[72]],
    ]);
  });

  test("the caller's key reaches the timer and nowhere else", async () => {
    const { jobs, keys, logs, store } = await harness();
    jobs.create("j2", { youtubeUrl: SONG_URL, lyrics: "la\nla" }, KEY);
    await jobs.idle();

    expect(keys).toEqual([KEY]);
    const written = [...store.files.values()].map((bytes) => new TextDecoder().decode(bytes));
    expect([...logs, ...written].join("\n")).not.toContain(KEY);
  });

  test("a key the service refuses fails with the code the phone shows", async () => {
    const { jobs, logs, store } = await harness({
      timerFor: () =>
        timerThat(() =>
          Promise.reject(new TimingError("elevenlabs", "HTTP 401 Unauthorized", "invalid api key", 401)),
        ),
    });
    jobs.create("j3", { youtubeUrl: SONG_URL, lyrics: "la\nla" }, KEY);
    await jobs.idle();

    const view = jobs.get("j3");
    expect(view?.status).toBe("failed");
    expect(view?.error).toEqual({
      code: "elevenlabs_key_refused",
      message: "elevenlabs: HTTP 401 Unauthorized\ninvalid api key",
    });
    expect(view?.files).toBeUndefined();
    expect(store.files.size).toBe(0);
    expect(logs).toContain("job j3: failed with elevenlabs_key_refused");
  });

  test("a song past the limit fails as too_long and takes its files away", async () => {
    const { jobs, store } = await harness({
      fetchSong: async () => ({ audioPath: "audio.m4a", title: "Long", duration: 601 }),
    });
    jobs.create("j4", { youtubeUrl: SONG_URL, lyrics: "la\nla" }, KEY);
    await jobs.idle();

    const view = jobs.get("j4");
    expect(view?.status).toBe("failed");
    expect(view?.error?.code).toBe("too_long");
    expect(store.files.size).toBe(0);
  });
});

describe("the queue", () => {
  test("a full queue refuses the next song instead of keeping it waiting", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { jobs } = await harness({
      fetchSong: async () => {
        await gate;
        return { audioPath: "audio.m4a", title: "Held", duration: 2 };
      },
      limits: { ...LIMITS, maxQueued: 1 },
    });

    jobs.create("a", { youtubeUrl: SONG_URL, lyrics: "la\nla" }, KEY);
    jobs.create("b", { youtubeUrl: SONG_URL, lyrics: "la\nla" }, KEY);
    expect(() => jobs.create("c", { youtubeUrl: SONG_URL, lyrics: "la\nla" }, KEY)).toThrow(QueueFullError);

    release();
    await jobs.idle();
    expect(jobs.get("a")?.status).toBe("done");
    expect(jobs.get("b")?.status).toBe("done");
  });

  test("a finished song expires on the clock, files and all", async () => {
    const { jobs, store, at, deps } = await harness();
    jobs.create("j5", { youtubeUrl: SONG_URL, lyrics: "la\nla" }, KEY);
    await jobs.idle();
    expect(store.files.size).toBe(1);

    at(deps.now() + deps.limits.ttlMs);
    await jobs.prune();
    expect(jobs.get("j5")).toBeNull();
    expect(store.files.size).toBe(0);
  });
});
