/**
 * The click track: one short click where every syllable starts.
 *
 * This is the measurement the owner checks the timing with. Played against the
 * song, a click landing before the sung syllable means the timing service
 * answered early; a click landing after means late. The first syllable of a
 * lyric line gets a higher click, so the owner can hear where lines begin
 * without counting.
 *
 * Pure: it only decides which samples to fill.
 */

import type { AlignedUnit } from "./types";

/** 44.1 kHz matches what the guide track writes, so a player only builds one graph. */
export const CLICK_SAMPLE_RATE = 44100;

/** 20 ms is short enough to point at a syllable and long enough to hear. */
const CLICK_SECONDS = 0.02;

/** Decay keeps the click a click; a sine that ran on would sound like a note. */
const CLICK_DECAY = 9;

/** About -4 dBFS: as loud as the guide track, still clear of clipping when two clicks touch. */
const CLICK_PEAK = 0.6;

/** A4 = 880 Hz, about a sixth above the guide's tones, so a click never hides under a note. */
const CLICK_HZ = 880;

/** Six fifths up from the ordinary click: unmistakable, still short. */
const LINE_CLICK_HZ = 1320;

/**
 * PCM for a click track of `duration` seconds covering `units`.
 *
 * A unit starts a line when it is the first one carrying its `line` value; the
 * rest of the line keeps the ordinary pitch.
 */
export function clickSamples(
  units: readonly AlignedUnit[],
  duration: number,
  sampleRate: number = CLICK_SAMPLE_RATE,
): Int16Array {
  const total = Math.max(0, Math.ceil(duration * sampleRate));
  const samples = new Int16Array(total);
  const length = Math.round(CLICK_SECONDS * sampleRate);
  const seenLines = new Set<number>();

  for (const unit of units) {
    const offset = Math.round(unit.start * sampleRate);
    // A unit outside the song is not heard, so it cannot have begun its line:
    // the first unit that is heard gets the higher click.
    if (offset < 0 || offset >= total) continue;
    const lineStart = !seenLines.has(unit.line);
    seenLines.add(unit.line);
    const hz = lineStart ? LINE_CLICK_HZ : CLICK_HZ;
    const stop = Math.min(total, offset + length);
    for (let index = offset; index < stop; index += 1) {
      const age = (index - offset) / length;
      const envelope = Math.exp(-CLICK_DECAY * age) * (1 - age);
      const value = CLICK_PEAK * envelope * Math.sin((2 * Math.PI * hz * (index - offset)) / sampleRate);
      const mixed = samples[index]! / 32767 + value;
      samples[index] = Math.max(-1, Math.min(1, mixed)) * 32767;
    }
  }

  return samples;
}
