/**
 * The phone's click rig, on `react-native-audio-api`: an AudioContext plays
 * the clicks while the recorder (`mic/native-audio.ts`) hears them, on the
 * same play-and-record session the singing uses. Loaded only on the phone.
 *
 * The player and the recorder keep separate clocks. As each recorded buffer
 * arrives, both are read (`recorderOffset`); the pair least delayed by the
 * hand-over ties them. What error is left is the same for every click, so the
 * spread check cannot catch it: whether the result is right to the 30 ms the
 * plan asks is proven only by the clap test on a phone.
 */

import { AudioContext, AudioManager } from "react-native-audio-api";

import type { ClickTrain } from "../../../shared/src/audio/delay";
import { configureSession, openNativeMic } from "../mic/native-audio";
import { assemble, outputKind, recorderOffset, type AudioRoute, type ClickRig, type Recording } from "./rig";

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
      if (output === undefined) return { id: "default", name: "Fones", bluetooth: false, output: "unknown" };
      const bluetooth = /bluetooth/i.test(output.category);
      return { id: `${output.category}:${output.name}`, name: output.name, bluetooth, output: outputKind(output.category) };
    },
    async playAndRecord(train: ClickTrain): Promise<Recording> {
      configureSession();
      // The player starts first, so starting it cannot upset a running recording.
      const context = new AudioContext({ sampleRate: train.sampleRate, latencyHint: "interactive" });
      const blocks: Array<[Float32Array, number]> = [];
      const pairs: Array<[number, number]> = [];
      let rate = 0;
      try {
        const mic = await openNativeMic((samples, sampleRate, when) => {
          rate = sampleRate;
          blocks.push([samples, when]);
          pairs.push([when + samples.length / sampleRate, context.currentTime]);
        });
        try {
          await new Promise((resolve) => setTimeout(resolve, 200));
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
          const sampleRate = rate || train.sampleRate;
          return { samples: assemble(atMic, startAt + recorderOffset(pairs), seconds, sampleRate), sampleRate };
        } finally {
          mic.close();
        }
      } finally {
        void context.close();
      }
    },
  };
}
