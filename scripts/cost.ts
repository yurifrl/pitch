/**
 * The bill, as far as it can be known.
 *
 * Music.ai publishes a price per minute for every module
 * (https://music.ai/pricing/) but no API field reports what a job actually
 * billed, so this is an estimate from the published prices. Which modules a
 * workflow runs is not published either — pass `--rate` to drop the ones that
 * do not apply.
 */

import { UsageError } from "./errors";
export interface Rate {
  /** Module name as the price list prints it. */
  label: string;
  usdPerMinute: number;
}

/**
 * The modules the step 0 pipeline expects: the vocals and instrumental stems,
 * syllable alignment over the supplied lyrics, and the vocal pitch tracker.
 * Prices are the list column on https://music.ai/pricing/ (the page also shows
 * a lower committed-plan column).
 */
export const PUBLISHED_RATES: readonly Rate[] = [
  {
    label: "Utilities - Lyrics and speech alignment (Syllable alignment)",
    usdPerMinute: 0.09,
  },
  { label: "Classification - Vocal pitch tracker", usdPerMinute: 0.05 },
  { label: "Stem separation - Vocals stems", usdPerMinute: 0.1 },
  { label: "Stem separation - Instrumental stem", usdPerMinute: 0.05 },
];

/** `--rate "Label=0.09"`: one published per-minute price. */
export function parseRate(value: string): Rate {
  const equals = value.indexOf("=");
  const label = equals > 0 ? value.slice(0, equals) : "";
  const price = Number(value.slice(equals + 1));
  if (!label || !Number.isFinite(price) || price < 0) {
    throw new UsageError(`--rate needs "module name=usdPerMinute", got "${value}"`);
  }
  return { label, usdPerMinute: price };
}

export function estimateCost(seconds: number, rates: readonly Rate[]): { usd: number; note: string } {
  const minutes = seconds / 60;
  if (rates.length === 0) return { usd: 0, note: "no --rate given, cannot estimate" };
  const usd = rates.reduce((sum, rate) => sum + rate.usdPerMinute * minutes, 0);
  const breakdown = rates.map((rate) => `${rate.label} $${rate.usdPerMinute}/min`).join(" + ");
  return {
    usd,
    note: `estimate: ${minutes.toFixed(2)} min of ${breakdown}; Music.ai reports no billed amount per job`,
  };
}
