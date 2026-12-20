import { describe, expect, test } from "bun:test";
import { DEFAULT_SECONDS, excerptWindow, sliceChart, sliceFrames } from "../src/chart/excerpt";
import type { ChartPhrase, ChartSyllable, PitchFrame, SongChart } from "../src/chart/types";

const source = { id: "test", title: "Test song", duration: 300 };
const provider = { name: "fixture", builtAt: "2026-12-10T00:00:00.000Z" };

function word(text: string, start: number, end: number, wordStart = true): ChartSyllable {
  return {
    text,
    start,
    end,
    notes: [{ midi: 60, start, end }],
    confidence: 0.9,
    wordStart,
    kind: "sung",
    edited: false,
  };
}

function chartOf(phrases: ChartPhrase[]): SongChart {
  return { version: 1, source, language: "en", provider, phrases };
}

describe("excerptWindow", () => {
  test("starts at the phrase nearest 30% of the song and lasts the default", () => {
    const chart = chartOf([
      { start: 0, end: 2, line: 0, syllables: [word("a", 0, 2)] },
      { start: 84, end: 88, line: 0, syllables: [word("b", 84, 88)] },
      { start: 200, end: 204, line: 0, syllables: [word("c", 200, 204)] },
    ]);

    const window = excerptWindow(chart);

    expect(window.start).toBe(84);
    expect(window.end).toBe(84 + DEFAULT_SECONDS);
  });

  test("stops at the end of the song rather than past it", () => {
    const chart = chartOf([{ start: 0, end: 2, line: 0, syllables: [word("a", 0, 2)] }]);
    const short = { ...chart, source: { ...source, duration: 100 } };

    expect(excerptWindow(short, { start: 60, seconds: 90 })).toEqual({ start: 60, end: 100 });
  });

  test("refuses a start that is negative or past the song", () => {
    const chart = chartOf([{ start: 0, end: 2, line: 0, syllables: [word("a", 0, 2)] }]);

    expect(() => excerptWindow(chart, { start: -1 })).toThrow();
    expect(() => excerptWindow(chart, { start: 300 })).toThrow();
  });
});

describe("sliceChart", () => {
  test("keeps only what the window covers, every time relative to its start", () => {
    const chart = chartOf([
      { start: 0, end: 4, line: 0, syllables: [word("before", 0, 4)] },
      { start: 8, end: 14, line: 0, syllables: [word("in", 8, 10), word("window", 12, 14)] },
      { start: 30, end: 32, line: 0, syllables: [word("after", 30, 32)] },
    ]);

    const sliced = sliceChart(chart, { start: 10, end: 20 });

    expect(sliced.phrases).toHaveLength(1);
    const [phrase] = sliced.phrases;
    expect(phrase!.start).toBe(0);
    expect(phrase!.end).toBe(4);
    expect(phrase!.syllables.map((syllable) => syllable.text)).toEqual(["window"]);
    expect(phrase!.syllables[0]!.start).toBe(2);
    expect(phrase!.syllables[0]!.end).toBe(4);
    expect(phrase!.syllables[0]!.notes[0]).toEqual({ midi: 60, start: 2, end: 4 });
  });

  test("clips a word and its note at the window's start instead of keeping a negative time", () => {
    const chart = chartOf([{ start: 0, end: 20, line: 0, syllables: [word("straddle", 8, 12)] }]);

    const [phrase] = sliceChart(chart, { start: 10, end: 20 }).phrases;

    expect(phrase!.syllables[0]!.start).toBe(0);
    expect(phrase!.syllables[0]!.end).toBe(2);
    expect(phrase!.syllables[0]!.notes[0]!.start).toBe(0);
  });

  test("drops a phrase whose words all fall outside the window", () => {
    const chart = chartOf([
      { start: 5, end: 20, line: 0, syllables: [word("early", 5, 6), word("late", 18, 19)] },
    ]);

    expect(sliceChart(chart, { start: 8, end: 17 }).phrases).toEqual([]);
  });

  test("leaves the song's own fields alone", () => {
    const chart = chartOf([{ start: 0, end: 20, line: 0, syllables: [word("a", 0, 2)] }]);

    const sliced = sliceChart(chart, { start: 0, end: 10 });

    expect(sliced.source).toEqual(source);
    expect(sliced.provider).toEqual(provider);
    expect(sliced.version).toBe(1);
  });

  test("keeps the word breaks the chart was built with", () => {
    const chart = chartOf([
      {
        start: 8,
        end: 14,
        line: 0,
        syllables: [word("The", 8, 10, true), word("re's", 10, 11, false), word("no", 12, 14, true)],
      },
    ]);

    const [phrase] = sliceChart(chart, { start: 10, end: 20 }).phrases;

    expect(phrase!.syllables.map((syllable) => syllable.wordStart)).toEqual([false, true]);
  });

  test("keeps a syllable the aligner gave no width, which a squeezed line is made of", () => {
    const chart = chartOf([
      { start: 12, end: 13, line: 0, syllables: [word("I,", 12, 12), word("I,", 12.5, 13)] },
    ]);

    const [phrase] = sliceChart(chart, { start: 10, end: 20 }).phrases;

    expect(phrase!.syllables.map((syllable) => syllable.text)).toEqual(["I,", "I,"]);
    expect(phrase!.syllables[0]!.start).toBe(2);
    expect(phrase!.syllables[0]!.end).toBe(2);
    // Its note keeps the row the syllable was sung on, so the word still draws.
    expect(phrase!.syllables[0]!.notes).toEqual([{ midi: 60, start: 2, end: 2 }]);

    const outside = chartOf([{ start: 30, end: 31, line: 0, syllables: [word("far", 30, 30)] }]);
    expect(sliceChart(outside, { start: 10, end: 20 }).phrases).toEqual([]);
  });
});

describe("sliceFrames", () => {
  test("keeps a frame on the start, drops one on the end, and rebases the rest", () => {
    const frames: PitchFrame[] = [
      { time: 9.99, hz: 200 },
      { time: 10, hz: 210 },
      { time: 12.5, hz: 220 },
      { time: 20, hz: 230 },
    ];

    expect(sliceFrames(frames, { start: 10, end: 20 })).toEqual([
      { time: 0, hz: 210 },
      { time: 2.5, hz: 220 },
    ]);
  });

  test("keeps unvoiced frames, because a hole in the line is information", () => {
    const sliced = sliceFrames([{ time: 11, hz: null }], { start: 10, end: 20 });

    expect(sliced).toEqual([{ time: 1, hz: null }]);
  });
});
