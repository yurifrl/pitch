import { describe, expect, test } from "bun:test";
import { ApiError, createPitchApi, type NewSongRequest } from "../src/api/client";
import { PIANO_POLL_MAX_MS, PIANO_WAIT_MS, POLL_MS, addSong, pianoPollMs, type AddDeps, type AddPhase } from "../src/add/add-song";
import { createAddJobs, type AddJobs } from "../src/add/jobs";
import { progressOf, statusLine, stepsOf } from "../src/add/steps";
import { jobProgress } from "@shared/contract";
import { DownloadError, memoryFs } from "../src/storage/fs";
import { createLibrary, SONG_FILES, type PendingDraft } from "../src/storage/library";
import { BASE, JOB, fakeServer, instantSleep, job, sampleChart } from "./fakes";

const request: NewSongRequest = {
  source: { kind: "youtube", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
  lyrics: "Domingo lento",
  language: "pt",
};

function setup(sleep: AddDeps["sleep"] = instantSleep) {
  const server = fakeServer();
  const fs = memoryFs(server.fetch);
  const library = createLibrary(fs, () => new Date("2026-12-12T10:00:00Z"));
  const deps: AddDeps = {
    api: createPitchApi({ baseUrl: BASE }, server.fetch),
    library,
    now: () => new Date("2026-12-12T10:00:00Z"),
    sleep,
    newId: () => JOB,
  };
  return { server, fs, library, deps };
}

const start = { kind: "new", request, title: "Domingo lento" } as const;
const never = () => new AbortController().signal;

/** Waits until `ready` holds, giving the runs in the background their turns. */
async function until(ready: () => boolean): Promise<void> {
  for (let turn = 0; turn < 500 && !ready(); turn += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  expect(ready()).toBe(true);
}

describe("adding a song", () => {
  test("polls every 3 s until done, then keeps the song and frees the server", async () => {
    const waits: number[] = [];
    const { server, fs, deps } = setup(async (ms) => void waits.push(ms));
    const phases: AddPhase[] = [];
    const end = await addSong(deps, start, never(), (phase) => phases.push(phase));

    expect(end).toEqual({ kind: "done", id: JOB, title: "Domingo lento" });
    expect(phases.map((phase) => (phase.kind === "processing" ? phase.job.status : phase.kind))).toEqual([
      "sending",
      "queued",
      "fetching",
      "timing",
      "pitch",
      "building",
      "saving",
      "done",
    ]);
    expect(waits.every((ms) => ms === POLL_MS)).toBe(true);
    expect([...fs.data.get(JOB)!.keys()]).toContain(SONG_FILES.chart);
    expect(fs.data.get(JOB)!.has(SONG_FILES.job)).toBe(false);
    expect(server.deleted).toEqual([JOB]);
  });

  test("keeps the piano version a finished job names, and saves the song without it when it fails to arrive", async () => {
    const withPiano = job("done", { files: { video: `/songs/${JOB}/video`, chart: `/songs/${JOB}/chart`, piano: `/songs/${JOB}/piano` } });
    const ok = setup();
    ok.server.states = [withPiano];
    expect(await addSong(ok.deps, start, never(), () => {})).toMatchObject({ kind: "done" });
    expect(await ok.deps.library.pianoUri(JOB)).toBe(`memory://songs/${JOB}/${SONG_FILES.piano}`);

    const broken = setup();
    broken.server.states = [withPiano];
    broken.server.pianoStatus = 500;
    expect(await addSong(broken.deps, start, never(), () => {})).toMatchObject({ kind: "done" });
    expect(await broken.deps.library.pianoUri(JOB)).toBeNull();
    expect((await broken.deps.library.list())[0]).toMatchObject({ kind: "ready", id: JOB });
  });

  test("a failed job leaves nothing on the phone and carries the server's code", async () => {
    const { server, fs, deps } = setup();
    server.states = [job("fetching"), job("failed", { progress: 0.2, error: { code: "youtube_blocked", message: "m" } })];
    const end = await addSong(deps, start, never(), () => {});
    expect(end).toMatchObject({ kind: "failed", failure: "youtube_blocked" });
    expect(fs.data.size).toBe(0);
    expect(server.deleted).toEqual([JOB]);
  });

  test("a job the server no longer has ends, and leaves nothing behind", async () => {
    const { server, fs, deps, library } = setup();
    await library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    deps.api.job = async () => {
      throw new ApiError("not_found", 404, "no such song");
    };
    const end = await addSong(deps, { kind: "resume", id: JOB }, never(), () => {});
    expect(end).toMatchObject({ kind: "failed", failure: "not_found" });
    expect(fs.data.size).toBe(0);
    expect(server.deleted).toEqual([JOB]);
  });

  test("a cancel stops the poll, deletes the job on the server and the folder", async () => {
    const controller = new AbortController();
    const { server, fs, deps } = setup(async () => controller.abort());
    server.states = [job("timing")];
    const end = await addSong(deps, start, controller.signal, () => {});
    expect(end).toEqual({ kind: "cancelled" });
    expect(fs.data.size).toBe(0);
    expect(server.deleted).toEqual([JOB]);
  });

  test("a refused create leaves nothing anywhere", async () => {
    const { deps, fs } = setup();
    deps.api.createSong = async () => {
      throw new ApiError("busy", 429, "full");
    };
    const end = await addSong(deps, start, never(), () => {});
    expect(end).toEqual({ kind: "failed", failure: "busy", job: null });
    expect(fs.data.size).toBe(0);
  });

  test("rides out a short loss of connection, and after about 30 s pauses, keeping everything", async () => {
    let polls = 0;
    const { server, deps } = setup(async () => {
      polls += 1;
      if (polls === 2) server.offline = true;
      if (polls === 4) server.offline = false;
    });
    expect((await addSong(deps, start, never(), () => {})).kind).toBe("done");

    const offline = setup();
    offline.server.states = [job("timing")];
    const createSong = offline.deps.api.createSong;
    offline.deps.api.createSong = async (...args) => {
      const id = await createSong(...args);
      offline.server.offline = true;
      return id;
    };
    const end = await addSong(offline.deps, start, never(), () => {});
    expect(end).toMatchObject({ kind: "paused", failure: "network" });
    // The paid-for job is still the phone's to pick up: job.json kept, nothing deleted on the server.
    expect(await offline.fs.read(JOB, SONG_FILES.job)).not.toBeNull();
    expect((await offline.library.list())[0]).toMatchObject({ kind: "pending", id: JOB });
    expect((await offline.library.list())[0]).not.toHaveProperty("abandon");
    expect(offline.server.deleted).toEqual([]);
  });

  test("a download cut off (iOS suspending the app) pauses, and the next run finishes the song", async () => {
    const { server, fs, deps, library } = setup();
    const download = fs.download;
    let cut = true;
    fs.download = async (...args) => {
      if (cut) throw new (await import("../src/storage/fs")).DownloadError("network", null, "the connection was lost");
      return download(...args);
    };
    const paused = await addSong(deps, start, never(), () => {});
    expect(paused).toMatchObject({ kind: "paused", failure: "network", job: { status: "done" } });
    expect(server.deleted).toEqual([]);
    expect(await fs.read(JOB, SONG_FILES.job)).not.toBeNull();

    cut = false;
    expect(await addSong(deps, { kind: "resume", id: JOB }, never(), () => {})).toMatchObject({ kind: "done", id: JOB });
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: JOB });
  });

  test("a chart that arrives damaged pauses and keeps the job", async () => {
    const { server, fs, deps } = setup();
    server.chart = "not json";
    const end = await addSong(deps, start, never(), () => {});
    expect(end).toMatchObject({ kind: "paused", failure: "bad_answer" });
    expect(await fs.read(JOB, SONG_FILES.job)).not.toBeNull();
    expect(server.deleted).toEqual([]);
  });

  test("a chart of a newer version says the app needs an update, and keeps the job everywhere", async () => {
    const { server, fs, deps } = setup();
    server.chart = JSON.stringify({ ...sampleChart(), version: 2 });
    const end = await addSong(deps, start, never(), () => {});
    expect(end).toMatchObject({ kind: "failed", failure: "app_outdated" });
    expect(await fs.read(JOB, SONG_FILES.job)).not.toBeNull();
    expect(server.deleted).toEqual([]);
  });

  test("a cancel during the save is not ignored: the song goes on both sides", async () => {
    const controller = new AbortController();
    const { server, fs, deps } = setup();
    const download = fs.download;
    fs.download = async (folder, name, url, signal) => {
      expect(signal).toBe(controller.signal);
      controller.abort();
      return download(folder, name, url, signal);
    };
    const end = await addSong(deps, start, controller.signal, () => {});
    expect(end).toEqual({ kind: "cancelled" });
    expect(fs.data.size).toBe(0);
    expect(server.deleted).toEqual([JOB]);
  });

  test("marks the job before the upload leaves, proposing its id and passing the cancel", async () => {
    const { deps, library } = setup();
    const controller = new AbortController();
    const seen: { abandon: unknown; id: unknown; signal: unknown }[] = [];
    const createSong = deps.api.createSong;
    deps.api.createSong = async (req, options) => {
      const [marked] = await library.list();
      seen.push({ abandon: marked?.kind === "pending" ? marked.abandon : undefined, id: options?.id, signal: options?.signal });
      return createSong(req, options);
    };
    await addSong(deps, start, controller.signal, () => {});
    expect(seen).toEqual([{ abandon: true, id: JOB, signal: controller.signal }]);
  });

  test("a send whose answer never came, with the server out of reach, is left marked for the next start", async () => {
    const { server, deps, library } = setup();
    deps.api.createSong = async () => {
      server.offline = true;
      throw new ApiError("network", null, "the connection was lost");
    };
    const end = await addSong(deps, start, never(), () => {});
    expect(end).toEqual({ kind: "failed", failure: "network", job: null });
    expect(await library.list()).toEqual([expect.objectContaining({ kind: "pending", id: JOB, abandon: true })]);
  });

  test("deletes the picker's cache copy once the file is sent, or refused", async () => {
    for (const refuse of [false, true]) {
      const { deps } = setup();
      let released = 0;
      const file = { name: "song.mp3", size: 10, part: new Blob([new Uint8Array(10)]), release: async () => void (released += 1) };
      if (refuse) {
        deps.api.createSong = async () => {
          throw new ApiError("bad_request", 400, "no");
        };
      }
      await addSong(deps, { ...start, request: { ...request, source: { kind: "file", file } } }, never(), () => {});
      expect(released).toBe(1);
    }
  });

  test("follows a server that chose its own id", async () => {
    const { deps, fs } = setup();
    deps.api.createSong = async () => JOB;
    const end = await addSong({ ...deps, newId: () => "mInePr0p0sd" }, start, never(), () => {});
    expect(end).toMatchObject({ kind: "done", id: JOB });
    expect([...fs.data.keys()]).toEqual([JOB]);
  });

  test("a mismatch keeps the draft and the folder for the prefilled form, and shows the model's reason", async () => {
    const draft: PendingDraft = {
      source: "youtube",
      url: request.source.kind === "youtube" ? request.source.url : "",
      lyrics: "Domingo lento",
      language: "pt",
      title: "Domingo lento",
      artist: "Artista",
      song: { title: "Outra", artist: "Artista", album: null, durationSeconds: 200 },
      candidates: [],
      selectedCandidateId: null,
      remainingChecks: 2,
      lyricsCheckOverride: false,
    };
    const { server, fs, deps, library } = setup();
    server.states = [
      job("fetching"),
      job("failed", {
        progress: 0.2,
        error: { code: "lyrics_mismatch", message: "a letra não é dessa música", remainingChecks: 2 },
      }),
    ];
    const end = await addSong(deps, { ...start, draft }, never(), () => {});
    expect(end).toMatchObject({
      kind: "failed",
      failure: "lyrics_mismatch",
      message: "a letra não é dessa música",
      remainingChecks: 2,
      draft,
    });
    expect(fs.data.get(JOB)?.has(SONG_FILES.job)).toBe(true);
    expect(await library.list()).toEqual([
      expect.objectContaining({ kind: "pending", id: JOB, failed: true, draft }),
    ]);
    expect(server.deleted).toEqual([]);
  });

  test("a create refusal keeps the draft when there is one, and normalizes an unknown job error", async () => {
    const draft: PendingDraft = {
      source: "youtube",
      url: request.source.kind === "youtube" ? request.source.url : "",
      lyrics: "l",
      language: "pt",
      title: "Domingo lento",
      artist: "",
      song: null,
      candidates: [],
      selectedCandidateId: null,
      remainingChecks: 0,
      lyricsCheckOverride: false,
    };
    const refused = setup();
    refused.deps.api.createSong = async () => {
      throw new ApiError("lyrics_check_limit", 400, "no tries left", 0);
    };
    const end = await addSong(refused.deps, { ...start, draft }, never(), () => {});
    expect(end).toMatchObject({ kind: "failed", failure: "lyrics_check_limit", remainingChecks: 0, draft });
    expect(refused.fs.data.get(JOB)?.has(SONG_FILES.job)).toBe(true);
    expect(await refused.library.list()).toEqual([
      expect.objectContaining({ kind: "pending", id: JOB, failed: true, draft }),
    ]);

    const unknown = setup();
    unknown.server.states = [job("failed", { progress: 0.2, error: { code: "future_code" as never, message: "?" } })];
    expect(await addSong(unknown.deps, start, never(), () => {})).toMatchObject({ kind: "failed", failure: "internal" });
  });

  test("a resumed job that fails keeps the draft it was sent with", async () => {
    const draft: PendingDraft = {
      source: "youtube",
      url: request.source.kind === "youtube" ? request.source.url : "",
      lyrics: "Domingo lento",
      language: "pt",
      title: "Domingo lento",
      artist: "Artista",
      song: null,
      candidates: [],
      selectedCandidateId: null,
      remainingChecks: 2,
      lyricsCheckOverride: false,
    };
    const { server, deps, library } = setup();
    server.states = [
      job("fetching"),
      job("failed", {
        progress: 0.2,
        error: { code: "lyrics_mismatch", message: "outra letra", remainingChecks: 1 },
      }),
    ];
    await library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z", draft });
    const end = await addSong(deps, { kind: "resume", id: JOB, draft }, never(), () => {});
    expect(end).toMatchObject({ kind: "failed", failure: "lyrics_mismatch", remainingChecks: 1, draft });
    expect((await library.list())[0]).toMatchObject({ kind: "pending", failed: true, draft });
  });

  test("picks a job up again by its id", async () => {
    const { server, deps, library } = setup();
    server.states = [job("pitch"), job("done")];
    await library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    const end = await addSong(deps, { kind: "resume", id: JOB }, never(), () => {});
    expect(end.kind).toBe("done");
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: JOB });
  });
});

