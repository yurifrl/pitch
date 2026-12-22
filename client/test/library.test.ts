import { describe, expect, test } from "bun:test";
import { ChartVersionError, createLibrary, parseChart, summarize, SONG_FILES, type PendingDraft } from "../src/storage/library";
import { DownloadError, memoryFs } from "../src/storage/fs";
import { BASE, JOB, fakeServer, jobId, sampleChart } from "./fakes";

const files = {
  video: `${BASE}/songs/${JOB}/video`,
  chart: `${BASE}/songs/${JOB}/chart`,
};

const [A, B, P, HALF] = [1, 2, 3, 4].map(jobId) as [string, string, string, string];

const at = (iso: string) => () => new Date(iso);

describe("the song library", () => {
  test("saves a song as a folder, chart.json written last, job.json gone", async () => {
    const server = fakeServer();
    const fs = memoryFs(server.fetch);
    const writes: string[] = [];
    const write = fs.write;
    fs.write = async (folder, name, text) => {
      writes.push(name);
      return write(folder, name, text);
    };
    const library = createLibrary(fs, at("2026-12-12T10:00:00Z"));
    await library.begin({ id: JOB, title: "typed", startedAt: "2026-12-12T09:58:00Z" });
    const meta = await library.save(JOB, files);

    expect(writes.at(-1)).toBe(SONG_FILES.chart);
    expect([...fs.data.get(JOB)!.keys()].sort()).toEqual([SONG_FILES.chart, SONG_FILES.meta, SONG_FILES.video].sort());
    expect(meta).toMatchObject({ title: "Domingo lento", duration: 228, unsure: 2, bestScore: null, lastSungAt: null, octaveShift: 0 });
    expect(await library.chart(JOB)).toEqual(sampleChart());
  });

  test("keeps the score beside the chart, never in it", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.save(JOB, files);
    const chartBefore = await fs.read(JOB, SONG_FILES.chart);

    expect(await library.recordScore(JOB, 71.6, new Date("2026-12-12T20:00:00Z"))).toBe(true);
    expect(await library.recordScore(JOB, 60, new Date("2026-12-13T20:00:00Z"))).toBe(false);
    expect(await library.meta(JOB)).toMatchObject({ bestScore: 72, lastSungAt: "2026-12-13T20:00:00.000Z" });
    await library.setOctaveShift(JOB, -1);
    expect((await library.meta(JOB)).octaveShift).toBe(-1);
    expect(await fs.read(JOB, SONG_FILES.chart)).toBe(chartBefore);
  });

  test("lists pending songs first, then the last sung", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs, at("2026-12-01T00:00:00Z"));
    for (const id of [A, B]) await library.save(id, files);
    await library.recordScore(A, 50, new Date("2026-12-10T00:00:00Z"));
    await library.recordScore(B, 50, new Date("2026-12-11T00:00:00Z"));
    await library.begin({ id: P, title: "Nova", startedAt: "2026-12-12T00:00:00Z" });

    const list = await library.list();
    expect(list.map((song) => [song.kind, song.id])).toEqual([
      ["pending", P],
      ["ready", B],
      ["ready", A],
    ]);
    expect(list[1]!.bytes).toBeGreaterThan(1000);
  });

  test("restores a failed job's draft from job.json in a fresh library", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const draft: PendingDraft = {
      source: "youtube",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      lyrics: "letra",
      language: "pt",
      title: "Domingo lento",
      artist: "Artista",
      song: { title: "Domingo lento", artist: "Artista", album: null, durationSeconds: 200 },
      candidates: [],
      selectedCandidateId: null,
      remainingChecks: 2,
      lyricsCheckOverride: false,
    };
    const first = createLibrary(fs);
    await first.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z", draft });
    await first.fail(JOB, draft);

    const reopened = createLibrary(fs);
    expect(await reopened.list()).toEqual([
      expect.objectContaining({ kind: "pending", id: JOB, failed: true, draft }),
    ]);
  });

  test("sweeps a folder that is neither a song nor a job", async () => {
    const fs = memoryFs();
    await fs.write(HALF, SONG_FILES.chartPart, "{}");
    expect(await createLibrary(fs).list()).toEqual([]);
    expect(fs.data.has(HALF)).toBe(false);
  });

  test("reads only folders named by a job id, and reclaims the rest", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.save(A, files);
    await fs.write("not-a-job", SONG_FILES.job, JSON.stringify({ id: "not-a-job", title: "x", startedAt: "2026-12-12T00:00:00Z" }));
    await fs.write("other", "notes.txt", "mine");
    expect((await library.list()).map((song) => song.id)).toEqual([A]);
    expect((await library.usage()).songs).toBe(1);
    expect(fs.data.has("not-a-job")).toBe(false);
    expect(fs.data.has("other")).toBe(false);
  });

  test("reclaims a whole song saved under an id from before ids got short", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.save(A, files);
    const alone = await library.usage();
    const old = "4b1c6a52-0d7e-4c8a-9a51-2f7e3c1d9b20";
    await fs.write(old, SONG_FILES.chart, JSON.stringify(sampleChart()));
    await fs.write(old, SONG_FILES.meta, JSON.stringify(await library.meta(A)));
    await fs.write(old, SONG_FILES.video, "x".repeat(2000));

    expect((await library.list()).map((song) => song.id)).toEqual([A]);
    expect(fs.data.has(old)).toBe(false);
    expect(await library.usage()).toEqual(alone);
  });

  test("deletes a song and counts the space the rest use", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.save(A, files);
    await library.save(B, files);
    const both = await library.usage();
    expect(both.songs).toBe(2);
    await library.remove(A);
    const one = await library.usage();
    expect(one.songs).toBe(1);
    expect(one.bytes).toBe(both.bytes / 2);
  });

  test("leaves no chart when the chart cannot be read", async () => {
    const server = fakeServer();
    server.chart = JSON.stringify({ ...sampleChart(), version: 2 });
    const fs = memoryFs(server.fetch);
    const library = createLibrary(fs);
    await expect(library.save(JOB, files)).rejects.toThrow("chart version 2");
    expect(await fs.read(JOB, SONG_FILES.chart)).toBeNull();
  });

  test("names a download that failed by its status", async () => {
    const fs = memoryFs(async () => new Response("no", { status: 404 }));
    const error = await createLibrary(fs).save(JOB, files).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DownloadError);
    expect((error as DownloadError).status).toBe(404);
    expect((error as DownloadError).failure).toBe("not_found");
  });

  test("names a refused download by the server's own error code when it sends one", async () => {
    const coded = memoryFs(async () => Response.json({ error: { code: "busy", message: "later" } }, { status: 503 }));
    const error = (await createLibrary(coded).save(JOB, files).catch((caught: unknown) => caught)) as DownloadError;
    expect(error.failure).toBe("busy");
    expect(error.status).toBe(503);
  });
});

