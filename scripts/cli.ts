/**
 * Step 0 of the pitch plan: ask Music.ai how well it can chart a song.
 *
 * Two ways to get a chart:
 *  - online: upload the audio and the lyrics (converted to the documented
 *    subtitle JSON), wait for the job, print the syllable table. Every result
 *    file the job returns is saved so the owner can inspect the ones this
 *    program did not recognise.
 *  - offline: build and print the same table from a folder a previous run
 *    saved. No network, no key.
 *
 * Nothing here guesses a request shape. Workflow slugs, the parameter names a
 * workflow wants, and the result file formats are not published by Music.ai, so
 * they are CLI arguments or discovered at run time (`listWorkflows`, saved
 * results).
 */

import { mkdir, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { buildSongChart } from "../chart/build";
import { GUIDE_SAMPLE_RATE, guideSamples } from "../chart/guide";
import type { AlignedUnit, ChartProviderInfo, ChartSource, PitchFrame, SongChart } from "../chart/types";
import { JobFailedError, MusicAiError, type MusicAiApi } from "../providers/musicai";
import { UnrecognizedOutputError, parseAlignmentOutput, parsePitchOutput } from "../providers/normalize";
import { estimateCost, type Rate } from "./cost";
import { UsageError } from "./errors";
import { renderReport, type StageTiming } from "./report";
import { writeWav } from "./wav";

export { UsageError };

/** `--name value`, `--name=value`, and repeatable flags collected as arrays. */
export function parseFlags(argv: readonly string[]): {
  flags: Record<string, string[]>;
  positionals: string[];
} {
  const flags: Record<string, string[]> = {};
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    const name = equals >= 0 ? token.slice(2, equals) : token.slice(2);
    const inline = equals >= 0 ? token.slice(equals + 1) : null;
    const next = argv[index + 1];
    const value = inline ?? (next !== undefined && !next.startsWith("--") ? argv[++index]! : "");
    (flags[name] ??= []).push(value);
  }
  return { flags, positionals };
}

export const first = (flags: Record<string, string[]>, name: string): string | undefined =>
  flags[name]?.[0];

export function required(flags: Record<string, string[]>, name: string): string {
  const value = first(flags, name);
  if (value === undefined || value === "") throw new UsageError(`missing --${name}`);
  return value;
}

/** `--param name=value` pairs, in order; later names win. */
export function parseParams(values: readonly string[] | undefined): Record<string, string> {
  const params: Record<string, string> = {};
  for (const value of values ?? []) {
    const equals = value.indexOf("=");
    if (equals <= 0) throw new UsageError(`--param needs name=value, got "${value}"`);
    params[value.slice(0, equals)] = value.slice(equals + 1);
  }
  return params;
}

const CONTENT_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  opus: "audio/opus",
  json: "application/json",
  txt: "text/plain",
};

