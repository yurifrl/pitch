/**
 * The piano service, as the song server uses it.
 *
 * One endpoint. `/piano` takes the song and answers it played on a piano: an
 * MP3 as long as the song. The service is its own deployment (its beat
 * tracker has no arm64 build, so it runs on amd64 nodes only), and the song
 * server treats it as an extra: no answer costs a song its piano and nothing
 * else. The upload, the secret and the refusal are made the way every one of
 * our services takes them, in `service/client.ts`.
 */

import type { AudioInput } from "../timing/types";
import { ServiceError, clip, parseObject, serviceCaller, type ServiceClientOptions } from "../service/client";

/** The header the service reads; the secret itself comes from the environment. */
export const SECRET_HEADER = "X-Piano-Secret";

/** What `GET /health` says once the model is loaded. */
export interface PianoHealth {
  status: string;
  model: string;
  /** The style the cover is played in, e.g. `composer7`. */
  composer: string;
  device: string | null;
}

/** A refused or broken answer from the piano service. `status` is null when the request never landed. */
export class PianoError extends ServiceError {
  override readonly name = "PianoError";
}

export interface PianoClient {
  /** What the service loaded, and on which device; throws when it is not ready. */
  health(): Promise<PianoHealth>;
  /** The song as a piano cover: MP3 bytes, as long as the song. `signal` aborts the request. */
  piano(audio: AudioInput, signal?: AbortSignal): Promise<Uint8Array>;
}

/** Where the service is; its secret is sent as `X-Piano-Secret`. */
export type PianoClientOptions = ServiceClientOptions;

export function pianoClient(options: PianoClientOptions): PianoClient {
  const service = serviceCaller(options, SECRET_HEADER, PianoError);
  return {
    async health() {
      return readPianoHealth(await service.health());
    },

    async piano(audio: AudioInput, signal?: AbortSignal) {
      const response = await service.upload("piano", audio, signal);
      return readPiano(response.headers.get("content-type"), new Uint8Array(await response.arrayBuffer()));
    },
  };
}

/** Read a health body, refusing anything that is not the documented shape. */
export function readPianoHealth(body: string): PianoHealth {
  const parsed = parseObject(body, "health", PianoError);
  const status = parsed["status"];
  if (typeof status !== "string") {
    throw new PianoError(null, "health: the answer is not the documented shape", clip(body));
  }
  const text = (key: string): string => (typeof parsed[key] === "string" ? (parsed[key] as string) : "unknown");
  const device = parsed["device"];
  return { status, model: text("model"), composer: text("composer"), device: typeof device === "string" ? device : null };
}

/**
 * Read a piano body. A proxy's error page can arrive as a 200 too, so the
 * answer has to say it is audio, and an empty one is no cover at all.
 */
export function readPiano(contentType: string | null, bytes: Uint8Array): Uint8Array {
  if (contentType !== null && !/^audio\//i.test(contentType.trim())) {
    throw new PianoError(null, `piano: the answer is ${contentType}, not audio`, clip(new TextDecoder().decode(bytes.slice(0, 2000))));
  }
  if (bytes.byteLength === 0) throw new PianoError(null, "piano: the answer is empty");
  return bytes;
}
