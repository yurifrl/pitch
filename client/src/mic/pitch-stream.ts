/**
 * The one place the app calls the pure detector (`shared/src/audio/detector.ts`), its
 * stream filter (`shared/src/audio/capture.ts`) and its smoother (`shared/src/audio/smoother.ts`).
 * Every microphone, real or fake, hands its samples here in whatever chunks it
 * gets them, and gets readings back at a steady hop, each stamped at the
 * centre of the frame it was read from.
 *
 * Each reading carries the detector's own note (`rawMidi`), which is what the
 * scorer takes, and the smoother's (`midi`), which is what screens draw.
 *
 * Keeping the detector behind this one adapter means a change to its API
 * (how a frame is sized, how silence is gated, what it reports) is a change
 * to this file, not to every source and screen.
 */

import { MicFrames } from "../../../shared/src/audio/capture";
import { PitchDetector } from "../../../shared/src/audio/detector";
import { PitchSmoother } from "../../../shared/src/audio/smoother";
import type { MicReading } from "./pitch-source";

/** A reading every 10 ms: a hundred a second, well over the 30 the plan asks. */
const HOP_SECONDS = 0.01;
/** A chunk that starts further than this from where the last one ended is a gap. */
const GAP_SECONDS = 0.02;

export interface PitchStream {
  readonly sampleRate: number;
  /** Samples per frame: the detector's size for this rate (`frameSizeFor`), about 45 ms. */
  readonly frameSize: number;
  /** Samples between the starts of two frames. */
  readonly hop: number;
  /**
   * Mono samples, -1..1, the first of which was at the microphone at
   * `startTime` seconds. The array may be reused by the caller after this
   * returns. Chunks that follow on are joined; one after a gap starts afresh.
   */
  push(samples: Float32Array, startTime: number): void;
  /** Forgets the samples held, the filter's state and the smoother's history. */
  reset(): void;
}

export function createPitchStream(sampleRate: number, onReading: (reading: MicReading) => void): PitchStream {
  // The stream's rumble filter runs on from chunk to chunk; it keeps the latest frame.
  const frames = new MicFrames(sampleRate);
  const { frameSize } = frames;
  const hop = Math.max(1, Math.round(HOP_SECONDS * sampleRate));
  const detector = new PitchDetector();
  const smoother = new PitchSmoother();

  /** When the first sample since the last reset was at the microphone; null before one. */
  let origin: number | null = null;
  /** Samples written since then: they, not each chunk's own stamp, carry the clock. */
  let written = 0;
  /** Samples still to write before the next reading. */
  let untilReading = frameSize;

  const reset = () => {
    frames.reset();
    smoother.reset();
    origin = null;
    written = 0;
    untilReading = frameSize;
  };

  const push = (samples: Float32Array, startTime: number) => {
    // Sample counts carry the clock across joined chunks, so the stamps' jitter never reaches a reading.
    if (origin !== null && Math.abs(startTime - (origin + written / sampleRate)) > GAP_SECONDS) reset();
    origin ??= startTime;

    let at = 0;
    while (at < samples.length) {
      const take = Math.min(samples.length - at, untilReading);
      frames.write(samples.subarray(at, at + take));
      at += take;
      written += take;
      untilReading -= take;
      if (untilReading > 0) continue;
      untilReading = hop;
      const t = origin + (written - frameSize / 2) / sampleRate;
      const detected = detector.detect(frames.frame()!, sampleRate);
      // The detector reuses its result object: read the raw note before the smoother sees it.
      const rawMidi = detected === null ? null : detected.midi;
      const clarity = detected === null ? 0 : detected.clarity;
      const smoothed = smoother.push(detected);
      onReading({ t, midi: smoothed === null ? null : smoothed.midi, rawMidi, clarity });
    }
  };

  return { sampleRate, frameSize, hop, push, reset };
}