function contentTypeOf(path: string, override: string | undefined): string {
  if (override) return override;
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

/** Resource URLs carry no extension, so file `name` and the first bytes decide. */
function looksStructured(bytes: Uint8Array, name: string): boolean {
  if (/align|lyric|word|syllab|pitch|note|f0/i.test(name)) return true;
  if (bytes[0] === 0x7b || bytes[0] === 0x5b) return true;
  const head = new TextDecoder().decode(bytes.subarray(0, 256));
  return /^[\w ",\r\n.-]{8,}$/.test(head) && head.includes(",");
}

const sha = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 16);

const lyricLinesOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

/**
 * The documented subtitle format the alignment module takes
 * (https://music.ai/docs/api/file-formats/: `{"start","end","text"}`). The docs
 * do not say whether the times in it are honoured as fixed or used as hints, so
 * each line gets a placeholder one-second span: order is what the aligner can
 * use, and the first real run answers the rest.
 */
export function subtitlesFromLyrics(lines: readonly string[]): string {
  return JSON.stringify(
    lines.map((text, index) => ({ start: index, end: index + 1, text })),
    null,
    2,
  );
}

export interface ResultFile {
  /** Result key from the job, as Music.ai names it. */
  name: string;
  /** Local path the bytes were saved to. */
  path: string;
  bytes: Uint8Array;
}

export interface PickedOutputs {
  alignment: AlignedUnit[] | null;
  frames: PitchFrame[] | null;
  /** Saved files neither parser recognised; kept on disk, named in the error. */
  unrecognized: string[];
}

/**
 * Output names and formats are unpublished, so every file is offered to both
 * parsers. One file may satisfy both when the workflow returns a single table
 * carrying syllables and their notes.
 */
export function pickOutputs(files: readonly ResultFile[], lyricLines: readonly string[]): PickedOutputs {
  let alignment: AlignedUnit[] | null = null;
  let frames: PitchFrame[] | null = null;
  const unrecognized: string[] = [];
  for (const file of files) {
    // Our own bookkeeping, never provider output.
    if (file.name === "job.json" || file.name === "chart.json" || file.name === "guide.wav") continue;
    if (!looksStructured(file.bytes, file.name)) continue;
    const text = new TextDecoder().decode(file.bytes);
    const parsedAlignment: AlignedUnit[] | null = tryParse(() =>
      parseAlignmentOutput(text, lyricLines),
    );
    const parsedFrames: PitchFrame[] | null = tryParse(() => parsePitchOutput(text));
    alignment ??= parsedAlignment;
    frames ??= parsedFrames;
    if (parsedAlignment === null && parsedFrames === null) unrecognized.push(file.path);
  }
  return { alignment, frames, unrecognized };
}

async function stage<T>(timings: StageTiming[], label: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const value = await work();
  timings.push({ label, ms: performance.now() - started });
  return value;
}

/** chart.json and guide.wav in the output folder, created if missing. */
async function writeChartFiles(
  chart: SongChart,
  outDir: string,
): Promise<{ chartPath: string; guidePath: string }> {
  await mkdir(outDir, { recursive: true });
  const chartPath = `${outDir}/chart.json`;
  const guidePath = `${outDir}/guide.wav`;
  await Bun.write(chartPath, JSON.stringify(chart, null, 2));
  await writeWav(guidePath, guideSamples(chart), GUIDE_SAMPLE_RATE);
  return { chartPath, guidePath };
}

/** null when the file is simply not this format; every other failure propagates. */
function tryParse<T>(parse: () => T): T | null {
  try {
    return parse();
  } catch (error) {
    if (!(error instanceof UnrecognizedOutputError)) throw error;
    return null;
  }
}

function missingOutputsError(jobId: string, picked: PickedOutputs, files: readonly ResultFile[]): Error {
  const missing = [
    !picked.alignment && "alignment (syllables with start/end)",
    !picked.frames && "pitch (frames or notes)",
  ]
    .filter(Boolean)
    .join(" and ");
  return new Error(
    `Job ${jobId} produced no recognisable ${missing}. ` +
      `Files kept: ${files.map((file) => file.path).join(", ")}. ` +
      "Open one and extend providers/normalize.ts to match its columns.",
  );
}

function durationOf(alignment: readonly AlignedUnit[], frames: readonly PitchFrame[]): number {
  const lastFrame = frames.reduce((max, frame) => (frame.time > max ? frame.time : max), 0);
  return alignment.reduce((max, unit) => (unit.end > max ? unit.end : max), lastFrame);
}

export interface SurveyOptions {
  client: MusicAiApi;
  workflow: string;
  /** Workflow parameters; `@audio` and `@lyrics` become uploaded file URLs. */
  params: Record<string, string>;
  audioPath: string;
  /** Plain-text lyrics, one line per sung line. Uploaded as the documented
   *  subtitle JSON and used to number lines in the alignment output. */
  lyricsPath?: string;
  /** Language hint sent as the `language` parameter when the workflow takes one. */
  language?: string;
  title?: string;
  contentType?: string;
  /** Where result files are written. */
  resultsDir: string;
  /** Per-minute prices to estimate the bill; the service reports none. */
  rates: readonly Rate[];
}

export interface SurveyResult {
  chart: SongChart;
  report: string;
  timings: StageTiming[];
  jobId: string;
  /** Folder the result files and job.json landed in. */
  resultsDir: string;
  /** Where chart.json was written. */
  chartPath: string;
  /** Where guide.wav (one sine tone per chart note) was written. */
  guidePath: string;
  unrecognized: string[];
}

/** Run the whole pipeline against a client: upload, job, download, parse, chart. */
export async function runSurvey(options: SurveyOptions): Promise<SurveyResult> {
  const timings: StageTiming[] = [];
  const lyricLines =
    options.lyricsPath === undefined ? [] : lyricLinesOf(await Bun.file(options.lyricsPath).text());
  const audio = new Uint8Array(await Bun.file(options.audioPath).arrayBuffer());
  const audioUrl = await stage(timings, "upload song", () =>
    options.client.uploadFile(audio, contentTypeOf(options.audioPath, options.contentType)),
  );
  let lyricsUrl: string | null = null;
  const uploadLyrics = async (param: string): Promise<string> => {
    if (lyricLines.length === 0) {
      throw new UsageError(`--param ${param}=@lyrics needs --lyrics <file>`);
    }
    lyricsUrl ??= await options.client.uploadFile(
      new TextEncoder().encode(subtitlesFromLyrics(lyricLines)),
      "application/json",
    );
    return lyricsUrl;
  };

  const params: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(options.params)) {
    if (value === "@audio") params[name] = audioUrl;
    else if (value === "@lyrics") {
      params[name] = await stage(timings, "upload lyrics", () => uploadLyrics(name));
    } else params[name] = value;
  }
  if (!Object.values(params).includes(audioUrl)) {
    throw new UsageError("no --param value is @audio, so the service would never see the uploaded file");
  }
  if (options.language !== undefined) params["language"] = options.language;

  const title =
    options.title ??
    options.audioPath.slice(options.audioPath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  const jobId = await stage(timings, "job", () =>
    options.client.createJob({ name: title, workflow: options.workflow, params }),
  );
  // On disk before the first poll: jobs run asynchronously on the service, so a
  // run killed mid-wait still leaves the id `GET /job/:id` resumes from.
  await Bun.write(`${options.resultsDir}/job.json`, JSON.stringify({ id: jobId }, null, 2));
  const job = await stage(timings, "wait", () => options.client.waitForJob(jobId));
  await Bun.write(`${options.resultsDir}/job.json`, JSON.stringify(job.raw, null, 2));

  const entries = Object.entries(job.result ?? {});
  if (entries.length === 0) {
    throw new Error(`Job ${jobId} succeeded but returned no result files; see ${options.resultsDir}/job.json`);
  }

  const files = await stage(timings, "download", async () => {
    const saved: ResultFile[] = [];
    for (const [name, url] of entries) {
      const bytes = await options.client.fetchBytes(url);
      const path = `${options.resultsDir}/${name.replace(/[^\w.-]+/g, "-")}`;
      await Bun.write(path, bytes);
      saved.push({ name, path, bytes });
    }
    return saved;
  });

  const picked = pickOutputs(files, lyricLines);
  if (!picked.alignment || !picked.frames) throw missingOutputsError(jobId, picked, files);

  const source: ChartSource = {
    id: sha(audio),
    title,
    duration: durationOf(picked.alignment, picked.frames),
  };
  const provider: ChartProviderInfo = {
    name: "music.ai",
    detail: options.workflow,
    builtAt: new Date().toISOString(),
  };
  const chart = buildSongChart({
    source,
    language: options.language ?? "auto",
    provider,
    syllables: picked.alignment,
    frames: picked.frames,
  });
  const cost = estimateCost(source.duration, options.rates);
  const report = renderReport({ chart, timings, costUsd: cost.usd, costNote: cost.note });
  const written = await writeChartFiles(chart, options.resultsDir);

  return {
    chart,
    report,
    timings,
    jobId,
    resultsDir: options.resultsDir,
    ...written,
    unrecognized: picked.unrecognized,
  };
}

export interface RenderOptions {
  /** Folder a previous run wrote (job.json, result files, chart.json). */
  dir: string;
  title?: string;
  language?: string;
  lyricsPath?: string;
  /** Folder for chart.json and guide.wav; default `<dir>`. */
  outDir?: string;
  rates: readonly Rate[];
}

/** This repo's committed sample outputs; their folder is not scratch space. */
const FIXTURES = resolve(import.meta.dir, "../fixtures");

function outDirOf(sourceDir: string, requested: string | undefined): string {
  const outDir = requested ?? sourceDir;
  const resolved = resolve(outDir);
  if (requested === undefined && (resolved === FIXTURES || resolved.startsWith(`${FIXTURES}/`))) {
    throw new UsageError(
      `--from ${sourceDir} would write chart.json and guide.wav into the committed fixtures. ` +
        "Pass --out <dir>.",
    );
  }
  return outDir;
}

/** Offline: build and print a chart from a folder a previous run saved. */
export async function renderFolder(options: RenderOptions): Promise<SurveyResult> {
  const outDir = outDirOf(options.dir, options.outDir);
  const timings: StageTiming[] = [];
  const names = (await readdir(options.dir)).sort();
  const files: ResultFile[] = [];
  for (const name of names) {
    const path = `${options.dir}/${name}`;
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
    files.push({ name, path, bytes });
  }

  const lyrics =
    options.lyricsPath === undefined ? [] : lyricLinesOf(await Bun.file(options.lyricsPath).text());
  const parseStarted = performance.now();
  const picked = pickOutputs(files, lyrics);
  timings.push({ label: "parse", ms: performance.now() - parseStarted });
  if (!picked.alignment || !picked.frames) throw missingOutputsError("offline", picked, files);

  const title = options.title ?? options.dir.slice(options.dir.replace(/\/$/, "").lastIndexOf("/") + 1);
  const source: ChartSource = {
    id: title,
    title,
    duration: durationOf(picked.alignment, picked.frames),
  };
  const provider: ChartProviderInfo = {
    name: "music.ai",
    detail: "offline render",
    builtAt: new Date().toISOString(),
  };
  const chart = buildSongChart({
    source,
    language: options.language ?? "auto",
    provider,
    syllables: picked.alignment,
    frames: picked.frames,
  });
  const cost = estimateCost(source.duration, options.rates);
  const report = renderReport({ chart, timings, costUsd: cost.usd, costNote: cost.note });
  const written = await writeChartFiles(chart, outDir);
  return {
    chart,
    report,
    timings,
    jobId: "offline",
    resultsDir: options.dir,
    ...written,
    unrecognized: picked.unrecognized,
  };
}

/** Shared error formatting: every command exits with the code this returns. */
export function describeError(error: unknown): { message: string; exitCode: number } {
  if (error instanceof UsageError) return { message: error.message, exitCode: 2 };
  if (error instanceof MusicAiError) return { message: `${error.message}\n${error.body}`, exitCode: 1 };
  if (error instanceof JobFailedError) {
    return { message: `${error.message}\n${JSON.stringify(error.job.raw, null, 2)}`, exitCode: 1 };
  }
  return { message: error instanceof Error ? (error.stack ?? error.message) : String(error), exitCode: 1 };
}
