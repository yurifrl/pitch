/** Human-readable report for one service's timing. Pure formatting; no I/O. */

import { LOW_CONFIDENCE } from "../src/timing/lyrics";
import type { TimedLyrics } from "../src/timing/types";

export interface StageTiming {
  label: string;
  ms: number;
}

export interface ReportInput {
  /** What to call the row set: the service, or the file it was replayed from. */
  title: string;
  timed: TimedLyrics;
  /** Wall-clock time per stage, in the order they ran. */
  timings?: readonly StageTiming[];
}

const clock = (seconds: number) => seconds.toFixed(2).padStart(7);

/** One table per service: every syllable, when it starts, how sure the service is. */
export function renderReport({ title, timed, timings = [] }: ReportInput): string {
  const width = Math.max(
    "syllable".length,
    ...timed.phrases.flatMap((phrase) => phrase.syllables.map((s) => s.text.length)),
  );
  const rows: string[] = [];

  timed.phrases.forEach((phrase, index) => {
    rows.push(`  ${`line ${index + 1}`.padEnd(width)}  ${clock(phrase.start)} – ${clock(phrase.end)}`);
    for (const syllable of phrase.syllables) {
      const confidence = syllable.confidence.toFixed(2);
      const flag = syllable.confidence < LOW_CONFIDENCE ? "  ?" : "";
      rows.push(`  ${syllable.text.padEnd(width)}  ${clock(syllable.start)}  ${clock(syllable.end)}  ${confidence}${flag}`);
    }
  });

  const syllables = timed.phrases.flatMap((phrase) => phrase.syllables);
  const summary = [
    `${title} — ${syllables.length} syllables, ${timed.phrases.length} lines, ` +
      `${timed.language ?? "language not reported"}, ${(timed.duration / 60).toFixed(2)} min`,
    `${timed.lowConfidence} syllables below ${LOW_CONFIDENCE} (guessed between neighbours, or barely heard)`,
  ];
  if (timings.length > 0) {
    summary.push(`time: ${timings.map((stage) => `${stage.label} ${(stage.ms / 1000).toFixed(1)}s`).join(", ")}`);
  }
  summary.push(`cost: ${timed.cost.usd === null ? "not reported" : `$${timed.cost.usd.toFixed(4)}`} — ${timed.cost.note}`);

  const header = `  ${"syllable".padEnd(width)}  ${"start".padStart(7)}  ${"end".padStart(7)}  conf`;
  return [header, ...rows, "", ...summary].join("\n");
}
