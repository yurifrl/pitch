/** Pitch math. Pure; no I/O. */

/** Fractional MIDI note for a frequency in Hz; null when unvoiced/invalid. */
export function hzToMidi(hz: number | null | undefined): number | null {
  if (hz == null || !Number.isFinite(hz) || hz <= 0) return null;
  return 69 + 12 * Math.log2(hz / 440);
}

/** Frequency in Hz for a (fractional) MIDI note. */
export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

/** The nearest semitone of `midi`, as its letter ("C#") and octave (4 for MIDI 60). */
export function noteParts(midi: number): { name: string; octave: number } {
  const rounded = Math.round(midi);
  return { name: NOTE_NAMES[((rounded % 12) + 12) % 12]!, octave: Math.floor(rounded / 12) - 1 };
}

/** Scientific pitch name: MIDI 60 is "C4". Names the nearest semitone. */
export function midiToNoteName(midi: number): string {
  const { name, octave } = noteParts(midi);
  return `${name}${octave}`;
}

/** Median of a non-empty numeric array. */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error("median of empty array");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Move `midi` by whole octaves to the octave nearest `center`: the result is
 * within 6 semitones of it. A note exactly a tritone away stays where it is.
 */
export function foldToOctaveOf(midi: number, center: number): number {
  let value = midi;
  while (value - center > 6) value -= 12;
  while (center - value > 6) value += 12;
  return value;
}
