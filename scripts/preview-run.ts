/**
 * The work behind `bun scripts/preview.ts`: cut an excerpt of a song, lay its
 * chart out on the singing screen, and write one HTML file that plays the two
 * together.
 *
 * The build side does everything that needs a clock or a font estimate; the page
 * only draws numbers and follows the audio, so the same template serves every
 * song.
 */

import { mkdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { excerptWindow, sliceChart, sliceFrames, type ExcerptWindow } from "../chart/excerpt";
import { isUnsure, layoutPhrase, lineWords, pitchPolylines, type Screen } from "../chart/layout";
import { UNSURE_CONFIDENCE, type ChartPhrase, type ChartSyllable, type SongChart } from "../chart/types";
import { framesOf, readAnswer } from "../pitch/client";
import { cutExcerpt } from "./audio";
import { first, parseFlags, required } from "./cli";
import { UsageError } from "./errors";
import { renderPreview, type PageScreen, type PageSyllable, type PreviewPage } from "./preview-page";

/** A page bigger than this is not a preview any more: it stops opening anywhere. */
const MAX_BYTES = 1_500_000;

export interface PreviewOptions {
  chartPath: string;
  pitchPath: string;
  audioPath: string;
  outPath: string;
  /** Song seconds the excerpt starts at; null means near the 30% mark. */
  start: number | null;
  /** Length of the excerpt in seconds. */
  seconds: number | null;
  /** The title to show, or null to use the chart's own. */
  title: string | null;
}

/** Flags to options. Every path is taken relative to the working directory. */
export function parsePreviewOptions(argv: readonly string[]): PreviewOptions {
  const { flags } = parseFlags(argv);
  const start = first(flags, "start");
  const seconds = first(flags, "seconds");
  const startSeconds = start === undefined ? null : Number(start);
  const lengthSeconds = seconds === undefined ? null : Number(seconds);
  if (startSeconds !== null && !Number.isFinite(startSeconds)) {
    throw new UsageError(`--start must be a number of seconds, not "${start}"`);
  }
  if (lengthSeconds !== null && !(Number.isFinite(lengthSeconds) && lengthSeconds > 0)) {
    throw new UsageError(`--seconds must be a positive number of seconds, not "${seconds}"`);
  }
  const title = first(flags, "title");
  return {
    chartPath: resolve(required(flags, "chart")),
    pitchPath: resolve(required(flags, "pitch")),
    audioPath: resolve(required(flags, "audio")),
    outPath: resolve(required(flags, "out")),
    start: startSeconds,
    seconds: lengthSeconds,
    title: title === undefined || title.trim() === "" ? null : title,
  };
}

/**
 * Text width in pixels, for choosing a font size.
 *
 * The page measures again with the font it draws and squeezes anything wider
 * than its box, so this only has to be close — but it errs wide on purpose: a
 * build-time estimate that runs narrow costs a visibly squeezed word, while one
 * that runs wide costs a slightly smaller font on the whole phrase. The 1.14 is
 * measured against Avenir Next at 16px, the font the page asks for first.
 */
function estimateWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const char of text) {
    if (char === " ") em += 0.28;
    else if ("ijltfrI.,;:!|'\"()[]".includes(char)) em += 0.31;
    else if ("mwMW@".includes(char)) em += 0.86;
    else if (char >= "A" && char <= "Z") em += 0.72;
    else em += 0.55;
  }
  return em * fontSize * 1.14;
}

/**
 * A chart file has no reader of its own; refuse one that is not a chart.
 *
 * A chart built before syllables carried `wordStart` cannot say where its words
 * begin, and a preview that guessed would glue them together, so an old chart is
 * refused rather than rendered: the fix is to rebuild it, not to guess.
 */
function readChart(body: string): SongChart {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new UsageError("--chart is not JSON; point it at a chart.json");
  }
  const chart = parsed as Partial<SongChart>;
  if (chart.version !== 1 || !Array.isArray(chart.phrases) || chart.source === undefined) {
    throw new UsageError("--chart is not a SongChart: no version 1, source or phrases");
  }
  for (const phrase of chart.phrases) {
    for (const syllable of phrase.syllables) {
      if (typeof syllable.wordStart !== "boolean") {
        throw new UsageError(
          "--chart was built before syllables carried wordStart, so its words cannot be found; rebuild it with scripts/pitch-run.ts --from",
        );
      }
    }
  }
  return chart as SongChart;
}


/** The rows the gutter marks: the note the phrase sings most, and its range. */
function marksOf(syllables: readonly ChartSyllable[]): {
  target: number | null;
  band: [number, number] | null;
} {
  const counts = new Map<number, number>();
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const syllable of syllables) {
    for (const note of syllable.notes) {
      low = Math.min(low, note.midi);
      high = Math.max(high, note.midi);
    }
    const midi = syllable.notes[0]?.midi;
    if (midi !== undefined) counts.set(midi, (counts.get(midi) ?? 0) + 1);
  }
  let target: number | null = null;
  let most = 0;
  for (const [midi, count] of counts) {
    if (count <= most) continue;
    most = count;
    target = midi;
  }
  return { target, band: low <= high ? [low, high] : null };
}

/** The screen's words, as text with its first and last syllable on the screen. */
function wordsOf(phrase: ChartPhrase, screen: Screen): Array<[string, number, number]> {
  const first = screen.syllables[0]?.index ?? 0;
  const last = screen.syllables.at(-1)?.index ?? -1;
  const words: Array<[string, number, number]> = [];
  for (const word of lineWords(phrase)) {
    const from = Math.max(word[0]!, first);
    const to = Math.min(word.at(-1)!, last);
    if (from > to) continue;
    const text = phrase.syllables
      .slice(from, to + 1)
      .map((syllable) => syllable.text)
      .join("");
    words.push([text, from - first, to - first]);
  }
  return words;
}

