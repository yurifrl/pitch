/**
 * Steadies a stream of detector readings for drawing the singer's line. Pure;
 * no I/O. Not for scoring: its delay varies from reading to reading, so the
 * scorer takes raw readings instead (see audio/score.ts), and its output is
 * marked `smoothed` so the scorer's types refuse it.
 *
 * Three rules, applied per reading:
 * - octave-jump suppression: a reading about a whole number of octaves from
 *   the note being reported is folded back to it, unless the jump holds for
 *   `octaveHoldReadings` readings in a row, in which case it is real;
 * - median over the last `window` readings, which drops single-frame glitches;
 * - hold-off: a new note (a median more than a semitone from the one reported)
 *   is reported only once it holds for `holdReadings` readings. Small moves,
 *   vibrato and slides, are followed at once.
 */

import { centsOff, median, midiToHz } from "../chart/pitch";
import type { PitchReading } from "./detector";

export interface SmootherOptions {
  /** Readings in the median. Default 5. */
  window?: number;
  /** Readings a new note must hold before it is reported. Default 2. */
  holdReadings?: number;
  /** Readings an octave jump must hold before it is believed. Default 6. */
  octaveHoldReadings?: number;
  /** Unvoiced readings in a row that end the note and clear the history. Default 3. */
  maxGapReadings?: number;
}

/** A reading for drawing, never for scoring. */
export interface SmoothedReading extends PitchReading {
  readonly smoothed: true;
}

/** A jump within this many semitones of whole octaves counts as an octave jump. */
const OCTAVE_TOLERANCE = 1;
/** A median further than this from the reported note is a new note. */
const NEW_NOTE_SEMITONES = 1;

export class PitchSmoother {
  private readonly window: number;
  private readonly holdReadings: number;
  private readonly octaveHoldReadings: number;
  private readonly maxGapReadings: number;

  private history: number[] = [];
  private reported: number | null = null;
  private pending = 0;
  private octavePending = 0;
  private gap = 0;

  constructor(options: SmootherOptions = {}) {
    this.window = options.window ?? 5;
    this.holdReadings = options.holdReadings ?? 2;
    this.octaveHoldReadings = options.octaveHoldReadings ?? 6;
    this.maxGapReadings = options.maxGapReadings ?? 3;
  }

  /** Feed the detector's latest reading (null when unvoiced); get the steadied one. */
  push(reading: PitchReading | null): SmoothedReading | null {
    if (reading === null) {
      if (++this.gap > this.maxGapReadings) this.reset();
      return null;
    }
    this.gap = 0;

    let midi = reading.midi;
    const reference = this.reported ?? (this.history.length > 0 ? median(this.history) : null);
    if (reference !== null) {
      const octaves = Math.round((midi - reference) / 12);
      if (octaves !== 0 && Math.abs(midi - reference - 12 * octaves) < OCTAVE_TOLERANCE) {
        if (++this.octavePending < this.octaveHoldReadings) {
          midi -= 12 * octaves;
        } else {
          // The jump held: the singer really changed octave.
          this.history = [];
          this.reported = null;
          this.pending = 0;
          this.octavePending = 0;
        }
      } else {
        this.octavePending = 0;
      }
    }

    this.history.push(midi);
    if (this.history.length > this.window) this.history.shift();
    const centre = median(this.history);

    if (this.reported === null) {
      // Onset: wait for the note to hold before showing anything.
      if (this.history.length < this.holdReadings) return null;
      this.reported = centre;
    } else if (Math.abs(centre - this.reported) > NEW_NOTE_SEMITONES) {
      if (++this.pending >= this.holdReadings) {
        this.reported = centre;
        this.pending = 0;
      }
    } else {
      this.reported = centre;
      this.pending = 0;
    }

    const out = this.reported;
    return { hz: midiToHz(out), midi: out, cents: centsOff(out), clarity: reading.clarity, smoothed: true };
  }

  /** Forget everything, e.g. after a seek. */
  reset(): void {
    this.history = [];
    this.reported = null;
    this.pending = 0;
    this.octavePending = 0;
    this.gap = 0;
  }
}
