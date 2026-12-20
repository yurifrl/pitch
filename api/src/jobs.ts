/**
 * The pipeline, and the one-at-a-time queue in front of it.
 *
 * Everything here is a function of injected ports: the song fetcher, the timing
 * service, the pitch service, the piano service when this server has one, the
 * muxer that lays that piano under the video, the files on disk and the clock.
 * Nothing in this file starts a process or opens a socket, so the whole
 * pipeline runs in a test against fakes, and the wiring that does reach the
 * world lives in `media.ts` and `main.ts`.
 *
 * The ElevenLabs key is the server's own, inside the timer `main.ts` builds from
 * the environment: no job, request or log line ever holds it.
 */

import { buildSongChart } from "../../shared/src/chart/build";
import type { SongChart } from "../../shared/src/chart/types";
import type { PianoClient } from "./clients/piano";
import { PitchError, framesOf, type PitchClient } from "./clients/pitch";
import { TimingError } from "./timing/errors";
import { timeLyrics } from "./timing/lyrics";
import { flattenPhrases, type FetchLike, type LyricTimer } from "./timing/types";
import { DEFAULT_TIMING, TIMING_SERVICES, jobProgress, type ErrorCode, type JobStatus, type JobView, type ProgressStep, type TimingService } from "../../shared/src/contract";

export type { ErrorCode, JobStatus, JobView } from "../../shared/src/contract";

/** A failure the pipeline already classified, raised by any port. */
export class SongError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "SongError";
    this.code = code;
  }
}

/** The queue is full; the request is refused rather than kept waiting. */
export class QueueFullError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueFullError";
  }
}

/** The files a job leaves behind, and the name each is served under. */
export const STORE_FILES = { video: "video.mp4", chart: "chart.json", piano: "piano.mp4", upload: "upload.bin" } as const;

export type StoreFile = keyof typeof STORE_FILES;

/** The files a finished job serves. `piano` only when its step made one. */
export type ResultName = "video" | "chart" | "piano";

/** An inclusive slice of a file, already known to be inside it. */
export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Where a job's files live.
 *
 * One folder per job id. The fetcher writes `video.mp4` and the audio it cut
 * there, the muxer writes `piano.mp4` beside them, the pipeline writes
 * `chart.json`, and the app reads them back by name.
 * Removing a job's files is one call, the same whether it failed, was cancelled
 * or expired.
 */
export interface FileStore {
  /** The folder one job works in. Created by the first write. */
  dir(id: string): string;
  put(id: string, file: StoreFile, body: string | Uint8Array | Blob): Promise<void>;
  /** The file's size, or null when there is no such file. */
  stat(id: string, name: ResultName): Promise<{ size: number } | null>;
  read(id: string, name: ResultName, range?: ByteRange): Promise<Uint8Array>;
  remove(id: string): Promise<void>;
  /**
   * Delete every job folder. Called once at boot: the map in memory is the
   * truth, so a restart drops every song and the disk starts empty.
   * Returns how many folders went.
   */
  clear(): Promise<number>;
}

/** What the song fetcher needs and returns. It owns whatever `dir` holds. */
export interface FetchSongInput {
  /** The validated watch link, when the song comes from YouTube. */
  readonly youtubeUrl?: string;
  /** The job's own folder: `upload.bin` sits there for an uploaded song. */
  readonly dir: string;
  /** Aborted when the job is cancelled, so the download dies with it. */
  readonly signal: AbortSignal;
}

export interface FetchedSong {
  /** Audio the timing and pitch services read. */
  readonly audioPath: string;
  readonly title: string;
  /** Seconds. */
  readonly duration: number;
}

export type SongFetcher = (input: FetchSongInput) => Promise<FetchedSong>;

/** What the piano muxer needs: the cover the piano service played. */
export interface PianoInput {
  /** The job's folder, where the fetcher left `video.mp4`. */
  readonly dir: string;
  /** The piano cover, MP3 bytes, as long as the song or near it. */
  readonly piano: Uint8Array;
  /** Aborted when the job is cancelled or the step's budget runs out. */
  readonly signal: AbortSignal;
}

/**
 * Writes `piano.mp4` into the job's folder: the video's own picture with the
 * piano as its only sound, exactly as long as the video. Writes nothing when it
 * throws.
 */
export type PianoMuxer = (input: PianoInput) => Promise<void>;