/** The job at done, its piano coming, ready (named in `files`), or not coming. */
function doneWith(piano: "coming" | "ready" | "none") {
  const files = { video: `/songs/${JOB}/video`, chart: `/songs/${JOB}/chart`, ...(piano === "ready" ? { piano: `/songs/${JOB}/piano` } : {}) };
  return job("done", { files, piano });
}

describe("a song whose piano comes after it", () => {
  test("is saved and singable at done, and its piano is fetched later, the server freed only then", async () => {
    const { server, fs, deps, library } = setup();
    server.states = [job("building"), doneWith("coming"), doneWith("coming"), doneWith("ready")];
    const atDone: { chart: boolean; piano: boolean; deleted: number }[] = [];
    const phases: AddPhase[] = [];
    const end = await addSong(deps, start, never(), (phase) => {
      phases.push(phase);
      if (phase.kind === "done" && phase.pianoComing === true) {
        const folder = fs.data.get(JOB)!;
        atDone.push({ chart: folder.has(SONG_FILES.chart), piano: folder.has(SONG_FILES.piano), deleted: server.deleted.length });
      }
    });

    // At done: the song is complete on the phone, with no piano yet, and the job is kept.
    expect(atDone).toEqual([{ chart: true, piano: false, deleted: 0 }]);
    expect(phases.filter((phase) => phase.kind === "done")).toEqual([
      { kind: "done", id: JOB, title: "Domingo lento", pianoComing: true },
      { kind: "done", id: JOB, title: "Domingo lento" },
    ]);
    expect(end).toEqual({ kind: "done", id: JOB, title: "Domingo lento" });
    // Later: the piano is in the folder, the job is forgotten on both sides.
    expect(await library.pianoUri(JOB)).toBe(`memory://songs/${JOB}/${SONG_FILES.piano}`);
    expect(fs.data.get(JOB)!.has(SONG_FILES.job)).toBe(false);
    expect((await library.list())[0]).toEqual(expect.not.objectContaining({ pianoComing: true }));
    expect(server.deleted).toEqual([JOB]);
  });

  test("a piano that will not come frees the server and leaves the song as it is", async () => {
    const { server, fs, deps, library } = setup();
    server.states = [doneWith("coming"), doneWith("none")];
    expect(await addSong(deps, start, never(), () => {})).toEqual({ kind: "done", id: JOB, title: "Domingo lento" });
    expect(await library.pianoUri(JOB)).toBeNull();
    expect(fs.data.get(JOB)!.has(SONG_FILES.job)).toBe(false);
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: JOB });
    expect(server.deleted).toEqual([JOB]);
  });

  test("a piano download that fails never harms the song: it waits for the next try, or gives up on a 404", async () => {
    const { server, fs, deps, library } = setup();
    server.states = [doneWith("ready")];
    // Saved while the piano was still coming.
    await library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    await library.save(JOB, { video: `${BASE}/songs/${JOB}/video`, chart: `${BASE}/songs/${JOB}/chart` }, undefined, true);
    const saved = [...fs.data.get(JOB)!.keys()].sort();

    // The download is cut off halfway, as iOS does to an app it suspends.
    const download = fs.download;
    fs.download = async (folder, name, url, signal) => {
      await download(folder, name, url, signal);
      if (name === SONG_FILES.piano) throw new DownloadError("network", null, "the connection was lost");
    };
    const piano = { kind: "piano", id: JOB, title: "Domingo lento" } as const;
    expect(await addSong(deps, piano, never(), () => {})).toEqual({ kind: "done", id: JOB, title: "Domingo lento", pianoComing: true });
    expect([...fs.data.get(JOB)!.keys()].sort()).toEqual(saved);
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: JOB, pianoComing: true });
    expect(server.deleted).toEqual([]);

    fs.download = download;
    server.pianoStatus = 404;
    expect(await addSong(deps, piano, never(), () => {})).toEqual({ kind: "done", id: JOB, title: "Domingo lento" });
    expect(await library.pianoUri(JOB)).toBeNull();
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: JOB });
    expect((await library.list())[0]).not.toHaveProperty("pianoComing");
    expect(server.deleted).toEqual([JOB]);
  });

  test("asks at the normal pace for two minutes, then slower and slower, never slower than every 30 s", () => {
    expect(pianoPollMs(0)).toBe(POLL_MS);
    expect(pianoPollMs(119_999)).toBe(POLL_MS);
    expect(pianoPollMs(121_000)).toBe(2 * POLL_MS);
    expect(pianoPollMs(181_000)).toBe(4 * POLL_MS);
    expect(pianoPollMs(241_000)).toBe(8 * POLL_MS);
    expect(pianoPollMs(301_000)).toBe(PIANO_POLL_MAX_MS);
    expect(pianoPollMs(PIANO_WAIT_MS)).toBe(PIANO_POLL_MAX_MS);
  });

  test("a piano that keeps coming is waited for about 20 minutes, slowing down, then left marked for the next sync", async () => {
    const { server, fs, deps, library } = setup();
    server.states = [doneWith("coming")];
    await library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    await library.save(JOB, { video: `${BASE}/songs/${JOB}/video`, chart: `${BASE}/songs/${JOB}/chart` }, undefined, true);
    // A fake clock the sleep moves on: the whole wait runs at once.
    let clock = Date.parse("2026-12-12T10:00:00Z");
    const waits: number[] = [];
    const timed: AddDeps = {
      ...deps,
      now: () => new Date(clock),
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    };

    const end = await addSong(timed, { kind: "piano", id: JOB, title: "Domingo lento" }, never(), () => {});

    expect(end).toEqual({ kind: "done", id: JOB, title: "Domingo lento", pianoComing: true });
    expect(waits.slice(0, 40).every((ms) => ms === POLL_MS)).toBe(true);
    expect(waits.at(-1)).toBe(PIANO_POLL_MAX_MS);
    expect([...waits].sort((a, b) => a - b)).toEqual(waits);
    const spent = waits.reduce((sum, ms) => sum + ms, 0);
    expect(spent).toBeGreaterThanOrEqual(PIANO_WAIT_MS);
    expect(spent).toBeLessThan(PIANO_WAIT_MS + PIANO_POLL_MAX_MS);
    // Far fewer asks than a 3 s poll would make in 20 minutes (400).
    expect(waits.length).toBeLessThan(100);
    // Stopped, not given up: the mark stays and the server keeps the job.
    expect(fs.data.get(JOB)!.has(SONG_FILES.job)).toBe(true);
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: JOB, pianoComing: true });
    expect(server.deleted).toEqual([]);
  });

  test("an older server that says nothing of the piano is followed as before", async () => {
    const { server, fs, deps, library } = setup();
    // No `piano` field: what `files` names at done is all there is.
    server.states = [job("building"), job("done", { files: { video: `/songs/${JOB}/video`, chart: `/songs/${JOB}/chart`, piano: `/songs/${JOB}/piano` } })];
    const phases: AddPhase[] = [];
    expect(await addSong(deps, start, never(), (phase) => phases.push(phase))).toEqual({ kind: "done", id: JOB, title: "Domingo lento" });
    expect(phases.some((phase) => phase.kind === "done" && phase.pianoComing === true)).toBe(false);
    expect(await library.pianoUri(JOB)).not.toBeNull();
    expect(fs.data.get(JOB)!.has(SONG_FILES.job)).toBe(false);
    expect(server.deleted).toEqual([JOB]);
    // One poll past building, and none after done.
    expect(server.seen.filter((seen) => seen.method === "GET" && seen.url === `${BASE}/songs/${JOB}`)).toHaveLength(2);
  });
});

