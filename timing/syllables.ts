/**
 * Syllable boundaries from spelling, and the time of each syllable.
 *
 * Timing services stop at words; the click track needs syllables, so this
 * module draws the lines itself.
 *
 * No hyphenation library, on purpose: `hyphenation.pt` and `hyphenation.en-us`
 * place line breaks, so they never break a two-syllable word — "cantar" and
 * "singing" come back whole — and they would drop exactly the onsets the test
 * is trying to hear.
 *
 * Portuguese: onset maximisation over the consonant run between vowels, with
 * the onset digraphs kept whole (ch, lh, nh, qu, gu). A doubled r or s is two
 * letters with a syllable boundary between them, which is where a singer breaks
 * the long sound: nos-sas, gon-na, gui-tar-ra, car-ro. An s followed by another
 * consonant is a coda plus an onset, so it splits too: nas-cer, ex-ce-to.
 * Falling diphthongs (noite, saudade) merge unless
 * the semivowel carries the accent, which is what an accent on i/u is for
 * (sa-í-a, ba-ú). A rising glide (sé-rie, pá-tria) needs the stress to be
 * knowable, so it merges only when the word carries an accent elsewhere. Known
 * cost of staying dictionary-free: a stressed semivowel with no accent to show
 * it (ra-i-nha) is merged (rai-nha) and loses one onset.
 *
 * English: vowel groups with maximal legal onsets, `y` as a vowel after a
 * consonant, and a silent final `e` (time, not ti-me).
 *
 * Only Portuguese and English have rules. Any other language is refused rather
 * than silently cut with the English fallback.
 */

import { TimingError } from "./errors";
import type { TimedCharacter } from "./types";

export type Family = "pt" | "en";

/** A word cut into syllables, in letter space: cut `k` ends syllable `k`. */
export interface WordShape {
  word: string;
  /** Index in `word` of each letter, in order. Non-letters are left out. */
  positions: number[];
  /** The letters, lowercased, accents kept. */
  letters: string[];
  /** Ends of the syllables in letter space; the last one is `letters.length`. */
  cuts: number[];
}

const PT_VOWELS = "aeiouáàâãéêíóôõúü";
const PT_NASAL = "ãõ";
const PT_PLAIN = "aeo";
const PT_ACCENTED = "áàâãéêíóôõúü";
/** Consonant pairs that may begin a Portuguese syllable. */
const PT_PAIRS: Readonly<Record<string, true>> = {
  bl: true, br: true, cl: true, cr: true, dr: true, fl: true, fr: true,
  gl: true, gr: true, pl: true, pr: true, tr: true, vr: true, tl: true,
};
/**
 * Clusters that are one sound and never split: a syllable can begin with them.
 * `rr` and `ss` are not here. They are one long sound, and the boundary falls
 * between the two letters, where a singer breaks it: nos-sas, gon-na, car-ro.
 */
const PT_DIGRAPHS: Readonly<Record<string, true>> = {
  ch: true, gu: true, lh: true, nh: true, qu: true,
};
/** Every Portuguese cluster that may begin a syllable. */
const PT_ONSETS: Readonly<Record<string, true>> = { ...PT_PAIRS, ...PT_DIGRAPHS };
/** Cluster ends that may begin an English syllable. Coda-preferring pairs (st, sp, sk) are absent: "pas-ta". */
const EN_PAIRS: Readonly<Record<string, true>> = {
  bl: true, br: true, ch: true, cl: true, cr: true, dr: true, fl: true, fr: true,
  gl: true, gr: true, ph: true, pl: true, pr: true, qu: true, sh: true, th: true,
  tr: true, tw: true, wh: true, wr: true,
};
/** English vowels. `y` is handled separately, by position. */
const EN_VOWELS = "aeiou";

const isVowel = (letter: string | undefined, vowels: string): boolean =>
  letter !== undefined && vowels.includes(letter);

/**
 * `pt-BR`, `pt`, `PT` all mean Portuguese; `en`, `en-US` English. Anything
 * else has no rules here, and guessing English would put the syllables in the
 * wrong places, so it is refused.
 */
export function familyOf(language: string): Family {
  const base = language.toLowerCase().split("-")[0];
  if (base === "pt") return "pt";
  if (base === "en") return "en";
  throw new TimingError("language", `no syllable rules for "${language}"; this program knows pt and en`);
}

