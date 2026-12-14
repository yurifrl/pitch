/** The browser's microphone as a `PitchSource`. */

import { createPitchStream } from "./pitch-stream";
import type { MicReading, PitchSource } from "./pitch-source";
import { openWebMic, type WebMic } from "./web-audio";

export function createWebSource(): PitchSource {
  let mic: WebMic | null = null;
  let sampleRate = 0;
  let latency = 0;

  const stop = () => {
    if (mic === null) return;
    mic.close();
    void mic.context.close();
    mic = null;
  };

  return {
    get sampleRate() {
      return sampleRate;
    },
    get latencyMs() {
      return latency * 1000;
    },
    stop,
    async start(onReading: (reading: MicReading) => void) {
      stop();
      const context = new AudioContext({ latencyHint: "interactive" });
      let began: number | null = null;
      // The latency is known only once the track is open, so it comes off each reading.
      const stream = createPitchStream(context.sampleRate, (reading) => onReading({ ...reading, t: reading.t - latency }));
      try {
        mic = await openWebMic((samples, at) => {
          began ??= at;
          stream.push(samples, at - began);
        }, context);
      } catch (caught) {
        void context.close();
        throw caught;
      }
      sampleRate = context.sampleRate;
      latency = mic.inputLatency;
    },
  };
}
