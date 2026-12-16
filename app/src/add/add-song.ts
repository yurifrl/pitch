/**
 * Adding one song, from the request to a complete folder on the phone.
 *
 *   sending → processing (polled every 3 s) → saving → done
 *        ↘ paused: anything that may pass (no connection, iOS stopping a
 *          download, a full disk, a wrong password). job.json stays and the
 *          job is picked up again (`jobs.sync`) when the app comes back to the
 *          foreground or the settings are saved. Nothing is deleted.
 *        ↘ failed / cancelled: only what ends the job deletes it, on the server
 *          and on the phone: the job failed, the server no longer has it, or
 *          the person cancelled. A chart this app is too old for fails too, but
 *          keeps the job: an update can still read it.
 *
 * A pure driver over its ports: the API client, the library, a clock, a sleep
 * that a cancel can cut short, and the maker of job ids. The screen never runs
 * this loop itself; it subscribes to `jobs.ts`, so leaving the screen does not
 * stop the song.
 */

import { ApiError, type NewSongRequest, type PitchApi } from "../api/client";
import type { AppFailure } from "../api/failures";
import type { JobView } from "../shared/contract";
import { DownloadError } from "../storage/fs";
import { ChartVersionError, LibraryError, type Library } from "../storage/library";

export const POLL_MS = 3000;
/** Polls in a row that may miss before a dropped connection pauses the song: about 30 s. */
export const NETWORK_RETRIES = 10;

export type AddPhase =
  | { readonly kind: "sending" }
  | { readonly kind: "processing"; readonly job: JobView }
  | { readonly kind: "saving"; readonly job: JobView }
  | { readonly kind: "done"; readonly id: string; readonly title: string }
  /** Stopped by something that may pass; kept, and tried again later. */
  | { readonly kind: "paused"; readonly failure: AppFailure; readonly job: JobView | null }
  | { readonly kind: "failed"; readonly failure: AppFailure; readonly job: JobView | null }
  | { readonly kind: "cancelled" };

/**
 * Where a run starts: a new request, a job the app already has a folder for,
 * or one to delete on both sides (cancelled while nothing was running, or a
 * cancel that could not reach the server before).
 */
export type AddStart =
  | { readonly kind: "new"; readonly request: NewSongRequest; readonly title: string }
  | { readonly kind: "resume"; readonly id: string }
  | { readonly kind: "abandon"; readonly id: string };

export interface AddDeps {
  readonly api: PitchApi;
  readonly library: Library;
  readonly now: () => Date;
  /** Resolves after `ms`, or as soon as `signal` aborts. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** A fresh job id to propose to the server (`newJobId`). */
  readonly newId: () => string;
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

/** A random (v4) UUID: the platform's when it has one, else from its random bytes, else from `Math.random`. */
export function newJobId(): string {
  const platform = globalThis.crypto as Crypto | undefined;
  if (typeof platform?.randomUUID === "function") return platform.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof platform?.getRandomValues === "function") platform.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function failureOf(error: unknown): AppFailure {
  if (error instanceof ApiError) return error.code;
  if (error instanceof DownloadError) return error.failure;
  if (error instanceof ChartVersionError) return "app_outdated";
  // The chart arrived damaged or not at all: the server's answer, not the disk.
  if (error instanceof LibraryError) return "bad_answer";
  return "storage";
}

/**
 * Runs one song to its end, or to a pause. `onPhase` sees every change, and
 * `onId` the job id as soon as there is one, so a cancel can reach the server.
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

  /**
   * Ends the job on both sides. The folder is marked first and goes only once
   * the server has let go: a cancel that cannot reach the server is finished
   * by the next `jobs.sync`. Neither step may hide the outcome.
   */
  const discard = async (jobId: string) => {
    await deps.library.abandon(jobId).catch(() => {});
    try {
      await deps.api.cancel(jobId);
    } catch {
      return;
    }
    await deps.library.remove(jobId).catch(() => {});
  };

  if (start.kind === "abandon") {
    onId(start.id);
    await discard(start.id);
    return end({ kind: "cancelled" });
  }

  try {
    if (start.kind === "new") {
      onPhase({ kind: "sending" });
      const pending = { id: deps.newId(), title: start.title, startedAt: deps.now().toISOString() };
      // Written before the request leaves, marked to be abandoned: if the app is
      // killed mid-upload, the next start finds the id and cancels the job.
      try {
        await deps.library.begin({ ...pending, abandon: true });
      } catch {
        return end({ kind: "failed", failure: "storage", job: null });
      }
      id = pending.id;
      onId(id);
      const source = start.request.source;
      let given: string;
      try {
        given = await deps.api.createSong(start.request, { id, signal });
      } catch (error) {
        await discard(id);
        return end(signal.aborted ? { kind: "cancelled" } : { kind: "failed", failure: failureOf(error), job: null });
      } finally {
        if (source.kind === "file") await source.file.release?.().catch(() => {});
      }
      if (given !== id) {
        // A server that ignored the proposed id: the folder follows the one it chose.
        await deps.library.remove(id).catch(() => {});
        id = given;
        onId(id);
      }
      // The server has the job now: the folder is a song being made, not one to abandon.
      await deps.library.begin({ ...pending, id });
      if (signal.aborted) {
        await discard(id);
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
        await discard(id);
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
        await discard(id);
        return end({ kind: "failed", failure: job.error?.code ?? "internal", job });
      }
      if (job.status === "done") break;
      onPhase({ kind: "processing", job });
      await deps.sleep(POLL_MS, signal);
    }

    if (job.files === undefined) throw new ApiError("bad_answer", 200, "a finished job named no files");
    onPhase({ kind: "saving", job });
    const { video, chart, piano } = job.files;
    const downloads = { video: deps.api.fileUrl(video), chart: deps.api.fileUrl(chart), ...(typeof piano === "string" ? { piano: deps.api.fileUrl(piano) } : {}) };
    const meta = await deps.library.save(id, downloads, signal);
    // A cancel that lands after this point keeps the song: it is already complete.
    // The server's copy is no longer needed once the phone has it.
    await deps.api.cancel(id).catch(() => {});
    return end({ kind: "done", id, title: meta.title });
  } catch (error) {
    if (id !== null && signal.aborted) {
      await discard(id);
      return end({ kind: "cancelled" });
    }
    const failure = failureOf(error);
    if (failure === "not_found") {
      // The server no longer has it: nothing is left to wait for.
      if (id !== null) await discard(id);
      return end({ kind: "failed", failure, job: last });
    }
    // Kept: an update reads the chart this version cannot.
    if (failure === "app_outdated") return end({ kind: "failed", failure, job: last });
    return end({ kind: "paused", failure, job: last });
  }
}
