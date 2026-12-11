import { describe, expect, test } from "bun:test";
import { cp, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateCost, PUBLISHED_RATES } from "../scripts/cost";
import { first, parseFlags, parseParams, renderFolder, runSurvey } from "../scripts/cli";
import { UsageError } from "../scripts/errors";
import {
  JobTimeoutError,
  type CreateJobInput,
  type Job,
  type MusicAiApi,
  type PollLimits,
} from "../providers/musicai";

const FIXTURE = join(import.meta.dir, "../fixtures/song");

/** A fixture folder copied somewhere writable, since rendering writes chart.json. */
async function fixtureFolder(): Promise<string> {
  const folder = join(await mkdtemp(join(tmpdir(), "pitch-fixture-")), "song");
  await cp(FIXTURE, folder, { recursive: true });
  return folder;
}

/** The stub speaks for Music.ai: the same three result files, no HTTP. */
class StubClient implements MusicAiApi {
  readonly uploads: string[] = [];
  readonly jobs: CreateJobInput[] = [];

  async uploadFile(_bytes: Uint8Array, contentType: string): Promise<string> {
    this.uploads.push(contentType);
    return "https://storage.example/song";
  }

  async createJob(input: CreateJobInput): Promise<string> {
    this.jobs.push(input);
    return "job-1";
  }

  async waitForJob(_id: string, _limits?: PollLimits): Promise<Job> {
    return {
      id: "job-1",
      status: "SUCCEEDED",
      result: { "alignment.json": "https://storage.example/a", "pitch.json": "https://storage.example/p" },
      error: null,
      name: "song",
      workflow: "chart",
      raw: { id: "job-1", status: "SUCCEEDED" },
    };
  }

  async fetchBytes(url: string): Promise<Uint8Array> {
    const name = url.endsWith("/a")
      ? "alignment.json"
      : url.endsWith("/p")
        ? "pitch.json"
        : "unknown.json";
    return new Uint8Array(await Bun.file(join(FIXTURE, name)).arrayBuffer());
  }
}

describe("parseFlags", () => {
  test("reads --name value, --name=value and repeats", () => {
    const { flags, positionals } = parseFlags([
      "--audio",
      "song.mp3",
      "--language=pt",
      "--param",
      "inputUrl=@audio",
      "--param",
      "language=pt",
      "stray",
    ]);

    expect(first(flags, "audio")).toBe("song.mp3");
    expect(first(flags, "language")).toBe("pt");
    expect(flags["param"]).toEqual(["inputUrl=@audio", "language=pt"]);
    expect(positionals).toEqual(["stray"]);
  });

  test("a repeatable flag keeps every value", () => {
    const { flags } = parseFlags(["--rate", "a=1", "--rate", "b=2"]);

    expect(flags["rate"]).toEqual(["a=1", "b=2"]);
  });
});

describe("parseParams", () => {
  test("splits on the first = so values may contain one", () => {
    expect(parseParams(["inputUrl=@audio", "eq=a=b"])).toEqual({
      inputUrl: "@audio",
      eq: "a=b",
    });
  });

  test("rejects a value with no name", () => {
    expect(() => parseParams(["@audio"])).toThrow(UsageError);
  });
});

describe("estimateCost", () => {
  test("is the published per-minute prices times the song length", () => {
    const { usd, note } = estimateCost(240, PUBLISHED_RATES);

    expect(usd).toBeCloseTo(4 * (0.09 + 0.05 + 0.1 + 0.05), 6);
    expect(note).toContain("Music.ai reports no billed amount");
  });

  test("no rates means no guess", () => {
    expect(estimateCost(240, []).usd).toBe(0);
  });
});

