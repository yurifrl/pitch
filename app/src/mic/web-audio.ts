/**
 * The browser's microphone, as raw samples: `getUserMedia` into an
 * AudioWorklet that posts each block with the audio clock's frame number. The
 * web pitch source and the web delay rig both listen through it, so sound
 * played and sound heard share one clock (the AudioContext's).
 */

import { MicError } from "./pitch-source";

/** Batches 128-sample render quanta into blocks of this many before posting. */
const BLOCK = 512;

const TAP_SOURCE = `
class PitchTap extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Float32Array(${BLOCK * 2}); this.count = 0; this.first = 0; }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      if (this.count === 0) this.first = currentFrame;
      this.buffer.set(channel, this.count);
      this.count += channel.length;
      if (this.count >= ${BLOCK}) {
        this.port.postMessage({ frame: this.first, samples: this.buffer.slice(0, this.count) });
        this.count = 0;
      }
    }
    return true;
  }
}
registerProcessor("pitch-tap", PitchTap);
`;

export interface WebMic {
  readonly context: AudioContext;
  /** Seconds from the sound reaching the microphone to the worklet seeing it, as the browser reports it. */
  readonly inputLatency: number;
  close(): void;
}

/**
 * Opens the microphone into `context` (a new one when absent). `onBlock` gets
 * mono samples and the context time, seconds, of the first of them as the
 * worklet saw it (latency not taken off).
 */
export async function openWebMic(onBlock: (samples: Float32Array, contextTime: number) => void, context: AudioContext = new AudioContext()): Promise<WebMic> {
  if (typeof navigator === "undefined" || navigator.mediaDevices?.getUserMedia === undefined) {
    throw new MicError("unavailable", "no getUserMedia");
  }
  let media: MediaStream;
  try {
    // The detector wants the voice as it is: no echo cancelling, no gain riding.
    media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (caught) {
    const name = caught instanceof Error ? caught.name : "";
    throw new MicError(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" ? "unavailable" : "failed", String(caught));
  }

  try {
    const url = URL.createObjectURL(new Blob([TAP_SOURCE], { type: "text/javascript" }));
    await context.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    if (context.state === "suspended") await context.resume();

    const input = context.createMediaStreamSource(media);
    const tap = new AudioWorkletNode(context, "pitch-tap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
    // A node is only run while something pulls on it: a silent gain to the speakers does.
    const mute = context.createGain();
    mute.gain.value = 0;
    input.connect(tap).connect(mute).connect(context.destination);
    tap.port.onmessage = (event: MessageEvent<{ frame: number; samples: Float32Array }>) => onBlock(event.data.samples, event.data.frame / context.sampleRate);

    const track = media.getAudioTracks()[0];
    const settings = (track?.getSettings() ?? {}) as MediaTrackSettings & { latency?: number };
    return {
      context,
      inputLatency: typeof settings.latency === "number" ? settings.latency : 0,
      close() {
        tap.port.onmessage = null;
        input.disconnect();
        tap.disconnect();
        mute.disconnect();
        for (const each of media.getTracks()) each.stop();
      },
    };
  } catch (caught) {
    for (const each of media.getTracks()) each.stop();
    throw caught instanceof MicError ? caught : new MicError("failed", String(caught));
  }
}