export interface PreviewRun {
  options: PreviewOptions;
  log?: (line: string) => void;
}

/** What the run produced, before the page is written. */
export interface PreviewAnswer {
  outPath: string;
  /** Size of the written page, in bytes. */
  bytes: number;
  window: ExcerptWindow;
  phrases: number;
  syllables: number;
  unsure: number;
}

/**
 * Read the chart and the pitch, cut the audio, lay out every phrase in the
 * excerpt, and write the page.
 *
 * The audio goes to a temporary file and is removed again: the excerpt lives
 * inside the page, and a stray mp3 next to the chart would be a file nobody
 * asked for.
 */
export async function runPreview(run: PreviewRun): Promise<{ result: PreviewAnswer; report: string }> {
  const { options } = run;
  const log = run.log ?? ((): void => {});
  const chart = readChart(await Bun.file(options.chartPath).text());
  const pitch = readAnswer(await Bun.file(options.pitchPath).text());

  const window = excerptWindow(chart, {
    ...(options.start === null ? {} : { start: options.start }),
    ...(options.seconds === null ? {} : { seconds: options.seconds }),
  });
  const excerpt = sliceChart(chart, window);
  const frames = sliceFrames(framesOf(pitch), window);
  if (excerpt.phrases.length === 0) {
    throw new UsageError(`no chart phrase falls inside ${window.start.toFixed(1)}s-${window.end.toFixed(1)}s`);
  }

  const phrases: PreviewPage["phrases"] = excerpt.phrases.map((phrase) => {
    const layout = layoutPhrase(phrase, estimateWidth);
    const marks = marksOf(phrase.syllables);
    const words = lineWords(phrase).map((word) => word.map((at) => phrase.syllables[at]!.text).join(""));
    const screens: PageScreen[] = layout.screens.map((screen) => {
      const syllables = screen.syllables.map((syllable): PageSyllable => ({
        text: syllable.text,
        start: syllable.start,
        end: syllable.end,
        midi: syllable.midi,
        held: syllable.held,
        connector: syllable.connector,
        marker: syllable.marker,
        textWidth: syllable.textWidth,
        unsure: syllable.unsure,
        onStrip: syllable.onStrip,
        notes: syllable.notes.map((note): [number, number, number, number] => [
          note.midi,
          note.y,
          note.start,
          note.end,
        ]),
        x: syllable.box.x,
        width: syllable.box.width,
        baseline: syllable.box.baseline,
      }));
      return {
        start: screen.start,
        end: screen.end,
        target: marks.target,
        band: marks.band,
        syllables,
        words: wordsOf(phrase, screen),
        trail: pitchPolylines(screen, frames),
      };
    });
    return { text: words.join(" "), stage: layout.stage, screens };
  });
  const syllables = excerpt.phrases.reduce((total, phrase) => total + phrase.syllables.length, 0);
  const unsure = excerpt.phrases.reduce(
    (total, phrase) => total + phrase.syllables.filter(isUnsure).length,
    0,
  );

  const tempPath = resolve(tmpdir(), `pitch-preview-${process.pid}.mp3`);
  let audio: string;
  try {
    log(`preview: cutting ${(window.end - window.start).toFixed(1)}s of ${basename(options.audioPath)}`);
    await cutExcerpt({ path: options.audioPath }, window.start, window.end - window.start, tempPath);
    audio = `data:audio/mpeg;base64,${Buffer.from(await Bun.file(tempPath).arrayBuffer()).toString("base64")}`;
  } finally {
    await unlink(tempPath).catch(() => undefined);
  }

  const page = renderPreview({
    file: basename(options.chartPath),
    language: excerpt.language,
    title: options.title ?? (chart.source.title || basename(options.audioPath).replace(/\.[^.]+$/, "")),
    span: window.end - window.start,
    counts: { phrases: phrases.length, syllables, unsure },
    phrases,
    audio,
  });

  await mkdir(dirname(options.outPath), { recursive: true });
  await Bun.write(options.outPath, page);
  const bytes = Buffer.byteLength(page);
  if (bytes > MAX_BYTES) {
    throw new Error(
      `${options.outPath} is ${(bytes / 1e6).toFixed(2)} MB, over the ${(MAX_BYTES / 1e6).toFixed(1)} MB a preview may be; pass a smaller --seconds`,
    );
  }

  const result: PreviewAnswer = {
    outPath: options.outPath,
    bytes,
    window,
    phrases: phrases.length,
    syllables,
    unsure,
  };
  log(`preview: wrote ${(bytes / 1e3).toFixed(0)} kB to ${options.outPath}`);
  return { result, report: renderPreviewReport(result, chart) };
}

/** The few lines the owner reads after a run. */
export function renderPreviewReport(result: PreviewAnswer, chart: SongChart): string {
  const rows = [
    `wrote      ${result.outPath}  ${(result.bytes / 1e3).toFixed(0)} kB`,
    `excerpt    ${result.window.start.toFixed(1)}s - ${result.window.end.toFixed(1)}s of ${chart.source.duration.toFixed(1)}s`,
    `phrases    ${result.phrases} with ${result.syllables} syllables`,
    `unsure     ${result.unsure} of ${result.syllables} syllables below confidence ${UNSURE_CONFIDENCE}`,
  ];
  return rows.join("\n");
}

