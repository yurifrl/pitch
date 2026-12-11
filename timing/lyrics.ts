/**
 * Fold what ElevenLabs timed into the timed syllables the rest of the app reads.
 *
 * Forced alignment times the exact lyrics it was given, so the answer's words
 * are the lyric's words in order. The answer is tokenised on its characters,
 * not on its word rows: the rows include one for every space and line break,
 * and pairing those with lyric words would put every word after the first on
 * the wrong row. Tokens made of letters and digits line up one for one with the
 * lyric words, punctuation and all; a short answer — a tokeniser that split the
 * text differently — has its missing tail interpolated between the words that
 * were heard and marked with no confidence at all.
 *
 * Pure: it takes a `TimingResult` and returns `TimedLyrics`.
 */

import { TimingError } from "./errors";
import { syllableSpans } from "./syllables";
import type { TimedCharacter, TimedLyrics, TimedPhrase, TimingResult, TimedWord } from "./types";

/**
 * Below this a syllable is worth a listen: its time was guessed between
 * neighbours, or the service barely recognised the word it came from.
 */
export const LOW_CONFIDENCE = 0.5;

/**
 * A line whose syllables get less than this each is not timed at all.
 *
 * The owner's test found ElevenLabs squeezing wordless lines ("Ah-ah-ah") and
 * repeated choruses into a sliver of time: the numbers look precise and are
 * wrong, and no listener can check them. 60 ms per syllable is under the
 * fastest sung syllable, so a line that beats it was mis-aligned rather than
 * sung, and every syllable on it is marked with no confidence.
 */
export const MIN_SECONDS_PER_SYLLABLE = 0.06;

/** One word of the lyrics, and which sung line it belongs to. */
export interface LyricWord {
  text: string;
  /** Zero-based index among the sung (non-blank) lines. */
  line: number;
}

/**
 * A token break with no space around it: a bracket or a comma touching a word.
 *
 * Both sides of the pairing cut tokens with this one rule — the lyrics here and
 * the service's character stream below — so a lyric word and the token timed
 * for it can never disagree about where a word ends.
 */
const TOKEN_BREAK = /(?<=[\p{L}\p{N}])(?=[([{])|(?<=[)\]}])(?=[\p{L}\p{N}])|(?<=[,;!?])(?=[\p{L}\p{N}])/u;
/** A letter or a digit: what makes a token a word rather than punctuation. */
const WORD = /[\p{L}\p{N}]/u;

/**
 * The words of the lyrics, in song order.
 *
 * A blank line is not sung, so it is skipped and does not consume a line
 * number: the "Oitava padrão" case of a stray empty line must not split a
 * phrase in two. Within a line, a word is split where a bracket or a comma
 * touches it with no space, so "(hoo-hoo-hoo)" and "off(hoo-hoo-hoo)" stay
 * separate words instead of being glued into one. A token with no letter or
 * digit is punctuation, not a sung word, and is dropped here exactly as the
 * service's stream drops it.
 */
export function lyricWords(lyrics: string): LyricWord[] {
  const words: LyricWord[] = [];
  let line = -1;
  for (const raw of lyrics.split(/\r\n|\r|\n/)) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    line += 1;
    for (const token of trimmed.split(/\s+/)) {
      if (token === "") continue;
      for (const text of token.split(TOKEN_BREAK)) {
        if (text !== "" && WORD.test(text)) words.push({ text, line });
      }
    }
  }
  return words;
}

/** A word the service timed, cut from its characters rather than its word rows. */
interface HeardToken {
  text: string;
  start: number;
  end: number;
  confidence?: number;
  /** Character times inside the token, when the service gave them. */
  characters: readonly TimedCharacter[];
}

/** A lyric word placed in time, and how sure that is. */
interface PlacedWord extends LyricWord {
  start: number;
  end: number;
  confidence: number;
  characters?: readonly TimedCharacter[];
}

export interface TimeLyricsOptions {
  /** Language for the syllable rules; falls back to what the service reported. */
  language?: string;
  /** The song's length, the last resort when interpolating. */
  durationSeconds: number;
}

/**
 * The service's answer as word tokens.
 *
 * Characters first: they are the finest thing it gives, and a token is every
 * non-space character between spaces — cut at the same bracket and comma rule
 * the lyrics are cut with. Word rows are the fallback for an answer that has no
 * characters; they cannot time a bracket joined to a word ("(I bless the
 * rain)" arrives as one row), which is why they are second.
 */
function heardTokens(result: TimingResult): HeardToken[] {
  if (result.characters !== undefined && result.characters.length > 0) {
    return tokensFromCharacters(result.characters);
  }
  return tokensFromWords(result.words);
}

function tokensFromCharacters(characters: readonly TimedCharacter[]): HeardToken[] {
  const tokens: HeardToken[] = [];
  let segment: TimedCharacter[] = [];
  const flush = (): void => {
    if (segment.length === 0) return;
    const text = segment.map((character) => character.text).join("");
    let cursor = 0;
    for (const part of text.split(TOKEN_BREAK)) {
      const cut = segment.slice(cursor, cursor + part.length);
      cursor += part.length;
      if (part === "" || !WORD.test(part)) continue;
      tokens.push({
        text: part,
        start: cut[0]!.start,
        end: cut[cut.length - 1]!.end,
        characters: cut,
      });
    }
    segment = [];
  };
  for (const character of characters) {
    if (/\s/u.test(character.text)) flush();
    else segment.push(character);
  }
  flush();
  return tokens;
}

