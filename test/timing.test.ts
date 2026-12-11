import { describe, expect, test } from "bun:test";
import { mergeChunkWords, planChunks } from "../timing/chunks";
import { timeLyrics } from "../timing/lyrics";
import { matchWords } from "../timing/match";
import { flattenPhrases, type TimingResult } from "../timing/types";

describe("matchWords", () => {
  test("matches word for word when nothing drifted", () => {
    const matches = matchWords(["você", "não", "sabe"], ["Você", "não", "sabe"]);
    expect(matches.map((match) => match.heard)).toEqual([0, 1, 2]);
    expect(matches.every((match) => match.score === 1)).toBe(true);
  });

  test("gives a misspelled word to the nearest slot at a lower score", () => {
    const matches = matchWords(["sinto"], ["sintu"]);
    expect(matches[0]!.heard).toBe(0);
    expect(matches[0]!.score).toBeCloseTo(0.7, 5);
  });

  test("a word nobody sang is left unmatched", () => {
    const matches = matchWords(["não", "sabe", "o"], ["não", "o"]);
    expect(matches.map((match) => match.heard)).toEqual([0, null, 1]);
  });

  test("an extra word in what was heard does not shift the rest", () => {
    const matches = matchWords(["olho", "pra", "você"], ["olho", "oh", "pra", "você"]);
    expect(matches.map((match) => match.heard)).toEqual([0, 2, 3]);
  });
});

describe("timeLyrics", () => {
  /** What a service heard, with "sabe" missing and "sinto" barely heard. */
  const heard: TimingResult = {
    service: "fixture",
    model: "test",
    language: "pt",
    words: [
      { text: "Você", start: 1, end: 1.5 },
      { text: "não", start: 2, end: 2.5 },
      { text: "o", start: 3, end: 3.5 },
      { text: "sintu", start: 4, end: 4.5, confidence: 0.4 },
    ],
    costUsd: 0.01,
    costNote: "test",
    raw: {},
  };

  const lyrics = "Você não sabe o\nsinto";

  test("splits every lyric word into syllables and never drops one", () => {
    const timed = timeLyrics(heard, lyrics, { language: "pt", durationSeconds: 6 });
    const units = flattenPhrases(timed);
    expect(units.map((unit) => unit.text)).toEqual(["Vo", "cê", "não", "sa", "be", "o", "sin", "to"]);
  });

  test("a word nobody heard is spread across the gap with no confidence", () => {
    const timed = timeLyrics(heard, lyrics, { language: "pt", durationSeconds: 6 });
    const units = flattenPhrases(timed);
    const guessed = units.filter((unit) => unit.text === "sa" || unit.text === "be");
    expect(guessed).toHaveLength(2);
    for (const unit of guessed) {
      expect(unit.confidence).toBe(0);
      // Inside the gap between "não" (ends 2.5) and "o" (starts 3).
      expect(unit.start).toBeGreaterThanOrEqual(2.5);
      expect(unit.end).toBeLessThanOrEqual(3);
    }
    expect(timed.lowConfidence).toBe(4);
  });

  test("keeps the service's own doubt about a word it barely heard", () => {
    const timed = timeLyrics(heard, lyrics, { language: "pt", durationSeconds: 6 });
    const units = flattenPhrases(timed);
    const sinto = units.filter((unit) => unit.text === "sin" || unit.text === "to");
    expect(sinto).toHaveLength(2);
    for (const unit of sinto) expect(unit.confidence).toBeCloseTo(0.4, 5);
  });

  test("a line change starts a new phrase and carries the line index", () => {
    const timed = timeLyrics(heard, lyrics, { language: "pt", durationSeconds: 6 });
    expect(timed.phrases.map((phrase) => phrase.line)).toEqual([0, 1]);
    expect(timed.phrases[1]!.syllables.map((syllable) => syllable.text)).toEqual(["sin", "to"]);
    expect(flattenPhrases(timed).at(-1)!.line).toBe(1);
  });

  test("reports the cost it was given, untouched", () => {
    const timed = timeLyrics(heard, lyrics, { language: "pt", durationSeconds: 6 });
    expect(timed.cost).toEqual({ usd: 0.01, note: "test" });
    expect(timed.language).toBe("pt");
  });
});

describe("planChunks", () => {
  test("leaves a song shorter than one piece in one piece", () => {
    expect(planChunks(45, 60, 2)).toEqual([{ index: 0, start: 0, end: 45 }]);
  });

  test("cuts a long song into overlapping minute pieces", () => {
    const chunks = planChunks(150, 60, 2);
    expect(chunks).toEqual([
      { index: 0, start: 0, end: 60 },
      { index: 1, start: 58, end: 118 },
      { index: 2, start: 116, end: 150 },
    ]);
    // Every piece is inside the request timeout, and the last one ends with the song.
    for (const chunk of chunks) expect(chunk.end - chunk.start).toBeLessThanOrEqual(60);
    expect(chunks.at(-1)!.end).toBe(150);
  });

  test("has nothing to plan for a song with no length", () => {
    expect(planChunks(0, 60, 2)).toEqual([]);
  });
});

describe("mergeChunkWords", () => {
  test("keeps each word once, on the song's timeline", () => {
    const words = mergeChunkWords([
      { chunk: { index: 0, start: 0, end: 60 }, words: [{ text: "primeira", start: 1, end: 2 }] },
      { chunk: { index: 1, start: 58, end: 118 }, words: [{ text: "segunda", start: 3, end: 4 }] },
    ]);
    expect(words).toEqual([
      { text: "primeira", start: 1, end: 2 },
      { text: "segunda", start: 61, end: 62 },
    ]);
  });

  test("a word in the overlap goes to the piece whose half it sits in", () => {
    // Seam at (60 + 58) / 2 = 59. The first piece times the word across it; the
    // second piece hears it from 1.0, i.e. 59.0 on the song.
    const words = mergeChunkWords([
      { chunk: { index: 0, start: 0, end: 60 }, words: [{ text: "canto", start: 58.5, end: 59.5 }] },
      { chunk: { index: 1, start: 58, end: 118 }, words: [{ text: "canto", start: 1, end: 2 }] },
    ]);
    expect(words).toHaveLength(1);
    // Midpoint 59.5 is after the seam, so the later piece's reading is kept.
    expect(words[0]!.start).toBeCloseTo(59, 5);
    expect(words[0]!.end).toBeCloseTo(60, 5);
  });

  test("carries a service's confidence through", () => {
    const words = mergeChunkWords([
      { chunk: { index: 0, start: 0, end: 60 }, words: [{ text: "oi", start: 1, end: 2, confidence: 0.3 }] },
    ]);
    expect(words[0]!.confidence).toBe(0.3);
  });

  test("never returns a negative time", () => {
    const words = mergeChunkWords([
      { chunk: { index: 0, start: 0, end: 60 }, words: [{ text: "ai", start: -0.5, end: 0.5 }] },
    ]);
    expect(words[0]!.start).toBe(0);
  });
});
