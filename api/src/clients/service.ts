/**
 * What every client of one of our own model services shares.
 *
 * The note service (`pitch/client.ts`) and the piano service
 * (`piano/client.ts`) take a song the same way: a multipart upload in field
 * `file`, a shared secret in a header of the service's own name, `{"detail": …}`
 * on a refusal, and a `GET /health` that answers 200 only when the model is
 * loaded. That way of calling lives here once; each client adds only its own
 * header name, its own error type and the reading of its own answers.
 */

import { audioName, readAudio, type AudioInput, type FetchLike } from "../timing/types";

/** The multipart field every service reads the song from. */
export const AUDIO_FIELD = "file";

/**
 * A refused or broken answer from one of the services. Each client raises its
 * own subclass, so a caller can tell which service failed by its type.
 * `status` is null when the request never landed.
 */
export class ServiceError extends Error {
  /** The HTTP status, or null when there was no answer at all. */
  readonly status: number | null;
  /** Whatever the service said, printed verbatim when there is any. */
  readonly detail: string | null;

  constructor(status: number | null, message: string, detail: string | null = null) {
    super(detail === null || detail === "" ? message : `${message}\n${detail}`);
    this.name = "ServiceError";
    this.status = status;
    this.detail = detail;
  }
}

/** The constructor of one client's own error type. */
export type ServiceErrorType = new (status: number | null, message: string, detail?: string | null) => ServiceError;

/** What a caller gives a client: where the service is and its secret. */
export interface ServiceClientOptions {
  /** e.g. `http://piano:8000`; a trailing slash is allowed. */
  baseUrl: string;
  /** Sent in the service's secret header. The service refuses a request without it. */
  secret: string;
  /** Tests pass a stub. */
  fetch?: FetchLike;
}

/** The two calls every service answers, made the one way. */
export interface ServiceCaller {
  /** `GET /health`'s body; a non-2xx throws, as the service is not ready. */
  health(): Promise<string>;
  /**
   * Posts the song to `/<what>`; a refusal throws, named for `what`. `signal`
   * aborts the request when the job is dropped or its budget runs out.
   */
  upload(what: string, audio: AudioInput, signal?: AbortSignal): Promise<Response>;
}

/** A caller for one service, sending `secret` in `header` and raising `error`. */
export function serviceCaller(options: ServiceClientOptions, header: string, error: ServiceErrorType): ServiceCaller {
  const base = options.baseUrl.replace(/\/+$/, "");
  const send = options.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const headers = { [header]: options.secret };

  return {
    async health() {
      const response = await send(`${base}/health`, { headers });
      const body = await response.text();
      if (!response.ok) {
        throw new error(response.status, `health: the service is not ready (HTTP ${response.status})`, clip(body));
      }
      return body;
    },

    async upload(what, audio, signal) {
      const form = new FormData();
      form.append(AUDIO_FIELD, new Blob([await readAudio(audio)]), audioName(audio));
      // Bun drops a request that sits idle for five minutes, and a service
      // answers nothing while it works on a song. The step's budget, carried
      // by `signal`, is the one limit on how long a song may take.
      const init: BunFetchRequestInit = {
        method: "POST",
        headers,
        body: form,
        timeout: false,
        ...(signal === undefined ? {} : { signal }),
      };
      const response = await send(`${base}/${what}`, init);
      if (!response.ok) {
        throw new error(response.status, `${what}: the service refused the song (HTTP ${response.status})`, clip(await response.text()));
      }
      return response;
    },
  };
}

/** A JSON object body, or `error` naming `what` and carrying the body. */
export function parseObject(body: string, what: string, error: ServiceErrorType): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON: the message below carries the body.
  }
  throw new error(null, `${what}: the answer is not a JSON object`, clip(body));
}

/** A body short enough to print in an error. */
export function clip(body: string): string {
  return body.length > 2000 ? `${body.slice(0, 2000)}…` : body;
}