/** The vowels of a word, as (start, end) in letter space, one entry per syllable nucleus. */
function ptNuclei(letters: readonly string[]): Array<[number, number]> {
  const accented = new Set<number>();
  for (let index = 0; index < letters.length; index += 1) {
    if (PT_ACCENTED.includes(letters[index]!)) accented.add(index);
  }
  const nuclei: Array<[number, number]> = [];
  let index = 0;
  while (index < letters.length) {
    const letter = letters[index]!;
    if (!isVowel(letter, PT_VOWELS)) {
      index += 1;
      continue;
    }
    // The u of "qu"/"gu" before a vowel is a glide that belongs to the onset: qua-se, á-gua.
    const previous = letters[index - 1];
    if (
      letter === "u" &&
      (previous === "g" || previous === "q") &&
      isVowel(letters[index + 1], PT_VOWELS)
    ) {
      index += 1;
      continue;
    }
    let end = index + 1;
    const next = letters[end];
    if (isVowel(next, PT_VOWELS)) {
      if (PT_NASAL.includes(letter) && (next === "o" || next === "e")) {
        end += 1; // ão, ãe, õe — one nucleus
      } else if (PT_PLAIN.includes(letter) && (next === "i" || next === "u") && !accented.has(end)) {
        end += 1; // falling diphthong: noi-te, sau-da-de
      } else if ((letter === "i" || letter === "u") && !accented.has(index) && accented.size > 0) {
        end += 1; // rising glide, and the accent elsewhere tells us it is unstressed: sé-rie
      }
    }
    nuclei.push([index, end]);
    index = end;
  }
  return nuclei;
}

/** The vowels of a word, as (start, end) in letter space, with English rules. */
function enNuclei(letters: readonly string[]): Array<[number, number]> {
  const vowelAt = (index: number): boolean => {
    const letter = letters[index];
    if (letter !== undefined && EN_VOWELS.includes(letter)) return true;
    if (letter !== "y" || index === 0) return false;
    return !isVowel(letters[index - 1], `${EN_VOWELS}y`);
  };
  // A final "e" after a consonant and a vowel is silent: time, not ti-me.
  const last = letters.length - 1;
  const silentFinal =
    letters.length >= 3 &&
    letters[last] === "e" &&
    !isVowel(letters[last - 1], `${EN_VOWELS}y`) &&
    isVowel(letters[last - 2], EN_VOWELS);
  const nuclei: Array<[number, number]> = [];
  let index = 0;
  while (index < letters.length) {
    if (!vowelAt(index) || (silentFinal && index === last)) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < letters.length && vowelAt(end) && !(silentFinal && end === last)) end += 1;
    nuclei.push([index, end]);
    index = end;
  }
  return nuclei;
}

/** Where the syllable after `nuclei[i - 1]` starts, given the consonants in between. */
function cutBetween(
  letters: readonly string[],
  runStart: number,
  runEnd: number,
  pairs: Readonly<Record<string, true>>,
): number {
  const length = runEnd - runStart;
  if (length === 0) return runStart;
  if (length === 1) return runStart;
  const pair = `${letters[runEnd - 2] ?? ""}${letters[runEnd - 1] ?? ""}`;
  return pairs[pair] === true ? runEnd - 2 : runEnd - 1;
}

/** Cut positions in letter space for one hyphen-free stretch of a word. */
function segmentCuts(letters: readonly string[], family: Family): number[] {
  if (letters.length === 0) return [];
  const nuclei = family === "pt" ? ptNuclei(letters) : enNuclei(letters);
  const pairs = family === "pt" ? PT_ONSETS : EN_PAIRS;
  const cuts: number[] = [];
  for (let index = 1; index < nuclei.length; index += 1) {
    const previous = nuclei[index - 1]!;
    const next = nuclei[index]!;
    cuts.push(cutBetween(letters, previous[1], next[0], pairs));
  }
  cuts.push(letters.length);
  return cuts;
}

const LETTER = /\p{L}/u;

/** Cut a word into its syllables, keeping its own spelling in each piece. */
export function shapeWord(word: string, language: string): WordShape {
  const family = familyOf(language);
  const positions: number[] = [];
  const letters: string[] = [];
  const cuts: number[] = [];
  let offset = 0;
  // A hyphen is a syllable boundary by definition: guarda-chuva.
  for (const segment of word.split(/[-‐–—]/)) {
    const base = letters.length;
    const segmentLetters: string[] = [];
    for (let index = 0; index < segment.length; index += 1) {
      const character = segment[index]!;
      if (!LETTER.test(character)) continue;
      positions.push(offset + index);
      letters.push(character.toLowerCase());
      segmentLetters.push(character.toLowerCase());
    }
    for (const cut of segmentCuts(segmentLetters, family)) cuts.push(base + cut);
    offset += segment.length + 1;
  }
  if (cuts.length === 0) return { word, positions, letters, cuts: [] };
  cuts[cuts.length - 1] = letters.length;
  return { word, positions, letters, cuts };
}

