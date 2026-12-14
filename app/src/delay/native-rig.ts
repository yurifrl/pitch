/**
 * The phone's click rig, on `react-native-audio-api`: an AudioContext plays
 * the clicks while the recorder (`mic/native-audio.ts`) hears them, on the
 * same play-and-record session the singing uses. Loaded only on the phone.
 *
 * The player and the recorder keep separate clocks. They are tied together
 * by reading both at once, several times, and keeping the median offset; the
 * error left is the clocks' granularity, a few milliseconds, and the same for
 * every click, so the spread check still holds. Whether the result is right
 * to the 30 ms the plan asks is proven only by the clap test on a phone.
 */

import { AudioContext, AudioManager } from "react-native-audio-api";

import type { ClickTrain } from "../../../audio/delay";
import { median } from "../../../chart/pitch";
import { configureSession, openNativeMic } from "../mic/native-audio";
import { assemble, type AudioRoute, type ClickRig, type Recording } from "./rig";

const LEAD_SECONDS = 0.4;

export function createNativeRig(): ClickRig {
  return {
    async outputRate() {
      return AudioManager.getDevicePreferredSampleRate();
    },
    async route(): Promise<AudioRoute> {
      const devices = await AudioManager.getDevicesInfo();
      const output = devices.currentOutputs[0];
      // Android does not report the current output: one value for all.
      if (output === undefined) return { id: "default", name: "Fones", bluetooth: false };
      const bluetooth = /bluetooth/i.test(output.category);
      return { id: `${output.category}:${output.name}`, name: output.name, bluetooth };
    },
    async playAndRecord(train: ClickTrain): Promise<Recording> {
      configureSession();
      const blocks: Array<[Float32Array, number]> = [];
      let rate = 0;
      const mic = await openNativeMic((samples, sampleRate, when) => {
        rate = sampleRate;
        // The buffer may be reused by the library after the callback.
        blocks.push([samples.slice(), when]);
      });
      const context = new AudioContext({ sampleRate: train.sampleRate, latencyHint: "interactive" });
      try {
        await new Promise((resolve) => setTimeout(resolve, 200));
        const offsets: number[] = [];
        for (let i = 0; i < 5; i++) offsets.push(mic.recordedSeconds() - context.currentTime);
        const toRecorder = median(offsets);

        const buffer = context.createBuffer(1, train.samples.length, train.sampleRate);
        buffer.copyToChannel(train.samples as Float32Array<ArrayBuffer>, 0);
        const player = context.createBufferSource();
        player.buffer = buffer;
        player.connect(context.destination);
        const startAt = context.currentTime + LEAD_SECONDS;
        const seconds = train.samples.length / train.sampleRate;
        player.start(startAt);
        await new Promise((resolve) => setTimeout(resolve, (LEAD_SECONDS + seconds + 0.3) * 1000));

        const latency = mic.inputLatency;
        const atMic = blocks.map(([samples, when]) => [samples, when - latency] as const);
        return { samples: assemble(atMic, startAt + toRecorder, seconds, rate || train.sampleRate), sampleRate: rate || train.sampleRate };
      } finally {
        mic.close();
        void context.close();
      }
    },
  };
}