/**
 * Word rows as tokens, for an answer that has no characters.
 *
 * A row may carry several words ("rain)" or a whole "(I bless the rain)"), so
 * it is cut at spaces and at the same bracket and comma rule as everything
 * else; its span is shared by letter count, because a row has no finer time.
 */
function tokensFromWords(words: readonly TimedWord[]): HeardToken[] {
  const tokens: HeardToken[] = [];
  for (const word of words) {
    if (!WORD.test(word.text)) continue;
    const parts: string[] = [];
    for (const part of word.text.trim().split(/\s+/)) {
      if (part === "") continue;
      for (const piece of part.split(TOKEN_BREAK)) {
        if (piece !== "" && WORD.test(piece)) parts.push(piece);
      }
    }
    if (parts.length === 0) continue;
    const letters = parts.reduce((total, part) => total + part.length, 0);
    let at = word.start;
    for (const part of parts) {
      const span = ((word.end - word.start) * part.length) / Math.max(letters, 1);
      tokens.push({
        text: part,
        start: at,
        end: at + span,
        characters: [],
        ...(parts.length === 1 && word.confidence !== undefined ? { confidence: word.confidence } : {}),
      });
      at += span;
    }
  }
  return tokens;
}

/** Place the service's words on the lyrics and cut the result into syllables. */
export function timeLyrics(result: TimingResult, lyrics: string, options: TimeLyricsOptions): TimedLyrics {
  const words = lyricWords(lyrics);
  const heard = heardTokens(result);
  const language = options.language ?? result.language;
  if (language === null || language === undefined || language === "") {
    throw new TimingError(
      "language",
      "no language given; pass --language or use a timing file that names one",
    );
  }

  // Positional, because the service was handed this exact text: an alignment
  // gives back one word per word, in order, with no room to drift.
  const placed: Array<PlacedWord | null> = words.map((word, index) => {
    const source = heard[index];
    if (source === undefined) return null;
    const start = Math.max(0, source.start);
    return {
      ...word,
      start,
      end: Math.max(start, source.end),
      confidence: source.confidence ?? 1,
      ...(source.characters.length === 0 ? {} : { characters: source.characters }),
    };
  });

  // A lyric word nobody placed still gets a time: the gap between its placed
  // neighbours, shared out evenly. Those are the syllables the owner will edit,
  // so they are marked with no confidence rather than a plausible-looking guess.
  for (let index = 0; index < placed.length; ) {
    if (placed[index] !== null) {
      index += 1;
      continue;
    }
    let stop = index;
    while (stop < placed.length && placed[stop] === null) stop += 1;
    const previous = index > 0 ? placed[index - 1] : null;
    const next = stop < placed.length ? (placed[stop] ?? null) : null;
    const from = previous?.end ?? 0;
    const to = next === null ? Math.max(from, options.durationSeconds) : Math.max(from, next.start);
    const span = (to - from) / (stop - index);
    for (let step = index; step < stop; step += 1) {
      const start = from + span * (step - index);
      placed[step] = { ...words[step]!, start, end: start + span, confidence: 0 };
    }
    index = stop;
  }

  const phrases: TimedPhrase[] = [];
  let wordInLine = 0;
  for (const word of placed as PlacedWord[]) {
    const spans = syllableSpans(word.text, word.start, word.end, language, word.characters);
    const last = phrases[phrases.length - 1];
    const sameLine = last !== undefined && last.line === word.line;
    if (!sameLine) wordInLine = 0;
    const syllables = spans.map((span) => ({
      text: span.text,
      start: span.start,
      end: span.end,
      confidence: word.confidence,
      word: wordInLine,
    }));

    if (sameLine && last !== undefined) {
      last.syllables.push(...syllables);
      last.end = Math.max(last.end, word.end);
    } else {
      phrases.push({ line: word.line, start: word.start, end: word.end, syllables });
    }
    wordInLine += 1;
  }

  // A line squeezed into less time than its syllables need was mis-aligned as a
  // whole, so no syllable on it keeps a confidence it did not earn.
  for (const phrase of phrases) {
    if (phrase.end - phrase.start >= MIN_SECONDS_PER_SYLLABLE * phrase.syllables.length) continue;
    for (const syllable of phrase.syllables) syllable.confidence = 0;
  }

  let lowConfidence = 0;
  for (const phrase of phrases) {
    for (const syllable of phrase.syllables) {
      if (syllable.confidence < LOW_CONFIDENCE) lowConfidence += 1;
    }
  }

  return {
    service: result.service,
    ...(result.model === undefined ? {} : { model: result.model }),
    language,
    duration: options.durationSeconds,
    phrases,
    lowConfidence,
    cost: { usd: result.costUsd, note: result.costNote },
  };
}