describe("the songs being added", () => {
  function jobsWith(ctx: ReturnType<typeof setup>, ready: { value: boolean }): AddJobs {
    let clock = 0;
    return createAddJobs(
      ctx.library,
      async () => {
        if (!ready.value) throw new Error("the settings could not be read");
        return ctx.deps;
      },
      () => (clock += 1000),
    );
  }

  test("survive the screen: a listener sees every phase", async () => {
    const ctx = setup();
    const jobs = jobsWith(ctx, { value: true });
    const seen: string[] = [];
    jobs.subscribe(() => seen.push(jobs.get("new-1")!.phase.kind));
    const key = jobs.start({ request, title: "Domingo lento" });
    await until(() => jobs.get(key)!.phase.kind === "done");
    expect(jobs.byId(JOB)!.key).toBe(key);
    expect(seen).toContain("saving");
    expect(stepsOf(jobs.get(key)!.phase, jobs.get(key)!.seen).every((step) => step.state === "done")).toBe(true);
  });

  test("settings that cannot be read pause a song, and saving them lets it go on", async () => {
    const ctx = setup();
    const ready = { value: false };
    const jobs = jobsWith(ctx, ready);
    const key = jobs.start({ request, title: "x" });
    await until(() => jobs.get(key)!.phase.kind === "paused");
    expect(jobs.get(key)!.phase).toEqual({ kind: "paused", failure: "settings_unreadable", job: null });

    ready.value = true;
    await jobs.sync();
    await until(() => jobs.get(key)!.phase.kind === "done");
  });

  test("a song pending at launch while the settings cannot be read is picked up once they are saved", async () => {
    const ctx = setup();
    await ctx.library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    const ready = { value: false };
    const jobs = jobsWith(ctx, ready);
    await jobs.sync();
    await until(() => jobs.byId(JOB)?.phase.kind === "paused");
    ready.value = true;
    await jobs.sync();
    await until(() => jobs.byId(JOB)?.phase.kind === "done");
    expect((await ctx.library.list())[0]).toMatchObject({ kind: "ready", id: JOB });
  });

  test("a paused song is tried again on sync, and finishes", async () => {
    const ctx = setup();
    const jobs = jobsWith(ctx, { value: true });
    const getJob = ctx.deps.api.job;
    let offline = true;
    ctx.deps.api.job = async (id) => {
      if (offline) throw new ApiError("bad_answer", 502, "proxy page");
      return getJob(id);
    };
    const key = jobs.start({ request, title: "Domingo lento" });
    await until(() => jobs.get(key)!.phase.kind === "paused");
    expect(ctx.server.deleted).toEqual([]);
    offline = false;
    await jobs.sync();
    await until(() => jobs.get(key)!.phase.kind === "done");
  });

  test("deleting a pending song nothing is running for removes its folder and cancels the server job", async () => {
    const ctx = setup();
    await ctx.library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    const jobs = jobsWith(ctx, { value: true });
    const before = jobs.finishedCount();
    jobs.cancelId(JOB, "Domingo lento");
    await until(() => jobs.finishedCount() > before);
    expect(ctx.fs.data.size).toBe(0);
    expect(ctx.server.deleted).toEqual([JOB]);
  });

  test("cancelling a paused song deletes it on both sides", async () => {
    const ctx = setup();
    const jobs = jobsWith(ctx, { value: true });
    ctx.deps.api.job = async () => {
      throw new ApiError("busy", 429, "later");
    };
    const key = jobs.start({ request, title: "Domingo lento" });
    await until(() => jobs.get(key)!.phase.kind === "paused");
    const before = jobs.finishedCount();
    jobs.cancel(key);
    expect(jobs.get(key)!.phase.kind).toBe("cancelled");
    await until(() => jobs.finishedCount() > before);
    expect(ctx.fs.data.size).toBe(0);
    expect(ctx.server.deleted).toEqual([JOB]);
  });

  test("a saved song's piano is waited for after the app restarts, and the song list sees the song at once", async () => {
    const ctx = setup();
    ctx.server.states = [doneWith("coming")];
    // The first launch: the song is saved, then the app is killed while it waits.
    const frozen = createAddJobs(ctx.library, async () => ({ ...ctx.deps, sleep: () => new Promise<void>(() => {}) }));
    const before = frozen.finishedCount();
    const key = frozen.start({ request, title: "Domingo lento" });
    await until(() => frozen.get(key)?.phase.kind === "done");
    expect(frozen.get(key)!.phase).toMatchObject({ pianoComing: true });
    // The list is told the folders changed at done, not only when the run ends.
    expect(frozen.finishedCount()).toBeGreaterThan(before);
    // Cancelling a saved song is not deleting it.
    frozen.cancel(key);
    expect(frozen.get(key)!.phase).toMatchObject({ kind: "done", pianoComing: true });
    expect(ctx.server.deleted).toEqual([]);

    // The next launch: a new store over the same folders, and the piano is ready.
    ctx.server.states = [doneWith("ready")];
    const library = createLibrary(ctx.fs, () => new Date("2026-12-12T11:00:00Z"));
    const jobs = createAddJobs(library, async () => ({ ...ctx.deps, library }));
    await jobs.sync();
    await until(() => jobs.byId(JOB)?.phase.kind === "done" && !("pianoComing" in jobs.byId(JOB)!.phase));
    expect(await library.pianoUri(JOB)).not.toBeNull();
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: JOB });
    expect(ctx.server.deleted).toEqual([JOB]);
  });

  test("a song killed mid-upload is found at the next start and cancelled on the server", async () => {
    const ctx = setup();
    await ctx.library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z", abandon: true });
    const jobs = jobsWith(ctx, { value: true });
    await jobs.sync();
    await until(() => ctx.fs.data.size === 0);
    expect(ctx.server.deleted).toEqual([JOB]);
  });
});

