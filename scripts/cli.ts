/**
 * The command behind `bun scripts/timing-test.ts`.
 *
 * One song and its lyrics go to one or both timing services, and each answer
 * lands in `<out>` as four files the owner can inspect and listen to:
 *
 *  - `<service>.raw.json`    what the service answered, exactly as it arrived
 *  - `<service>.timing.json` the syllables this program derived from it
 *  - `<service>.clicks.wav`  a click where every syllable starts
 *  - `<service>.mix.wav`     the song with those clicks under it (needs --audio)
 *
 * `--from` skips the services and rebuilds the same files from the `raw.json`
 * files of an earlier run, so the report and the click track can be checked
 * without a key or a bill.
 */
import { mkdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { CLICK_SAMPLE_RATE, clickSamples } from "../chart/clicks";
import { elevenLabsTimer, elevenLabsTiming, type SavedElevenLabs } from "../timing/elevenlabs";
import { timeLyrics } from "../timing/lyrics";
import {
  DEFAULT_MODEL,
  openRouterTimer,
  openRouterTiming,
  type SavedOpenRouter,
} from "../timing/openrouter";
import { flattenPhrases } from "../timing/types";
import type { AudioInput, LyricTimer, TimedLyrics, TimingResult } from "../timing/types";
import { audioDuration, ffmpegCutter, mixWithSong } from "./audio";
import { UsageError } from "./errors";
import { renderReport, type StageTiming } from "./report";
import { writeWav } from "./wav";

export { UsageError };

/** Which services a run talks to. */
export type ServiceName = "elevenlabs" | "openrouter";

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

/** The two services, in the order a run reports them. */
export const SERVICES: readonly ServiceName[] = ["elevenlabs", "openrouter"];

export interface RunOptions {
  services: readonly ServiceName[];
  lyricsPath: string;
  audioPath: string | null;
  /** Folder to read saved answers from; null means call the services. */
  fromDir: string | null;
  outDir: string;
  language: string | undefined;
  model: string;
  pieceSeconds: number | undefined;
  overlapSeconds: number | undefined;
}

/** One number flag, or undefined to let the module default stand. */
function numberFlag(flags: Record<string, string[]>, name: string): number | undefined {
  const raw = first(flags, name);
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new UsageError(`--${name} must be a positive number, got "${raw}"`);
  return value;
}

function servicesFlag(flags: Record<string, string[]>): readonly ServiceName[] {
  const raw = first(flags, "service") ?? "both";
  if (raw === "both") return SERVICES;
  if (SERVICES.includes(raw as ServiceName)) return [raw as ServiceName];
  throw new UsageError(`--service must be elevenlabs, openrouter or both, got "${raw}"`);
}

/** Default output folder: `out/<song name>`, never the song's own folder. */
function defaultOutDir(audioPath: string | null, fromDir: string | null): string {
  const named = audioPath ?? fromDir;
  const stem = named === null ? "song" : basename(named).replace(/\.[^.]+$/, "");
  return resolve("out", stem);
}

/** Read the flags into options, refusing anything ambiguous before any work. */
export function parseRunOptions(argv: readonly string[]): RunOptions {
  const { flags, positionals } = parseFlags(argv);
  if (positionals.length > 0) {
    throw new UsageError(`unexpected argument "${positionals[0]}"; every input is a flag`);
  }
  const audioPath = first(flags, "audio") ?? null;
  const fromDir = first(flags, "from") ?? null;
  if (audioPath === null && fromDir === null) {
    throw new UsageError("give --audio <song> to call the services, or --from <folder> to replay saved answers");
  }
  const requested = first(flags, "out");
  const outDir = requested === undefined || requested === "" ? defaultOutDir(audioPath, fromDir) : resolve(requested);
  const fixtureDir = resolve("fixtures");
  if (outDir === fixtureDir || outDir.startsWith(`${fixtureDir}/`)) {
    throw new UsageError(`--out ${outDir} is inside the committed fixtures; pick another folder`);
  }

  const lyrics = first(flags, "lyrics");
  // A saved folder carries its own lyrics.txt, so replaying needs no flag.
  const lyricsPath =
    lyrics !== undefined && lyrics !== ""
      ? lyrics
      : fromDir === null
        ? required(flags, "lyrics")
        : resolve(fromDir, "lyrics.txt");
  return {
    services: servicesFlag(flags),
    lyricsPath,
    audioPath,
    fromDir,
    outDir,
    language: first(flags, "language") || undefined,
    model: first(flags, "model") || DEFAULT_MODEL,
    pieceSeconds: numberFlag(flags, "piece-seconds"),
    overlapSeconds: numberFlag(flags, "overlap-seconds"),
  };
}

/** What one service's run produced, before anything is written. */
export interface SurveyResult {
  service: ServiceName;
  timed: TimedLyrics;
  timings: StageTiming[];
  files: string[];
}

/** The environment variable each service reads its key from. */
const KEY_OF: Record<ServiceName, string> = {
  elevenlabs: "ELEVENLABS_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

/** A key from the environment, named in the error but never printed. */
function keyFrom(env: Record<string, string | undefined>, service: ServiceName): string {
  const value = env[KEY_OF[service]];
  if (value === undefined || value === "") {
    throw new UsageError(`${KEY_OF[service]} is not set; export it to call this service, or use --from`);
  }
  return value;
}

/** What one service answered, how long it took, and how long the song is. */
interface SurveyAnswer {
  result: TimingResult;
  timings: StageTiming[];
  durationSeconds: number;
}

/** Time the lyrics with one service, live, and how long the service took. */
async function surveyLive(
  service: ServiceName,
  options: RunOptions,
  audio: AudioInput,
  durationSeconds: number,
  lyrics: string,
  env: Record<string, string | undefined>,
  log: (line: string) => void,
): Promise<SurveyAnswer> {
  const timer: LyricTimer =
    service === "elevenlabs"
      ? elevenLabsTimer({ apiKey: keyFrom(env, "elevenlabs") })
      : openRouterTimer({
          apiKey: keyFrom(env, "openrouter"),
          model: options.model,
          pieceSeconds: options.pieceSeconds,
          overlapSeconds: options.overlapSeconds,
          cutter: ffmpegCutter,
        });
  const started = performance.now();
  const result = await timer.time({
    audio,
    lyrics,
    durationSeconds,
    ...(options.language === undefined ? {} : { language: options.language }),
    fetch: (input, init) => fetch(input, init),
    log,
  });
  return {
    result,
    timings: [{ label: timer.model, ms: performance.now() - started }],
    durationSeconds,
  };
}

/** Rebuild one service's answer from the folder an earlier run saved. */
async function surveySaved(
  service: ServiceName,
  options: RunOptions,
  lyrics: string,
): Promise<SurveyAnswer> {
  const path = `${options.fromDir}/${service}.raw.json`;
  const file = Bun.file(path);
  if (!(await file.exists())) throw new UsageError(`no saved answer at ${path}`);
  const saved: unknown = await file.json();
  const object = typeof saved === "object" && saved !== null ? (saved as Record<string, unknown>) : null;
  if (object === null || object.service !== service) {
    throw new UsageError(`${path} is not a ${service} answer this program saved`);
  }
  const durationSeconds = Number(object.durationSeconds);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new UsageError(`${path} has no durationSeconds, so its click track cannot be laid out`);
  }
  const language = options.language ?? null;
  const result =
    service === "elevenlabs"
      ? elevenLabsTiming(object as unknown as SavedElevenLabs, { language, durationSeconds })
      : openRouterTiming(object as unknown as SavedOpenRouter, { language, durationSeconds });
  return { result, timings: [], durationSeconds };
}

/** One service's whole pass: time the lyrics, fold them, write the files. */
async function surveyOne(
  service: ServiceName,
  options: RunOptions,
  audio: AudioInput | null,
  durationSeconds: number,
  lyrics: string,
  env: Record<string, string | undefined>,
  log: (line: string) => void,
): Promise<SurveyResult> {
  const {
    result,
    timings,
    durationSeconds: songSeconds,
  } =
    options.fromDir === null
      ? await surveyLive(service, options, audio!, durationSeconds, lyrics, env, log)
      : await surveySaved(service, options, lyrics);
  const timed = timeLyrics(result, lyrics, {
    language: options.language,
    durationSeconds: songSeconds,
  });

  const files: string[] = [];
  const rawPath = `${options.outDir}/${service}.raw.json`;
  await writeJson(rawPath, result.raw);
  files.push(rawPath);

  const timingPath = `${options.outDir}/${service}.timing.json`;
  await writeJson(timingPath, timed);
  files.push(timingPath);

  const clicksPath = `${options.outDir}/${service}.clicks.wav`;
  const samples = clickSamples(flattenPhrases(timed), songSeconds, CLICK_SAMPLE_RATE);
  await writeWav(clicksPath, samples, CLICK_SAMPLE_RATE);
  files.push(clicksPath);

  if (audio !== null) {
    const mixPath = `${options.outDir}/${service}.mix.wav`;
    await mixWithSong(audio, clicksPath, mixPath);
    files.push(mixPath);
  }

  return { service, timed, timings, files };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await Bun.write(path, `${JSON.stringify(value, null, 2)}\n`);
}

export interface SurveyOptions {
  options: RunOptions;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

/** Run every requested service and return each one's report text and files. */
export async function runSurvey(survey: SurveyOptions): Promise<{ results: SurveyResult[]; reports: string[] }> {
  const { options } = survey;
  const env = survey.env ?? process.env;
  const log = survey.log ?? (() => {});
  // Every key is checked before the out folder exists or the song is read: a run
  // that cannot finish should not leave half a folder behind.
  if (options.fromDir === null) {
    for (const service of options.services) keyFrom(env, service);
  }
  const lyrics = await Bun.file(options.lyricsPath).text();
  if (lyrics.trim() === "") throw new UsageError(`${options.lyricsPath} is empty`);
  await mkdir(options.outDir, { recursive: true });

  const audio: AudioInput | null = options.audioPath === null ? null : { path: resolve(options.audioPath) };
  const durationSeconds = audio === null ? 0 : await audioDuration(audio);

  const results: SurveyResult[] = [];
  const reports: string[] = [];
  for (const service of options.services) {
    const result = await surveyOne(service, options, audio, durationSeconds, lyrics, env, log);
    results.push(result);
    reports.push(
      renderReport({
        title: `${basename(options.audioPath ?? options.fromDir ?? "song")} — ${service}`,
        timed: result.timed,
        timings: result.timings,
      }),
    );
  }
  return { results, reports };
}

/** Shared error formatting: every command exits with the code this returns. */
export function describeError(error: unknown): { message: string; exitCode: number } {
  if (error instanceof UsageError) return { message: error.message, exitCode: 2 };
  return { message: error instanceof Error ? (error.stack ?? error.message) : String(error), exitCode: 1 };
}
