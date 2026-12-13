import { describe, expect, test } from "bun:test";
import { createLibrary, parseChart, summarize, SONG_FILES } from "../src/storage/library";
import { DownloadError, memoryFs } from "../src/storage/fs";
import { BASE, SECRET, fakeServer, sampleChart } from "./fakes";

const files = {
  video: { url: `${BASE}/songs/job-1/video`, headers: { "X-Pitch-Secret": SECRET } },
  chart: { url: `${BASE}/songs/job-1/chart`, headers: { "X-Pitch-Secret": SECRET } },
};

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
    await library.begin({ id: "job-1", title: "typed", startedAt: "2026-12-12T09:58:00Z" });
    const meta = await library.save("job-1", files);

    expect(writes.at(-1)).toBe(SONG_FILES.chart);
    expect([...fs.data.get("job-1")!.keys()].sort()).toEqual([SONG_FILES.chart, SONG_FILES.meta, SONG_FILES.video].sort());
    expect(meta).toMatchObject({ title: "Domingo lento", duration: 228, unsure: 2, bestScore: null, lastSungAt: null, octaveShift: 0 });
    expect(await library.chart("job-1")).toEqual(sampleChart());
  });

  test("keeps the score beside the chart, never in it", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.save("job-1", files);
    const chartBefore = await fs.read("job-1", SONG_FILES.chart);

    expect(await library.recordScore("job-1", 71.6, new Date("2026-12-12T20:00:00Z"))).toBe(true);
    expect(await library.recordScore("job-1", 60, new Date("2026-12-13T20:00:00Z"))).toBe(false);
    expect(await library.meta("job-1")).toMatchObject({ bestScore: 72, lastSungAt: "2026-12-13T20:00:00.000Z" });
    await library.setOctaveShift("job-1", -1);
    expect((await library.meta("job-1")).octaveShift).toBe(-1);
    expect(await fs.read("job-1", SONG_FILES.chart)).toBe(chartBefore);
  });

  test("lists pending songs first, then the last sung", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs, at("2026-12-01T00:00:00Z"));
    for (const id of ["a", "b"]) await library.save(id, files);
    await library.recordScore("a", 50, new Date("2026-12-10T00:00:00Z"));
    await library.recordScore("b", 50, new Date("2026-12-11T00:00:00Z"));
    await library.begin({ id: "p", title: "Nova", startedAt: "2026-12-12T00:00:00Z" });

    const list = await library.list();
    expect(list.map((song) => [song.kind, song.id])).toEqual([
      ["pending", "p"],
      ["ready", "b"],
      ["ready", "a"],
    ]);
    expect(list[1]!.bytes).toBeGreaterThan(1000);
  });

  test("sweeps a folder that is neither a song nor a job", async () => {
    const fs = memoryFs();
    await fs.write("half", SONG_FILES.chartPart, "{}");
    expect(await createLibrary(fs).list()).toEqual([]);
    expect(fs.data.has("half")).toBe(false);
  });

  test("deletes a song and counts the space the rest use", async () => {
    const fs = memoryFs(fakeServer().fetch);
    const library = createLibrary(fs);
    await library.save("a", files);
    await library.save("b", files);
    const both = await library.usage();
    expect(both.songs).toBe(2);
    await library.remove("a");
    const one = await library.usage();
    expect(one.songs).toBe(1);
    expect(one.bytes).toBe(both.bytes / 2);
  });

  test("leaves no chart when the chart cannot be read", async () => {
    const server = fakeServer();
    server.chart = JSON.stringify({ ...sampleChart(), version: 2 });
    const fs = memoryFs(server.fetch);
    const library = createLibrary(fs);
    await expect(library.save("job-1", files)).rejects.toThrow("chart version 2");
    expect(await fs.read("job-1", SONG_FILES.chart)).toBeNull();
  });

  test("names a download that failed by its status", async () => {
    const fs = memoryFs(async () => new Response("no", { status: 404 }));
    const error = await createLibrary(fs).save("job-1", files).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DownloadError);
    expect((error as DownloadError).status).toBe(404);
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
