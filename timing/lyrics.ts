/**
 * Fold what ElevenLabs timed into the timed syllables the rest of the app reads.
 *
 * Forced alignment times the exact lyrics it was given, so its word list is the
 * lyric's word list: word `i` of the answer belongs to word `i` of the lyrics,
 * and the pair is taken as it stands. A short answer — a tokeniser that split
 * the text differently — has its missing tail interpolated between the words
 * that were heard and marked with no confidence at all.
 *
 * Pure: it takes a `TimingResult` and returns `TimedLyrics`.
 */

import { charactersByWord, syllableSpans } from "./syllables";
import type { TimedCharacter, TimedLyrics, TimedPhrase, TimingResult } from "./types";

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
 * The words of the lyrics, in song order.
 *
 * A blank line is not sung, so it is skipped and does not consume a line
 * number: the "Oitava padrão" case of a stray empty line must not split a
 * phrase in two.
 */
export function lyricWords(lyrics: string): LyricWord[] {
  const words: LyricWord[] = [];
  let line = -1;
  for (const raw of lyrics.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    line += 1;
    for (const text of trimmed.split(/\s+/)) {
      if (text.length > 0) words.push({ text, line });
    }
  }
  return words;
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

/** Place the service's words on the lyrics and cut the result into syllables. */
export function timeLyrics(result: TimingResult, lyrics: string, options: TimeLyricsOptions): TimedLyrics {
  const words = lyricWords(lyrics);
  const heard = result.words;
  const characters = result.characters === undefined ? null : charactersByWord(heard, result.characters);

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
      ...(characters === null ? {} : { characters: characters[index]! }),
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

  const language = options.language ?? result.language;
  const phrases: TimedPhrase[] = [];
  for (const word of placed as PlacedWord[]) {
    const spans = syllableSpans(word.text, word.start, word.end, language, word.characters);
    const syllables = spans.map((span) => ({
      text: span.text,
      start: span.start,
      end: span.end,
      confidence: word.confidence,
    }));

    const last = phrases[phrases.length - 1];
    if (last !== undefined && last.line === word.line) {
      last.syllables.push(...syllables);
      last.end = Math.max(last.end, word.end);
    } else {
      phrases.push({ line: word.line, start: word.start, end: word.end, syllables });
    }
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
