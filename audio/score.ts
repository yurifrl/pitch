/**
 * Live scoring of the singer against a song chart (plan, "Singing"). Pure;
 * no I/O. Readings go in as they arrive; colours and the score come out.
 *
 * The rules:
 * - the singer's pitch is moved by whole octaves to the octave nearest the
 *   target note before comparing, so any octave counts;
 * - green is under 33 cents from the note, amber 33 to under 100, red 100 or more,
 *   measured on the mean of the last 150 ms of judged readings in the same
 *   note, so vibrato centred on the note is green while a steady offset is not;
 * - the first 120 ms of each note are not judged, or its first third when
 *   that is shorter, so a short note still has time to judge;
 * - a syllable's colour is the colour it spent most of its judged voiced time
 *   in, and a syllable with under 50 ms of voiced time over its whole length,
 *   grace included, is red;
 * - score = 100 x the mean over scored syllables of (green share + 0.5 x amber
 *   share), shares of the syllable's judged time (its notes after the grace),
 *   so time left unsung counts as 0; a red-for-silence syllable adds 0;
 * - a phrase is missed when its green time is under half its judged time;
 * - `spoken` syllables and syllables with no note are never scored;
 * - the headphone delay is taken off each reading's time before judging.
 *
 * Input: raw detector readings, not the smoother's. The smoother is for
 * drawing; its delay is not a constant (it holds a new onset back, lags by
 * part of its median window, and holds a note change off for a variable
 * number of readings), so no fixed number could be taken off for it. Raw
 * readings carry only the detector's own delay, which disappears when each
 * is stamped with the time of its frame's middle. Scoring copes with raw
 * readings' faults on its own: octaves are folded, a running mean steadies
 * the colour, and a one-frame glitch is worth one reading's time. The types
 * enforce this: `PitchSmoother` output is marked `smoothed` and `feed`
 * refuses it.
 *
 * Time: readings need not be evenly spaced. A reading holds until the next one
 * arrives, so each arrival credits the held pitch with the actual time since
 * the previous reading, capped at `maxGapSeconds`. A reading at the same time
 * as the previous one, or at most `SEEK_BACK_SECONDS` before it (clock
 * jitter), adds no time and becomes the held pitch. A step further back is a
 * seek, as when a phrase is looped: every note ending after the new time is
 * cleared, to be sung again, and the clock goes back with it.
 */

import { foldToOctaveOf } from "../chart/pitch";
import type { ChartPhrase, SongChart } from "../chart/types";

export type Colour = "green" | "amber" | "red";

/** Under this many cents is green. */
export const GREEN_CENTS = 33;
/** This many cents or more is red; between the two is amber. */
export const RED_CENTS = 100;
/** The first part of each note that is not judged, at most. */
export const GRACE_SECONDS = 0.12;
/** The grace never takes more than this share of a note. */
export const GRACE_SHARE = 1 / 3;
/** A syllable with less voiced time than this, grace included, is red. */
export const MIN_VOICED_SECONDS = 0.05;
/** A reading further back in time than this from the previous one is a seek; less is jitter. */
export const SEEK_BACK_SECONDS = 0.05;
/**
 * A reading's colour comes from the mean of the judged readings in its note
 * over this long. Wide enough to average out vibrato (5-7 Hz) to well inside
 * green; short enough that a wrong note shows within a syllable.
 */
export const MEAN_SECONDS = 0.15;

/** The unjudged start of a note lasting `seconds`: 120 ms, or a third of a shorter note. */
export function graceFor(seconds: number): number {
  return Math.min(GRACE_SECONDS, GRACE_SHARE * Math.max(0, seconds));
}

/**
 * What the scorer needs from a raw reading: the singer's (fractional) MIDI
 * note. A `PitchReading` from `PitchDetector.detect` fits; a smoothed one
 * does not (see the module comment).
 */
export interface SungPitch {
  midi: number;
  /** Raw readings only: a `PitchSmoother` reading is refused here. */
  smoothed?: never;
}

/** Signed cents from `target` once `midi` is folded to the octave nearest it. */
export function centsFromTarget(midi: number, target: number): number {
  return (foldToOctaveOf(midi, target) - target) * 100;
}

/** The colour for a distance in cents (sign ignored). */
export function colourFor(cents: number): Colour {
  const distance = Math.abs(cents);
  if (distance < GREEN_CENTS) return "green";
  if (distance < RED_CENTS) return "amber";
  return "red";
}

export interface ScorerOptions {
  /** Headphone delay, taken off every reading's time. Default 0. */
  latencyMs?: number;
  /** Longest stretch one reading can stand for, however late the next one is. Default 0.1 s. */
  maxGapSeconds?: number;
}

