/** The browser's microphone as a `PitchSource`. */

import { createPitchStream } from "./pitch-stream";
import type { MicReading, PitchSource } from "./pitch-source";
import { openWebMic, type WebMic } from "./web-audio";

export function createWebSource(): PitchSource {
  let mic: WebMic | null = null;
  let sampleRate = 0;
  let latency = 0;
  /** Bumped by every start and stop, so a start overtaken by either closes what it opened. */
  let generation = 0;

  const close = (open: WebMic) => {
    open.close();
    void open.context.close();
  };

  const stop = () => {
    generation += 1;
    if (mic !== null) close(mic);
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
      const mine = generation;
      const context = new AudioContext({ latencyHint: "interactive" });
      let began: number | null = null;
      // The latency is known once the track is open; readings before that are dropped.
      let known: number | null = null;
      const stream = createPitchStream(context.sampleRate, (reading) => {
        if (known !== null) onReading({ ...reading, t: reading.t - known });
      });
      let opened: WebMic;
      try {
        opened = await openWebMic((samples, at) => {
          began ??= at;
          stream.push(samples, at - began);
        }, context);
      } catch (caught) {
        void context.close();
        throw caught;
      }
      if (generation !== mine) return close(opened);
      mic = opened;
      sampleRate = context.sampleRate;
      latency = opened.inputLatency;
      known = latency;
    },
  };
}
