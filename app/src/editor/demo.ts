/**
 * The web preview's song for the editor. The app's demo songs (`src/demo.ts`)
 * carry charts with no phrases, which leaves the editor nothing to show, so
 * with `?demo` a song with an empty chart gets this one: six lines of "Vem que
 * a luz", the fourth being the mock's phrase, with "vai" and "gar" unsure.
 * It is saved through the library like any edited chart, so the draft and
 * "Pronto" run on the same code as on the phone.
 */

import type { ChartSyllable, SongChart } from "../shared/chart";
import type { Library } from "../storage/library";

/** text (a leading "-" continues a word), start, end, notes, confidence. */
type Row = readonly [string, number, number, readonly number[], number?];

const LINES: readonly (readonly Row[])[] = [
  [["Na", 52.0, 52.4, [60]], ["ja", 52.45, 52.8, [62]], ["-ne", 52.85, 53.2, [64]], ["-la", 53.25, 54.4, [64]], ["a", 54.5, 54.8, [62]], ["ma", 54.85, 55.2, [60]], ["-nhã", 55.25, 56.6, [59]]],
  [["di", 57.5, 57.8, [57]], ["-zen", 57.85, 58.2, [59]], ["-do", 58.25, 58.6, [60]], ["teu", 58.7, 59.1, [62]], ["no", 59.2, 59.5, [64]], ["-me", 59.55, 61.0, [62]]],
  [["o", 64.0, 64.3, [60]], ["céu", 64.35, 65.6, [64]], ["a", 65.7, 66.0, [62]], ["-briu", 66.05, 66.5, [60]], ["de", 66.6, 66.9, [59]], ["no", 66.95, 67.3, [57]], ["-vo", 67.35, 69.0, [57]]],
  [["Vem", 71.5, 71.92, [57]], ["que", 71.98, 72.42, [57]], ["a", 72.48, 72.88, [59]], ["luz", 72.95, 74.55, [64]], ["vai", 74.62, 75.05, [61], 0.42], ["che", 75.1, 75.53, [60], 0.9], ["-gar", 75.6, 77.2, [57, 55], 0.5]],
  [["e", 78.5, 78.8, [60]], ["o", 78.85, 79.1, [62]], ["que", 79.15, 79.5, [64]], ["do", 79.55, 79.9, [65], 0.35], ["-ía", 79.95, 80.4, [64]], ["pas", 80.5, 80.9, [62]], ["-sou", 80.95, 82.6, [60]]],
  [["can", 86.0, 86.4, [57]], ["-ta", 86.45, 86.8, [59]], ["co", 86.9, 87.2, [60]], ["-mi", 87.25, 87.6, [62]], ["-go", 87.65, 89.0, []]],
];

function syllable([raw, start, end, midis, confidence = 0.92]: Row): ChartSyllable {
  const step = (end - start) / Math.max(1, midis.length);
  return {
    text: raw.replace(/^-/, ""),
    start,
    end,
    notes: midis.map((midi, i) => ({ midi, start: round(start + i * step), end: round(start + (i + 1) * step) })),
    confidence: midis.length === 0 ? 0 : confidence,
    wordStart: !raw.startsWith("-"),
    kind: "sung",
    edited: false,
  };
}

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

export function demoChart(id: string, title: string, duration: number): SongChart {
  return {
    version: 1,
    source: { id, title, duration },
    language: "pt",
    provider: { name: "demo", builtAt: "2026-12-12T10:00:00.000Z" },
    phrases: LINES.map((rows, line) => {
      const syllables = rows.map(syllable);
      return { start: syllables[0]!.start, end: syllables.at(-1)!.end, line, syllables };
    }),
  };
}

/** Gives a demo song with an empty chart the editor's demo chart, once. */
export async function seedEditorDemo(library: Library, id: string): Promise<void> {
  const chart = await library.chart(id);
  if (chart.phrases.length > 0) return;
  await library.saveChart(id, demoChart(id, chart.source.title, chart.source.duration));
}
