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
const NOTE_INDEX: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Scientific pitch name: MIDI 60 is "C4". Names the nearest semitone. */
export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]!}${Math.floor(rounded / 12) - 1}`;
}

/**
 * Parse "C4", "F#3", "Bb2", "C-1" into a MIDI number; null when the text is not a note.
 * The pitch tracker documents its names as C-1 to G9.
 */
export function noteNameToMidi(name: string): number | null {
  const match = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(name.trim());
  if (!match) return null;
  const [, letter, accidental, octave] = match;
  const semitone = NOTE_INDEX[letter!.toUpperCase()]! + (accidental === "#" ? 1 : accidental === "b" ? -1 : 0);
  return (Number(octave) + 1) * 12 + semitone;
}

/** Median of a non-empty numeric array. */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error("median of empty array");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
