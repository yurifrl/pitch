/** The phone's microphone as a `PitchSource`. Loaded only on the phone. */

import { openNativeMic, type NativeMic } from "./native-audio";
import { createPitchStream, type PitchStream } from "./pitch-stream";
import type { MicReading, PitchSource } from "./pitch-source";

export function createNativeSource(): PitchSource {
  let mic: NativeMic | null = null;
  let stream: PitchStream | null = null;
  /** Bumped by every start and stop, so a start overtaken by either closes what it opened. */
  let generation = 0;
  let latency = 0;

  const stop = () => {
    generation += 1;
    mic?.close();
    mic = null;
    stream = null;
  };

  return {
    get sampleRate() {
      return stream?.sampleRate ?? 0;
    },
    get latencyMs() {
      return latency * 1000;
    },
    stop,
    async start(onReading: (reading: MicReading) => void) {
      stop();
      const mine = generation;
      // The latency is read once, when the recorder is running: read on every
      // reading it wobbles by milliseconds (Android computes it each time)
      // and the times would no longer rise steadily. Readings before it is
      // known are dropped; there are a few at most.
      let known: number | null = null;
      const emit = (reading: MicReading) => {
        if (known !== null) onReading({ ...reading, t: reading.t - known });
      };
      const opened = await openNativeMic((samples, sampleRate, when) => {
        if (generation !== mine) return;
        // A route change can change the rate (a Bluetooth headset records at 16 kHz).
        if (stream === null || stream.sampleRate !== sampleRate) stream = createPitchStream(sampleRate, emit);
        stream.push(samples, when);
      });
      if (generation !== mine) {
        opened.close();
        return;
      }
      mic = opened;
      latency = opened.inputLatency;
      known = latency;
    },
  };
}
