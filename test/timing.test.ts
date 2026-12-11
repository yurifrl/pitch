import { describe, expect, test } from "bun:test";
import { timeLyrics } from "../timing/lyrics";
import { flattenPhrases, type TimingResult, type TimedWord } from "../timing/types";

/** A service answer made of the words and times a test cares about. */
function answer(words: TimedWord[]): TimingResult {
  return { service: "fixture", model: "test", language: "pt", words, costUsd: 0.01, costNote: "test", raw: {} };
}

describe("timeLyrics", () => {
  /** Forced alignment answers word for word, in the order the lyrics were given. */
  const aligned = answer([
    { text: "Você", start: 1, end: 1.5 },
    { text: "não", start: 2, end: 2.5 },
    { text: "sabe", start: 3, end: 3.5 },
    { text: "o", start: 4, end: 4.5 },
    { text: "sinto", start: 5, end: 5.5 },
  ]);

  const lyrics = "Você não sabe o\nsinto";

  test("splits every lyric word into syllables and never drops one", () => {
    const timed = timeLyrics(aligned, lyrics, { language: "pt", durationSeconds: 6 });
    const units = flattenPhrases(timed);
    expect(units.map((unit) => unit.text)).toEqual(["Vo", "cê", "não", "sa", "be", "o", "sin", "to"]);
    expect(units.map((unit) => unit.start)).toEqual([1, 1.25, 2, 3, 3.25, 4, 5, 5.3]);
    expect(units.every((unit) => unit.confidence === 1)).toBe(true);
    expect(timed.lowConfidence).toBe(0);
  });

  test("an answer shorter than the lyrics spreads the missing words to the end", () => {
    const short = answer([
      { text: "Você", start: 1, end: 1.5 },
      { text: "não", start: 2, end: 2.5 },
      { text: "sabe", start: 3, end: 3.5 },
    ]);
    const timed = timeLyrics(short, lyrics, { language: "pt", durationSeconds: 6 });
    const units = flattenPhrases(timed);
    const guessed = units.filter((unit) => unit.text === "o" || unit.text === "sin" || unit.text === "to");
    expect(guessed).toHaveLength(3);
    for (const unit of guessed) {
      expect(unit.confidence).toBe(0);
      // Inside the gap between "sabe" (ends 3.5) and the end of the song.
      expect(unit.start).toBeGreaterThanOrEqual(3.5);
      expect(unit.end).toBeLessThanOrEqual(6);
    }
    expect(timed.lowConfidence).toBe(3);
  });

  test("keeps the service's own doubt about a word it barely heard", () => {
    const doubtful = answer([
      { text: "Você", start: 1, end: 1.5 },
      { text: "não", start: 2, end: 2.5 },
      { text: "sabe", start: 3, end: 3.5 },
      { text: "o", start: 4, end: 4.5 },
      { text: "sinto", start: 5, end: 5.5, confidence: 0.4 },
    ]);
    const timed = timeLyrics(doubtful, lyrics, { language: "pt", durationSeconds: 6 });
    const sinto = flattenPhrases(timed).filter((unit) => unit.text === "sin" || unit.text === "to");
    expect(sinto).toHaveLength(2);
    for (const unit of sinto) expect(unit.confidence).toBeCloseTo(0.4, 5);
    expect(timed.lowConfidence).toBe(2);
  });

  test("a line that got less time than its syllables need loses its confidence", () => {
    // Three syllables in 60 ms: faster than anyone sings a syllable, so the
    // line was mis-aligned and its times cannot be trusted for a click track.
    const squeezed = answer([
      { text: "la", start: 10, end: 10.02 },
      { text: "la", start: 10.02, end: 10.04 },
      { text: "la", start: 10.04, end: 10.06 },
    ]);
    const timed = timeLyrics(squeezed, "la la la", { language: "pt", durationSeconds: 20 });
    const units = flattenPhrases(timed);
    expect(units).toHaveLength(3);
    expect(units.every((unit) => unit.confidence === 0)).toBe(true);
    expect(timed.lowConfidence).toBe(3);
  });

  test("a line change starts a new phrase and carries the line index", () => {
    const timed = timeLyrics(aligned, lyrics, { language: "pt", durationSeconds: 6 });
    expect(timed.phrases.map((phrase) => phrase.line)).toEqual([0, 1]);
    expect(timed.phrases[1]!.syllables.map((syllable) => syllable.text)).toEqual(["sin", "to"]);
    expect(flattenPhrases(timed).at(-1)!.line).toBe(1);
  });

  test("reports the cost it was given, untouched", () => {
    const timed = timeLyrics(aligned, lyrics, { language: "pt", durationSeconds: 6 });
    expect(timed.cost).toEqual({ usd: 0.01, note: "test" });
    expect(timed.language).toBe("pt");
  });
});