describe("a song's piano version", () => {
  const withPiano = { ...files, piano: `${BASE}/songs/${JOB}/piano` };

  test("is saved beside the video when the job names one, and goes with the song", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.begin({ id: JOB, title: "typed", startedAt: "2026-12-12T09:58:00Z" });
    await library.save(JOB, withPiano);

    expect([...fs.data.get(JOB)!.keys()].sort()).toEqual([SONG_FILES.chart, SONG_FILES.meta, SONG_FILES.piano, SONG_FILES.video].sort());
    expect(await library.pianoUri(JOB)).toBe(fs.uri(JOB, SONG_FILES.piano));
    expect(library.videoUri(JOB)).toBe(fs.uri(JOB, SONG_FILES.video));
    // Its bytes count with the song's.
    expect((await library.list())[0]).toMatchObject({ kind: "ready", id: JOB, bytes: expect.any(Number) });
    expect(await library.usage()).toMatchObject({ songs: 1 });

    await library.remove(JOB);
    expect(fs.data.has(JOB)).toBe(false);
    expect(await library.pianoUri(JOB)).toBeNull();
  });

  test("is simply absent for a job that names none, as for every song saved before there were covers", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.save(JOB, files);
    expect(fs.data.get(JOB)!.has(SONG_FILES.piano)).toBe(false);
    expect(await library.pianoUri(JOB)).toBeNull();
    expect(await library.list()).toEqual([expect.objectContaining({ kind: "ready", id: JOB })]);
  });

  test("that fails to download costs only itself: the song is saved whole without it", async () => {
    const server = fakeServer();
    server.pianoStatus = 404;
    const fs = memoryFs(server.fetch);
    const library = createLibrary(fs);
    await library.begin({ id: JOB, title: "typed", startedAt: "2026-12-12T09:58:00Z" });
    const meta = await library.save(JOB, withPiano);

    expect(meta.title).toBe("Domingo lento");
    expect([...fs.data.get(JOB)!.keys()].sort()).toEqual([SONG_FILES.chart, SONG_FILES.meta, SONG_FILES.video].sort());
    expect(await library.pianoUri(JOB)).toBeNull();

    // The same with the connection dropping at the piano and a disk too full for it.
    for (const failure of ["network", "storage"] as const) {
      const other = memoryFs(fakeServer().fetch);
      const download = other.download;
      other.download = async (folder, name, url, signal) => {
        if (name === SONG_FILES.piano) throw new DownloadError(failure, null, "no piano");
        return download(folder, name, url, signal);
      };
      await createLibrary(other).save(A, withPiano);
      expect(await createLibrary(other).pianoUri(A)).toBeNull();
      expect(await other.read(A, SONG_FILES.chart)).not.toBeNull();
    }
  });

  test("a cancel during its download still stops the save", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.begin({ id: JOB, title: "typed", startedAt: "2026-12-12T09:58:00Z" });
    const controller = new AbortController();
    const download = fs.download;
    fs.download = async (folder, name, url, signal) => {
      if (name === SONG_FILES.piano) {
        controller.abort();
        throw new DownloadError("network", null, "the download was stopped");
      }
      return download(folder, name, url, signal);
    };
    await expect(library.save(JOB, withPiano, controller.signal)).rejects.toThrow("cancelled");
    expect(await fs.read(JOB, SONG_FILES.job)).not.toBeNull();
    expect(await fs.read(JOB, SONG_FILES.chart)).toBeNull();
  });
});

