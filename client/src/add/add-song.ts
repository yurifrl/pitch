/**
 * Adding one song, from the request to a complete folder on the phone.
 *
 *   sending → processing (polled every 3 s) → saving → done
 *        ↘ done while the server still makes the piano version (`job.piano`
 *          is `coming`): the song is saved and singable, the job is kept on
 *          both sides, and the poll goes on for the piano alone; once it is
 *          ready it is fetched into the folder and the job is deleted as at
 *          any other done. Nothing in that wait can harm the saved song.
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
import { isErrorCode, type JobView } from "@shared/contract";
import { DownloadError } from "../storage/fs";
import { ChartVersionError, LibraryError, type Library, type PendingDraft } from "../storage/library";

export const POLL_MS = 3000;
/** Polls in a row that may miss before a dropped connection pauses the song: about 30 s. */
export const NETWORK_RETRIES = 10;
/** How long the piano is asked for at the normal pace, before the asking slows down. */
export const PIANO_BRISK_MS = 2 * 60_000;
/** The slowest the piano is asked for. */
export const PIANO_POLL_MAX_MS = 30_000;
/**
 * How long one run waits for a piano. Past it the run stops and the song keeps
 * its mark, so the next `jobs.sync` (the app back in the foreground) asks again.
 */
export const PIANO_WAIT_MS = 20 * 60_000;

/**
 * The wait before the next ask for a piano, `elapsed` into the wait: the poll's
 * own pace for the first minutes (a short song's piano is quick), then doubling
 * each minute up to `PIANO_POLL_MAX_MS`, because a long song's takes as long as
 * the song.
 */
export function pianoPollMs(elapsed: number): number {
  if (elapsed < PIANO_BRISK_MS) return POLL_MS;
  return Math.min(PIANO_POLL_MAX_MS, POLL_MS * 2 ** Math.ceil((elapsed - PIANO_BRISK_MS) / 60_000));
}

export type AddPhase =
  | { readonly kind: "sending" }
  | { readonly kind: "processing"; readonly job: JobView }
  | { readonly kind: "saving"; readonly job: JobView }
  /** Saved and singable; `pianoComing` while its piano version is still on its way. */
  | { readonly kind: "done"; readonly id: string; readonly title: string; readonly pianoComing?: true }
  /** Stopped by something that may pass; kept, and tried again later. */
  | { readonly kind: "paused"; readonly failure: AppFailure; readonly job: JobView | null }
  | {
      readonly kind: "failed";
      readonly failure: AppFailure;
      readonly job: JobView | null;
      /** The server's reason, for a mismatch check or a refusal. */
      readonly message?: string;
      readonly remainingChecks?: number;
      readonly retryable?: boolean;
      readonly draft?: PendingDraft;
    }
  | { readonly kind: "cancelled" };

/**
 * Where a run starts: a new request, a job the app already has a folder for,
 * one to delete on both sides (cancelled while nothing was running, or a
 * cancel that could not reach the server before), or a saved song whose piano
 * version is still to be fetched.
 */
