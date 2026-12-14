/**
 * The one place the app calls the pure detector (`audio/detector.ts`) and its
 * smoother (`audio/smoother.ts`). Every microphone, real or fake, hands its
 * samples here in whatever chunks it gets them, and gets readings back at a
 * steady hop, each stamped at the centre of the frame it was read from.
 *
 * Keeping the detector behind this one adapter means a change to its API
 * (how a frame is sized, how silence is gated, what it reports) is a change
 * to this file, not to every source and screen.
 */

import { PitchDetector } from "../../../audio/detector";
import { PitchSmoother } from "../../../audio/smoother";
import type { MicReading } from "./pitch-source";

/** A reading every 10 ms: a hundred a second, well over the 30 the plan asks. */
const HOP_SECONDS = 0.01;
/** Frames at least this long hold two periods of the lowest note read (70 Hz). */
const MIN_FRAME_SECONDS = 0.04;
/** A chunk that starts further than this from where the last one ended is a gap. */
const GAP_SECONDS = 0.02;

export interface PitchStream {
  readonly sampleRate: number;
  /** Samples per frame. */
  readonly frameSize: number;
  /** Samples between the starts of two frames. */
  readonly hop: number;
  /**
   * Mono samples, -1..1, the first of which was at the microphone at
   * `startTime` seconds. The array may be reused by the caller after this
   * returns. Chunks that follow on are joined; one after a gap starts afresh.
   */
  push(samples: Float32Array, startTime: number): void;
  /** Forgets the samples held and the smoother's history. */
  reset(): void;
}

/** The smallest power of two at least `MIN_FRAME_SECONDS` long: 2048 at 44.1 and 48 kHz, 1024 at 16 kHz, 512 at 8 kHz. */
export function frameSizeFor(sampleRate: number): number {
  let size = 256;
  while (size < MIN_FRAME_SECONDS * sampleRate) size *= 2;
  return size;
}

export function createPitchStream(sampleRate: number, onReading: (reading: MicReading) => void): PitchStream {
  const frameSize = frameSizeFor(sampleRate);
  const hop = Math.max(1, Math.round(HOP_SECONDS * sampleRate));
  const detector = new PitchDetector();
  const smoother = new PitchSmoother();

  let buffer = new Float32Array(frameSize * 2);
  let filled = 0;
  /** When `buffer[0]` was at the microphone; null before the first chunk. */
  let bufferStart: number | null = null;

  const reset = () => {
    filled = 0;
    bufferStart = null;
    smoother.reset();
  };

  const push = (samples: Float32Array, startTime: number) => {
    if (bufferStart !== null) {
      // Sample counts, not each chunk's own stamp, carry the clock across
      // joined chunks, so the stamps' jitter never reaches a reading.
      const expected = bufferStart + filled / sampleRate;
      if (Math.abs(startTime - expected) > GAP_SECONDS) reset();
    }
    if (bufferStart === null) bufferStart = startTime;

    if (filled + samples.length > buffer.length) {
      const grown = new Float32Array(Math.max(buffer.length * 2, filled + samples.length));
      grown.set(buffer.subarray(0, filled));
      buffer = grown;
    }
    buffer.set(samples, filled);
    filled += samples.length;

    while (filled >= frameSize) {
      const frame = buffer.subarray(0, frameSize);
      const t = bufferStart + frameSize / 2 / sampleRate;
      const reading = smoother.push(detector.detect(frame, sampleRate));
      onReading(reading === null ? { t, midi: null, clarity: 0 } : { t, midi: reading.midi, clarity: reading.clarity });
      buffer.copyWithin(0, hop, filled);
      filled -= hop;
      bufferStart += hop / sampleRate;
    }
  };

  return { sampleRate, frameSize, hop, push, reset };
}
