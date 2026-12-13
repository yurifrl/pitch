/**
 * Adding one song, from the request to a complete folder on the phone.
 *
 *   sending → processing (polled every 3 s) → saving → done
 *                  ↘ failed / cancelled: nothing left on the phone, nor on the server
 *
 * A pure driver over its ports: the API client, the library, a clock and a
 * sleep that a cancel can cut short. The screen never runs this loop itself; it
 * subscribes to `jobs.ts`, so leaving the screen does not stop the song.
 */

import { ApiError, type NewSongRequest, type PitchApi } from "../api/client";
import type { AppFailure } from "../api/failures";
import type { JobView } from "../shared/contract";
import { DownloadError } from "../storage/fs";
import type { Library } from "../storage/library";

export const POLL_MS = 3000;
/** Polls in a row that may miss before a dropped connection counts as a failure: about 30 s. */
export const NETWORK_RETRIES = 10;

export type AddPhase =
  | { readonly kind: "sending" }
  | { readonly kind: "processing"; readonly job: JobView }
  | { readonly kind: "saving"; readonly job: JobView }
  | { readonly kind: "done"; readonly id: string; readonly title: string }
  | { readonly kind: "failed"; readonly failure: AppFailure; readonly job: JobView | null }
  | { readonly kind: "cancelled" };

/** Where a song starts: a new request, or a job the app was closed during. */
export type AddStart =
  | { readonly kind: "new"; readonly request: NewSongRequest; readonly elevenLabsKey: string; readonly title: string }
  | { readonly kind: "resume"; readonly id: string };

export interface AddDeps {
  readonly api: PitchApi;
  readonly library: Library;
  readonly now: () => Date;
  /** Resolves after `ms`, or as soon as `signal` aborts. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

function failureOf(error: unknown): AppFailure {
  if (error instanceof ApiError) return error.code;
  if (error instanceof DownloadError) {
    if (error.status === null) return "network";
    if (error.status === 404) return "not_found";
    if (error.status === 401) return "unauthorized";
    return "bad_answer";
  }
  return "storage";
}

/**
 * Runs one song to its end. `onPhase` sees every change, the job id included
 * as soon as the server gives one (`onId`), so a cancel can reach the server.
 */
export async function addSong(
  deps: AddDeps,
  start: AddStart,
  signal: AbortSignal,
  onPhase: (phase: AddPhase) => void,
  onId: (id: string) => void = () => {},
): Promise<AddPhase> {
  let id: string | null = null;
  let last: JobView | null = null;

  const end = (phase: AddPhase): AddPhase => {
    onPhase(phase);
    return phase;
  };

  /** Leaves nothing behind on either side; neither cleanup may hide the outcome. */
  const discard = async () => {
    if (id === null) return;
    await deps.library.remove(id).catch(() => {});
    await deps.api.cancel(id).catch(() => {});
  };

  try {
    if (start.kind === "new") {
      onPhase({ kind: "sending" });
      id = await deps.api.createSong(start.request, start.elevenLabsKey);
      onId(id);
      await deps.library.begin({ id, title: start.title, startedAt: deps.now().toISOString() });
      if (signal.aborted) {
        await discard();
        return end({ kind: "cancelled" });
      }
    } else {
      id = start.id;
      onId(id);
    }

    let misses = 0;
    let job: JobView;
    for (;;) {
      if (signal.aborted) {
        await discard();
        return end({ kind: "cancelled" });
      }
      try {
        job = await deps.api.job(id);
        misses = 0;
      } catch (error) {
        if (error instanceof ApiError && error.code === "network" && misses < NETWORK_RETRIES) {
          misses += 1;
          await deps.sleep(POLL_MS, signal);
          continue;
        }
        throw error;
      }
      last = job;
      if (job.status === "failed") {
        await discard();
        return end({ kind: "failed", failure: job.error?.code ?? "internal", job });
      }
      if (job.status === "done") break;
      onPhase({ kind: "processing", job });
      await deps.sleep(POLL_MS, signal);
    }

    if (job.files === undefined) throw new ApiError("bad_answer", 200, "a finished job named no files");
    onPhase({ kind: "saving", job });
    const meta = await deps.library.save(id, {
      video: deps.api.download(job.files.video),
      chart: deps.api.download(job.files.chart),
    });
    // A cancel that lands after this point keeps the song: it is already complete.
    // The server's copy is no longer needed once the phone has it.
    await deps.api.cancel(id).catch(() => {});
    return end({ kind: "done", id, title: meta.title });
  } catch (error) {
    await discard();
    if (signal.aborted) return end({ kind: "cancelled" });
    return end({ kind: "failed", failure: failureOf(error), job: last });
  }
}
