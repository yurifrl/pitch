/** The phone's microphone as a `PitchSource`. Loaded only on the phone. */

import { openNativeMic, type NativeMic } from "./native-audio";
import { createPitchStream, type PitchStream } from "./pitch-stream";
import type { MicReading, PitchSource } from "./pitch-source";

export function createNativeSource(): PitchSource {
  let mic: NativeMic | null = null;
  let stream: PitchStream | null = null;

  const stop = () => {
    mic?.close();
    mic = null;
    stream = null;
  };

  return {
    get sampleRate() {
      return stream?.sampleRate ?? 0;
    },
    get latencyMs() {
      return (mic?.inputLatency ?? 0) * 1000;
    },
    stop,
    async start(onReading: (reading: MicReading) => void) {
      stop();
      // The latency can change with the route (a headset connecting), so it is
      // read for every reading rather than once.
      const emit = (reading: MicReading) => onReading({ ...reading, t: reading.t - (mic?.inputLatency ?? 0) });
      mic = await openNativeMic((samples, sampleRate, when) => {
        // A route change can change the rate (a Bluetooth headset records at 16 kHz).
        if (stream === null || stream.sampleRate !== sampleRate) stream = createPitchStream(sampleRate, emit);
        stream.push(samples, when);
      });
    },
  };
}