describe("a damaged library", () => {
  test("one bad folder costs that song only, never the list", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.save(A, files);
    await library.save(B, files);
    await library.begin({ id: P, title: "Nova", startedAt: "2026-12-12T00:00:00Z" });
    // B's folder cannot even be listed; A's meta and P's job are garbage.
    const listFiles = fs.files;
    fs.files = async (folder) => {
      if (folder === B) throw new Error("I/O error");
      return listFiles(folder);
    };
    await fs.write(A, SONG_FILES.meta, "{ not json");
    await fs.write(P, SONG_FILES.job, "\u0000\u0000");

    const list = await library.list();
    expect(list.map((song) => [song.kind, song.id])).toEqual([
      ["pending", P],
      ["ready", A],
    ]);
    // A's meta is rebuilt from its chart, and kept.
    expect(list[1]).toMatchObject({ title: "Domingo lento", duration: 228, bestScore: null });
    expect(await library.meta(A)).toMatchObject({ title: "Domingo lento" });
    expect(fs.data.has(B)).toBe(true);
    expect((await library.usage()).songs).toBe(1);
  });

  test("skips a folder whose chart is damaged too, and leaves it on disk", async () => {
    const fs = memoryFs();
    await fs.write(A, SONG_FILES.chart, "garbage");
    await fs.write(A, SONG_FILES.meta, "garbage");
    expect(await createLibrary(fs).list()).toEqual([]);
    expect(fs.data.has(A)).toBe(true);
  });

  test("marks a job to be abandoned, and lists it as such over a complete song", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    await library.abandon(JOB);
    expect(await library.list()).toEqual([{ kind: "pending", id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z", abandon: true, bytes: expect.any(Number) }]);
    await library.abandon(A);
    expect((await library.list()).find((song) => song.id === A)).toMatchObject({ kind: "pending", abandon: true });
  });

  test("a cancel during the save stops it before the folder stops being a job", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.begin({ id: JOB, title: "Domingo lento", startedAt: "2026-12-12T09:00:00Z" });
    const controller = new AbortController();
    const remove = fs.remove;
    fs.remove = async (folder, name) => {
      // The chart is in place; the cancel lands as the leftovers are cleared.
      if (name === SONG_FILES.chartPart) controller.abort();
      return remove(folder, name);
    };
    await expect(library.save(JOB, files, controller.signal)).rejects.toThrow("cancelled");
    expect(await fs.read(JOB, SONG_FILES.job)).not.toBeNull();
  });

  test("passes the cancel signal to every download", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const signals: (AbortSignal | undefined)[] = [];
    const download = fs.download;
    fs.download = async (folder, name, url, signal) => {
      signals.push(signal);
      return download(folder, name, url, signal);
    };
    const controller = new AbortController();
    await createLibrary(fs).save(JOB, files, controller.signal);
    expect(signals).toEqual([controller.signal, controller.signal]);
  });

  test("names a chart of a newer version as such", () => {
    expect(() => parseChart(JSON.stringify({ ...sampleChart(), version: 2 }))).toThrow(ChartVersionError);
    expect(() => parseChart("nope")).not.toThrow(ChartVersionError);
  });
});

describe("summarize and parseChart", () => {
  test("counts sung syllables the editor would point at, unless already edited", () => {
    const chart = sampleChart();
    expect(summarize(chart).unsure).toBe(2);
    chart.phrases[0]!.syllables[1]!.edited = true;
    expect(summarize(chart).unsure).toBe(1);
  });

  test("refuses what is not a version-1 chart", () => {
    expect(() => parseChart("nope")).toThrow();
    expect(() => parseChart("[]")).toThrow();
    expect(() => parseChart(JSON.stringify({ version: 1 }))).toThrow();
  });
});