describe("renderFolder", () => {
  test("builds the chart a spot check can be read from", async () => {
    const folder = await fixtureFolder();
    const result = await renderFolder({ dir: folder, rates: PUBLISHED_RATES });
    const syllables = result.chart.phrases.flatMap((phrase) => phrase.syllables);

    expect(syllables.length).toBe(36);
    expect(syllables.every((syllable) => syllable.notes.length > 0)).toBe(true);
    expect(result.chart.phrases.length).toBe(4);
    expect(result.chart.source.duration).toBeGreaterThan(15);
    // Nothing the owner has to inspect was left unrecognised.
    expect(result.unrecognized.join(" ")).not.toContain("alignment.json");
    expect(result.unrecognized.join(" ")).not.toContain("pitch.json");
  });

  test("prints every syllable with its note, and the cost", async () => {
    const folder = await fixtureFolder();
    const { report } = await renderFolder({ dir: folder, rates: PUBLISHED_RATES });

    for (const syllable of ["Vo", "cê", "não", "sa", "be", "que", "sin", "to"]) {
      expect(report).toContain(syllable);
    }
    expect(report).toContain("C4");
    expect(report).toContain("A4");
    expect(report).toMatch(/cost: \$0\.0\d+ — estimate/);
    expect(report).toMatch(/time: parse \d/);
  });

  test("writes chart.json, and re-renders from it without rereading itself", async () => {
    const folder = await fixtureFolder();
    const first = await renderFolder({ dir: folder, rates: PUBLISHED_RATES });
    const again = await renderFolder({ dir: folder, rates: PUBLISHED_RATES });

    const written = await Bun.file(first.chartPath).json();
    expect(written.version).toBe(1);
    expect(written.source).toEqual(first.chart.source);
    expect(written.phrases).toEqual(JSON.parse(JSON.stringify(first.chart.phrases)));
    expect(again.chart.phrases.flatMap((phrase) => phrase.syllables)).toEqual(
      first.chart.phrases.flatMap((phrase) => phrase.syllables),
    );
  });

  test("--out is a folder, created if missing, holding chart.json and guide.wav", async () => {
    const folder = await fixtureFolder();
    const outDir = join(await mkdtemp(join(tmpdir(), "pitch-out-")), "step0");
    const result = await renderFolder({ dir: folder, outDir, rates: PUBLISHED_RATES });

    expect(result.chartPath).toBe(`${outDir}/chart.json`);
    expect(result.guidePath).toBe(`${outDir}/guide.wav`);
    expect(await Bun.file(result.chartPath).exists()).toBe(true);
    expect(await Bun.file(result.guidePath).exists()).toBe(true);
  });

  test("the committed fixtures are read-only samples, never an output folder", async () => {
    const before = (await readdir(FIXTURE)).sort();

    await expect(renderFolder({ dir: FIXTURE, rates: PUBLISHED_RATES })).rejects.toThrow(UsageError);
    expect((await readdir(FIXTURE)).sort()).toEqual(before);
  });
});

describe("runSurvey", () => {
  test("uploads, creates the job with the substituted URL, and charts the results", async () => {
    const folder = await fixtureFolder();
    const client = new StubClient();
    const result = await runSurvey({
      client,
      workflow: "chart",
      params: { inputUrl: "@audio", language: "pt" },
      audioPath: join(FIXTURE, "lyrics.txt"),
      lyricsPath: join(FIXTURE, "lyrics.txt"),
      language: "pt",
      resultsDir: join(await mkdtemp(join(tmpdir(), "pitch-run-")), "results"),
      rates: PUBLISHED_RATES,
    });

    expect(client.uploads).toEqual(["text/plain"]);
    expect(client.jobs).toEqual([
      {
        name: "lyrics",
        workflow: "chart",
        params: { inputUrl: "https://storage.example/song", language: "pt" },
      },
    ]);
    expect(result.chart.language).toBe("pt");
    expect(result.chart.phrases.flatMap((phrase) => phrase.syllables)).toHaveLength(36);
    expect(await Bun.file(join(result.resultsDir, "alignment.json")).exists()).toBe(true);
    expect(await Bun.file(join(result.resultsDir, "job.json")).exists()).toBe(true);
    expect(result.report).toContain("cost: $");
    expect(await Bun.file(join(result.resultsDir, "guide.wav")).exists()).toBe(true);
  });

  test("a job that succeeded with no output files says so", async () => {
    class EmptyClient extends StubClient {
      override async waitForJob(id: string): Promise<Job> {
        return { ...(await super.waitForJob(id)), result: null };
      }
    }

    const run = runSurvey({
      client: new EmptyClient(),
      workflow: "chart",
      params: { inputUrl: "@audio" },
      audioPath: join(FIXTURE, "lyrics.txt"),
      lyricsPath: join(FIXTURE, "lyrics.txt"),
      resultsDir: join(await mkdtemp(join(tmpdir(), "pitch-empty-")), "results"),
      rates: PUBLISHED_RATES,
    });

    await expect(run).rejects.toThrow(/returned no result files/);
  });

  test("leaves the job id on disk when the wait never finishes", async () => {
    class StuckClient extends StubClient {
      override async waitForJob(id: string): Promise<Job> {
        throw new JobTimeoutError(id, "STARTED", 0);
      }
    }

    const resultsDir = join(await mkdtemp(join(tmpdir(), "pitch-stuck-")), "results");
    const run = runSurvey({
      client: new StuckClient(),
      workflow: "chart",
      params: { inputUrl: "@audio" },
      audioPath: join(FIXTURE, "lyrics.txt"),
      lyricsPath: join(FIXTURE, "lyrics.txt"),
      resultsDir,
      rates: PUBLISHED_RATES,
    });

    await expect(run).rejects.toThrow(JobTimeoutError);
    // The documented model is create-then-poll, so the id must outlive the run.
    expect(await Bun.file(join(resultsDir, "job.json")).json()).toEqual({ id: "job-1" });
  });
});
