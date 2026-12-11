/**
 * The command behind `bun scripts/pitch-test.ts`.
 *
 * Takes the timing an earlier run derived, asks the pitch service for the
 * song's pitch line, and puts the two together into a chart: one note (or a few)
 * for every syllable. Writes four files into `--out`:
 *
 *  - `pitch.raw.json`  what the service answered, exactly as it arrived
 *  - `chart.json`      the SongChart the app reads
 *  - `guide.wav`       every chart note as a sine tone, for the by-ear check
 *  - `guide.mix.wav`   the guide under the song (needs `--audio`)
 *
 * `--from` skips the network and rebuilds everything from `pitch.raw.json`.
 */

import { mkdir } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { buildSongChart } from "../chart/build";
import { GUIDE_SAMPLE_RATE, guideSamples } from "../chart/guide";
import { midiToNoteName } from "../chart/pitch";
import type { SongChart } from "../chart/types";
import { framesOf, pitchClient, readAnswer, type PitchAnswer } from "../pitch/client";
import { flattenPhrases, readTimedLyrics, type TimedLyrics } from "../timing/types";
import { mixWithSong } from "./audio";
import { first, parseFlags, required, UsageError } from "./cli";
import { writeWav } from "./wav";

/** The files this command writes, in the order it writes them. */
const RAW_FILE = "pitch.raw.json";
const CHART_FILE = "chart.json";
const GUIDE_FILE = "guide.wav";
const GUIDE_MIX_FILE = "guide.mix.wav";
const TIMING_FILE = "elevenlabs.timing.json";

export interface PitchRunOptions {
  /** The song, or null when replaying a saved answer. */
  audioPath: string | null;
  /** Folder holding a saved `pitch.raw.json`; null means call the service. */
  fromDir: string | null;
  /** The `*.timing.json` this chart's syllables come from. */
  timingPath: string;
  outDir: string;
  /** Base URL of the service; null under `--from`. */
  server: string | null;
  /** Overrides the source title in the chart. */
  title: string | null;
}

/** Default output folder: `out/<song name>`, never the song's own folder. */
function defaultOutDir(audioPath: string | null, fromDir: string | null): string {
  const named = audioPath ?? fromDir;
  const stem = named === null ? "song" : basename(named).replace(/\.[^.]+$/, "");
  return resolve("out", stem);
}

/** Read the flags into options, refusing anything ambiguous before any work. */
export function parsePitchOptions(argv: readonly string[]): PitchRunOptions {
  const { flags, positionals } = parseFlags(argv);
  if (positionals.length > 0) {
    throw new UsageError(`unexpected argument "${positionals[0]}"; every input is a flag`);
  }
  const audioPath = first(flags, "audio") ?? null;
  const fromDir = first(flags, "from") ?? null;
  if (audioPath === null && fromDir === null) {
    throw new UsageError("give --audio <song> to call the service, or --from <folder> to replay a saved answer");
  }
  const timing = first(flags, "timing");
  const timingPath =
    timing !== undefined && timing !== ""
      ? resolve(timing)
      : fromDir === null
        ? required(flags, "timing")
        : resolve(fromDir, TIMING_FILE);
  const server = first(flags, "server") ?? null;
  if (fromDir === null && (server === null || server === "")) {
    throw new UsageError("missing --server; a live run needs the pitch service's base URL");
  }
  const requested = first(flags, "out");
  const outDir = requested === undefined || requested === "" ? defaultOutDir(audioPath, fromDir) : resolve(requested);
  const fixtureDir = resolve("fixtures");
  if (outDir === fixtureDir || outDir.startsWith(`${fixtureDir}/`)) {
    throw new UsageError(`--out ${outDir} is inside the committed fixtures; pick another folder`);
  }
  const title = first(flags, "title");
  return {
    audioPath,
    fromDir,
    timingPath,
    outDir,
    server,
    title: title === undefined || title === "" ? null : title,
  };
}

export interface PitchRun {
  answer: PitchAnswer;
  chart: SongChart;
  files: string[];
  /** The lines to print: the table, then what it is. */
  report: string;
}

