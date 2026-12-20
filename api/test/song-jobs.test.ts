import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobProgress, type JobView } from "@shared/contract";
import { QueueFullError, STORE_FILES, type Jobs, type PianoMuxer } from "../src/jobs";
import { elevenLabsTimer } from "../src/timing/elevenlabs";
import { TimingError } from "../src/timing/errors";
import type { LyricTimer, TimerInput, TimingResult } from "../src/timing/types";
import { PianoError } from "../src/clients/piano";
import type { PitchAnswer } from "../src/clients/pitch";
import { DB_READY } from "./song-db";
import {
  KEY,
  LIMITS,
  PIANO_COVER,
  SONG_URL,
  chartOf,
  fakePiano,
  fixturePitch,
  harness,
  memoryMuxer,
  laAlignment,
  laTiming,
  songId,
  timerThat,
} from "./song-fakes";

/** The song most tests make. One id, so an assertion reads as one story. */
const SONG = songId("j1");

describe.skipIf(!DB_READY)("a full run against fakes", () => {
  test("builds the fixture's chart, note for note", async () => {
    const { jobs, songs } = await harness();
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla", title: "La" });
    await jobs.idle();

    const view = await jobs.get(SONG);
    expect(view?.status).toBe("done");
    expect(view?.progress).toBe(1);
    expect(view?.files).toEqual({ video: `/songs/${SONG}/video`, chart: `/songs/${SONG}/chart`, piano: `/songs/${SONG}/piano` });

    const chart = await chartOf(songs, SONG);

    expect(chart.version).toBe(1);
    expect(chart.source).toEqual({ id: SONG, title: "La", duration: 2 });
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
    const id = songId("j2");
    const dir = await mkdtemp(join(tmpdir(), "pitch-key-"));
    try {
      const audioPath = join(dir, "audio.m4a");
      await Bun.write(audioPath, new Uint8Array([1, 2, 3]));
      const sent: Headers[] = [];
      const { jobs, logs, store, songs } = await harness({
        timers: { elevenlabs: elevenLabsTimer({ apiKey: KEY, url: "https://elevenlabs.test/v1/forced-alignment" }) },
        fetchSong: async () => ({ audioPath, title: "Fixture song", duration: 2 }),
        http: async (_url, init) => {
          sent.push(new Headers(init?.headers));
          return Response.json(laAlignment());
        },
      });
      await jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "la\nla", language: "pt" });
      await jobs.idle();

      expect(await jobs.get(id)).toMatchObject({ status: "done" });
      expect(sent.map((headers) => headers.get("xi-api-key"))).toEqual([KEY]);
      // Everything the run left behind, the chart's row included.
      const written = [...store.files.values()].map((bytes) => new TextDecoder().decode(bytes));
      const kept = [...logs, ...written, await songs.chart(id), JSON.stringify(await jobs.get(id))];
      expect(kept.join("\n")).not.toContain(KEY);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a key the service refuses fails with the code the phone shows", async () => {
    const id = songId("j3");
    const { jobs, logs, store } = await harness({
      timers: {
        elevenlabs: timerThat(() =>
          Promise.reject(new TimingError("elevenlabs", "HTTP 401 Unauthorized", "invalid api key", 401)),
        ),
      },
    });
    await jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    const view = await jobs.get(id);
    expect(view?.status).toBe("failed");
    expect(view?.error).toEqual({
      code: "elevenlabs_key_refused",
      message: "elevenlabs: HTTP 401 Unauthorized\ninvalid api key",
    });
    expect(view?.files).toBeUndefined();
    expect(store.files.size).toBe(0);
    expect(logs).toContain(`job ${id}: failed with elevenlabs_key_refused`);
  });

  test("a song past the limit fails as too_long and takes its files away", async () => {
    const id = songId("j4");
    const { jobs, store } = await harness({
      fetchSong: async () => ({ audioPath: "audio.m4a", title: "Long", duration: 601 }),
    });
    await jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    const view = await jobs.get(id);
    expect(view?.status).toBe("failed");
    expect(view?.error?.code).toBe("too_long");
    expect(store.files.size).toBe(0);
  });
});