/** How the latest reading compares with the note under it. */
export interface Judgement {
  phrase: number;
  syllable: number;
  /** The target note, MIDI. */
  target: number;
  /** The singer's note folded to the target's octave, MIDI. */
  sung: number;
  /** Signed cents from the target, this reading alone. */
  cents: number;
  /** Signed cents from the target, mean of the note's last 150 ms (`MEAN_SECONDS`); `cents` in the grace. */
  meanCents: number;
  /** The colour of `meanCents`. */
  colour: Colour;
  /** False inside the note's grace (see `graceFor`), which does not count. */
  judged: boolean;
}

export interface SyllableState {
  /** False for syllables that are never scored (spoken, or no note with any length). */
  scored: boolean;
  /** True once the song has passed the syllable's last note. */
  done: boolean;
  /**
   * Majority colour so far; null while nothing has been heard and the
   * syllable is not done. Red once done with under 50 ms of voiced time.
   */
  colour: Colour | null;
  /** Voiced judged seconds in each colour. */
  green: number;
  amber: number;
  red: number;
  /** Voiced seconds over the syllable's notes, grace included. */
  voiced: number;
  /** Green share + 0.5 x amber share, 0..1; null when not scored. */
  score: number | null;
}

export interface PhraseResult {
  index: number;
  /** False when the phrase has no scored syllable. */
  scored: boolean;
  done: boolean;
  /** Green time over the phrase's judged time, 0..1. */
  greenShare: number;
  /** Done, scored, and under half green. */
  missed: boolean;
  /** 100 x the mean syllable score; null when not scored. */
  score: number | null;
}

export interface FinalResult {
  /** 0..100. */
  score: number;
  phrases: PhraseResult[];
  /** The missed phrases, in song order, for the results screen. */
  missed: PhraseResult[];
}

interface Tally {
  scored: boolean;
  /** Judged seconds: note time after the grace. */
  weight: number;
  /** End of the syllable's last note. */
  end: number;
  notes: TargetNote[];
}

/** One target note and what has been heard over it. */
interface TargetNote {
  midi: number;
  start: number;
  judgeFrom: number;
  end: number;
  phrase: number;
  syllable: number;
  /** Voiced seconds over the whole note, grace included. */
  heard: number;
  /** Voiced judged seconds in each colour. */
  green: number;
  amber: number;
  red: number;
  /** The judged readings of the last `MEAN_SECONDS`, oldest first, in cents from the note. */
  recent: Array<{ time: number; cents: number }>;
}

/** The pitch held since the last reading, and how it compared with its note. */
interface Held {
  midi: number;
  /** The note under the reading, if any. */
  note: TargetNote | null;
  /** The running mean against `note`. */
  meanCents: number;
}

export class SingingScorer {
  private readonly phrases: readonly ChartPhrase[];
  private readonly tallies: Tally[][];
  private readonly notes: TargetNote[];
  private readonly latency: number;
  private readonly maxGap: number;
  private previous: number | null = null;
  private held: Held | null = null;
  private now = -Infinity;
  private cursor = 0;
  private finished = false;

  constructor(chart: Pick<SongChart, "phrases">, options: ScorerOptions = {}) {
    this.phrases = chart.phrases;
    this.latency = (options.latencyMs ?? 0) / 1000;
    this.maxGap = options.maxGapSeconds ?? 0.1;
    this.notes = [];
    this.tallies = chart.phrases.map((phrase, p) =>
      phrase.syllables.map((syllable, s) => {
        const tally: Tally = { scored: false, weight: 0, end: syllable.end, notes: [] };
        if (syllable.kind === "spoken") return tally;
        for (const note of syllable.notes) {
          const judgeFrom = note.start + graceFor(note.end - note.start);
          tally.weight += Math.max(0, note.end - judgeFrom);
          tally.end = Math.max(tally.end, note.end);
          const target: TargetNote = { midi: note.midi, start: note.start, judgeFrom, end: note.end, phrase: p, syllable: s, heard: 0, green: 0, amber: 0, red: 0, recent: [] };
          tally.notes.push(target);
          this.notes.push(target);
        }
        tally.scored = tally.weight > 0;
        return tally;
      }),
    );
    this.notes.sort((a, b) => a.start - b.start);
  }

  /**
   * Take one raw detector reading at `timeSeconds` of song time, the time it
   * describes (a detector frame's middle) before the headphone delay is
   * removed; null when unvoiced. Returns how it compares with the note
   * under it, or null when it is unvoiced or no note is under it.
   */
  feed(timeSeconds: number, reading: SungPitch | null): Judgement | null {
    // A broken reading or clock is no evidence of anything: skip it whole.
    if (!Number.isFinite(timeSeconds) || (reading !== null && !Number.isFinite(reading.midi))) return null;
    let t = timeSeconds - this.latency;
    const previous = this.previous;
    if (previous !== null && t < previous - SEEK_BACK_SECONDS) this.seekBack(t);
    else if (previous !== null) {
      // A step back this small is clock jitter: no time passed.
      t = Math.max(t, previous);
      if (this.held !== null && t > previous) this.credit(previous, Math.min(t, previous + this.maxGap), this.held);
    }
    this.previous = t;
    this.now = t;
    this.held = null;
    if (reading === null) return null;
    const note = this.noteAt(t);
    const midi = reading.midi;
    if (note === null) {
      this.held = { midi, note: null, meanCents: 0 };
      return null;
    }
    const cents = centsFromTarget(midi, note.midi);
    const judged = t >= note.judgeFrom;
    const meanCents = judged ? this.runningMean(note, t, cents) : cents;
    this.held = { midi, note, meanCents };
    return {
      phrase: note.phrase,
      syllable: note.syllable,
      target: note.midi,
      sung: note.midi + cents / 100,
      cents,
      meanCents,
      colour: colourFor(meanCents),
      judged,
    };
  }

