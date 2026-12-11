/** Human-readable report for a built chart. Pure formatting; no I/O. */

import { midiToNoteName } from "../chart/pitch";
import type { SongChart } from "../chart/types";

/** The plan's "unsure" line: below 0.6 a syllable is worth a listen. */
export const LOW_CONFIDENCE = 0.6;

export interface StageTiming {
  label: string;
  ms: number;
}

export interface ReportInput {
  chart: SongChart;
  /** Wall-clock time per stage, in the order they ran. */
  timings?: readonly StageTiming[];
  /** Reported cost of the run in US dollars, when the service reports one. */
  costUsd?: number | null;
  /** How that number was arrived at, printed after it. */
  costNote?: string | null;
}

const clock = (seconds: number) => seconds.toFixed(2).padStart(6);

function notesCell(syllable: { notes: { midi: number }[] }): string {
  if (syllable.notes.length === 0) return "— unvoiced";
  return syllable.notes.map((note) => midiToNoteName(note.midi)).join(" / ");
}

export function renderReport({ chart, timings = [], costUsd = null, costNote = null }: ReportInput): string {
  const width = Math.max(...chart.phrases.flatMap((p) => p.syllables.map((s) => s.text.length)), 4);
  const notesWidth = 10;
  const rows: string[] = [];

  chart.phrases.forEach((phrase, index) => {
    rows.push(`phrase ${index + 1}  ${clock(phrase.start)} – ${clock(phrase.end)}`);
    for (const syllable of phrase.syllables) {
      const confidence = syllable.confidence.toFixed(2);
      const flag = syllable.confidence < LOW_CONFIDENCE ? "  ?" : "";
      rows.push(
        `  ${syllable.text.padEnd(width)}  ${clock(syllable.start)}  ${clock(syllable.end)}  ${notesCell(syllable).padEnd(notesWidth)}  ${confidence}${flag}`,
      );
    }
  });

  const syllables = chart.phrases.flatMap((phrase) => phrase.syllables);
  const low = syllables.filter((syllable) => syllable.confidence < LOW_CONFIDENCE).length;
  const summary = [
    `${chart.source.title} — ${syllables.length} syllables, ${chart.phrases.length} phrases, ` +
      `${chart.language}, ${(chart.source.duration / 60).toFixed(2)} min`,
    `${low} low-confidence (below ${LOW_CONFIDENCE})${low > 0 ? " — those rows end with ?" : ""}`,
  ];
  if (timings.length > 0) {
    summary.push(`time: ${timings.map((t) => `${t.label} ${(t.ms / 1000).toFixed(1)}s`).join(", ")}`);
  }
  const cost = costUsd == null ? "not reported" : `$${costUsd.toFixed(3)}`;
  summary.push(costNote == null ? `cost: ${cost}` : `cost: ${cost} — ${costNote}`);

  return [
    "  syllable".padEnd(width + 10) + "start     end   note(s)      conf",
    ...rows,
    "",
    ...summary,
  ].join("\n");
}
