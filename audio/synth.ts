/**
 * Test signals: PCM for the detector and scorer tests. Pure; no I/O.
 * Every generator is deterministic, so a failing test fails the same way twice.
 */

export interface ToneOptions {
  sampleRate: number;
  seconds: number;
  /** Peak amplitude of the whole tone, 0..1. Default 0.5. */
  amplitude?: number;
  /**
   * Relative amplitude of each harmonic, the fundamental first:
   * `[1]` is a sine, `[0.5, 1, 0.6]` a tone whose 2nd harmonic is stronger
   * than its fundamental. Default `[1]`.
   */
  harmonics?: readonly number[];
  /** Vibrato rate in Hz. No vibrato when absent or 0. */
  vibratoHz?: number;
  /** Vibrato depth in cents, either side of the centre. */
  vibratoCents?: number;
}

/** A sine at `hz`. */
export function sine(hz: number, sampleRate: number, seconds: number, amplitude = 0.5): Float32Array {
  return tone(hz, { sampleRate, seconds, amplitude });
}

/**
 * A harmonic-rich, voice-like tone: a weak fundamental under a strong 2nd
 * harmonic and falling upper ones, the shape that tricks detectors into
 * reading an octave high.
 */
export const VOICE_HARMONICS: readonly number[] = [0.5, 1, 0.6, 0.4, 0.25, 0.15];

/**
 * A periodic tone at `hz`, with optional harmonics and vibrato. Phase is
 * accumulated per sample, so vibrato bends the pitch without clicks.
 */
export function tone(hz: number, options: ToneOptions): Float32Array {
  const { sampleRate, seconds, amplitude = 0.5, harmonics = [1], vibratoHz = 0, vibratoCents = 0 } = options;
  const length = Math.round(sampleRate * seconds);
  const out = new Float32Array(length);
  const total = harmonics.reduce((sum, a) => sum + Math.abs(a), 0) || 1;
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const bend = vibratoHz > 0 ? 2 ** ((vibratoCents * Math.sin(2 * Math.PI * vibratoHz * t)) / 1200) : 1;
    phase += (2 * Math.PI * hz * bend) / sampleRate;
    let sample = 0;
    for (let h = 0; h < harmonics.length; h++) sample += harmonics[h]! * Math.sin((h + 1) * phase);
    out[i] = (amplitude * sample) / total;
  }
  return out;
}

/** Uniform white noise in [-amplitude, amplitude], from a seeded generator. */
export function whiteNoise(sampleRate: number, seconds: number, amplitude = 0.5, seed = 1): Float32Array {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  let state = seed >>> 0 || 1;
  for (let i = 0; i < out.length; i++) {
    // xorshift32
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[i] = amplitude * (((state >>> 0) / 0xffffffff) * 2 - 1);
  }
  return out;
}

/** All zeros. */
export function silence(sampleRate: number, seconds: number): Float32Array {
  return new Float32Array(Math.round(sampleRate * seconds));
}

/** Sample-wise sum of signals, as long as the longest. */
export function mix(...signals: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(Math.max(0, ...signals.map((s) => s.length)));
  for (const signal of signals) for (let i = 0; i < signal.length; i++) out[i]! += signal[i]!;
  return out;
}

/** Successive frames of `size` samples, `hop` apart, as views (no copies). */
export function* frames(signal: Float32Array, size: number, hop: number): Generator<Float32Array> {
  for (let start = 0; start + size <= signal.length; start += hop) yield signal.subarray(start, start + size);
}

/**
 * A voice that follows a pitch contour, made a chunk at a time: what a fake
 * microphone feeds the live detector. `midiAt(t)` gives the note at `t`
 * seconds (fractional MIDI), or null for a breath. Phase carries across chunks
 * and the level glides in and out over a few milliseconds, so neither a chunk
 * boundary nor a breath clicks.
 */
export function voiceStream(
  midiAt: (t: number) => number | null,
  { sampleRate, amplitude = 0.4, harmonics = VOICE_HARMONICS }: { sampleRate: number; amplitude?: number; harmonics?: readonly number[] },
): (count: number) => Float32Array {
  const total = harmonics.reduce((sum, a) => sum + Math.abs(a), 0) || 1;
  const glide = 1 - Math.exp(-1 / (0.006 * sampleRate));
  let index = 0;
  let phase = 0;
  let level = 0;
  let lastMidi = 60;
  return (count) => {
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++, index++) {
      const midi = midiAt(index / sampleRate);
      if (midi !== null) lastMidi = midi;
      level += glide * ((midi === null ? 0 : 1) - level);
      phase += (2 * Math.PI * 440 * 2 ** ((lastMidi - 69) / 12)) / sampleRate;
      if (phase > 2 * Math.PI * 1000) phase -= 2 * Math.PI * 1000;
      let sample = 0;
      for (let h = 0; h < harmonics.length; h++) sample += harmonics[h]! * Math.sin((h + 1) * phase);
      out[i] = (level * amplitude * sample) / total;
    }
    return out;
  };
}

/**
 * A contour through `points` (`[seconds, midi | null]`, in time order): the
 * note eases from one point to the next (smoothstep, as a voice glides), and a null point
 * is silence until the next point. Before the first and after the last, the
 * end values hold.
 */
export function contour(points: ReadonlyArray<readonly [number, number | null]>): (t: number) => number | null {
  return (t) => {
    if (points.length === 0) return null;
    if (t <= points[0]![0]) return points[0]![1];
    for (let i = 1; i < points.length; i++) {
      const [t1, m1] = points[i]!;
      if (t > t1) continue;
      const [t0, m0] = points[i - 1]!;
      if (m0 === null || m1 === null) return m0;
      const u = (t - t0) / (t1 - t0);
      return m0 + (m1 - m0) * u * u * (3 - 2 * u);
    }
    return points.at(-1)![1];
  };
}
