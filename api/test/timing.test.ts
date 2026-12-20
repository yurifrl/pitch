import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { elevenLabsTiming, type SavedElevenLabs } from "../src/timing/elevenlabs";
import { TimingError } from "../src/timing/errors";
import { timeLyrics } from "../src/timing/lyrics";
import { flattenPhrases, readTimedLyrics, type TimingResult, type TimedWord } from "../src/timing/types";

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

  test("marks each lyric word's first syllable, whatever its spelling holds", () => {
    // The apostrophe, the trailing comma and the brackets all stay with their
    // word: the break the timing records is where a space was, and nothing else.
    const written = answer([
      { text: "There's", start: 0, end: 0.9 },
      { text: "nothing,", start: 1, end: 1.9 },
      { text: "(Africa)", start: 2, end: 2.9 },
    ]);
    const timed = timeLyrics(written, "There's nothing, (Africa)", {
      language: "en",
      durationSeconds: 4,
    });

    expect(flattenPhrases(timed).map((unit) => [unit.text, unit.wordStart])).toEqual([
      ["The", true],
      ["re's", false],
      ["no", true],
      ["thing,", false],
      ["A", true],
      ["fri", false],
      ["ca)", false],
    ]);
  });
});

/**
 * A real forced-alignment answer: one row per character, and a word list that
 * carries a row for every space and line break. Built from the text so the
 * times are the characters' own.
 */
function realAnswer(text: string): TimingResult {
  const characters = [...text].map((character, index) => ({
    text: character,
    start: index * 0.25,
    end: (index + 1) * 0.25,
  }));
  const words: TimedWord[] = [];
  for (const match of text.matchAll(/\s+|\S+/g)) {
    const start = (match.index ?? 0) * 0.25;
    words.push({ text: match[0], start, end: start + match[0].length * 0.25 });
  }
  return {
    service: "elevenlabs",
    model: "forced-alignment",
    language: "pt",
    characters,
    words,
    costUsd: 0,
    costNote: "test",
    raw: {},
  };
}

describe("pairing a real answer", () => {
  test("skips the whitespace rows and times every word from its characters", () => {
    // Word rows 1, 3 and 4 are " ", "\r" and "\n": pairing them with lyric
    // words would put every word after "Você" on the wrong row.
    const timed = timeLyrics(realAnswer("Você não\r\nsabe o sinto"), "Você não\r\nsabe o sinto", {
      language: "pt",
      durationSeconds: 3,
    });
    const units = flattenPhrases(timed);

    expect(units.map((unit) => unit.text)).toEqual(["Vo", "cê", "não", "sa", "be", "o", "sin", "to"]);
    expect(units.map((unit) => unit.start)).toEqual([0, 0.5, 1.25, 2.5, 3, 3.75, 4.25, 5]);
    expect(timed.phrases.map((phrase) => phrase.line)).toEqual([0, 1]);
  });

  test("a CRLF lyric line pairs the same as an LF one", () => {
    const text = "Você não\nsabe o sinto";
    const lf = timeLyrics(realAnswer(text), "Você não\nsabe o sinto", { language: "pt", durationSeconds: 3 });
    const crlf = timeLyrics(realAnswer(text), "Você não\r\nsabe o sinto", {
      language: "pt",
      durationSeconds: 3,
    });

    expect(crlf).toEqual(lf);
  });

  test("keeps a bracket joined to its word as one word, and times it from its letters", () => {
    const text = "I bless the rain (I bless the rain)";
    const timed = timeLyrics(realAnswer(text), text, { language: "en", durationSeconds: 4 });
    const units = flattenPhrases(timed);

    expect(units.map((unit) => unit.text)).toEqual([
      "I", "bless", "the", "rain", "I", "bless", "the", "rain)",
    ]);
    expect(units.map((unit) => unit.start)).toEqual([0, 0.5, 2, 3, 4.5, 5, 6.5, 7.5]);
  });

  test("cuts two words that touch only at a comma, the same rule the lyric is cut with", () => {
    const text = "hello,world";
    const timed = timeLyrics(realAnswer(text), text, { language: "en", durationSeconds: 4 });
    const units = flattenPhrases(timed);

    // One word row covers both words; only the character rows can time them.
    expect(units.map((unit) => unit.text)).toEqual(["hel", "lo,", "world"]);
    expect(units.map((unit) => unit.start)).toEqual([0, 0.75, 1.5]);
  });
});

