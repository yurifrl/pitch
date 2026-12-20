/**
 * The headphone delay setup's view of the platform: something that plays a
 * click train and records the microphone while it plays, and says which
 * headphones are on. The maths (`shared/src/audio/delay.ts`) never sees the platform; the
 * platform never sees the maths. `measureDelay` joins them.
 *
 * The delay is taken on the same timeline as every pitch reading: from the
 * app sending a sound out to that sound being at the microphone. The input
 * latency, which the sources already take off each reading, is taken off the
 * recording too, so it is never counted twice.
 */

import { clickTrain, findDelay, type ClickTrain, type DelayResult } from "../../../shared/src/audio/delay";
import { mix, whiteNoise } from "../../../shared/src/audio/synth";

export interface AudioRoute {
  /** Stable for the same headphones: the key a delay is kept under. */
  id: string;
  /** As the phone names it: "AirPods Pro", "Fones de ouvido". */
  name: string;
  bluetooth: boolean;
  /**
   * Where the sound goes, for the headphone check before singing: through the
   * speaker the microphone hears the song. `unknown` where the platform does
   * not say (Android, the browser).
   */
  output: "headphones" | "speaker" | "unknown";
}

export interface Recording {
  samples: Float32Array;
  sampleRate: number;
}

export interface ClickRig {
  /** The rate to build the click train at: the output's. */
  outputRate(): Promise<number>;
  /**
   * Plays `train` and records the microphone meanwhile. The recording's first
   * sample is the instant the train's first sample was sent out, and it runs
   * at least as long as the train. Its rate may differ from the train's (a
   * Bluetooth headset's microphone runs at 16 kHz).
   */
  playAndRecord(train: ClickTrain): Promise<Recording>;
  /** The headphones on now. */
  route(): Promise<AudioRoute>;
}

/**
 * Where an iOS output port sends the sound, by its port type (`AVAudioSession` port types: "Speaker", "Headphones", "BluetoothA2DPOutput"…): the built-in
 * speaker and the earpiece are heard by the microphone; headphones, wired or
 * Bluetooth, and USB audio are not. Anything else (AirPlay, HDMI, a car) is
 * not known to be either.
 */
export function outputKind(category: string): AudioRoute["output"] {
  if (/speaker|receiver/i.test(category)) return "speaker";
  if (/headphone|headset|bluetooth|usb/i.test(category)) return "headphones";
  return "unknown";
}

/** Plays the clicks, finds them, and says what was found. */
export async function measureDelay(rig: ClickRig): Promise<DelayResult> {
  const train = clickTrain(await rig.outputRate());
  const recording = await rig.playAndRecord(train);
  // The clicks are looked for at the recording's own rate.
  const heardAs = recording.sampleRate === train.sampleRate ? train : clickTrain(recording.sampleRate);
  return findDelay(recording.samples, heardAs);
}

/**
 * Lays timed blocks of samples into one recording starting at `from` seconds,
 * `seconds` long. A block is `[samples, time of its first sample]`; parts
 * before `from` or past the end are dropped, and holes stay silent.
 */
export function assemble(blocks: ReadonlyArray<readonly [Float32Array, number]>, from: number, seconds: number, sampleRate: number): Float32Array {
  const out = new Float32Array(Math.ceil(seconds * sampleRate));
  for (const [samples, at] of blocks) {
    const offset = Math.round((at - from) * sampleRate);
    for (let i = Math.max(0, -offset); i < samples.length && offset + i < out.length; i++) out[offset + i] = samples[i]!;
  }
  return out;
}

export interface FakeRigOptions {
  /** The delay the fake headphones have. Default 180 ms. */
  delayMs?: number;
  /** How far each click may land from it, either side. Default 2 ms. */
  jitterMs?: number;
  sampleRate?: number;
  /** Take as long as the clicks would, on the wall clock (the `?demo` preview). */
  realtime?: boolean;
  route?: AudioRoute;
}

export const FAKE_ROUTE: AudioRoute = { id: "bluetooth:Fones Bluetooth", name: "Fones Bluetooth", bluetooth: true, output: "headphones" };

/** Headphones that hear each click back after a set delay, over a little noise. */
export function createFakeRig({ delayMs = 180, jitterMs = 2, sampleRate = 48000, realtime = false, route = FAKE_ROUTE }: FakeRigOptions = {}): ClickRig {
  return {
    outputRate: async () => sampleRate,
    route: async () => route,
    async playAndRecord(train) {
      const out = new Float32Array(train.samples.length);
      train.onsets.forEach((onset, index) => {
        const jitter = jitterMs * Math.sin(index * 2.3);
        const at = Math.round((onset + (delayMs + jitter) / 1000) * train.sampleRate);
        for (let i = 0; i < train.template.length && at + i < out.length; i++) out[at + i]! += 0.3 * train.template[i]!;
      });
      if (realtime) await new Promise((resolve) => setTimeout(resolve, (train.samples.length / train.sampleRate) * 1000));
      return { samples: mix(out, whiteNoise(train.sampleRate, out.length / train.sampleRate, 0.01)).subarray(0, out.length), sampleRate: train.sampleRate };
    },
  };
}

/**
 * How far a recorder's clock runs ahead of a player's, from pairs read as each
 * recorded buffer reached JavaScript: `[recorder time at the buffer's end,
 * player time then]`. Handing a buffer over only ever adds delay, which makes
 * a pair read low, so the highest pair is the closest to the truth.
 */
export function recorderOffset(pairs: ReadonlyArray<readonly [number, number]>): number {
  if (pairs.length === 0) throw new Error("no buffers to line the clocks up with");
  return Math.max(...pairs.map(([recorder, player]) => recorder - player));
}
