/**
 * The phone's audio, through `react-native-audio-api` (Software Mansion): one
 * audio session that plays and records at once, and a recorder that hands raw
 * PCM to JavaScript. The pitch source and the delay rig both open the
 * microphone here, so the session is set up one way for both.
 *
 * Why this library: it gives raw float PCM in buffers whose length the app
 * picks (`onAudioReady`, 10 ms here), each stamped with its capture time, an
 * input-latency estimate, and the iOS session category and options the
 * singing needs (`playAndRecord` with Bluetooth HFP, so a headset's own
 * microphone is heard while the song plays in it). It also plays audio, which
 * the delay setup needs on the same session. Needs a development build: it is
 * not in Expo Go.
 *
 * Loaded only on the phone (`require` in `services.tsx`), so the web bundle
 * never pulls it in.
 */

import { AudioManager, AudioRecorder } from "react-native-audio-api";

import { MicError } from "./pitch-source";

/** About 10 ms of audio per buffer handed to JavaScript. */
const BUFFER_SECONDS = 0.01;

/**
 * Play and record together. Bluetooth HFP lets a headset's microphone be
 * the input (the music then drops to call quality, as the plan accepts);
 * A2DP keeps full quality on headphones without a microphone, which then use
 * the phone's. When a headset offers both, iOS picks HFP. The mode stays
 * "default": "voiceChat" would add echo cancelling and gain riding, which bend
 * a sung note.
 */
export function configureSession(): void {
  AudioManager.setSystemOptions({
    ios: { category: "playAndRecord", mode: "default", options: ["allowBluetoothHFP", "allowBluetoothA2DP"] },
  });
}

export async function askMicPermission(): Promise<void> {
  const status = await AudioManager.requestRecordingPermissions();
  if (status !== "Granted") throw new MicError("denied", `microphone permission ${status}`);
}

export interface NativeMic {
  /** Seconds from the sound at the microphone to the buffer in JavaScript, as the platform estimates it. */
  readonly inputLatency: number;
  /** Seconds of audio recorded so far, on the recorder's clock. */
  recordedSeconds(): number;
  close(): void;
}

/**
 * Opens the microphone. `onBuffer` gets mono samples, their rate, and when the
 * first of them was captured, seconds since recording began.
 */
export async function openNativeMic(onBuffer: (samples: Float32Array, sampleRate: number, when: number) => void): Promise<NativeMic> {
  await askMicPermission();
  configureSession();
  await AudioManager.setAudioSessionActivity(true).catch((caught: unknown) => {
    throw new MicError("failed", String(caught));
  });

  const preferred = AudioManager.getDevicePreferredSampleRate();
  const recorder = new AudioRecorder();
  const callback = recorder.onAudioReady(
    { sampleRate: preferred, bufferLength: Math.max(128, Math.round(preferred * BUFFER_SECONDS)), channelCount: 1 },
    (event) => onBuffer(event.buffer.getChannelData(0), event.buffer.sampleRate, event.when),
  );
  if (callback.status === "error") throw new MicError("failed", callback.message);
  const started = await recorder.start();
  if (started.status === "error") {
    recorder.clearOnAudioReady();
    throw new MicError(/no input|unavailable/i.test(started.message) ? "unavailable" : "failed", started.message);
  }

  return {
    get inputLatency() {
      return recorder.inputLatency;
    },
    recordedSeconds: () => recorder.getCurrentDuration(),
    close() {
      recorder.clearOnAudioReady();
      void recorder.stop();
    },
  };
}
