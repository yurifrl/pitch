/** SongChart v1 — the document everything else reads (see plan, "The song chart"). */

export interface ChartSource {
  /** YouTube id or file hash. */
  id: string;
  title: string;
  /** Seconds. */
  duration: number;
}

export interface ChartProviderInfo {
  /** Which service produced the chart, e.g. "elevenlabs". */
  name: string;
  /** Service-side version, model or endpoint, when known. */
  detail?: string;
  /** ISO 8601 timestamp of when the chart was built. */
  builtAt: string;
}

export interface ChartNote {
  /** MIDI note number, rounded to the semitone. */
  midi: number;
  /** Seconds from the start of the audio. */
  start: number;
  end: number;
}

export interface ChartSyllable {
  text: string;
  start: number;
  end: number;
  /**
   * The syllable's note: one, or none when no pitch was heard. The builder
   * writes one; the editor may add more.
   */
  notes: ChartNote[];
  /**
   * Share of the syllable's voiced readings that sit on `notes[0]`, to two
   * decimals; 0 when there is no note. Below `UNSURE_CONFIDENCE` the editor
   * flags the syllable.
   */
  confidence: number;
  /**
   * The lyric word's first syllable. Carried from the timing step, which is the
   * only place a word break is known: the chart's times cannot show one, since a
   * squeezed line puts every syllable at the same instant and a comma can close
   * a word with no space after it.
   */
  wordStart: boolean;
  /**
   * `sung` unless the provider says the line is spoken. No provider publishes a
   * spoken marker, so the builder writes `sung` today (plan: "drawn, never scored").
   */
  kind: "sung" | "spoken";
  /** True once a human touched this syllable in the editor. */
  edited: boolean;
}

export interface ChartPhrase {
  start: number;
  end: number;
  /** The lyric line this phrase sings, so two phrases of the same words stay apart. */
  line: number;
  syllables: ChartSyllable[];
}

/**
 * Below this a syllable's note is a guess worth a listen: the readings were
 * split between semitones, or the tracker's octave was overruled.
 */
export const UNSURE_CONFIDENCE = 0.6;

export interface SongChart {
  version: 1;
  source: ChartSource;
  language: string;
  provider: ChartProviderInfo;
  phrases: ChartPhrase[];
}

/** A pitched frame from a pitch tracker. `hz` is null when unvoiced. */
export interface PitchFrame {
  /** Seconds from the start of the audio. */
  time: number;
  hz: number | null;
}

/** One aligned unit (syllable, or word when syllable alignment is unavailable). */
export interface AlignedUnit {
  text: string;
  /** Seconds. */
  start: number;
  end: number;
  /** Zero-based lyric line index; a change of line starts a new phrase. */
  line: number;
  /** The lyric word's first syllable; see `ChartSyllable.wordStart`. */
  wordStart: boolean;
  /** Provider-supplied alignment confidence, 0..1, when it gives one. */
  confidence?: number;
}
