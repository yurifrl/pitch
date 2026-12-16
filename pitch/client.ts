/**
 * The pitch service, as the app and the command use it.
 *
 * Three endpoints. `/pitch` answers one frame every `hop_ms` of audio, in order:
 * a hertz value (0 when nothing was sung) and the model's confidence. The chart
 * builder wants a time per frame and no confidence, so the conversion lives
 * here, in the thin client, and `chart/` stays a pure function of its input.
 * `/piano` takes the same upload and answers the song played on a piano, an MP3
 * as long as the song.
 */

import type { PitchFrame } from "../chart/types";
import { audioName, readAudio, type AudioInput, type FetchLike } from "../timing/types";

/** The header the service reads; the secret itself comes from the environment. */
export const SECRET_HEADER = "X-Pitch-Secret";

/** The multipart field the service reads the song from. */
export const AUDIO_FIELD = "file";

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

/** A refused or broken answer. `status` is null when the request never landed. */
export class PitchError extends Error {
  /** The HTTP status, or null when there was no answer at all. */
  readonly status: number | null;
  /** Whatever the service said, printed verbatim when there is any. */
  readonly detail: string | null;

  constructor(status: number | null, message: string, detail: string | null = null) {
    super(detail === null || detail === "" ? message : `${message}\n${detail}`);
    this.name = "PitchError";
    this.status = status;
    this.detail = detail;
  }
}

export interface PitchClient {
  /** What the service loaded, and on which device; throws when it is not ready. */
  health(): Promise<PitchHealth>;
  /** The song's pitch line. `signal` aborts the request when the job is dropped. */
  pitch(audio: AudioInput, signal?: AbortSignal): Promise<PitchAnswer>;
  /** The song as a piano cover: MP3 bytes, as long as the song. `signal` as above. */
  piano(audio: AudioInput, signal?: AbortSignal): Promise<Uint8Array>;
}

export interface PitchClientOptions {
  /** e.g. `https://pitch.syscd.space`; a trailing slash is allowed. */
  baseUrl: string;
  /** Sent as `X-Pitch-Secret`. The service refuses a request without it. */
  secret: string;
  /** Tests pass a stub. */
  fetch?: FetchLike;
}

/** A client for one service, with the secret it was given. */
export function pitchClient(options: PitchClientOptions): PitchClient {
  const base = options.baseUrl.replace(/\/+$/, "");
  const send = options.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));

  /** Post the song to one endpoint the way every upload goes; a refusal throws, named for `what`. */
  async function upload(what: string, audio: AudioInput, signal?: AbortSignal): Promise<Response> {
    const form = new FormData();
    form.append(AUDIO_FIELD, new Blob([await readAudio(audio)]), audioName(audio));
    const response = await send(`${base}/${what}`, {
      method: "POST",
      headers: { [SECRET_HEADER]: options.secret },
      body: form,
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) {
      throw new PitchError(response.status, `${what}: the service refused the song (HTTP ${response.status})`, clip(await response.text()));
    }
    return response;
  }

  return {
    async health() {
      const response = await send(`${base}/health`, { headers: { [SECRET_HEADER]: options.secret } });
      const body = await response.text();
      if (!response.ok) {
        throw new PitchError(response.status, `health: the service is not ready (HTTP ${response.status})`, clip(body));
      }
      return readHealth(body);
    },

    async pitch(audio: AudioInput, signal?: AbortSignal) {
      const response = await upload("pitch", audio, signal);
      return readAnswer(await response.text());
    },

    async piano(audio: AudioInput, signal?: AbortSignal) {
      const response = await upload("piano", audio, signal);
      return readPiano(response.headers.get("content-type"), new Uint8Array(await response.arrayBuffer()));
    },
  };
}

/** Read a health body, refusing anything that is not the documented shape. */
export function readHealth(body: string): PitchHealth {
  const parsed = parseObject(body, "health");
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
  const parsed = parseObject(body, "pitch");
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

/**
 * Read a piano body. A proxy's error page can arrive as a 200 too, so the
 * answer has to say it is audio, and an empty one is no cover at all.
 */
export function readPiano(contentType: string | null, bytes: Uint8Array): Uint8Array {
  if (contentType !== null && !/^audio\//i.test(contentType.trim())) {
    throw new PitchError(null, `piano: the answer is ${contentType}, not audio`, clip(new TextDecoder().decode(bytes.slice(0, 2000))));
  }
  if (bytes.byteLength === 0) throw new PitchError(null, "piano: the answer is empty");
  return bytes;
}

/** The frames the chart builder reads, one per hop, unvoiced as null. */
export function framesOf(answer: PitchAnswer): PitchFrame[] {
  const step = answer.hop_ms / 1000;
  return answer.frames.map(([hz], index) => ({ time: index * step, hz: hz > 0 ? hz : null }));
}

function parseObject(body: string, what: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON: the message below carries the body.
  }
  throw new PitchError(null, `${what}: the answer is not a JSON object`, clip(body));
}

function clip(body: string): string {
  return body.length > 2000 ? `${body.slice(0, 2000)}…` : body;
}
