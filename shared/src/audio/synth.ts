/**
 * Signals the app itself makes: the voice the `?demo` fake microphone sings
 * (`client/src/mic/fake-source.ts`) and the room noise under the fake delay rig's
 * clicks (`client/src/delay/rig.ts`). The tests use them too; test-only signals
 * live in `test/synth.ts`. Pure, deterministic; no I/O.
 */

/**
 * A harmonic-rich, voice-like tone: a weak fundamental under a strong 2nd
 * harmonic and falling upper ones, the shape that tricks detectors into
 * reading an octave high.
 */
export const VOICE_HARMONICS: readonly number[] = [0.5, 1, 0.6, 0.4, 0.25, 0.15];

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

/** Sample-wise sum of signals, as long as the longest. */
export function mix(...signals: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(Math.max(0, ...signals.map((s) => s.length)));
  for (const signal of signals) for (let i = 0; i < signal.length; i++) out[i]! += signal[i]!;
  return out;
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
