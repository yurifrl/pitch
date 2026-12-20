/**
 * What the results screen shows after a song (mock s5), worked out from the
 * chart and the final score, and handed from the singing screen to the results
 * screen in memory: a run is not kept, only the best score is (plan, "Not in
 * the first version": no history beyond the best score).
 */

import { lineWords } from "@shared/chart/layout";
import type { ChartPhrase, SongChart } from "@shared/chart/types";
import type { Colour, SongScore } from "./scoring";

export interface ColouredPart {
  text: string;
  /** null for a syllable that is never scored: drawn in plain ink. */
  colour: Colour | null;
}

export interface MissedPhrase {
  index: number;
  /** Song seconds the phrase starts at. */
  start: number;
  /** The phrase's words, each as its syllables with their colours. */
  words: ColouredPart[][];
  /** Syllables that ended red. */
  off: number;
}

export interface RunResult {
  /** 0 to 100, whole. */
  score: number;
  /** Shares of the scored syllables by colour, whole percents adding up to 100. */
  shares: Record<Colour, number>;
  /** Phrases with at least one scored syllable. */
  phrases: number;
  missed: MissedPhrase[];
  /** The playback rate the song ended at. */
  rate: number;
}

export function resultsOf(chart: Pick<SongChart, "phrases">, final: SongScore, rate: number): RunResult {
  const counts: Record<Colour, number> = { green: 0, amber: 0, red: 0 };
  for (const phrase of final.syllables) {
    for (const syllable of phrase) {
      if (syllable.scored) counts[syllable.colour ?? "red"] += 1;
    }
  }
  const missed = final.phrases
    .filter((phrase) => phrase.missed)
    .map((phrase): MissedPhrase => missedPhrase(chart.phrases[phrase.index]!, phrase.index, final));
  return {
    score: Math.round(final.score),
    shares: sharesOf(counts),
    phrases: final.phrases.filter((phrase) => phrase.scored).length,
    missed,
    rate,
  };
}

function missedPhrase(phrase: ChartPhrase, index: number, final: SongScore): MissedPhrase {
  const scores = final.syllables[index] ?? [];
  const words = lineWords(phrase).map((word) =>
    word.map((at): ColouredPart => ({ text: phrase.syllables[at]!.text, colour: scores[at]?.scored ? (scores[at]!.colour ?? "red") : null })),
  );
  const off = scores.filter((syllable) => syllable.scored && (syllable.colour ?? "red") === "red").length;
  return { index, start: phrase.start, words, off };
}

/** Whole percents that add up to 100, the largest remainders rounded up. */
function sharesOf(counts: Record<Colour, number>): Record<Colour, number> {
  const total = counts.green + counts.amber + counts.red;
  if (total === 0) return { green: 0, amber: 0, red: 0 };
  const keys: Colour[] = ["green", "amber", "red"];
  const exact = keys.map((key) => (100 * counts[key]) / total);
  const shares = exact.map(Math.floor);
  const order = keys.map((_, i) => i).sort((a, b) => exact[b]! - shares[b]! - (exact[a]! - shares[a]!));
  for (let left = 100 - shares.reduce((a, b) => a + b, 0), k = 0; left > 0; left -= 1, k += 1) shares[order[k % 3]!]! += 1;
  return { green: shares[0]!, amber: shares[1]!, red: shares[2]! };
}

/** "2 sílabas fora", "1 sílaba fora". */
export function offLabel(off: number): string {
  return `${off} ${off === 1 ? "sílaba" : "sílabas"} fora`;
}

const runs = new Map<string, RunResult>();

/** The singing screen leaves the run here for the results screen. */
export function saveRun(songId: string, run: RunResult): void {
  runs.set(songId, run);
}

export function lastRun(songId: string): RunResult | undefined {
  return runs.get(songId);
}
