/**
 * The browser's click rig: one AudioContext plays the clicks and hears the
 * microphone (through the same worklet as the web pitch source), so both are
 * on the context's clock and the recording lines up to the sample.
 */

import type { ClickTrain } from "../../../shared/src/audio/delay";
import { openWebMic } from "../mic/web-audio";
import { assemble, type AudioRoute, type ClickRig, type Recording } from "./rig";

/** Room for the microphone to settle before the first click. */
const LEAD_SECONDS = 0.3;

export function createWebRig(): ClickRig {
  return {
    async outputRate() {
      const context = new AudioContext();
      const rate = context.sampleRate;
      await context.close();
      return rate;
    },
    async route(): Promise<AudioRoute> {
      return { id: "web:default", name: "Saída do navegador", bluetooth: false, output: "unknown" };
    },
    async playAndRecord(train: ClickTrain): Promise<Recording> {
      const context = new AudioContext({ latencyHint: "interactive", sampleRate: train.sampleRate });
      const blocks: Array<[Float32Array, number]> = [];
      try {
        const mic = await openWebMic((samples, at) => blocks.push([samples, at]), context);
        const seconds = train.samples.length / train.sampleRate;
        let startAt = 0;
        try {
          const buffer = context.createBuffer(1, train.samples.length, train.sampleRate);
          buffer.copyToChannel(train.samples as Float32Array<ArrayBuffer>, 0);
          const player = context.createBufferSource();
          player.buffer = buffer;
          player.connect(context.destination);
          startAt = context.currentTime + LEAD_SECONDS;
          player.start(startAt);
          await new Promise((resolve) => setTimeout(resolve, (LEAD_SECONDS + seconds + 0.2) * 1000));
        } finally {
          mic.close();
        }
        // Blocks are stamped when the worklet saw them; the sound was at the microphone a latency earlier.
        const atMic = blocks.map(([samples, at]) => [samples, at - mic.inputLatency] as const);
        return { samples: assemble(atMic, startAt, seconds, context.sampleRate), sampleRate: context.sampleRate };
      } finally {
        void context.close();
      }
    },
  };
}
