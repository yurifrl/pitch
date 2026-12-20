/**
 * The pitch service, as the client and the command use it.
 *
 * Two endpoints. `/pitch` answers one frame every `hop_ms` of audio, in order:
 * a hertz value (0 when nothing was sung) and the model's confidence. The chart
 * builder wants a time per frame and no confidence, so the conversion lives
 * here, in the thin client, and the shared chart stays a pure function of its
 * input. The upload, the secret and the refusal are made the way every one of
 * our services takes them, in `service.ts`.
 */

import type { PitchFrame } from "../../../shared/src/chart/types";
import type { AudioInput } from "../timing/types";
import { ServiceError, clip, parseObject, serviceCaller, type ServiceClientOptions } from "./service";

export { AUDIO_FIELD } from "./service";

/** The header the service reads; the secret itself comes from the environment. */
export const SECRET_HEADER = "X-Pitch-Secret";

/** What `GET /health` says. */
export interface PitchHealth {
  status: string;
  model_loaded: boolean;
  model: string;
  device: string | null;
}

/** What `POST /pitch` answers, exactly as it arrives. */
export interface PitchAnswer {
  /** Milliseconds between frames; 10 today. */
  hop_ms: number;
  /** One entry per frame: hertz (0 = unvoiced) and confidence, 0..1. */
  frames: Array<[number, number]>;
  /** Seconds of audio the service decoded. */
  duration: number;
  model: string;
  device: string;
  seconds_taken: number;
}

/** A refused or broken answer from the pitch service. `status` is null when the request never landed. */
export class PitchError extends ServiceError {
  override readonly name = "PitchError";
}

export interface PitchClient {
  /** What the service loaded, and on which device; throws when it is not ready. */
  health(): Promise<PitchHealth>;
  /** The song's pitch line. `signal` aborts the request when the job is dropped. */
  pitch(audio: AudioInput, signal?: AbortSignal): Promise<PitchAnswer>;
}

/** Where the service is; its secret is sent as `X-Pitch-Secret`. */
export type PitchClientOptions = ServiceClientOptions;

/** A client for one service, with the secret it was given. */
export function pitchClient(options: PitchClientOptions): PitchClient {
  const service = serviceCaller(options, SECRET_HEADER, PitchError);
  return {
    async health() {
      return readHealth(await service.health());
    },

    async pitch(audio: AudioInput, signal?: AbortSignal) {
      const response = await service.upload("pitch", audio, signal);
      return readAnswer(await response.text());
    },
  };
}

/** Read a health body, refusing anything that is not the documented shape. */
export function readHealth(body: string): PitchHealth {
  const parsed = parseObject(body, "health", PitchError);
  const loaded = parsed["model_loaded"];
  const status = parsed["status"];
  if (typeof loaded !== "boolean" || typeof status !== "string") {
    throw new PitchError(null, "health: the answer is not the documented shape", clip(body));
  }
  const device = parsed["device"];
  return {
    status,
    model_loaded: loaded,
    model: typeof parsed["model"] === "string" ? parsed["model"] : "unknown",
    device: typeof device === "string" ? device : null,
  };
}

/**
 * Read a pitch body. Every field is checked: a proxy's HTML error page parses
 * as nothing useful, and a chart built from a missing `frames` would be silently
 * empty.
 */
export function readAnswer(body: string): PitchAnswer {
  const parsed = parseObject(body, "pitch", PitchError);
  const hop = parsed["hop_ms"];
  const frames = parsed["frames"];
  if (typeof hop !== "number" || !Number.isFinite(hop) || hop <= 0) {
    throw new PitchError(null, "pitch: the answer has no usable hop_ms", clip(body));
  }
  if (!Array.isArray(frames)) {
    throw new PitchError(null, "pitch: the answer has no frames", clip(body));
  }
  const pairs: Array<[number, number]> = frames.map((entry, index) => {
    if (!Array.isArray(entry) || entry.length < 2) {
      throw new PitchError(null, `pitch: frame ${index} is not a [hz, confidence] pair`, clip(body));
    }
    const [hz, confidence] = entry as [unknown, unknown];
    if (typeof hz !== "number" || typeof confidence !== "number" || !Number.isFinite(hz) || !Number.isFinite(confidence)) {
      throw new PitchError(null, `pitch: frame ${index} is not two numbers`, clip(body));
    }
    return [hz, confidence];
  });
  const duration = parsed["duration"];
  return {
    hop_ms: hop,
    frames: pairs,
    duration: typeof duration === "number" && Number.isFinite(duration) ? duration : (pairs.length * hop) / 1000,
    model: typeof parsed["model"] === "string" ? parsed["model"] : "unknown",
    device: typeof parsed["device"] === "string" ? parsed["device"] : "unknown",
    seconds_taken: typeof parsed["seconds_taken"] === "number" ? parsed["seconds_taken"] : 0,
  };
}

/** The frames the chart builder reads, one per hop, unvoiced as null. */
export function framesOf(answer: PitchAnswer): PitchFrame[] {
  const step = answer.hop_ms / 1000;
  return answer.frames.map(([hz], index) => ({ time: index * step, hz: hz > 0 ? hz : null }));
}
