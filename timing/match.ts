/**
 * Line up the words a service heard with the words the owner pasted.
 *
 * OpenRouter transcribes what it hears, so its word list drifts from the lyrics:
 * a word comes back misspelled, a backing vocal adds one, a line is skipped.
 * ElevenLabs aligns the text it was given, so its list normally matches the
 * lyrics one for one — the same sweep handles both, and returning the identity
 * for an exact match is the cheapest correct answer there.
 *
 * The sweep is a global alignment (Needleman–Wunsch) over the two lists in song
 * order, so a repeated chorus line lands on its own occurrence rather than on
 * the first one that looks alike.
 */

/** One lyric word's fate: which heard word it corresponds to, and how sure. */
export interface WordMatch {
  /** Index in the heard list; null when nothing heard belongs to this word. */
  heard: number | null;
  /** 1 for the same word, 0.7 for a near miss, 0 when nothing matched. */
  score: number;
}

const GAP = -1;
const MISMATCH = -2;
const NEAR = 1;
const EXACT = 2;

const EXACT_SCORE = 1;
const NEAR_SCORE = 0.7;

/** Lowercase, unaccented letters and digits only — the form two spellings are compared in. */
export function normalizeWord(word: string): string {
  return word
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Levenshtein distance, stopping once it cannot come in at or below `limit`. */
function distance(left: string, right: string, limit: number): number {
  if (Math.abs(left.length - right.length) > limit) return limit + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  let current = new Array<number>(right.length + 1);
  for (let row = 1; row <= left.length; row += 1) {
    current[0] = row;
    let best = row;
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      const value = Math.min(
        previous[column]! + 1,
        current[column - 1]! + 1,
        previous[column - 1]! + cost,
      );
      current[column] = value;
      if (value < best) best = value;
    }
    if (best > limit) return limit + 1;
    [previous, current] = [current, previous];
  }
  return previous[right.length]!;
}

/** Alignment score for one pair: 2 exact, 1 near miss, 0 nothing. */
function pairScore(lyric: string, heard: string): number {
  const left = normalizeWord(lyric);
  const right = normalizeWord(heard);
  if (left.length === 0 || right.length === 0) return 0;
  if (left === right) return EXACT;
  // Singing smears vowels; one letter per three is a generous but bounded allowance.
  const limit = Math.max(1, Math.floor(Math.max(left.length, right.length) / 3));
  return distance(left, right, limit) <= limit ? NEAR : 0;
}

/**
 * Match `lyrics` to `heard`, in order. Every lyric word gets an entry; words
 * with no plausible counterpart get `heard: null` and the caller interpolates.
 */
export function matchWords(lyrics: readonly string[], heard: readonly string[]): WordMatch[] {
  const rows = lyrics.length;
  const columns = heard.length;
  const width = columns + 1;
  const score = new Int32Array((rows + 1) * width);
  // 0 = pair the two words, 1 = this lyric word is unmatched, 2 = this heard word is extra.
  const move = new Uint8Array((rows + 1) * width);

  for (let column = 1; column <= columns; column += 1) {
    score[column] = column * GAP;
    move[column] = 2;
  }
  for (let row = 1; row <= rows; row += 1) {
    score[row * width] = row * GAP;
    move[row * width] = 1;
  }

  for (let row = 1; row <= rows; row += 1) {
    for (let column = 1; column <= columns; column += 1) {
      const pair = pairScore(lyrics[row - 1]!, heard[column - 1]!);
      const diagonal = score[(row - 1) * width + column - 1]! + (pair === 0 ? MISMATCH : pair);
      const skipLyric = score[(row - 1) * width + column]! + GAP;
      const skipHeard = score[row * width + column - 1]! + GAP;
      // Ties go to pairing, then to dropping the lyric word: the heard list is
      // the one that invents words, so it is the one that yields a surplus.
      if (diagonal >= skipLyric && diagonal >= skipHeard) {
        score[row * width + column] = diagonal;
        move[row * width + column] = 0;
      } else if (skipLyric >= skipHeard) {
        score[row * width + column] = skipLyric;
        move[row * width + column] = 1;
      } else {
        score[row * width + column] = skipHeard;
        move[row * width + column] = 2;
      }
    }
  }

  const matches: WordMatch[] = Array.from({ length: rows }, () => ({ heard: null, score: 0 }));
  let row = rows;
  let column = columns;
  while (row > 0) {
    const step = move[row * width + column]!;
    if (column === 0) {
      row -= 1;
      continue;
    }
    if (step === 0) {
      const pair = pairScore(lyrics[row - 1]!, heard[column - 1]!);
      matches[row - 1] = { heard: column - 1, score: pair === EXACT ? EXACT_SCORE : NEAR_SCORE };
      row -= 1;
      column -= 1;
    } else if (step === 1) {
      row -= 1;
    } else {
      column -= 1;
    }
  }
  return matches;
}