describe.skipIf(!DB_READY)("the queue", () => {
  test("a full queue refuses the next song instead of keeping it waiting", async () => {
    const [first, second, third] = [songId("a"), songId("b"), songId("c")];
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

    await jobs.create(first, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.create(second, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    expect(jobs.create(third, { youtubeUrl: SONG_URL, lyrics: "la\nla" })).rejects.toThrow(QueueFullError);

    release();
    await jobs.idle();
    expect((await jobs.get(first))?.status).toBe("done");
    expect((await jobs.get(second))?.status).toBe("done");
  });

  test("a finished song expires on the clock, files and all", async () => {
    const id = songId("j5");
    const { jobs, store, at, deps, songs } = await harness();
    await jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();
    // The chart is a column now, so the piano is the only file a faked run writes.
    expect([...store.files.keys()]).toEqual([`${id}/${STORE_FILES.piano}`]);

    at(deps.now() + deps.limits.ttlMs);
    await jobs.prune();
    expect(await jobs.get(id)).toBeNull();
    expect(await songs.get(id)).toBeNull();
    expect(store.files.size).toBe(0);
  });
});

describe.skipIf(!DB_READY)("a call that never comes back", () => {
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
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(seen.signal?.aborted).toBe(true);
    const view = await jobs.get(SONG);
    expect(view?.status).toBe("failed");
    expect(view?.error?.code).toBe("elevenlabs_failed");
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
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(seen.signal?.aborted).toBe(true);
    expect((await jobs.get(SONG))?.error?.code).toBe("pitch_failed");
  });

  test("a wedged job is failed once its budgets are gone, and the slot is freed", async () => {
    const second = songId("j2");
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
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.create(second, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    const wedged = await jobs.get(SONG);
    expect(wedged?.status).toBe("failed");
    expect(wedged?.error?.code).toBe("internal");
    expect(wedged?.error?.message).toContain("budgets");
    expect((await jobs.get(second))?.status).toBe("done");
  });
});

/** A promise to hold a fake on, and the hand that lets it go. */
function gate(): { readonly wait: Promise<void>; readonly open: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { wait: promise, open: () => resolve() };
}

/** The service's own refusal while it plays another song. */
function busy(): PianoError {
  return new PianoError(503, "piano: the service refused the song (HTTP 503)", '{"detail":"the piano is busy with another song"}');
}

describe.skipIf(!DB_READY)("the piano, made after the song is done", () => {
  test("a song is done and singable before its piano exists, and the view says one is coming", async () => {
    const started = gate();
    const release = gate();
    const fake = await harness({
      piano: fakePiano(async () => {
        started.open();
        await release.wait;
        return PIANO_COVER;
      }),
    });
    await fake.jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await started.wait;

    // The piano is playing, and the song is already done with its chart.
    const early = await fake.jobs.get(SONG);
    expect(early).toMatchObject({ status: "done", progress: 1, piano: "coming" });
    expect(early?.files).toEqual({ video: `/songs/${SONG}/video`, chart: `/songs/${SONG}/chart` });
    expect(await fake.songs.chart(SONG)).not.toBeNull();
    expect(await fake.jobs.stat(SONG, "piano")).toBeNull();
    expect(fake.logs).toContain(`job ${SONG}: done, 2 phrases`);

    release.open();
    await fake.jobs.idle();

    // Later it says ready, names the file, and serves it.
    const late = await fake.jobs.get(SONG);
    expect(late).toMatchObject({ status: "done", piano: "ready" });
    expect(late?.files).toEqual({ video: `/songs/${SONG}/video`, chart: `/songs/${SONG}/chart`, piano: `/songs/${SONG}/piano` });
    expect(await fake.jobs.read(SONG, "piano")).toEqual(PIANO_COVER);
    expect(fake.logs).toContain(`job ${SONG}: playing the song on a piano`);
    // The order the log tells: the song first, its piano after.
    expect(fake.logs.indexOf(`job ${SONG}: done, 2 phrases`)).toBeLessThan(fake.logs.indexOf(`job ${SONG}: playing the song on a piano`));
  });

  test("reports only the statuses old apps know, whether the piano is made or not", async () => {
    // Installed apps validate `status` against their own closed copy of this
    // list (client/src/api/client.ts, isJobView) and reject a job view holding any
    // other, which fails the import. So the piano never gets a status of its own.
    const ORIGINAL: readonly string[] = ["queued", "fetching", "timing", "pitch", "building", "done", "failed"];
    for (const outcome of ["made", "refused"] as const) {
      let jobs: Jobs | null = null;
      const seen: JobView[] = [];
      const look = async (): Promise<void> => {
        const view = await jobs?.get(SONG);
        if (view !== null && view !== undefined) seen.push(view);
      };
      const fixture = await fixturePitch();
      const fake = await harness({
        fetchSong: async () => (await look(), { audioPath: "audio.m4a", title: "Fixture song", duration: 2 }),
        timers: { elevenlabs: timerThat(async () => (await look(), laTiming())) },
        pitch: { ...fixture, pitch: async (audio, signal) => (await look(), fixture.pitch(audio, signal)) },
        piano: fakePiano(async () => {
          await look();
          if (outcome === "refused") throw new PianoError(500, "piano: the service refused the song (HTTP 500)");
          return PIANO_COVER;
        }),
        muxPiano: async (input) => {
          await look();
          await memoryMuxer(fake.store)(input);
        },
      });
      jobs = fake.jobs;
      await fake.jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
      await look();
      await fake.jobs.idle();
      await look();

      const walked = seen.map((view) => view.status).filter((status, at, all) => all[at - 1] !== status);
      expect(walked).toEqual(["queued", "fetching", "timing", "pitch", "done"]);
      for (const view of seen) expect(ORIGINAL).toContain(view.status);
      for (const view of seen) expect(view.progress).toBe(jobProgress(view.status as Parameters<typeof jobProgress>[0]));
      expect(seen.filter((view) => view.status !== "done").every((view) => view.files === undefined && view.piano === undefined)).toBe(true);
      // The piano is asked for, and muxed, only once the song is done.
      expect(seen.filter((view) => view.status === "done").map((view) => view.piano)).toEqual(
        outcome === "made" ? ["coming", "coming", "ready"] : ["coming", "none"],
      );
    }
  });

  test("sends the piano the same audio the pitch step read", async () => {
    const asked: unknown[] = [];
    const fixture = await fixturePitch();
    const { jobs } = await harness({
      fetchSong: async () => ({ audioPath: `/songs/${SONG}/audio.m4a`, title: "Fixture song", duration: 2 }),
      pitch: { ...fixture, pitch: async (audio, signal) => (asked.push(audio), fixture.pitch(audio, signal)) },
      piano: fakePiano(async (audio) => (asked.push(audio), PIANO_COVER)),
    });
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();
    expect(asked).toEqual([{ path: `/songs/${SONG}/audio.m4a` }, { path: `/songs/${SONG}/audio.m4a` }]);
  });

  const failures: Array<[string, () => Promise<Partial<Parameters<typeof harness>[0]>>, string]> = [
    [
      "the service refuses",
      async () => ({ piano: fakePiano(() => Promise.reject(new PianoError(422, "piano: the service refused the song (HTTP 422)", '{"detail":"not audio"}'))) }),
      'no piano: piano: the service refused the song (HTTP 422) | {"detail":"not audio"}',
    ],
    ["the service is down", async () => ({ piano: fakePiano(() => Promise.reject(new TypeError("fetch failed"))) }), "no piano: fetch failed"],
    [
      "ffmpeg fails",
      async () => ({ muxPiano: (() => Promise.reject(new Error("ffmpeg could not lay the piano under the video: boom"))) satisfies PianoMuxer }),
      "no piano: ffmpeg could not lay the piano under the video: boom",
    ],
    ["the muxer writes nothing", async () => ({ muxPiano: (async () => {}) satisfies PianoMuxer }), "no piano: the muxer wrote no file"],
    [
      "the service stays busy past the budget",
      async () => ({ limits: { ...LIMITS, pianoBudgetMs: 30 }, piano: fakePiano(() => Promise.reject(busy())) }),
      'no piano: piano: the service refused the song (HTTP 503) | {"detail":"the piano is busy with another song"}',
    ],
  ];

  for (const [what, deps, line] of failures) {
    test(`a song stays done, and says no piano is coming, when ${what}`, async () => {
      const { jobs, store, logs } = await harness(await deps());
      await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
      await jobs.idle();

      const view = await jobs.get(SONG);
      expect(view?.status).toBe("done");
      expect(view?.progress).toBe(1);
      expect(view?.error).toBeUndefined();
      expect(view?.piano).toBe("none");
      expect(view?.files).toEqual({ video: `/songs/${SONG}/video`, chart: `/songs/${SONG}/chart` });
      expect(store.files.has(`${SONG}/${STORE_FILES.piano}`)).toBe(false);
      expect(logs.filter((entry) => entry.includes("no piano"))).toEqual([`job ${SONG}: ${line}`]);
      expect(logs).toContain(`job ${SONG}: done, 2 phrases`);
    });
  }

  test("a busy service is asked again until it is free, and the piano still comes", async () => {
    let asked = 0;
    const { jobs, logs } = await harness({
      piano: fakePiano(async () => {
        asked += 1;
        if (asked < 3) throw busy();
        return PIANO_COVER;
      }),
    });
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(asked).toBe(3);
    expect((await jobs.get(SONG))?.piano).toBe("ready");
    expect(logs.some((entry) => entry.includes("no piano"))).toBe(false);
  });

  test("two songs finishing close together both get a piano, one at a time", async () => {
    const [first, second] = [songId("p1"), songId("p2")];
    let playing = 0;
    let most = 0;
    const { jobs } = await harness({
      // The service as it is: one song at a time, and 503 to a second.
      piano: fakePiano(async () => {
        if (playing > 0) throw busy();
        playing += 1;
        most = Math.max(most, playing);
        await Bun.sleep(20);
        playing -= 1;
        return PIANO_COVER;
      }),
    });
    await jobs.create(first, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.create(second, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(most).toBe(1);
    expect((await jobs.get(first))?.piano).toBe("ready");
    expect((await jobs.get(second))?.piano).toBe("ready");
  });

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
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect(seen.signal?.aborted).toBe(true);
    const view = await jobs.get(SONG);
    expect(view?.status).toBe("done");
    expect(view?.piano).toBe("none");
    expect(view?.files?.piano).toBeUndefined();
  });

  test("a piano that never answers is given up on, and the next song's piano still comes", async () => {
    const second = songId("j2");
    let asked = 0;
    const { jobs, logs } = await harness({
      limits: { ...LIMITS, pianoBudgetMs: 5 },
      // The first cover ignores its signal for good; the second is a normal one.
      piano: fakePiano(() => {
        asked += 1;
        return asked === 1 ? Promise.withResolvers<Uint8Array>().promise : Promise.resolve(PIANO_COVER);
      }),
    });
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.create(second, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();

    expect((await jobs.get(SONG))?.piano).toBe("none");
    expect(logs.filter((entry) => entry.includes("no piano"))).toEqual([`job ${SONG}: no piano: it took longer than its budget allows`]);
    expect((await jobs.get(second))?.piano).toBe("ready");
  });

  test("a delete while the piano plays stops it and leaves nothing", async () => {
    const started = gate();
    const seen: { signal?: AbortSignal } = {};
    const fake = await harness({
      piano: fakePiano((_audio, signal) => {
        seen.signal = signal;
        started.open();
        const { promise, reject } = Promise.withResolvers<Uint8Array>();
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
        return promise;
      }),
    });
    await fake.jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await started.wait;
    // What an old app does at done: save, then DELETE the job.
    expect(await fake.jobs.remove(SONG)).toBe(true);
    await fake.jobs.idle();

    expect(seen.signal?.aborted).toBe(true);
    expect(await fake.jobs.get(SONG)).toBeNull();
    expect(await fake.songs.get(SONG)).toBeNull();
    expect(fake.store.files.size).toBe(0);
    expect(fake.logs.some((entry) => entry.includes("no piano"))).toBe(false);
  });

  test("a delete while a piano that ignores its abort plays still frees the turn for the next song's", async () => {
    const second = songId("j2");
    const started = gate();
    let asked = 0;
    const fake = await harness({
      limits: { ...LIMITS, pianoBudgetMs: 5 },
      // The first cover never answers and never hears its signal; the second is a normal one.
      piano: fakePiano(() => {
        asked += 1;
        if (asked > 1) return Promise.resolve(PIANO_COVER);
        started.open();
        return Promise.withResolvers<Uint8Array>().promise;
      }),
    });
    await fake.jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await started.wait;
    await fake.jobs.remove(SONG);
    await fake.jobs.create(second, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await fake.jobs.idle();

    expect(await fake.jobs.get(SONG)).toBeNull();
    expect((await fake.jobs.get(second))?.piano).toBe("ready");
    // The deleted song's piano is not reported as given up on: it was stopped.
    expect(fake.logs.some((entry) => entry.includes("no piano"))).toBe(false);
  });

  test("a piano file the row does not call ready is not served", async () => {
    const fake = await harness({ muxPiano: async () => {} });
    await fake.jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await fake.jobs.idle();
    // A mux that finished after its watchdog gave up: the file is there, the row says none.
    await fake.store.put(SONG, "piano", "late");
    expect((await fake.jobs.get(SONG))?.piano).toBe("none");
    expect(await fake.jobs.stat(SONG, "piano")).toBeNull();
    expect(await fake.jobs.read(SONG, "piano")).toBeNull();
  });

  test("a delete while the piano waits its turn takes it out of the queue unplayed", async () => {
    const [first, second] = [songId("p1"), songId("p2")];
    const started = gate();
    const release = gate();
    const played: string[] = [];
    const fake = await harness({
      fetchSong: async ({ dir }) => ({ audioPath: `${dir}/audio.m4a`, title: "Fixture song", duration: 2 }),
      piano: fakePiano(async (audio) => {
        played.push("path" in audio ? audio.path : "?");
        started.open();
        await release.wait;
        return PIANO_COVER;
      }),
    });
    await fake.jobs.create(first, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await fake.jobs.create(second, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await started.wait;
    // The first piano holds the service; wait until the second song is done
    // and its piano queued behind it.
    while ((await fake.jobs.get(second))?.status !== "done") await Bun.sleep(1);
    await fake.jobs.remove(second);
    release.open();
    await fake.jobs.idle();

    expect(played).toEqual([`/songs/${first}/audio.m4a`]);
    expect((await fake.jobs.get(first))?.piano).toBe("ready");
    expect(await fake.jobs.get(second)).toBeNull();
    expect([...fake.store.files.keys()]).toEqual([`${first}/${STORE_FILES.piano}`]);
  });

  test("a delete that lands while the muxer runs leaves nothing either", async () => {
    const fake = await harness({
      // The delete arrives mid-mux, and the muxer still finishes its file.
      muxPiano: async (input) => {
        await fake.jobs.remove(SONG);
        await memoryMuxer(fake.store)(input);
      },
    });
    await fake.jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await fake.jobs.idle();

    expect(await fake.jobs.get(SONG)).toBeNull();
    expect(fake.store.files.size).toBe(0);
    expect(fake.logs.some((entry) => entry.includes("no piano"))).toBe(false);
  });

  test("a server with no piano service says none is coming, quietly", async () => {
    let muxed = 0;
    const fake = await harness({
      piano: undefined,
      muxPiano: async () => {
        muxed += 1;
      },
    });
    expect(fake.jobs.piano).toBe(false);
    await fake.jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await fake.jobs.idle();

    const view = await fake.jobs.get(SONG);
    expect(view?.status).toBe("done");
    expect(view?.piano).toBe("none");
    expect(view?.files).toEqual({ video: `/songs/${SONG}/video`, chart: `/songs/${SONG}/chart` });
    expect(await fake.songs.chart(SONG)).not.toBeNull();
    expect(muxed).toBe(0);
    expect(fake.store.files.has(`${SONG}/${STORE_FILES.piano}`)).toBe(false);
    // Off is said once, at boot, by main.ts: no job line mentions the piano.
    expect(fake.logs.filter((line) => line.includes("piano"))).toEqual([]);
    expect(fake.logs).toContain(`job ${SONG}: done, 2 phrases`);
  });

  test("a server with a piano service says so", async () => {
    expect((await harness()).jobs.piano).toBe(true);
  });

  test("the song's watchdog leaves the piano's budget out: the piano no longer holds the song", async () => {
    // The piano takes longer than every song budget put together; were it still
    // part of the song, the watchdog would fail the song under it.
    const { jobs } = await harness({
      limits: { ...LIMITS, fetchBudgetMs: 50, timingBudgetMs: 50, pitchBudgetMs: 50, pianoBudgetMs: 1_000 },
      piano: fakePiano(async () => {
        await Bun.sleep(200);
        return PIANO_COVER;
      }),
    });
    await jobs.create(SONG, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await jobs.idle();
    const view = await jobs.get(SONG);
    expect(view?.status).toBe("done");
    expect(view?.files?.piano).toBe(`/songs/${SONG}/piano`);
  });
});