export interface Limits {
  /** Longest song the service accepts, in seconds. */
  readonly maxSeconds: number;
  /** Largest upload accepted, in bytes. */
  readonly maxUploadBytes: number;
  /** How many jobs may wait behind the running one before the answer is 429. */
  readonly maxQueued: number;
  /** How long a finished job's files live, in milliseconds. */
  readonly ttlMs: number;
  /** What one fetch may take: the download and the cuts ffmpeg makes from it. */
  readonly fetchBudgetMs: number;
  /** What ElevenLabs may take on one song, before the call is aborted. */
  readonly timingBudgetMs: number;
  /** What the pitch service may take, the same way. */
  readonly pitchBudgetMs: number;
  /** What the piano cover may take: the service's call and the mux after it. */
  readonly pianoBudgetMs: number;
}

export interface JobDeps {
  readonly fetchSong: SongFetcher;
  /**
   * The timing services this server has a key for, each holding its own. The
   * default one (`DEFAULT_TIMING`) is always there; a song names another.
   */
  readonly timers: { readonly [DEFAULT_TIMING]: LyricTimer } & Partial<Record<TimingService, LyricTimer>>;
  readonly pitch: PitchClient;
  /**
   * The piano service. Absent, the server has none and every song finishes
   * without a piano version, quietly: `main.ts` says why once, at boot.
   */
  readonly piano?: PianoClient;
  readonly muxPiano: PianoMuxer;
  readonly store: FileStore;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  /** One line per step. Never given the key, and never given the audio. */
  readonly log: (line: string) => void;
  /** The fetch the timing client posts with; a test passes a stub. */
  readonly http: FetchLike;
  readonly limits: Limits;
}

/** One song to process, as the request described it. */
export interface NewSong {
  /** Absent for an upload, which is already in the job's folder. */
  readonly youtubeUrl?: string;
  readonly lyrics: string;
  readonly language?: string;
  /** The caller's own name for the song; the fetcher's title is the fallback. */
  readonly title?: string;
  /** Who times the lyrics; absent, the default. One of `Jobs.timings`. */
  readonly timing?: TimingService;
}

export interface Jobs {
  /** The timing services a song may ask for, the default first. */
  readonly timings: readonly TimingService[];
  /** Whether this server makes a piano version of each song. */
  readonly piano: boolean;
  /** Queues a song. Throws `QueueFullError` when the queue is already full. */
  create(id: string, song: NewSong): void;
  get(id: string): JobView | null;
  stat(id: string, name: ResultName): Promise<{ size: number } | null>;
  read(id: string, name: ResultName, range?: ByteRange): Promise<Uint8Array | null>;
  /** Cancels a queued or running job, or deletes a finished one. */
  remove(id: string): boolean;
  /** Resolves once nothing is queued or running. */
  idle(): Promise<void>;
  /** Deletes every job past its ttl, files included. */
  prune(): Promise<void>;
}

/** Raised after a cancel arrived, to unwind the step that was running. */
class Cancelled extends Error {}

interface Job {
  readonly id: string;
  status: JobStatus;
  /** The furthest step reached, so a failure keeps its own progress. */
  reached: ProgressStep;
  title: string | null;
  duration: number | null;
  error: { code: ErrorCode; message: string } | null;
  /** Whether the piano step left a `piano.mp4`; a song finishes without one. */
  piano: boolean;
  readonly createdAt: number;
  readonly cancel: AbortController;
  cancelled: boolean;
}

/** A queued song, as the request described it; it lives only while it runs. */
interface Work {
  readonly job: Job;
  readonly song: NewSong;
}

