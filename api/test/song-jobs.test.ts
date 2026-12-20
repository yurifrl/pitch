import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobProgress, type JobView } from "../../shared/src/contract";
import { QueueFullError, STORE_FILES, type Jobs, type PianoMuxer } from "../src/jobs";
import { elevenLabsTimer } from "../src/timing/elevenlabs";
import { TimingError } from "../src/timing/errors";
import type { LyricTimer, TimerInput, TimingResult } from "../src/timing/types";
import { PianoError } from "../src/clients/piano";
import type { PitchAnswer } from "../src/clients/pitch";
import { KEY, LIMITS, PIANO_COVER, SONG_URL, chartOf, fakePiano, fixturePitch, harness, memoryMuxer, laAlignment, laTiming, timerThat } from "./song-fakes";

describe("a full run against fakes", () => {
  test("builds the fixture's chart, note for note", async () => {
    const { jobs, store } = await harness();
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla", title: "La" });
    await jobs.idle();

    const view = jobs.get("j1");
    expect(view?.status).toBe("done");
    expect(view?.progress).toBe(1);
    expect(view?.files).toEqual({ video: "/songs/j1/video", chart: "/songs/j1/chart", piano: "/songs/j1/piano" });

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
    expect([...store.files.keys()].sort()).toEqual(["j5/chart.json", "j5/piano.mp4"]);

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
      limits: { ...LIMITS, fetchBudgetMs: 5, timingBudgetMs: 5, pitchBudgetMs: 5, pianoBudgetMs: 5 },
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

describe("the piano, made inside building", () => {
  test("walks the contract's steps in order, making the piano inside building, and names it once made", async () => {
    let jobs: Jobs | null = null;
    const seen: JobView[] = [];
    const look = (): void => {
      const view = jobs?.get("j1");
      if (view !== null && view !== undefined) seen.push(view);
    };
    const fixture = await fixturePitch();
    const fake = await harness({
      fetchSong: async () => {
        look();
        return { audioPath: "audio.m4a", title: "Fixture song", duration: 2 };
      },
      timers: { elevenlabs: timerThat(async () => (look(), laTiming())) },
      pitch: { ...fixture, pitch: async (audio, signal) => (look(), fixture.pitch(audio, signal)) },
      piano: fakePiano(async () => (look(), PIANO_COVER)),
    });
    jobs = fake.jobs;
    const put = fake.store.put.bind(fake.store);
    fake.store.put = async (id, file, body) => (look(), put(id, file, body));
    look();
    fake.jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    look();
    await fake.jobs.idle();
    look();

    const walked = seen.map((view) => view.status).filter((status, at, all) => all[at - 1] !== status);
    expect(walked).toEqual(["fetching", "timing", "pitch", "building", "done"]);
    // Installed apps check `status` against this exact list and reject a job
    // view with anything else, so a run with a piano may never report more.
    const ORIGINAL = ["queued", "fetching", "timing", "pitch", "building", "done", "failed"];
    for (const view of seen) expect(ORIGINAL).toContain(view.status);
    for (const view of seen) expect(view.progress).toBe(jobProgress(view.status as Parameters<typeof jobProgress>[0]));
    expect(seen.map((view) => view.progress)).toEqual([...seen.map((view) => view.progress)].sort((a, b) => a - b));
    expect(seen.filter((view) => view.status !== "done").every((view) => view.files === undefined)).toBe(true);
    expect(seen.at(-1)?.files).toEqual({ video: "/songs/j1/video", chart: "/songs/j1/chart", piano: "/songs/j1/piano" });
    expect(fake.store.files.get(`j1/${STORE_FILES.piano}`)).toEqual(PIANO_COVER);
    expect(fake.logs).toContain("job j1: playing the song on a piano");
  });

  test("reports only the statuses old apps know, whether the piano is made or not", async () => {
    // Installed apps validate `status` against their own closed copy of this
    // list (client/src/api/client.ts, isJobView) and reject a job view holding any
    // other, which fails the import. So the piano never gets a status of its own.
    const ORIGINAL: readonly string[] = ["queued", "fetching", "timing", "pitch", "building", "done", "failed"];
    for (const outcome of ["made", "refused"] as const) {
      let jobs: Jobs | null = null;
      const seen: string[] = [];
      const fake = await harness({
        piano: fakePiano(async () => {
          seen.push(jobs?.get("j1")?.status ?? "gone");
          if (outcome === "refused") throw new PianoError(503, "piano: the service refused the song (HTTP 503)");
          return PIANO_COVER;
        }),
        muxPiano: async (input) => {
          seen.push(jobs?.get("j1")?.status ?? "gone");
          await memoryMuxer(fake.store)(input);
        },
      });
      jobs = fake.jobs;
      fake.jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
      seen.push(fake.jobs.get("j1")?.status ?? "gone");
      await fake.jobs.idle();
      seen.push(fake.jobs.get("j1")?.status ?? "gone");

      expect(seen.filter((status) => !ORIGINAL.includes(status))).toEqual([]);
      expect(seen.at(-1)).toBe("done");
      expect(seen.slice(1, -1)).toEqual(outcome === "made" ? ["building", "building"] : ["building"]);
    }
  });

  test("sends the piano the same audio the pitch step read", async () => {
    const asked: unknown[] = [];
    const fixture = await fixturePitch();
    const { jobs } = await harness({
      fetchSong: async () => ({ audioPath: "/songs/j1/audio.m4a", title: "Fixture song", duration: 2 }),
      pitch: { ...fixture, pitch: async (audio, signal) => (asked.push(audio), fixture.pitch(audio, signal)) },
      piano: fakePiano(async (audio) => (asked.push(audio), PIANO_COVER)),
    });
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();
    expect(asked).toEqual([{ path: "/songs/j1/audio.m4a" }, { path: "/songs/j1/audio.m4a" }]);
  });

  const failures: Array<[string, () => Promise<Partial<Parameters<typeof harness>[0]>>, string]> = [
    [
      "the service refuses",
      async () => ({ piano: fakePiano(() => Promise.reject(new PianoError(503, "piano: the service refused the song (HTTP 503)", '{"detail":"the piano is busy with another song"}'))) }),
      'no piano: piano: the service refused the song (HTTP 503) | {"detail":"the piano is busy with another song"}',
    ],
    ["the service is down", async () => ({ piano: fakePiano(() => Promise.reject(new TypeError("fetch failed"))) }), "no piano: fetch failed"],
    [
      "ffmpeg fails",
      async () => ({ muxPiano: (() => Promise.reject(new Error("ffmpeg could not lay the piano under the video: boom"))) satisfies PianoMuxer }),
      "no piano: ffmpeg could not lay the piano under the video: boom",
    ],
    ["the muxer writes nothing", async () => ({ muxPiano: (async () => {}) satisfies PianoMuxer }), "no piano: the muxer wrote no file"],
  ];

  for (const [what, deps, line] of failures) {
    test(`a song still ends done, without a piano, when ${what}`, async () => {
      const { jobs, store, logs } = await harness(await deps());
      jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
      await jobs.idle();

      const view = jobs.get("j1");
      expect(view?.status).toBe("done");
      expect(view?.progress).toBe(1);
      expect(view?.error).toBeUndefined();
      expect(view?.files).toEqual({ video: "/songs/j1/video", chart: "/songs/j1/chart" });
      expect(store.files.has(`j1/${STORE_FILES.piano}`)).toBe(false);
      expect(logs.filter((entry) => entry.includes("no piano"))).toEqual([`job j1: ${line}`]);
      expect(logs).toContain("job j1: done, 2 phrases");
    });
  }

  test("a piano that runs out of its budget costs only the piano", async () => {
    const seen: { signal?: AbortSignal } = {};
    const { jobs } = await harness({
      limits: { ...LIMITS, pianoBudgetMs: 5 },
      piano: fakePiano((_audio, signal) => {
        const { promise, reject } = Promise.withResolvers<Uint8Array>();
        seen.signal = signal;
        signal?.addEventListener("abort", () => reject(new Error("out of time")));
        return promise;
      }),
    });
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(seen.signal?.aborted).toBe(true);
    expect(jobs.get("j1")?.status).toBe("done");
    expect(jobs.get("j1")?.files?.piano).toBeUndefined();
  });

  test("a cancel during the piano still stops the song and takes its files", async () => {
    const seen: { signal?: AbortSignal } = {};
    const { jobs, store, logs } = await harness({
      piano: fakePiano((_audio, signal) => {
        const { promise, reject } = Promise.withResolvers<Uint8Array>();
        seen.signal = signal;
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
        queueMicrotask(() => jobs.remove("j1"));
        return promise;
      }),
    });
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(seen.signal?.aborted).toBe(true);
    expect(jobs.get("j1")).toBeNull();
    expect(store.files.size).toBe(0);
    expect(logs.some((entry) => entry.includes("no piano") || entry.includes("done"))).toBe(false);
  });

  test("a cancel that lands while the muxer runs stops the song too", async () => {
    const fake = await harness({
      // The cancel arrives mid-mux, and the muxer still finishes its file.
      muxPiano: async (input) => {
        fake.jobs.remove("j1");
        await memoryMuxer(fake.store)(input);
      },
    });
    fake.jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await fake.jobs.idle();

    expect(fake.jobs.get("j1")).toBeNull();
    expect(fake.store.files.size).toBe(0);
    expect(fake.logs.some((entry) => entry.includes("done"))).toBe(false);
  });

  test("a server with no piano service skips it quietly, and every song still ends done", async () => {
    let muxed = 0;
    const seen: string[] = [];
    const fake = await harness({
      piano: undefined,
      muxPiano: async () => {
        muxed += 1;
      },
    });
    const put = fake.store.put.bind(fake.store);
    fake.store.put = async (id, file, body) => (seen.push(fake.jobs.get(id)?.status ?? "gone"), put(id, file, body));
    expect(fake.jobs.piano).toBe(false);
    fake.jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await fake.jobs.idle();

    const view = fake.jobs.get("j1");
    expect(view?.status).toBe("done");
    expect(view?.files).toEqual({ video: "/songs/j1/video", chart: "/songs/j1/chart" });
    // The chart is still written inside `building`, the step a piano would take.
    expect(seen).toEqual(["building"]);
    expect(muxed).toBe(0);
    expect(fake.store.files.has(`j1/${STORE_FILES.piano}`)).toBe(false);
    // Off is said once, at boot, by main.ts: no job line mentions the piano.
    expect(fake.logs.filter((line) => line.includes("piano"))).toEqual([]);
    expect(fake.logs).toContain("job j1: done, 2 phrases");
  });

  test("a server with a piano service says so", async () => {
    expect((await harness()).jobs.piano).toBe(true);
  });

  test("the watchdog counts the piano's budget", async () => {
    // Every other budget is spent at once; a piano that answers a little later
    // must still find its job alive, because its own budget is part of the sum.
    const { jobs } = await harness({
      limits: { ...LIMITS, fetchBudgetMs: 1, timingBudgetMs: 1, pitchBudgetMs: 1, pianoBudgetMs: 200 },
      piano: fakePiano(async () => {
        await Bun.sleep(30);
        return PIANO_COVER;
      }),
    });
    jobs.create("j1", { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();
    expect(jobs.get("j1")?.status).toBe("done");
    expect(jobs.get("j1")?.files?.piano).toBe("/songs/j1/piano");
  });
});