export interface RunPitchOptions {
  options: PitchRunOptions;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

/** The secret, read before anything is written or sent. */
function secretFrom(env: Record<string, string | undefined>): string {
  const secret = env["PITCH_SECRET"];
  if (secret === undefined || secret === "") {
    throw new UsageError("PITCH_SECRET is not set; the service refuses requests without it");
  }
  return secret;
}

/**
 * Measure, build the chart, write the files.
 *
 * The order matters: the secret and the timing file are checked before the out
 * folder exists, so a run that cannot finish leaves nothing behind.
 */
export async function runPitch(run: RunPitchOptions): Promise<PitchRun> {
  const { options } = run;
  const env = run.env ?? process.env;
  const log = run.log ?? (() => {});
  const secret = options.fromDir === null ? secretFrom(env) : null;
  const timed = readTimedLyrics(await Bun.file(options.timingPath).text());
  const syllables = flattenPhrases(timed);
  if (syllables.length === 0) {
    throw new UsageError(`${options.timingPath} has no syllables; run the timing step first`);
  }

  await mkdir(options.outDir, { recursive: true });
  const answer =
    options.fromDir !== null
      ? readAnswer(await Bun.file(resolve(options.fromDir, RAW_FILE)).text())
      : await measure(options, secret!, log);

  const rawPath = resolve(options.outDir, RAW_FILE);
  await Bun.write(rawPath, `${JSON.stringify(answer, null, 2)}\n`);

  const source = sourceOf(options, timed);
  const chart = buildSongChart({
    source,
    language: timed.language ?? "und",
    provider: {
      name: answer.model,
      detail: `${answer.model} on ${answer.device}`,
      builtAt: new Date().toISOString(),
    },
    syllables,
    frames: framesOf(answer),
  });
  const chartPath = resolve(options.outDir, CHART_FILE);
  await Bun.write(chartPath, `${JSON.stringify(chart, null, 2)}\n`);

  const guidePath = resolve(options.outDir, GUIDE_FILE);
  await writeWav(guidePath, guideSamples(chart, { sampleRate: GUIDE_SAMPLE_RATE }), GUIDE_SAMPLE_RATE);
  const files = [rawPath, chartPath, guidePath];
  if (options.audioPath !== null) {
    const mixPath = resolve(options.outDir, GUIDE_MIX_FILE);
    await mixWithSong({ path: options.audioPath }, guidePath, mixPath);
    files.push(mixPath);
  }

  return { answer, chart, files, report: renderPitchReport({ title: source.title, answer, chart, files }) };
}

/** One live measurement, with the request shape the service documents. */
async function measure(
  options: PitchRunOptions,
  secret: string,
  log: (line: string) => void,
): Promise<PitchAnswer> {
  const client = pitchClient({ baseUrl: options.server!, secret, fetch: (input, init) => fetch(input, init) });
  log(`pitch: asking ${options.server} for ${basename(options.audioPath!)}`);
  return client.pitch({ path: options.audioPath! });
}

function sourceOf(options: PitchRunOptions, timed: TimedLyrics): SongChart["source"] {
  const named = options.audioPath ?? options.fromDir ?? "song";
  const stem = basename(named).replace(/\.[^.]+$/, "");
  return { id: stem, title: options.title ?? stem, duration: timed.duration };
}

export interface PitchReportInput {
  title: string;
  answer: PitchAnswer;
  chart: SongChart;
  files: readonly string[];
}

/** The table the owner reads, plus the line that says what it is. */
export function renderPitchReport(input: PitchReportInput): string {
  const rows: string[] = [];
  let syllables = 0;
  let voiced = 0;
  let notes = 0;
  for (const phrase of input.chart.phrases) {
    rows.push(`  line ${phrase.start.toFixed(2)} – ${phrase.end.toFixed(2)}`);
    for (const syllable of phrase.syllables) {
      syllables += 1;
      notes += syllable.notes.length;
      if (syllable.notes.length > 0) voiced += 1;
      const names = syllable.notes.length === 0 ? "—" : syllable.notes.map((note) => midiToNoteName(note.midi)).join("→");
      rows.push(
        `  ${syllable.text.padEnd(10)}  ${names.padEnd(10)}  ${syllable.start.toFixed(2).padStart(7)}  ${syllable.end
          .toFixed(2)
          .padStart(7)}  ${syllable.confidence.toFixed(2)}`,
      );
    }
  }

  const frames = input.answer.frames.length;
  const pitched = input.answer.frames.reduce((total, [hz]) => total + (hz > 0 ? 1 : 0), 0);
  const summary = [
    `${input.title} — ${syllables} syllables, ${voiced} with a note, ${notes} notes, ${frames} frames (${pitched} pitched)`,
    `pitch: ${input.answer.model} on ${input.answer.device}, ${input.answer.seconds_taken.toFixed(1)} s for ${input.answer.duration.toFixed(1)} s of audio, ${input.answer.hop_ms} ms frames`,
    `wrote: ${input.files.join(", ")}`,
  ];
  const header = `  ${"syllable".padEnd(10)}  ${"note".padEnd(10)}  ${"start".padStart(7)}  ${"end".padStart(7)}  conf`;
  return [header, ...rows, "", ...summary].join("\n");
}