export function createJobs(deps: JobDeps): Jobs {
  const jobs = new Map<string, Job>();
  const pending: Work[] = [];
  const waiters: Array<() => void> = [];
  let running: Work | null = null;

  function view(job: Job): JobView {
    const files =
      job.status === "done"
        ? {
            video: `/songs/${job.id}/video`,
            chart: `/songs/${job.id}/chart`,
            ...(job.piano ? { piano: `/songs/${job.id}/piano` } : {}),
          }
        : undefined;
    return {
      id: job.id,
      status: job.status,
      progress: jobProgress(job.reached),
      title: job.title,
      duration: job.duration,
      ...(job.error === null ? {} : { error: job.error }),
      ...(files === undefined ? {} : { files }),
    };
  }

  function expired(job: Job): boolean {
    return deps.now() - job.createdAt >= deps.limits.ttlMs;
  }

  /** Only a job that has stopped can expire; a queued one still has work. */
  function finished(job: Job): boolean {
    return job.status === "done" || job.status === "failed";
  }

  /** Forget a job and its files; never called for the one that is running. */
  function drop(job: Job): void {
    jobs.delete(job.id);
    void deps.store.remove(job.id).catch(() => {});
  }

  function settle(): void {
    if (running !== null || pending.length > 0) return;
    for (const wake of waiters.splice(0)) wake();
  }

  /**
   * A job older than every step's budget put together is wedged: a call that
   * never answers, or a tool that never exits. It is failed here so the slot is
   * free for the songs behind it, and its signal is aborted so the call it was
   * waiting on goes away too.
   */
  function abandon(work: Work): void {
    const { job } = work;
    if (job.status === "done" || job.status === "failed") return;
    job.status = "failed";
    job.error = { code: "internal", message: "the job took longer than its budgets allow" };
    job.cancelled = true;
    job.cancel.abort();
    deps.log(`job ${job.id}: failed with internal (wedged)`);
    void deps.store.remove(job.id).catch(() => {});
    if (running !== work) return;
    running = null;
    pump();
  }

  function pump(): void {
    if (running !== null) return;
    const work = pending.shift();
    if (work === undefined) {
      settle();
      return;
    }
    running = work;
    // Every step's budget, plus the download they all wait on: past that the
    // job cannot finish, whether the call is hung or a tool never exited.
    const watchdog = setTimeout(
      () => abandon(work),
      deps.limits.fetchBudgetMs + deps.limits.timingBudgetMs + deps.limits.pitchBudgetMs + deps.limits.pianoBudgetMs,
    );
    watchdog.unref();
    void run(work).finally(() => {
      clearTimeout(watchdog);
      // The watchdog may already have freed the slot for the next song.
      if (running !== work) return;
      running = null;
      pump();
    });
  }

  async function run(work: Work): Promise<void> {
    const { job, song } = work;

    function step(status: ProgressStep): void {
      job.status = status;
      job.reached = status;
    }

    function checkCancelled(): void {
      if (job.cancelled) throw new Cancelled();
    }

    /** The step's own ceiling, or the whole job's when the owner cancels. */
    function budget(ms: number): AbortSignal {
      return AbortSignal.any([job.cancel.signal, AbortSignal.timeout(ms)]);
    }

    /**
     * The piano cover, laid under the video. It is an extra: anything that goes
     * wrong here costs the song its piano and nothing else, so it is logged on
     * one line and the job goes on. Only a cancel unwinds past it.
     */
    async function piano(service: PianoClient, audioPath: string): Promise<boolean> {
      try {
        const signal = budget(deps.limits.pianoBudgetMs);
        const cover = await service.piano({ path: audioPath }, signal);
        checkCancelled();
        await deps.muxPiano({ dir: deps.store.dir(job.id), piano: cover, signal });
        checkCancelled();
        if ((await deps.store.stat(job.id, "piano")) === null) throw new Error("the muxer wrote no file");
        return true;
      } catch (error) {
        if (job.cancelled) throw error;
        const reason = (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, " | ");
        deps.log(`job ${job.id}: no piano: ${clip(reason)}`);
        return false;
      }
    }

    try {
      step("fetching");
      deps.log(`job ${job.id}: fetching ${song.youtubeUrl === undefined ? "the upload" : "the link"}`);
      const fetched = await deps.fetchSong({
        ...(song.youtubeUrl === undefined ? {} : { youtubeUrl: song.youtubeUrl }),
        dir: deps.store.dir(job.id),
        signal: job.cancel.signal,
      });
      checkCancelled();
      if (fetched.duration > deps.limits.maxSeconds) {
        throw new SongError(
          "too_long",
          `the song is ${Math.round(fetched.duration)}s long; the limit is ${deps.limits.maxSeconds}s`,
        );
      }
      job.title = song.title ?? fetched.title;
      job.duration = fetched.duration;

      step("timing");
      deps.log(`job ${job.id}: timing the lyrics`);
      const timer = deps.timers[song.timing ?? DEFAULT_TIMING];
      if (timer === undefined) throw new SongError("bad_request", `this server has no key for the timing service "${song.timing}"`);
      const result = await timer.time({
        audio: { path: fetched.audioPath },
        lyrics: song.lyrics,
        ...(song.language === undefined ? {} : { language: song.language }),
        durationSeconds: fetched.duration,
        fetch: deps.http,
        log: deps.log,
        signal: budget(deps.limits.timingBudgetMs),
      });
      checkCancelled();
      const timed = timeLyrics(result, song.lyrics, {
        ...(song.language === undefined ? {} : { language: song.language }),
        durationSeconds: fetched.duration,
      });
      const syllables = flattenPhrases(timed);
      if (syllables.length === 0) {
        throw new SongError("internal", "the lyrics have no word the aligner could place");
      }

      step("pitch");
      deps.log(`job ${job.id}: measuring the pitch line of ${syllables.length} syllables`);
      const answer = await deps.pitch.pitch({ path: fetched.audioPath }, budget(deps.limits.pitchBudgetMs));
      checkCancelled();

      // The piano is made inside `building`, not in a step of its own: every
      // installed app checks `status` against the closed list in the contract,
      // so a step it does not know would fail the import it is following.
      step("building");
      if (deps.piano !== undefined) {
        deps.log(`job ${job.id}: playing the song on a piano`);
        job.piano = await piano(deps.piano, fetched.audioPath);
        checkCancelled();
      }

      const chart: SongChart = buildSongChart({
        source: { id: job.id, title: job.title ?? "song", duration: fetched.duration },
        language: timed.language ?? song.language ?? "und",
        provider: {
          name: timer.name,
          detail: `${answer.model} on ${answer.device}`,
          builtAt: new Date(deps.now()).toISOString(),
        },
        syllables,
        frames: framesOf(answer),
      });
      await deps.store.put(job.id, "chart", `${JSON.stringify(chart, null, 2)}\n`);
      checkCancelled();

      step("done");
      deps.log(`job ${job.id}: done, ${chart.phrases.length} phrases`);
    } catch (error) {
      if (job.cancelled) {
        await deps.store.remove(job.id).catch(() => {});
        return;
      }
      // The watchdog may already have said why; its word stands.
      if (job.error !== null) return;
      const { code, message } = describe(error, job.reached);
      job.status = "failed";
      job.error = { code, message };
      deps.log(`job ${job.id}: failed with ${code}`);
      // A failed job keeps its record and its error, and loses its files now:
      // the phone has nothing to play and the disk has nothing to hold.
      await deps.store.remove(job.id).catch(() => {});
    }
  }

  return {
    timings: TIMING_SERVICES.filter((name) => deps.timers[name] !== undefined),
    piano: deps.piano !== undefined,
    create(id, song) {
      if (pending.length >= deps.limits.maxQueued) {
        throw new QueueFullError(`the queue already holds ${deps.limits.maxQueued} songs`);
      }
      const job: Job = {
        id,
        status: "queued",
        reached: "queued",
        title: null,
        duration: null,
        error: null,
        piano: false,
        createdAt: deps.now(),
        cancel: new AbortController(),
        cancelled: false,
      };
      jobs.set(id, job);
      pending.push({ job, song });
      pump();
    },

    get(id) {
      const job = jobs.get(id);
      if (job === undefined) return null;
      if (finished(job) && expired(job)) {
        drop(job);
        return null;
      }
      return view(job);
    },

    async stat(id, name) {
      const job = jobs.get(id);
      if (job === undefined || job.status !== "done") return null;
      return deps.store.stat(id, name);
    },

    async read(id, name, range) {
      const job = jobs.get(id);
      if (job === undefined || job.status !== "done") return null;
      try {
        return await deps.store.read(id, name, range);
      } catch {
        return null;
      }
    },

    remove(id) {
      const job = jobs.get(id);
      if (job === undefined) return false;
      if (job.status === "done" || job.status === "failed") {
        drop(job);
        return true;
      }
      // Queued or running: stop it, forget it, and take the files away. The run
      // loop unwinds at its next checkpoint and removes the folder again, which
      // is harmless and covers what a killed process leaves behind.
      job.cancelled = true;
      job.cancel.abort();
      jobs.delete(id);
      const at = pending.findIndex((work) => work.job === job);
      if (at >= 0) pending.splice(at, 1);
      void deps.store.remove(id).catch(() => {});
      return true;
    },

    idle() {
      if (running === null && pending.length === 0) return Promise.resolve();
      return new Promise<void>((resolve) => waiters.push(resolve));
    },

    async prune() {
      const gone: Job[] = [];
      for (const job of jobs.values()) {
        if (!finished(job) || !expired(job)) continue;
        jobs.delete(job.id);
        gone.push(job);
      }
      await Promise.all(gone.map((job) => deps.store.remove(job.id).catch(() => {})));
    },
  };
}

/** The error a step raised, as the code the phone shows. */
export function describe(error: unknown, step: JobStatus): { code: ErrorCode; message: string } {
  if (error instanceof SongError) return { code: error.code, message: clip(error.message) };
  if (error instanceof TimingError) {
    const refused = error.status === 401 || error.status === 403;
    if (error.source === "openrouter") return { code: "openrouter_failed", message: clip(error.message) };
    return {
      code: refused ? "elevenlabs_key_refused" : "elevenlabs_failed",
      message: clip(error.message),
    };
  }
  if (error instanceof PitchError) return { code: "pitch_failed", message: clip(error.message) };
  const fallback: ErrorCode =
    step === "pitch" ? "pitch_failed" : step === "timing" ? "elevenlabs_failed" : step === "fetching" ? "youtube_unavailable" : "internal";
  return { code: fallback, message: clip(error instanceof Error ? error.message : String(error)) };
}

/** Long enough to recognise a failure in the app, short enough to show. */
const MESSAGE_LIMIT = 400;

function clip(message: string): string {
  return message.length > MESSAGE_LIMIT ? `${message.slice(0, MESSAGE_LIMIT)}…` : message;
}