describe("the committed real answer", () => {
  test("times the first two lines where the service heard each first letter", async () => {
    const saved = (await Bun.file(resolve(import.meta.dir, "..", "fixtures/song/elevenlabs.raw.json")).json()) as SavedElevenLabs;
    const lyrics = await Bun.file(resolve(import.meta.dir, "..", "fixtures/song/lyrics.txt")).text();
    const timed = timeLyrics(
      elevenLabsTiming(saved, { language: saved.language, durationSeconds: saved.durationSeconds }),
      lyrics,
      { language: saved.language ?? "pt", durationSeconds: saved.durationSeconds },
    );

    expect(timed.phrases.map((phrase) => phrase.line)).toEqual([0, 1, 2]);
    expect(timed.phrases[0]!.syllables.map((syllable) => syllable.text)).toEqual([
      "Na", "bru", "ma", "le", "ve", "das", "pai", "xões", "que", "vem", "de", "den", "tro",
    ]);
    // The service's own rows: N at 31.14, b at 31.46, the "d" of "dentro" at 34.40.
    expect(timed.phrases[0]!.start).toBe(31.14);
    expect(timed.phrases[0]!.syllables[1]!.start).toBe(31.46);
    expect(timed.phrases[0]!.syllables[10]!.start).toBe(34.4);
    expect(timed.phrases[1]!.start).toBe(37.24);
  });
});

describe("the language", () => {
  const heard: TimingResult = { ...answer([{ text: "la", start: 0, end: 0.5 }]), language: null };

  test("is required, and never falls back to English", () => {
    const silent = { ...heard, language: null };
    expect(() => timeLyrics(silent, "la la", { durationSeconds: 2 })).toThrow(TimingError);
    expect(() => timeLyrics(silent, "la la", { durationSeconds: 2 })).toThrow(/no language given/);
  });

  test("is refused when there are no syllable rules for it", () => {
    expect(() => timeLyrics({ ...heard, language: "de" }, "la la", { durationSeconds: 2 })).toThrow(
      /no syllable rules/,
    );
  });

  test("takes a regional tag and takes the rules from its base", () => {
    const pt = timeLyrics({ ...heard, language: "pt-BR" }, "la la", { durationSeconds: 2 });
    const en = timeLyrics({ ...heard, language: "en-US" }, "la la", { durationSeconds: 2 });
    expect(pt.language).toBe("pt-BR");
    expect(en.language).toBe("en-US");
    expect(flattenPhrases(pt).map((unit) => unit.text)).toEqual(["la", "la"]);
  });
});

describe("reading a timing file", () => {
  const document = (syllable: Record<string, unknown>): string =>
    JSON.stringify({
      service: "elevenlabs",
      language: "pt",
      duration: 2,
      phrases: [{ line: 0, start: 0, end: 1, syllables: [syllable] }],
    });

  test("keeps the word breaks the timing step wrote", () => {
    const timed = readTimedLyrics(
      document({ text: "re's", start: 0, end: 1, confidence: 1, wordStart: false }),
    );

    expect(timed.phrases[0]!.syllables[0]!.wordStart).toBe(false);
  });

  test("refuses a file written before the break was carried, rather than guessing one", () => {
    expect(() => readTimedLyrics(document({ text: "la", start: 0, end: 1, confidence: 1 }))).toThrow(
      /has no wordStart; re-run the timing step/,
    );
  });
});
