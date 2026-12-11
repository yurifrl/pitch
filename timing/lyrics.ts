/**
 * Fold what a service timed into the timed syllables the rest of the app reads.
 *
 * The services time words; the app needs syllables, one per click. This module
 * is where the two lists meet: the lyrics as pasted, and what the service
 * answered, matched in order, with unmatched lyric words interpolated between
 * the matched ones and marked with no confidence at all.
 *
 * Pure: it takes a `TimingResult` and returns `TimedLyrics`.
 */

import { matchWords } from "./match";
import { charactersByWord, syllableSpans } from "./syllables";
import type { TimedCharacter, TimedLyrics, TimedPhrase, TimingResult } from "./types";

/**
 * Below this a syllable is worth a listen: its time was guessed between
 * neighbours, or the service barely recognised the word it came from.
 */
export const LOW_CONFIDENCE = 0.5;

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

/** A lyric word after matching: where it is, and how sure that is. */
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

/** Line up the service's words to the lyrics and cut the result into syllables. */
export function timeLyrics(result: TimingResult, lyrics: string, options: TimeLyricsOptions): TimedLyrics {
  const words = lyricWords(lyrics);
  const heard = result.words;
  const matches = matchWords(
    words.map((word) => word.text),
    heard.map((word) => word.text),
  );
  const characters = result.characters === undefined ? null : charactersByWord(heard, result.characters);

  const placed: Array<PlacedWord | null> = words.map((word, index) => {
    const match = matches[index]!;
    if (match.heard === null) return null;
    const source = heard[match.heard]!;
    const start = Math.max(0, source.start);
    return {
      ...word,
      start,
      end: Math.max(start, source.end),
      confidence: source.confidence === undefined ? match.score : Math.min(match.score, source.confidence),
      ...(characters === null ? {} : { characters: characters[match.heard]! }),
    };
  });

  // A lyric word nobody heard still gets a time: the gap between its matched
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
  let lowConfidence = 0;
  for (const word of placed as PlacedWord[]) {
    const spans = syllableSpans(word.text, word.start, word.end, language, word.characters);
    const syllables = spans.map((span) => ({
      text: span.text,
      start: span.start,
      end: span.end,
      confidence: word.confidence,
    }));
    if (word.confidence < LOW_CONFIDENCE) lowConfidence += syllables.length;

    const last = phrases[phrases.length - 1];
    if (last !== undefined && last.line === word.line) {
      last.syllables.push(...syllables);
      last.end = Math.max(last.end, word.end);
    } else {
      phrases.push({ line: word.line, start: word.start, end: word.end, syllables });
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