describe("the steps on screen", () => {
  const states = (phase: AddPhase) => stepsOf(phase).map((step) => step.state);

  test("walk the four steps in order", () => {
    expect(states({ kind: "sending" })).toEqual(["active", "waiting", "waiting", "waiting"]);
    expect(stepsOf({ kind: "processing", job: job("queued") })[0]!.detail).toBe("Na fila do servidor");
    expect(states({ kind: "processing", job: job("timing") })).toEqual(["done", "active", "waiting", "waiting"]);
    expect(states({ kind: "saving", job: job("done") })).toEqual(["done", "done", "done", "active"]);
    expect(states({ kind: "done", id: "x", title: "t" })).toEqual(["done", "done", "done", "done"]);
  });

  test("say the last step puts the lyrics and the notes together; the piano comes after", () => {
    expect(stepsOf({ kind: "processing", job: job("building") })[3]).toMatchObject({
      status: "building",
      detail: "Juntando letra e notas",
      state: "active",
    });
    const waiting: AddPhase = { kind: "done", id: JOB, title: "t", pianoComing: true };
    expect(states(waiting)).toEqual(["done", "done", "done", "done"]);
    expect(statusLine(waiting)).toBe("pronta · piano a caminho…");
    expect(statusLine({ kind: "done", id: JOB, title: "t" })).toBe("pronta");
  });

  test("mark the step a failure stopped on", () => {
    const failed = job("failed", { progress: jobProgress("pitch"), error: { code: "pitch_failed", message: "m" } });
    expect(states({ kind: "failed", failure: "pitch_failed", job: failed })).toEqual(["done", "done", "failed", "waiting"]);
    expect(states({ kind: "failed", failure: "storage", job: job("done") })).toEqual(["done", "done", "done", "failed"]);
  });

  test("show a pause where it happened, without calling it a failure", () => {
    const steps = stepsOf({ kind: "paused", failure: "network", job: job("pitch") });
    expect(steps.map((step) => step.state)).toEqual(["done", "done", "waiting", "waiting"]);
    expect(steps[2]!.detail).toBe("Pausado: continua sozinho");
    expect(statusLine({ kind: "paused", failure: "network", job: null })).toBe("pausada · continua quando a conexão voltar");
    expect(statusLine({ kind: "paused", failure: "settings_unreadable", job: null })).toBe("pausada · confira os Ajustes");
    expect(progressOf({ kind: "paused", failure: "network", job: job("done") })).toBe(0.9);
  });

  test("say how long a finished step took", () => {
    const steps = stepsOf({ kind: "processing", job: job("timing") }, { fetching: 1000, timing: 15_000 });
    expect(steps[0]!.detail).toBe("Pronto em 14 s");
  });

  test("give the song list one line and a bar", () => {
    expect(statusLine({ kind: "processing", job: job("timing") })).toBe("processando · alinhando a letra…");
    expect(progressOf({ kind: "processing", job: job("pitch") })).toBeCloseTo(0.54);
    expect(progressOf({ kind: "saving", job: job("done") })).toBe(0.9);
  });
});