export type AddStart =
  | { readonly kind: "new"; readonly request: NewSongRequest; readonly title: string; readonly draft?: PendingDraft }
  | { readonly kind: "resume"; readonly id: string; readonly draft?: PendingDraft }
  | { readonly kind: "abandon"; readonly id: string }
  | { readonly kind: "piano"; readonly id: string; readonly title: string };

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
  const upload = start.kind === "new" ? start.request.source : null;
  const draft = start.kind === "new" || start.kind === "resume" ? start.draft : undefined;
  const releaseUpload = async () => {
    if (upload?.kind === "file") await upload.file.release?.().catch(() => {});
  };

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

  if (start.kind === "piano") {
    onId(start.id);
    return end(await awaitPiano(deps, start.id, start.title, signal, onPhase));
  }

  try {
    if (start.kind === "new") {
      onPhase({ kind: "sending" });
      const pending = { id: deps.newId(), title: start.title, startedAt: deps.now().toISOString(), ...(draft === undefined ? {} : { draft }) };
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
        if (signal.aborted) {
          await discard(id);
          return end({ kind: "cancelled" });
        }
        if (draft !== undefined) {
          // Keep the folder and draft so the form reopens prefilled.
          await deps.library.fail(id, draft).catch(() => {});
          const apiError = error instanceof ApiError ? error : null;
          return end({
            kind: "failed",
            failure: failureOf(error),
            job: null,
            ...(apiError === null ? {} : { message: apiError.message }),
            ...(apiError?.remainingChecks === undefined ? {} : { remainingChecks: apiError.remainingChecks }),
            retryable: apiError?.code === "lyrics_check_failed" || apiError?.code === "network",
            draft,
          });
        }
        await releaseUpload();
        await discard(id);
        return end(signal.aborted ? { kind: "cancelled" } : { kind: "failed", failure: failureOf(error), job: null });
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
        await releaseUpload();
        await discard(id);
        return end({ kind: "cancelled" });
      }
    } else {
      id = start.id;
      onId(id);
    }

    const job = await pollJob(deps, id, signal, {
      settled: (seen) => {
        last = seen;
        if (seen.status === "done" || seen.status === "failed") return true;
        onPhase({ kind: "processing", job: seen });
        return false;
      },
      interval: () => POLL_MS,
    });
    if (job === null) {
      await releaseUpload();
      await discard(id);
      return end({ kind: "cancelled" });
    }
    if (job.status === "failed") {
      const rawCode = job.error?.code;
      const failure = isErrorCode(rawCode) ? rawCode : "internal";
      if (draft !== undefined) await deps.library.fail(id, draft).catch(() => {});
      else {
        await releaseUpload();
        await discard(id);
      }
      return end({
        kind: "failed",
        failure,
        job,
        ...(job.error?.message === undefined ? {} : { message: job.error.message }),
        ...(job.error?.remainingChecks === undefined ? {} : { remainingChecks: job.error.remainingChecks }),
        retryable: failure === "lyrics_check_failed" || failure === "busy",
        ...(draft === undefined ? {} : { draft }),
      });
    }

    if (job.files === undefined) throw new ApiError("bad_answer", 200, "a finished job named no files");
    onPhase({ kind: "saving", job });
    const { video, chart, piano } = job.files;
    const downloads = { video: deps.api.fileUrl(video), chart: deps.api.fileUrl(chart), ...(typeof piano === "string" ? { piano: deps.api.fileUrl(piano) } : {}) };
    // A server too old to say anything of the piano is the one that made it
    // before `done`: what `files` names is all there is.
    const pianoComing = job.piano === "coming";
    const meta = await deps.library.save(id, downloads, signal, pianoComing);
    await releaseUpload();
    // A cancel that lands after this point keeps the song: it is already complete.
    if (pianoComing) return end(await awaitPiano(deps, id, meta.title, signal, onPhase));
    // The server's copy is no longer needed once the phone has it.
    await deps.api.cancel(id).catch(() => {});
    return end({ kind: "done", id, title: meta.title });
  } catch (error) {
    if (id !== null && signal.aborted) {
      await releaseUpload();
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

/**
 * Waits for the piano version of a song already saved, polling its job as the
 * add loop does, and fetches it into the song's folder once it is ready. The
 * song is never at stake: a cancel, a lost connection or a full phone stop the
 * wait and leave the job marked (`pianoComing`), so the next `jobs.sync` asks
 * again; only an answer that ends the wait (ready, not coming, or a job the
 * server no longer has) forgets the job and frees the server, as any done does.
 */
async function awaitPiano(deps: AddDeps, id: string, title: string, signal: AbortSignal, onPhase: (phase: AddPhase) => void): Promise<AddPhase> {
  const waiting: AddPhase = { kind: "done", id, title, pianoComing: true };
  onPhase(waiting);

  const settle = async (url: string | null): Promise<AddPhase> => {
    await deps.library.piano(id, url, signal);
    await deps.api.cancel(id).catch(() => {});
    return { kind: "done", id, title };
  };

  try {
    const job = await pollJob(deps, id, signal, { settled: (seen) => seen.piano !== "coming", interval: pianoPollMs, limitMs: PIANO_WAIT_MS });
    // Cancelled, or waited long enough for this run: the mark stays.
    if (job === null) return waiting;
    const piano = job.piano === "ready" ? job.files?.piano : undefined;
    return await settle(typeof piano === "string" ? deps.api.fileUrl(piano) : null);
  } catch (error) {
    if (signal.aborted || failureOf(error) !== "not_found") return waiting;
    // The server no longer has the job, or the file: no piano will come.
    return await settle(null).catch(() => waiting);
  }
}

interface PollOptions {
  /** True for the answer that ends the poll; sees every answer that arrives. */
  readonly settled: (job: JobView) => boolean;
  /** The wait before the next ask, `elapsed` milliseconds into the poll. */
  readonly interval: (elapsed: number) => number;
  /** How long the poll may go on; absent, until it is settled or cancelled. */
  readonly limitMs?: number;
}

/**
 * Asks for a job until an answer settles it, the one way both waits ask: a
 * dropped connection is ridden out for `NETWORK_RETRIES` polls in a row, and
 * any other refusal throws. Resolves to the settling answer, or null when
 * `signal` aborts or `limitMs` runs out first.
 */
async function pollJob(deps: AddDeps, id: string, signal: AbortSignal, options: PollOptions): Promise<JobView | null> {
  const began = deps.now().getTime();
  const elapsed = () => deps.now().getTime() - began;
  let misses = 0;
  for (;;) {
    if (signal.aborted || (options.limitMs !== undefined && elapsed() >= options.limitMs)) return null;
    try {
      const job = await deps.api.job(id);
      misses = 0;
      if (options.settled(job)) return job;
    } catch (error) {
      if (!(error instanceof ApiError && error.code === "network" && misses < NETWORK_RETRIES)) throw error;
      misses += 1;
    }
    await deps.sleep(options.interval(elapsed()), signal);
  }
}
