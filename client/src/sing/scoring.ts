/**
 * The singing screen's one door into live scoring (`shared/src/audio/score.ts`).
 *
 * The scorer judges a whole song in one pass. The screen also sings a phrase
 * again (a loop, or a seek back), and a phrase sung again is judged again from
 * nothing, so this adapter keeps one scorer per phrase and starts a phrase's
 * scorer over when the phrase is about to be sung again. A reading is fed only
 * to the phrases whose time it falls near.
 *
 * Nothing here knows about the octave shift: it is drawing only, and the
 * scorer folds every reading to the target's octave anyway.
 */

import { SingingScorer, type Colour, type Judgement, type PhraseResult } from "../../../shared/src/audio/score";
import type { ChartPhrase, SongChart } from "../shared/chart";

export type { Colour, Judgement } from "../../../shared/src/audio/score";

/** Longest stretch one reading stands for; the scorer's own default. */
const MAX_GAP_SECONDS = 0.1;

export interface SyllableScore {
  /** False for syllables that are never scored: spoken, or with no note. */
  scored: boolean;
  /** The syllable's colour so far; null before anything was heard. */
  colour: Colour | null;
  /** 0 to 1, green share plus half the amber share; null when not scored. */
  score: number | null;
}

export interface SongScore {
  /** 0 to 100. */
  score: number;
  phrases: PhraseResult[];
  /** Every syllable, by phrase and syllable index. */
  syllables: SyllableScore[][];
}

export class SongScoring {
  private readonly phrases: readonly ChartPhrase[];
  private readonly latencyMs: number;
  private readonly scorers: SingingScorer[];
  /** Seconds either side of a phrase in which its scorer still hears readings. */
  private readonly margin: number;

  constructor(chart: Pick<SongChart, "phrases">, options: { latencyMs?: number } = {}) {
    this.phrases = chart.phrases;
    this.latencyMs = options.latencyMs ?? 0;
    this.margin = this.latencyMs / 1000 + MAX_GAP_SECONDS + 0.2;
    this.scorers = this.phrases.map((phrase) => this.fresh(phrase));
  }

  /**
   * A reading at `t` seconds of song time, the moment it arrived; `midi` is
   * null for silence. Returns how it compares with the note under it, if any.
   * `only` keeps it to one phrase: a looped phrase's lead-in runs over the end
   * of the phrase before, which must not be judged twice.
   */
  feed(t: number, midi: number | null, only?: number): Judgement | null {
    let judgement: Judgement | null = null;
    this.phrases.forEach((phrase, index) => {
      if (only !== undefined && index !== only) return;
      if (t < phrase.start - this.margin || t > phrase.end + this.margin) return;
      const answer = this.scorers[index]!.feed(t, midi === null ? null : { midi });
      if (answer !== null) judgement = { ...answer, phrase: index };
    });
    return judgement;
  }

  /** The phrase is about to be sung again: forget how it was sung. */
  resetPhrase(index: number): void {
    const phrase = this.phrases[index];
    if (phrase !== undefined) this.scorers[index] = this.fresh(phrase);
  }

  /**
   * The song moved back to `t`: every phrase that would hear a reading from
   * there on is sung again. The window is `feed`'s, so no phrase is credited twice.
   */
  resetFrom(t: number): void {
    this.phrases.forEach((phrase, index) => {
      if (phrase.end + this.margin > t) this.resetPhrase(index);
    });
  }

  syllable(phrase: number, syllable: number): SyllableScore {
    const state = this.scorers[phrase]!.syllableState(0, syllable);
    return { scored: state.scored, colour: state.scored ? state.colour : null, score: state.score };
  }

  /** The score so far, over the syllables already sung past; null before the first. */
  live(): number | null {
    let total = 0;
    let count = 0;
    this.scorers.forEach((scorer, p) =>
      this.phrases[p]!.syllables.forEach((_, s) => {
        const state = scorer.syllableState(0, s);
        if (!state.scored || !state.done) return;
        total += state.score ?? 0;
        count += 1;
      }),
    );
    return count === 0 ? null : (100 * total) / count;
  }

  /** The song is over: every syllable not sung counts as missed. */
  final(): SongScore {
    let total = 0;
    let count = 0;
    const phrases = this.scorers.map((scorer, index) => ({ ...scorer.final().phrases[0]!, index }));
    const syllables = this.phrases.map((phrase, p) =>
      phrase.syllables.map((_, s) => {
        const state = this.syllable(p, s);
        if (state.scored) {
          total += state.score ?? 0;
          count += 1;
        }
        return state;
      }),
    );
    return { score: count === 0 ? 0 : (100 * total) / count, phrases, syllables };
  }

  private fresh(phrase: ChartPhrase): SingingScorer {
    return new SingingScorer({ phrases: [phrase] }, { latencyMs: this.latencyMs, maxGapSeconds: MAX_GAP_SECONDS });
  }
}
