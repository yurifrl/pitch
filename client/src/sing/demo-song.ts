/**
 * The web preview's song to sing: "Vem que a luz", the mocks' own made-up
 * lyric, charted by hand on the notes the mock draws, and a fake singer who
 * sings it a little off so the stage shows all three colours.
 *
 * Only the preview (`?demo`) and the tests use it: the preview's microphone
 * (`mic/fake-source.ts`) sings `singerAt` through the real detector.
 */

import type { ChartSyllable, SongChart } from "@shared/chart/types";
import { resultsOf, type RunResult } from "./results";
import { SongScoring } from "./scoring";

/** A syllable: text, its note or notes, its length in seconds. "-" before a syllable joins it to the word before. */
type Spec = [text: string, midi: number | number[] | null, seconds: number];

const A3 = 57;
const B3 = 59;
const C4 = 60;
const D4 = 62;
const E4 = 64;
const G3 = 55;
const F3 = 53;
const E3 = 52;

const LINES: Spec[][] = [
  [["Vem", A3, 0.35], ["que", A3, 0.3], ["a", B3, 0.3], ["luz", E4, 0.95], ["vai", D4, 0.35], ["che", C4, 0.3], ["-gar", [A3, G3], 0.8]],
  [["e", G3, 0.3], ["o", A3, 0.3], ["mar", C4, 0.7], ["vai", B3, 0.35], ["me", A3, 0.3], ["le", G3, 0.3], ["-var", A3, 0.8]],
  [["na", E3, 0.3], ["a", G3, 0.25], ["-rei", A3, 0.35], ["-a", G3, 0.3], ["o", F3, 0.3], ["teu", A3, 0.6], ["no", G3, 0.35], ["-me", E3, 0.9]],
  [["Vem", A3, 0.35], ["que", A3, 0.3], ["a", B3, 0.3], ["luz", E4, 0.95], ["vai", D4, 0.35], ["fi", C4, 0.3], ["-car", [B3, A3], 0.8]],
  [["lá", C4, 0.4], ["no", B3, 0.3], ["a", A3, 0.25], ["-zul", C4, 0.7], ["do", B3, 0.3], ["lu", A3, 0.35], ["-ar", G3, 0.9]],
  [["e", G3, 0.3], ["eu", A3, 0.35], ["vou", C4, 0.45], ["can", B3, 0.4], ["-tar", A3, 1.2]],
];

const FIRST = 2;
const GAP = 1.5;

function line(specs: Spec[], start: number, index: number): SongChart["phrases"][number] {
  let at = start;
  const syllables = specs.map(([raw, midi, seconds], s): ChartSyllable => {
    const joined = raw.startsWith("-");
    const text = joined ? raw.slice(1) : raw;
    const from = at;
    at += seconds + 0.05;
    const list = midi === null ? [] : Array.isArray(midi) ? midi : [midi];
    const step = seconds / Math.max(1, list.length);
    return {
      text,
      start: from,
      end: from + seconds,
      notes: list.map((m, k) => ({ midi: m, start: from + k * step, end: from + (k + 1) * step })),
      // One guessed note, so the stage shows the chart's own doubt too.
      confidence: index === 2 && s === 5 ? 0.5 : 0.9,
      wordStart: s === 0 || !joined,
      kind: "sung",
      edited: false,
    };
  });
  return { start, end: syllables.at(-1)!.end, line: index, syllables };
}

/** The demo song's chart: six lines, about forty seconds. */
export function demoChart(title = "Vem que a luz"): SongChart {
  const phrases: SongChart["phrases"] = [];
  let start = FIRST;
  LINES.forEach((specs, index) => {
    const phrase = line(specs, start, index);
    phrases.push(phrase);
    start = phrase.end + GAP;
  });
  return {
    version: 1,
    source: { id: "demo-vem", title, duration: Math.ceil(start + 2) },
    language: "pt",
    provider: { name: "demo", builtAt: "2026-12-14T10:00:00.000Z" },
    phrases,
  };
}

export interface FakeSinger {
  /** Cents the singer sits off each note; may be a function of the note's index. */
  cents?: number | ((noteIndex: number) => number);
  /** Whole octaves the singer sings away from the chart. */
  octave?: number;
  /** Notes the singer leaves out, by index in song order. */
  skip?: (noteIndex: number) => boolean;
  /** Seconds late the singer comes in on each note. */
  lateBy?: number;
}

/**
 * The fake singer's note at a moment of the song: the chart's note there, off by
 * the singer's cents and octave, with a small wobble so the voice line is alive.
 * Pure, so a test can ask any time.
 */
export function singerAt(chart: Pick<SongChart, "phrases">, t: number, singer: FakeSinger = {}): number | null {
  let index = 0;
  for (const phrase of chart.phrases) {
    if (t < phrase.start - 0.5 || t > phrase.end + 0.5) {
      index += phrase.syllables.reduce((n, syllable) => n + syllable.notes.length, 0);
      continue;
    }
    for (const syllable of phrase.syllables) {
      if (syllable.kind === "spoken") {
        index += syllable.notes.length;
        continue;
      }
      for (const note of syllable.notes) {
        const from = note.start + (singer.lateBy ?? 0);
        if (t >= from && t < note.end) {
          if (singer.skip?.(index)) return null;
          const cents = typeof singer.cents === "function" ? singer.cents(index) : (singer.cents ?? 0);
          const wobble = Math.sin(t * 2 * Math.PI * 5.5) * 0.08;
          return note.midi + 12 * (singer.octave ?? 0) + cents / 100 + wobble;
        }
        index += 1;
      }
    }
  }
  return null;
}

/** The demo singer: close on most notes, a bit flat on some, lost on a few. */
export const DEMO_SINGER: FakeSinger = {
  cents: (note) => [-8, 12, -45, 5, -18, 60, 140, -10, 25, 8, -5, 40][note % 12]!,
  skip: (note) => note % 13 === 7,
  lateBy: 0.04,
};

/** Feed a fake singer to `hear` every 25 ms of song time, from `from` to `until`. */
export function singThrough(
  chart: Pick<SongChart, "phrases">,
  hear: (t: number, midi: number | null) => void,
  singer: FakeSinger = DEMO_SINGER,
  from = 0,
  until = (chart.phrases.at(-1)?.end ?? 0) + 1,
): void {
  for (let t = from; t <= until; t += 0.025) hear(t, singerAt(chart, t, singer));
}

/** The demo singer's whole run of a song at full speed, as the results screen shows a run. */
export function demoRun(chart: SongChart): RunResult {
  const scoring = new SongScoring(chart);
  singThrough(chart, (t, midi) => scoring.feed(t, midi));
  return resultsOf(chart, scoring.final(), 1);
}
