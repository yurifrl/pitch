/**
 * What the meter remembers while it is open: the last seconds of the voice,
 * for the trail, and the lowest and highest notes sung "nesta sessão". Pure;
 * the hook feeds it readings and the screen draws from it.
 */

import type { MicReading } from "../mic/pitch-source";

/** Seconds of voice the stage shows. */
export const TRAIL_SECONDS = 6;
/** A note counts towards the range once held this long, so a slide or a glitch passing through does not. */
const RANGE_HOLD_SECONDS = 0.15;
/** The note on show stays this long after the voice stops, then the meter shows none. */
const LINGER_SECONDS = 0.4;
/** Readings further apart than this are a pause: the trail breaks and a held note ends. */
export const TRAIL_GAP_SECONDS = 0.1;

export interface SessionRange {
  /** Lowest semitone held, MIDI. */
  low: number;
  /** Highest semitone held, MIDI. */
  high: number;
}

export interface MeterSession {
  push(reading: MicReading): void;
  /** The newest time heard, seconds; 0 before any reading. */
  now(): number;
  /** The note on show: the newest voiced reading, unless the voice stopped a moment ago. */
  current(): MicReading | null;
  /** The last `TRAIL_SECONDS` of readings, oldest first; null `midi` breaks the line. */
  trail(): readonly MicReading[];
  range(): SessionRange | null;
  /** "Zerar sessão": forgets the range and the trail. */
  reset(): void;
}

export function createMeterSession(): MeterSession {
  let readings: MicReading[] = [];
  let range: SessionRange | null = null;
  let lastVoiced: MicReading | null = null;
  let latest = 0;
  let held: { note: number; since: number } | null = null;

  const push = (reading: MicReading) => {
    // Across a pause nothing was held.
    if (reading.t - latest > TRAIL_GAP_SECONDS) held = null;
    latest = Math.max(latest, reading.t);
    readings.push(reading);
    const cutoff = latest - TRAIL_SECONDS;
    let drop = 0;
    while (drop < readings.length && readings[drop]!.t < cutoff) drop += 1;
    if (drop > 0) readings = readings.slice(drop);

    if (reading.midi === null) {
      held = null;
      return;
    }
    lastVoiced = reading;
    const note = Math.round(reading.midi);
    if (held === null || held.note !== note) held = { note, since: reading.t };
    if (reading.t - held.since >= RANGE_HOLD_SECONDS) {
      range = range === null ? { low: note, high: note } : { low: Math.min(range.low, note), high: Math.max(range.high, note) };
    }
  };

  return {
    push,
    now: () => latest,
    current: () => (lastVoiced !== null && latest - lastVoiced.t <= LINGER_SECONDS ? lastVoiced : null),
    trail: () => readings,
    range: () => range,
    reset: () => {
      readings = [];
      range = null;
      lastVoiced = null;
      held = null;
    },
  };
}
