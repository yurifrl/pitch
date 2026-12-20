/**
 * A microphone that sings by itself: the synth (`shared/src/audio/synth.ts`) makes the
 * samples, and they go through the same adapter, and so the same detector, as
 * a real microphone's. The tests drive it by hand with `feed`; the `?demo`
 * preview lets it run on the wall clock.
 */

import { contour, voiceStream } from "../../../shared/src/audio/synth";
import { createPitchStream, type PitchStream } from "./pitch-stream";
import type { MicReading, PitchSource } from "./pitch-source";

export interface FakeSourceOptions {
  /** The note sung at each moment, seconds from `start()`. */
  midiAt: (t: number) => number | null;
  sampleRate?: number;
  /** Seconds sung at once on `start()`, so a screen opens with a trail behind it. */
  preroll?: number;
  /** Run on the wall clock after `start()`. Off for tests, which call `feed`. */
  realtime?: boolean;
  /** What `latencyMs` reports. */
  latencyMs?: number;
}

export interface FakePitchSource extends PitchSource {
  /** Sings the next `seconds` now, in 10 ms chunks. */
  feed(seconds: number): void;
}

const CHUNK_SECONDS = 0.01;

export function createFakeSource({ midiAt, sampleRate = 48000, preroll = 0, realtime = false, latencyMs = 0 }: FakeSourceOptions): FakePitchSource {
  let stream: PitchStream | null = null;
  let sing: ((count: number) => Float32Array) | null = null;
  let sent = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const feed = (seconds: number) => {
    if (stream === null || sing === null) return;
    const chunk = Math.round(CHUNK_SECONDS * sampleRate);
    const target = sent + Math.round(seconds * sampleRate);
    while (sent < target) {
      const count = Math.min(chunk, target - sent);
      stream.push(sing(count), sent / sampleRate);
      sent += count;
    }
  };

  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
    running = false;
    stream = null;
    sing = null;
  };

  return {
    get sampleRate() {
      return running ? sampleRate : 0;
    },
    latencyMs,
    feed,
    stop,
    async start(onReading: (reading: MicReading) => void) {
      stop();
      running = true;
      sent = 0;
      stream = createPitchStream(sampleRate, onReading);
      sing = voiceStream(midiAt, { sampleRate });
      feed(preroll);
      if (realtime) {
        const began = Date.now() - preroll * 1000;
        timer = setInterval(() => feed(Math.max(0, (Date.now() - began) / 1000 - sent / sampleRate)), 20);
      }
    },
  };
}

/**
 * What the `?demo` meter sings: the free singing drawn in mock s6 (G3 up to
 * E4 and down to A3 a little sharp), held, a breath, and round again.
 */
export const DEMO_SINGING = contour([
  [0.0, 55.3], [0.4, 55.1], [0.8, 55.0], [1.0, 56.5], [1.2, 59.0], [1.6, 59.1], [1.9, 59.0], [2.1, 61.6], [2.3, 64.2], [2.6, 64.05],
  [3.0, 63.9], [3.2, 62.2], [3.4, 60.1], [3.8, 60.05], [4.1, 59.6], [4.4, 58.1], [4.7, 57.2], [5.0, 57.05], [5.4, 57.1], [5.7, 57.06],
  [6.0, 57.08], [14.0, 57.1], [14.0, null], [14.8, null], [14.8, 55.3],
]);

/** The demo singing, round again every 14.8 s. */
export function demoSinging(t: number): number | null {
  return DEMO_SINGING(t % 14.8);
}
