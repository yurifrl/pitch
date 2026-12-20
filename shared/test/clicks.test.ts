import { describe, expect, test } from "bun:test";
import { CLICK_SAMPLE_RATE, clickSamples } from "../src/chart/clicks";
import type { AlignedUnit } from "../src/chart/types";

const SAMPLE_RATE = 8000;
const unit = (text: string, start: number, end: number, line: number): AlignedUnit => ({
  text,
  start,
  end,
  line,
  wordStart: true,
});

/** Peak amplitude within a window, in samples. */
function peakWithin(samples: Int16Array, from: number, to: number): number {
  let peak = 0;
  for (let index = from; index < Math.min(to, samples.length); index += 1) {
    peak = Math.max(peak, Math.abs(samples[index]!));
  }
  return peak;
}

describe("clickSamples", () => {
  test("puts a click at the first sample of each syllable", () => {
    const samples = clickSamples([unit("can", 1, 1.5, 0), unit("tar", 2, 2.5, 0)], 3, SAMPLE_RATE);
    expect(samples.length).toBe(3 * SAMPLE_RATE);
    expect(peakWithin(samples, 1 * SAMPLE_RATE, 1 * SAMPLE_RATE + 40)).toBeGreaterThan(1000);
    expect(peakWithin(samples, 2 * SAMPLE_RATE, 2 * SAMPLE_RATE + 40)).toBeGreaterThan(1000);
    // Nothing between the two clicks but the last click's own decay.
    expect(peakWithin(samples, 1.2 * SAMPLE_RATE, 1.9 * SAMPLE_RATE)).toBe(0);
  });

  test("starts a line at a higher pitch than a syllable inside it", () => {
    const samples = clickSamples([unit("can", 1, 1.5, 0), unit("tar", 3, 3.5, 0)], 4, SAMPLE_RATE);
    // Count the zero crossings over the first 20 ms of each click: a higher
    // pitch crosses zero more often.
    const crossings = (from: number): number => {
      let count = 0;
      const stop = from + Math.round(0.02 * SAMPLE_RATE);
      for (let index = from + 1; index < stop; index += 1) {
        if ((samples[index - 1]! < 0) !== (samples[index]! < 0)) count += 1;
      }
      return count;
    };
    expect(crossings(1 * SAMPLE_RATE)).toBeGreaterThan(crossings(3 * SAMPLE_RATE));
  });

  test("leaves the track silent where no syllable starts", () => {
    const samples = clickSamples([], 2, SAMPLE_RATE);
    expect(samples.length).toBe(2 * SAMPLE_RATE);
    expect(peakWithin(samples, 0, samples.length)).toBe(0);
  });

  test("ignores a syllable that starts outside the song", () => {
    const samples = clickSamples([unit("late", 9, 9.5, 0)], 2, SAMPLE_RATE);
    expect(peakWithin(samples, 0, samples.length)).toBe(0);
  });

  test("a unit outside the song does not use up its line's higher click", () => {
    const heard = clickSamples([unit("a", 0.5, 0.9, 0)], 2, SAMPLE_RATE);
    const withLostFirst = clickSamples([unit("lost", 9, 9.5, 0), unit("a", 0.5, 0.9, 0)], 2, SAMPLE_RATE);

    // The only audible click is the line's first, so both tracks are the same.
    expect(Array.from(withLostFirst)).toEqual(Array.from(heard));
  });

  test("runs at the sample rate it is given", () => {
    expect(CLICK_SAMPLE_RATE).toBe(44100);
    const samples = clickSamples([unit("a", 0, 0.2, 0)], 1, 44100);
    expect(samples.length).toBe(44100);
  });
});
