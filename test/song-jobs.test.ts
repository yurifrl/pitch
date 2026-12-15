import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueueFullError } from "../server/api/jobs";
import { elevenLabsTimer } from "../timing/elevenlabs";
import { TimingError } from "../timing/errors";
import type { LyricTimer, TimerInput, TimingResult } from "../timing/types";
import type { PitchAnswer } from "../pitch/client";
import { KEY, LIMITS, SONG_URL, chartOf, harness, laAlignment, laTiming, timerThat } from "./song-fakes";

describe("a full run against fakes", () => {
  test("builds the fixture's chart, note for note", async () => {
    const { jobs, store } = await harness();
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla", title: "La" });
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

  test("the server's key goes to ElevenLabs and nowhere else", async () => {
    // The real ElevenLabs client, holding the key the way main.ts builds it,
    // posting to a stub that answers like the service: a full run end to end.
    const dir = await mkdtemp(join(tmpdir(), "pitch-key-"));
    try {
      const audioPath = join(dir, "audio.m4a");
      await Bun.write(audioPath, new Uint8Array([1, 2, 3]));
      const sent: Headers[] = [];
      const { jobs, logs, store } = await harness({
        timers: { elevenlabs: elevenLabsTimer({ apiKey: KEY, url: "https://elevenlabs.test/v1/forced-alignment" }) },
        fetchSong: async () => ({ audioPath, title: "Fixture song", duration: 2 }),
        http: async (_url, init) => {
          sent.push(new Headers(init?.headers));
          return Response.json(laAlignment());
        },
      });
      jobs.create("j2", { youtubeUrl: SONG_URL, lyrics: "la\nla", language: "pt" });
      await jobs.idle();

      expect(jobs.get("j2")).toMatchObject({ status: "done" });
      expect(sent.map((headers) => headers.get("xi-api-key"))).toEqual([KEY]);
      const written = [...store.files.values()].map((bytes) => new TextDecoder().decode(bytes));
      expect([...logs, ...written, JSON.stringify(jobs.get("j2"))].join("\n")).not.toContain(KEY);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a key the service refuses fails with the code the phone shows", async () => {
    const { jobs, logs, store } = await harness({
      timers: {
        elevenlabs: timerThat(() =>
          Promise.reject(new TimingError("elevenlabs", "HTTP 401 Unauthorized", "invalid api key", 401)),
        ),
      },
    });
    jobs.create("j3", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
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
    jobs.create("j4", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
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

    jobs.create("a", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    jobs.create("b", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    expect(() => jobs.create("c", { youtubeUrl: SONG_URL, lyrics: "la\nla" })).toThrow(QueueFullError);

    release();
    await jobs.idle();
    expect(jobs.get("a")?.status).toBe("done");
    expect(jobs.get("b")?.status).toBe("done");
  });

  test("a finished song expires on the clock, files and all", async () => {
    const { jobs, store, at, deps } = await harness();
    jobs.create("j5", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();
    expect(store.files.size).toBe(1);

    at(deps.now() + deps.limits.ttlMs);
    await jobs.prune();
    expect(jobs.get("j5")).toBeNull();
    expect(store.files.size).toBe(0);
  });
});

describe("a call that never comes back", () => {
  /** A timer that only settles when the signal the pipeline gave it aborts. */
  function timerOnAbort(seen: { signal?: AbortSignal }): LyricTimer {
    const { promise, reject } = Promise.withResolvers<TimingResult>();
    return {
      name: "elevenlabs",
      model: "forced-alignment",
      time: (input: TimerInput) => {
        seen.signal = input.signal;
        input.signal?.addEventListener("abort", () => reject(new Error("out of time")));
        return promise;
      },
    };
  }

  test("the timing call carries its budget, and the job fails when it runs out", async () => {
    const seen: { signal?: AbortSignal } = {};
    const { jobs } = await harness({
      limits: { ...LIMITS, timingBudgetMs: 5 },
      timers: { elevenlabs: timerOnAbort(seen) },
    });
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(seen.signal?.aborted).toBe(true);
    expect(jobs.get("j1")?.status).toBe("failed");
    expect(jobs.get("j1")?.error?.code).toBe("elevenlabs_failed");
  });

  test("the pitch call carries its budget too, so DELETE-less hangs die there", async () => {
    const seen: { signal?: AbortSignal } = {};
    const { jobs } = await harness({
      limits: { ...LIMITS, pitchBudgetMs: 5 },
      pitch: {
        health: () => Promise.reject(new Error("a run never asks for health")),
        pitch: (_audio, signal) => {
          const { promise, reject } = Promise.withResolvers<PitchAnswer>();
          seen.signal = signal;
          signal?.addEventListener("abort", () => reject(new Error("out of time")));
          return promise;
        },
      },
    });
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(seen.signal?.aborted).toBe(true);
    expect(jobs.get("j1")?.error?.code).toBe("pitch_failed");
  });

  test("a wedged job is failed once its budgets are gone, and the slot is freed", async () => {
    let asked = 0;
    const { jobs } = await harness({
      limits: { ...LIMITS, fetchBudgetMs: 5, timingBudgetMs: 5, pitchBudgetMs: 5 },
      // The first song's timer never answers and ignores its signal; the second
      // one is a normal run, which is what proves the slot came free.
      timers: {
        elevenlabs: {
          name: "elevenlabs",
          model: "forced-alignment",
          time: (): Promise<TimingResult> => {
            asked += 1;
            return asked === 1 ? Promise.withResolvers<TimingResult>().promise : Promise.resolve(laTiming());
          },
        },
      },
    });
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    jobs.create("j2", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    const wedged = jobs.get("j1");
    expect(wedged?.status).toBe("failed");
    expect(wedged?.error?.code).toBe("internal");
    expect(wedged?.error?.message).toContain("budgets");
    expect(jobs.get("j2")?.status).toBe("done");
  });
});
