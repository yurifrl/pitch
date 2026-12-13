import { describe, expect, test } from "bun:test";
import { ApiError, createPitchApi, type NewSongRequest } from "../src/api/client";
import { POLL_MS, addSong, type AddDeps, type AddPhase } from "../src/add/add-song";
import { createAddJobs } from "../src/add/jobs";
import { progressOf, statusLine, stepsOf } from "../src/add/steps";
import { memoryFs } from "../src/storage/fs";
import { createLibrary, SONG_FILES } from "../src/storage/library";
import { BASE, KEY, SECRET, fakeServer, instantSleep, job } from "./fakes";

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
    api: createPitchApi({ baseUrl: BASE, secret: SECRET }, server.fetch),
    library,
    now: () => new Date("2026-12-12T10:00:00Z"),
    sleep,
  };
  return { server, fs, library, deps };
}

const start = { kind: "new", request, elevenLabsKey: KEY, title: "Domingo lento" } as const;

describe("adding a song", () => {
  test("polls every 3 s until done, then keeps the song and frees the server", async () => {
    const waits: number[] = [];
    const { server, fs, deps } = setup(async (ms) => void waits.push(ms));
    const phases: AddPhase[] = [];
    const end = await addSong(deps, start, new AbortController().signal, (phase) => phases.push(phase));

    expect(end).toEqual({ kind: "done", id: "job-1", title: "Domingo lento" });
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
    expect([...fs.data.get("job-1")!.keys()]).toContain(SONG_FILES.chart);
    expect(fs.data.get("job-1")!.has(SONG_FILES.job)).toBe(false);
    expect(server.deleted).toEqual(["job-1"]);
  });

  test("a failed job leaves nothing on the phone and carries the server's code", async () => {
    const { server, fs, deps } = setup();
    server.states = [job("fetching"), job("failed", { progress: 0.2, error: { code: "youtube_blocked", message: "m" } })];
    const end = await addSong(deps, start, new AbortController().signal, () => {});
    expect(end).toMatchObject({ kind: "failed", failure: "youtube_blocked" });
    expect(fs.data.size).toBe(0);
    expect(server.deleted).toEqual(["job-1"]);
  });

  test("a cancel stops the poll, deletes the job on the server and the folder", async () => {
    const controller = new AbortController();
    const { server, fs, deps } = setup(async () => controller.abort());
    server.states = [job("timing")];
    const end = await addSong(deps, start, controller.signal, () => {});
    expect(end).toEqual({ kind: "cancelled" });
    expect(fs.data.size).toBe(0);
    expect(server.deleted).toEqual(["job-1"]);
  });

  test("a refused create leaves nothing anywhere", async () => {
    const { deps, fs } = setup();
    deps.api.createSong = async () => {
      throw new ApiError("busy", 429, "full");
    };
    const end = await addSong(deps, start, new AbortController().signal, () => {});
    expect(end).toEqual({ kind: "failed", failure: "busy", job: null });
    expect(fs.data.size).toBe(0);
  });

  test("rides out a short loss of connection, and gives up after about 30 s", async () => {
    let polls = 0;
    const { server, deps } = setup(async () => {
      polls += 1;
      if (polls === 2) server.offline = true;
      if (polls === 4) server.offline = false;
    });
    expect((await addSong(deps, start, new AbortController().signal, () => {})).kind).toBe("done");

    const offline = setup();
    offline.server.states = [job("timing")];
    let sent = false;
    const createSong = offline.deps.api.createSong;
    offline.deps.api.createSong = async (...args) => {
      const id = await createSong(...args);
      sent = true;
      offline.server.offline = true;
      return id;
    };
    const end = await addSong(offline.deps, start, new AbortController().signal, () => {});
    expect(sent).toBe(true);
    expect(end).toMatchObject({ kind: "failed", failure: "network" });
    expect(offline.fs.data.size).toBe(0);
  });

  test("a download that fails removes the half-saved folder", async () => {
    const { server, fs, deps } = setup();
    server.chart = "not json";
    const end = await addSong(deps, start, new AbortController().signal, () => {});
    expect(end).toMatchObject({ kind: "failed", failure: "storage" });
    expect(fs.data.size).toBe(0);
  });

  test("picks a job up again by its id", async () => {
    const { server, deps, library } = setup();
    server.states = [job("pitch"), job("done")];
    await library.begin({ id: "job-1", title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    const end = await addSong(deps, { kind: "resume", id: "job-1" }, new AbortController().signal, () => {});
    expect(end.kind).toBe("done");
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: "job-1" });
  });
});

describe("the songs being added", () => {
  test("survive the screen: a listener sees every phase, and missing settings fail plainly", async () => {
    const { deps } = setup();
    let clock = 0;
    const jobs = createAddJobs(async () => ({ deps, elevenLabsKey: KEY }), () => (clock += 1000));
    const seen: string[] = [];
    jobs.subscribe(() => seen.push(jobs.get("new-1")!.phase.kind));
    const key = jobs.start({ request, title: "Domingo lento" });
    while (jobs.get(key)!.phase.kind !== "done") await new Promise((resolve) => setTimeout(resolve, 1));
    expect(jobs.byId("job-1")!.key).toBe(key);
    expect(seen).toContain("saving");
    expect(stepsOf(jobs.get(key)!.phase, jobs.get(key)!.seen).every((step) => step.state === "done")).toBe(true);

    const missing = createAddJobs(async () => null);
    const other = missing.start({ request, title: "x" });
    while (missing.get(other)!.phase.kind === "sending") await new Promise((resolve) => setTimeout(resolve, 1));
    expect(missing.get(other)!.phase).toEqual({ kind: "failed", failure: "missing_settings", job: null });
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

  test("mark the step a failure stopped on", () => {
    const failed = job("failed", { progress: 0.6, error: { code: "pitch_failed", message: "m" } });
    expect(states({ kind: "failed", failure: "pitch_failed", job: failed })).toEqual(["done", "done", "failed", "waiting"]);
    expect(states({ kind: "failed", failure: "storage", job: job("done") })).toEqual(["done", "done", "done", "failed"]);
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
