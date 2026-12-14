/**
 * Test signals: PCM for the detector and scorer tests. Pure; no I/O.
 * Test-only: lives under test/ so nothing in the app ships it.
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
 * accumulated per sample, so vibrato bends the pitch without clicks, and so
 * does a pitch that changes: `hz` may be a function of time in seconds, e.g.
 * a step from one note to the next.
 */
export function tone(hz: number | ((t: number) => number), options: ToneOptions): Float32Array {
  const hzAt = typeof hz === "number" ? () => hz : hz;
  const { sampleRate, seconds, amplitude = 0.5, harmonics = [1], vibratoHz = 0, vibratoCents = 0 } = options;
  const length = Math.round(sampleRate * seconds);
  const out = new Float32Array(length);
  const total = harmonics.reduce((sum, a) => sum + Math.abs(a), 0) || 1;
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const bend = vibratoHz > 0 ? 2 ** ((vibratoCents * Math.sin(2 * Math.PI * vibratoHz * t)) / 1200) : 1;
    phase += (2 * Math.PI * hzAt(t) * bend) / sampleRate;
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

/**
 * Pink (1/f) noise, the shape of room and breath noise, peaking at
 * `amplitude`: seeded white noise through Paul Kellet's economy pink filter.
 */
export function pinkNoise(sampleRate: number, seconds: number, amplitude = 0.5, seed = 1): Float32Array {
  const white = whiteNoise(sampleRate, seconds, 1, seed);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let peak = 0;
  for (let i = 0; i < white.length; i++) {
    const w = white[i]!;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    const v = b0 + b1 + b2 + w * 0.1848;
    white[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  for (let i = 0; i < white.length; i++) white[i] = (amplitude * white[i]!) / (peak || 1);
  return white;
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