  syllableState(phrase: number, syllable: number): SyllableState {
    const tally = this.tallies[phrase]?.[syllable];
    if (!tally) throw new RangeError(`no syllable ${phrase}:${syllable}`);
    let green = 0;
    let amber = 0;
    let red = 0;
    let voiced = 0;
    for (const note of tally.notes) {
      green += note.green;
      amber += note.amber;
      red += note.red;
      voiced += note.heard;
    }
    const judged = green + amber + red;
    const done = this.finished || this.now >= tally.end;
    let colour: Colour | null = null;
    if (done && voiced < MIN_VOICED_SECONDS) colour = "red";
    else if (judged > 0) colour = green >= amber && green >= red ? "green" : amber >= red ? "amber" : "red";
    let score: number | null = null;
    if (tally.scored) score = voiced < MIN_VOICED_SECONDS ? 0 : (green + 0.5 * amber) / tally.weight;
    return { scored: tally.scored, done, colour, green, amber, red, voiced, score };
  }

  phraseResult(index: number): PhraseResult {
    const tallies = this.tallies[index];
    if (!tallies) throw new RangeError(`no phrase ${index}`);
    let weight = 0;
    let green = 0;
    let total = 0;
    let count = 0;
    let done = true;
    tallies.forEach((tally, s) => {
      if (!tally.scored) return;
      const state = this.syllableState(index, s);
      weight += tally.weight;
      green += state.green;
      total += state.score!;
      count++;
      done &&= state.done;
    });
    const scored = count > 0;
    const greenShare = weight > 0 ? green / weight : 0;
    return {
      index,
      scored,
      done,
      greenShare,
      missed: scored && done && greenShare < 0.5,
      score: scored ? (100 * total) / count : null,
    };
  }

  /** Close the song: every syllable is done. Safe to call more than once. */
  final(): FinalResult {
    this.finished = true;
    const phrases = this.phrases.map((_, i) => this.phraseResult(i));
    let total = 0;
    let count = 0;
    this.tallies.forEach((tallies, p) =>
      tallies.forEach((tally, s) => {
        if (!tally.scored) return;
        total += this.syllableState(p, s).score!;
        count++;
      }),
    );
    return { score: count > 0 ? (100 * total) / count : 0, phrases, missed: phrases.filter((r) => r.missed) };
  }

  /** The song went back to `t` (a looped phrase): notes ending after it are to be sung again. */
  private seekBack(t: number): void {
    for (const note of this.notes) {
      if (note.end <= t) continue;
      note.heard = note.green = note.amber = note.red = 0;
      note.recent = [];
    }
    this.cursor = 0;
  }

  /**
   * Add [from, to), sung as `held`, to every note it overlaps: all of it as
   * heard, the judged part by colour. The held reading's own note takes the
   * colour of its running mean; a note it spills into, the reading's own.
   */
  private credit(from: number, to: number, held: Held): void {
    const notes = this.notes;
    while (this.cursor < notes.length && notes[this.cursor]!.end <= from) this.cursor++;
    for (let i = this.cursor; i < notes.length && notes[i]!.start < to; i++) {
      const note = notes[i]!;
      const heard = Math.min(to, note.end) - Math.max(from, note.start);
      if (heard <= 0) continue;
      note.heard += heard;
      const judged = Math.min(to, note.end) - Math.max(from, note.judgeFrom);
      if (judged > 0) note[colourFor(note === held.note ? held.meanCents : centsFromTarget(held.midi, note.midi))] += judged;
    }
  }

  /** The note under `t`, if any. */
  private noteAt(t: number): TargetNote | null {
    const notes = this.notes;
    for (let i = this.cursor; i < notes.length && notes[i]!.start <= t; i++) if (t < notes[i]!.end) return notes[i]!;
    return null;
  }

  /** Add a judged reading to `note`'s window and return the window's mean. */
  private runningMean(note: TargetNote, t: number, cents: number): number {
    const recent = note.recent;
    recent.push({ time: t, cents });
    while (recent.length > 1 && recent[0]!.time <= t - MEAN_SECONDS) recent.shift();
    let sum = 0;
    for (const r of recent) sum += r.cents;
    return sum / recent.length;
  }
}
