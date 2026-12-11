/**
 * The command behind `bun scripts/timing-test.ts`.
 *
 * One song and its lyrics go to ElevenLabs forced alignment, and the answer
 * lands in `<out>` as four files the owner can inspect and listen to:
 *
 *  - `elevenlabs.raw.json`    what the service answered, exactly as it arrived
 *  - `elevenlabs.timing.json` the syllables this program derived from it
 *  - `elevenlabs.clicks.wav`  a click where every syllable starts
 *  - `elevenlabs.mix.wav`     the song with those clicks under it (needs --audio)
 *
 * `--from` skips the service and rebuilds the same files from the `raw.json`
 * of an earlier run, so the report and the click track can be checked without
 * a key or a bill.
 */
import { mkdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { CLICK_SAMPLE_RATE, clickSamples } from "../chart/clicks";
import { elevenLabsTimer, elevenLabsTiming, type SavedElevenLabs } from "../timing/elevenlabs";
import { timeLyrics } from "../timing/lyrics";
import { flattenPhrases } from "../timing/types";
import type { AudioInput, TimedLyrics, TimingResult } from "../timing/types";
import { audioDuration, mixWithSong } from "./audio";
import { UsageError } from "./errors";
import { renderReport, type StageTiming } from "./report";
import { writeWav } from "./wav";

export { UsageError };

/** The one timing service, which names the files a run writes. */
export const SERVICE = "elevenlabs";

/** Where the key comes from; named in the error, never printed. */
const KEY_ENV = "ELEVENLABS_API_KEY";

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

export interface RunOptions {
  lyricsPath: string;
  audioPath: string | null;
  /** Folder to read the saved answer from; null means call the service. */
  fromDir: string | null;
  outDir: string;
  language: string | undefined;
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
    throw new UsageError("give --audio <song> to call the service, or --from <folder> to replay a saved answer");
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
    lyricsPath,
    audioPath,
    fromDir,
    outDir,
    language: first(flags, "language") || undefined,
  };
}

/** What the run produced, before anything is written. */
export interface SurveyResult {
  timed: TimedLyrics;
  timings: StageTiming[];
  files: string[];
}

/** A key from the environment, named in the error but never printed. */
function keyFrom(env: Record<string, string | undefined>): string {
  const value = env[KEY_ENV];
  if (value === undefined || value === "") {
    throw new UsageError(`${KEY_ENV} is not set; export it to call the service, or use --from`);
  }
  return value;
}

/** What the service answered, how long it took, and how long the song is. */
interface SurveyAnswer {
  result: TimingResult;
  timings: StageTiming[];
  durationSeconds: number;
}

/** Time the lyrics live, and how long the service took. */
async function surveyLive(
  options: RunOptions,
  audio: AudioInput,
  durationSeconds: number,
  lyrics: string,
  env: Record<string, string | undefined>,
  log: (line: string) => void,
): Promise<SurveyAnswer> {
  const timer = elevenLabsTimer({ apiKey: keyFrom(env) });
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

/** Rebuild the answer from the folder an earlier run saved. */
async function surveySaved(options: RunOptions): Promise<SurveyAnswer> {
  const path = `${options.fromDir}/${SERVICE}.raw.json`;
  const file = Bun.file(path);
  if (!(await file.exists())) throw new UsageError(`no saved answer at ${path}`);
  const saved: unknown = await file.json();
  const object = typeof saved === "object" && saved !== null ? (saved as Record<string, unknown>) : null;
  if (object === null || object.service !== SERVICE) {
    throw new UsageError(`${path} is not a ${SERVICE} answer this program saved`);
  }
  const durationSeconds = Number(object.durationSeconds);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new UsageError(`${path} has no durationSeconds, so its click track cannot be laid out`);
  }
  const language = options.language ?? null;
  const result = elevenLabsTiming(object as unknown as SavedElevenLabs, { language, durationSeconds });
  return { result, timings: [], durationSeconds };
}

/** The whole pass: time the lyrics, fold them, write the files. */
async function surveyOne(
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
  } = options.fromDir === null
    ? await surveyLive(options, audio!, durationSeconds, lyrics, env, log)
    : await surveySaved(options);
  const language = options.language ?? result.language;
  if (language === null || language === undefined || language === "") {
    throw new UsageError("no language: pass --language pt or en, or use a saved answer that names one");
  }
  const timed = timeLyrics(result, lyrics, {
    language,
    durationSeconds: songSeconds,
  });

  const files: string[] = [];
  const rawPath = `${options.outDir}/${SERVICE}.raw.json`;
  await writeJson(rawPath, result.raw);
  files.push(rawPath);

  const timingPath = `${options.outDir}/${SERVICE}.timing.json`;
  await writeJson(timingPath, timed);
  files.push(timingPath);

  const clicksPath = `${options.outDir}/${SERVICE}.clicks.wav`;
  const samples = clickSamples(flattenPhrases(timed), songSeconds, CLICK_SAMPLE_RATE);
  await writeWav(clicksPath, samples, CLICK_SAMPLE_RATE);
  files.push(clicksPath);

  if (audio !== null) {
    const mixPath = `${options.outDir}/${SERVICE}.mix.wav`;
    await mixWithSong(audio, clicksPath, mixPath);
    files.push(mixPath);
  }

  return { timed, timings, files };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await Bun.write(path, `${JSON.stringify(value, null, 2)}\n`);
}

export interface SurveyOptions {
  options: RunOptions;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

/** Time the lyrics and return the report text and the files written. */
export async function runSurvey(survey: SurveyOptions): Promise<{ result: SurveyResult; report: string }> {
  const { options } = survey;
  const env = survey.env ?? process.env;
  const log = survey.log ?? (() => {});
  // The key is checked before the out folder exists or the song is read: a run
  // that cannot finish should not leave half a folder behind.
  if (options.fromDir === null) keyFrom(env);
  const lyrics = await Bun.file(options.lyricsPath).text();
  if (lyrics.trim() === "") throw new UsageError(`${options.lyricsPath} is empty`);
  await mkdir(options.outDir, { recursive: true });

  const audio: AudioInput | null = options.audioPath === null ? null : { path: resolve(options.audioPath) };
  const durationSeconds = audio === null ? 0 : await audioDuration(audio);

  const result = await surveyOne(options, audio, durationSeconds, lyrics, env, log);
  const report = renderReport({
    title: `${basename(options.audioPath ?? options.fromDir ?? "song")} — ${result.timed.service}`,
    timed: result.timed,
    timings: result.timings,
  });
  return { result, report };
}

/** Shared error formatting: every command exits with the code this returns. */
export function describeError(error: unknown): { message: string; exitCode: number } {
  if (error instanceof UsageError) return { message: error.message, exitCode: 2 };
  return { message: error instanceof Error ? (error.stack ?? error.message) : String(error), exitCode: 1 };
}