/** The syllables of a word, in the word's own spelling, without its written hyphens. */
export function splitSyllables(word: string, language: string): string[] {
  return syllableTexts(shapeWord(word, language), false);
}

/** A syllable's own letters: a compound's written hyphen is the boundary, not part of a syllable. */
const EDGE_HYPHEN = /^[-‐–—]+|[-‐–—]+$/g;

/**
 * The syllable texts, in the word's own spelling.
 *
 * `keepHyphen` is for the chart: a written hyphen belongs at the end of the
 * syllable before it ("guar", "da-", "chu", "va") so the lyric line reads back
 * as the word that was sung. The rule tests want the bare syllable, so they
 * pass false.
 */
function syllableTexts(shape: WordShape, keepHyphen: boolean): string[] {
  if (shape.cuts.length === 0) return [shape.word];
  const texts: string[] = [];
  let startLetter = 0;
  for (const cut of shape.cuts) {
    const start = shape.positions[startLetter] ?? 0;
    const end = cut >= shape.positions.length ? shape.word.length : (shape.positions[cut] ?? shape.word.length);
    const raw = shape.word.slice(start, end);
    const text = keepHyphen ? raw : raw.replace(EDGE_HYPHEN, "");
    if (end > start && text !== "") texts.push(text);
    startLetter = cut;
  }
  return texts.length > 0 ? texts : [shape.word];
}

export interface SyllableSpan {
  text: string;
  start: number;
  end: number;
}

/**
 * Times for each syllable of one word.
 *
 * With per-character times (ElevenLabs) a syllable starts when its first letter
 * does and ends when the next syllable's first letter does — the only reading of
 * character times that does not invent a gap between syllables. Without them the
 * word's own span is shared out by letter count.
 *
 * The text keeps a written hyphen at the end of the syllable before it, so the
 * chart's syllables can be joined back into the word that was sung.
 */
export function syllableSpans(
  word: string,
  start: number,
  end: number,
  language: string,
  characters?: readonly TimedCharacter[],
): SyllableSpan[] {
  const shape = shapeWord(word, language);
  const texts = syllableTexts(shape, true);
  const letterTimes = letterTimesOf(shape, characters);
  const spans: SyllableSpan[] = [];
  let startLetter = 0;
  for (let index = 0; index < texts.length; index += 1) {
    const cut = shape.cuts[index] ?? shape.letters.length;
    const first = letterTimes?.[startLetter];
    const next = letterTimes?.[cut];
    const from = first?.start ?? start + ((end - start) * startLetter) / Math.max(shape.letters.length, 1);
    const to = cut >= shape.letters.length ? end : (next?.start ?? start + ((end - start) * cut) / Math.max(shape.letters.length, 1));
    spans.push({ text: texts[index]!, start: from, end: Math.max(to, from) });
    startLetter = cut;
  }
  return spans;
}

/** Character times lined up with the word's letters, or null when they do not fit. */
function letterTimesOf(
  shape: WordShape,
  characters: readonly TimedCharacter[] | undefined,
): Array<{ start: number; end: number }> | null {
  if (characters === undefined || characters.length === 0) return null;
  const timed = characters.filter((character) => LETTER.test(character.text.trim()));
  if (timed.length !== shape.letters.length) return null;
  return timed.map((character) => ({ start: character.start, end: character.end }));
}

/**
 * Hand each character to the word it belongs to.
 *
 * Both lists are in song order, so one forward sweep is enough; a character that
 * starts before a word's end belongs to it even if its midpoint is early, which
 * is what keeps the first letter of a word from being stolen by the previous one.
 */
export function charactersByWord(
  words: ReadonlyArray<{ start: number; end: number }>,
  characters: readonly TimedCharacter[],
): TimedCharacter[][] {
  const buckets: TimedCharacter[][] = words.map(() => []);
  if (words.length === 0) return buckets;
  let wordIndex = 0;
  for (const character of characters) {
    while (wordIndex < words.length - 1 && character.start >= words[wordIndex]!.end) wordIndex += 1;
    buckets[wordIndex]!.push(character);
  }
  return buckets;
}
