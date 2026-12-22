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

import { join } from "node:path";
import { buildSongChart } from "@shared/chart/build";
import type { SongChart } from "@shared/chart/types";
import { PianoError, type PianoClient } from "./clients/piano";
import { PitchError, framesOf, type PitchClient } from "./clients/pitch";
import { TimingError } from "./timing/errors";
import { timeLyrics } from "./timing/lyrics";
import { flattenPhrases, type FetchLike, type LyricTimer } from "./timing/types";
import { DEFAULT_TIMING, TIMING_SERVICES, jobProgress, youtubeVideoId, type ErrorCode, type JobStatus, type JobView, type PianoState, type ProgressStep, type TimingService } from "@shared/contract";
import type { SongRow, SongStore } from "./songs";
import type { LyricsCheckResult, LyricsChecker } from "./lyrics/check";
import type { LyricsAttempts } from "./lyrics/attempts";

export type { ErrorCode, JobStatus, JobView } from "@shared/contract";

/** A failure the pipeline already classified, raised by any port. */
export class SongError extends Error {
  readonly code: ErrorCode;
  readonly remainingChecks: number | undefined;

  constructor(code: ErrorCode, message: string, options: { readonly remainingChecks?: number } = {}) {
    super(message);
    this.name = "SongError";
    this.code = code;
    this.remainingChecks = options.remainingChecks;
  }
}

/** The queue is full; the request is refused rather than kept waiting. */
export class QueueFullError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueFullError";
  }
}

/** The files a job leaves on the volume, and the name each is served under. */
export const STORE_FILES = { video: "video.mp4", piano: "piano.mp4", upload: "upload.bin", audio: "audio.m4a" } as const;

export type StoreFile = keyof typeof STORE_FILES;

/** The files a finished job serves from the volume. `piano` only once it is made. */
export type ResultName = "video" | "piano";

/** An inclusive slice of a file, already known to be inside it. */
export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Where a job's files live.
 *
 * One folder per job id. The fetcher writes `video.mp4` and the audio it cut
 * (`audio.m4a`) there, the muxer writes `piano.mp4` beside them once the song
 * is done, and the app reads them back by name. The chart is not one of them: it is a column on the song's row, so
 * a restart keeps it.
 * Removing a job's files is one call, the same whether it failed, was cancelled
 * or expired.
 */
export interface FileStore {
  /** The folder one job works in. Created by the first write. */
  dir(id: string): string;
  put(id: string, file: StoreFile, body: string | Uint8Array | Blob): Promise<void>;
  /** The file's size, or null when there is no such file. */
  stat(id: string, name: StoreFile): Promise<{ size: number } | null>;
  read(id: string, name: ResultName, range?: ByteRange): Promise<Uint8Array>;
  remove(id: string): Promise<void>;
  /** Every job folder on the volume, by id. Read at boot, against the rows. */
  folders(): Promise<string[]>;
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
  /**
   * What one piano version may take, from its turn in the piano queue: the
   * service's call, the waits while it is busy, and the mux after it.
   */
  readonly pianoBudgetMs: number;
  /** How long to wait before asking a busy piano service again. */
  readonly pianoRetryMs: number;
  /** What the cheap lyrics check may take, before it is aborted. */
  readonly lyricsCheckBudgetMs: number;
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
  /** Where a song's state lives, and survives this process. */
  readonly songs: SongStore;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  /** One line per step. Never given the key, and never given the audio. */
  readonly log: (line: string) => void;
  /** The fetch the timing client posts with; a test passes a stub. */
  readonly http: FetchLike;
  readonly limits: Limits;
  /** The cheap-model lyrics check; absent, no check runs. */
  readonly lyricsCheck?: LyricsChecker;
  /** Per-video attempt store for the check; absent, no check runs. */
  readonly lyricsAttempts?: LyricsAttempts;
  /** How many checks one video may spend; default 3. */
  readonly lyricsCheckMaxAttempts?: number;
}

/** One song to process, as the request described it. */
export interface NewSong {
  /** Absent for an upload, which is already in the job's folder. */
  readonly youtubeUrl?: string;
  readonly lyrics: string;
  readonly language?: string;
  /** The caller's own name for the song; the fetcher's title is the fallback. */
  readonly title?: string;
  /** The artist the user accepted, for the lyrics check. */
  readonly artist?: string;
  /** The person chose to send the lyrics without the cheap check. */
  readonly lyricsCheckOverride?: boolean;
  /** Who times the lyrics; absent, the default. One of `Jobs.timings`. */
  readonly timing?: TimingService;
}

/**
 * What boot found out of step between the rows and the volume, now fixed.
 *
 * Only one process makes songs, so a song still mid-flight is one a dead
 * process left: nobody is making it, and nobody ever will. The rest is the two
 * ways the rows and the folders can disagree, and both are reconciled the same
 * way — by believing whichever side cannot be rebuilt. A folder no row names
 * is unreachable, so it goes; a done song whose folder the volume lost (a new
 * pod, an emptyDir) can serve no video, so its row goes, and `files` never
 * promises what is not there.
 */
export interface Recovery {
  /** Songs a dead process left mid-flight, now failed, their files dropped. */
  readonly interrupted: number;
  /** Folders no row named, now deleted. */
  readonly strays: number;
  /** Done songs whose files are gone, now forgotten. */
  readonly lost: number;
  /** Pianos a dead process left coming, queued again: the song's audio was still there. */
  readonly pianosResumed: number;
  /** Pianos a dead process left coming that cannot be made now, marked as not coming. */
  readonly pianosDropped: number;
}

export interface Jobs {
  /** The timing services a song may ask for, the default first. */
  readonly timings: readonly TimingService[];
  /** Whether this server makes a piano version of each song. */
  readonly piano: boolean;
  /** Queues a song. Throws `QueueFullError` when the queue is already full. */
  create(id: string, song: NewSong): Promise<void>;
  get(id: string): Promise<JobView | null>;
  /** The chart a finished song built, as the text it was built as. */
  chart(id: string): Promise<string | null>;
  stat(id: string, name: ResultName): Promise<{ size: number } | null>;
  read(id: string, name: ResultName, range?: ByteRange): Promise<Uint8Array | null>;
  /** Cancels a queued or running job, or deletes a finished one. */
  remove(id: string): Promise<boolean>;
  /** Resolves once nothing is queued or running, the background pianos included. */
  idle(): Promise<void>;
  /** Deletes every song past its ttl, files included. */
  prune(): Promise<void>;
  /**
   * Puts the rows and the volume back in step. Called once at boot, before
   * the first request: see `Recovery`.
   */
  recover(): Promise<Recovery>;
}

/** Raised after a cancel arrived, to unwind the step that was running. */
class Cancelled extends Error {}

/** Resolves after `ms`, or as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

/**
 * A song this process is making: what the request asked for, and the handle
 * that stops it. Everything else a song has is a column on its row.
 */
interface Work {
  readonly id: string;
  readonly song: NewSong;
  readonly cancel: AbortController;
  cancelled: boolean;
  /** Set once the run has written its last row, so the watchdog stands down. */
  settled: boolean;
  /** The furthest step reached, so a thrown step is described as itself. */
  reached: ProgressStep;
}

/**
 * A done song's piano version, waiting for its turn or being made. The piano
 * service plays one song at a time, so the pianos form a queue of their own,
 * behind no song and in front of none: a song is singable before its piano
 * starts.
 */
interface PianoWork {
  readonly id: string;
  /** The audio the song was made from, in its folder. */
  readonly audioPath: string;
  readonly cancel: AbortController;
  /** The song was deleted: nothing about it may be written any more. */
  cancelled: boolean;
  /** The row says how it ended (or the watchdog said it), so nothing else does. */
  settled: boolean;
}

export function createJobs(deps: JobDeps): Jobs {
  /** Only the songs this process is making: the queued ones and the running one. */
  const live = new Map<string, Work>();
  const pending: Work[] = [];
  const waiters: Array<() => void> = [];
  let running: Work | null = null;
  /** The pianos waiting for the service, and the one it is playing. */
  const pianos: PianoWork[] = [];
  let playing: PianoWork | null = null;

  function view(row: SongRow): JobView {
    const files =
      row.status === "done"
        ? {
            video: `/songs/${row.id}/video`,
            chart: `/songs/${row.id}/chart`,
            ...(row.piano === "ready" ? { piano: `/songs/${row.id}/piano` } : {}),
          }
        : undefined;
    return {
      id: row.id,
      status: row.status,
      progress: jobProgress(row.reached),
      title: row.title,
      duration: row.duration,
      ...(row.error === null ? {} : { error: row.error }),
      ...(files === undefined ? {} : { files }),
      ...(files === undefined || row.piano === null ? {} : { piano: row.piano }),
    };
  }

  /**
   * Age counts from when the song was asked for, and only a song that has
   * stopped can expire: a queued one still has work.
   */
  function expired(row: SongRow): boolean {
    return row.finishedAt !== null && deps.now() - row.createdAt >= deps.limits.ttlMs;
  }

  /** Forget a song, row and files, and stop its piano; never called for the one that is running. */
  async function drop(id: string): Promise<void> {
    stopPiano(id);
    await deps.songs.remove(id);
    await deps.store.remove(id).catch(() => {});
  }

  function busy(): boolean {
    return running !== null || pending.length > 0 || playing !== null || pianos.length > 0;
  }

  function settle(): void {
    if (busy()) return;
    for (const wake of waiters.splice(0)) wake();
  }

  /**
   * A job older than every step's budget put together is wedged: a call that
   * never answers, or a tool that never exits. It is failed here so the slot is
   * free for the songs behind it, and its signal is aborted so the call it was
   * waiting on goes away too.
   */
  function abandon(work: Work): void {
    if (work.settled || work.cancelled) return;
    work.cancelled = true;
    work.cancel.abort();
    live.delete(work.id);
    deps.log(`job ${work.id}: failed with internal (wedged)`);
    void (async () => {
      await deps.songs.update(work.id, {
        status: "failed",
        error: { code: "internal", message: "the job took longer than its budgets allow" },
        finishedAt: deps.now(),
      });
      await deps.store.remove(work.id);
    })().catch(() => {});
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
    // job cannot finish, whether the call is hung or a tool never exited. The
    // piano is not one of them: it is made after the song is done.
    const watchdog = setTimeout(
      () => abandon(work),
      deps.limits.fetchBudgetMs +
        deps.limits.timingBudgetMs +
        deps.limits.pitchBudgetMs +
        (deps.lyricsCheck === undefined ? 0 : deps.limits.lyricsCheckBudgetMs),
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
    const { id, song } = work;

    async function step(status: ProgressStep): Promise<void> {
      work.reached = status;
      await deps.songs.update(id, { status, reached: status });
    }

    function checkCancelled(): void {
      if (work.cancelled) throw new Cancelled();
    }

    /** The step's own ceiling, or the whole job's when the owner cancels. */
    function budget(ms: number): AbortSignal {
      return AbortSignal.any([work.cancel.signal, AbortSignal.timeout(ms)]);
    }

    try {
      await step("fetching");
      deps.log(`job ${id}: fetching ${song.youtubeUrl === undefined ? "the upload" : "the link"}`);
      const fetched = await deps.fetchSong({
        ...(song.youtubeUrl === undefined ? {} : { youtubeUrl: song.youtubeUrl }),
        dir: deps.store.dir(id),
        signal: work.cancel.signal,
      });
      checkCancelled();
      if (fetched.duration > deps.limits.maxSeconds) {
        throw new SongError(
          "too_long",
          `the song is ${Math.round(fetched.duration)}s long; the limit is ${deps.limits.maxSeconds}s`,
        );
      }
      const title = song.title ?? fetched.title;
      await deps.songs.update(id, { title, duration: fetched.duration });

      // The cheap check comes before the paid timing call. It only applies to
      // YouTube songs, when this server has a checker and the person did not
      // choose to override it. The step stays `fetching`, so old clients keep
      // the same progress list.
      if (
        song.youtubeUrl !== undefined &&
        deps.lyricsCheck !== undefined &&
        deps.lyricsAttempts !== undefined &&
        song.lyricsCheckOverride !== true
      ) {
        const videoId = youtubeVideoId(song.youtubeUrl);
        if (videoId !== null) {
          const maxAttempts = deps.lyricsCheckMaxAttempts ?? 3;
          const attempt = await deps.lyricsAttempts.consume(videoId, maxAttempts);
          if (!attempt.allowed) {
            throw new SongError("lyrics_check_limit", "no check attempts left; send anyway or edit the lyrics", { remainingChecks: 0 });
          }
          let verdict: LyricsCheckResult;
          try {
            verdict = await deps.lyricsCheck.check({
              audioPath: fetched.audioPath,
              song: {
                title,
                ...(song.artist === undefined ? {} : { artist: song.artist }),
                durationSeconds: fetched.duration,
              },
              lyrics: song.lyrics,
              ...(song.language === undefined ? {} : { language: song.language }),
              signal: budget(deps.limits.lyricsCheckBudgetMs),
              fetch: deps.http,
              log: deps.log,
            });
            checkCancelled();
          } catch (error) {
            await deps.lyricsAttempts.refund(videoId).catch(() => {});
            if (work.cancelled) throw new Cancelled();
            const message =
              error instanceof Error && error.name === "AbortError"
                ? "the check took too long"
                : error instanceof Error
                  ? error.message
                  : String(error);
            throw new SongError("lyrics_check_failed", message);
          }
          const cost = verdict.costUsd === null ? "?" : verdict.costUsd.toFixed(4);
          deps.log(`job ${id}: lyrics check ${verdict.verdict} (${verdict.model}, $${cost})`);
          if (verdict.verdict !== "match") {
            throw new SongError("lyrics_mismatch", verdict.reason, { remainingChecks: Math.max(0, maxAttempts - attempt.used) });
          }
        }
      }

      await step("timing");
      deps.log(`job ${id}: timing the lyrics`);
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

      await step("pitch");
      deps.log(`job ${id}: measuring the pitch line of ${syllables.length} syllables`);
      const answer = await deps.pitch.pitch({ path: fetched.audioPath }, budget(deps.limits.pitchBudgetMs));
      checkCancelled();

      await step("building");

      const chart: SongChart = buildSongChart({
        source: { id, title, duration: fetched.duration },
        language: timed.language ?? song.language ?? "und",
        provider: {
          name: timer.name,
          detail: `${answer.model} on ${answer.device}`,
          builtAt: new Date(deps.now()).toISOString(),
        },
        syllables,
        frames: framesOf(answer),
      });
      checkCancelled();

      // The chart and the step that owns it land together: a song is done only
      // with the chart the app will ask for next. Its piano comes after, in the
      // background: `piano` on the job says whether to wait for it.
      work.reached = "done";
      await deps.songs.update(id, {
        chart: `${JSON.stringify(chart, null, 2)}\n`,
        status: "done",
        reached: "done",
        piano: deps.piano === undefined ? "none" : "coming",
        finishedAt: deps.now(),
      });
      deps.log(`job ${id}: done, ${chart.phrases.length} phrases`);
      // A delete that landed while the row was written took the song already.
      if (deps.piano !== undefined && !work.cancelled) queuePiano(id, fetched.audioPath);
    } catch (error) {
      // A cancel took the row away already; only the folder is left to go.
      if (work.cancelled) {
        await deps.store.remove(id).catch(() => {});
        return;
      }
      const failure = describe(error, work.reached);
      deps.log(`job ${id}: failed with ${failure.code}`);
      await deps.songs.update(id, { status: "failed", error: failure, finishedAt: deps.now() });
      // A failed song keeps its row and its error, and loses its files now:
      // the phone has nothing to play and the disk has nothing to hold.
      await deps.store.remove(id).catch(() => {});
    } finally {
      work.settled = true;
      live.delete(id);
    }
  }

  /**
   * Whether a file is the song's to serve: any of a done song's, and the piano
   * only once the row says it is ready, so a mux that finished after its
   * watchdog gave up never serves what the job view says is not there.
   */
  async function serves(id: string, name: ResultName): Promise<boolean> {
    const row = await deps.songs.get(id);
    return row !== null && row.status === "done" && (name !== "piano" || row.piano === "ready");
  }

  /** Puts a done song's piano behind the ones already waiting: the service plays one at a time. */
  function queuePiano(id: string, audioPath: string): void {
    pianos.push({ id, audioPath, cancel: new AbortController(), cancelled: false, settled: false });
    pumpPiano();
  }

  /**
   * Stops a song's piano, waiting or playing: the song is being deleted, and
   * its row and folder go with it. A playing one unwinds at its next
   * checkpoint and frees the service's turn then.
   */
  function stopPiano(id: string): void {
    const work = playing?.id === id ? playing : pianos.find((waiting) => waiting.id === id);
    if (work === undefined) return;
    work.cancelled = true;
    work.cancel.abort();
    const at = pianos.indexOf(work);
    if (at >= 0) pianos.splice(at, 1);
  }

  function pumpPiano(): void {
    if (playing !== null || deps.piano === undefined) return;
    const work = pianos.shift();
    if (work === undefined) {
      settle();
      return;
    }
    playing = work;
    const service = deps.piano;
    // Its budget, and a little more for the call to notice: a port that never
    // answers its signal costs that song its piano, not the pianos behind it.
    // A deleted song's piano that never unwinds frees the turn here too; only
    // the row, already gone, is not written.
    const watchdog = setTimeout(() => {
      if (!work.settled && !work.cancelled) {
        work.settled = true;
        deps.log(`job ${work.id}: no piano: it took longer than its budget allows`);
        void deps.songs.update(work.id, { piano: "none" }).catch(() => {});
      }
      work.cancel.abort();
      if (playing !== work) return;
      playing = null;
      pumpPiano();
    }, deps.limits.pianoBudgetMs + PIANO_GRACE_MS);
    watchdog.unref();
    void play(work, service).finally(() => {
      clearTimeout(watchdog);
      if (playing !== work) return;
      playing = null;
      pumpPiano();
    });
  }

  /**
   * The piano cover, laid under the video. It is an extra: anything that goes
   * wrong here costs the song its piano and nothing else, so it is logged on
   * one line and the row says `none`. A delete stops it and leaves nothing.
   */
  async function play(work: PianoWork, service: PianoClient): Promise<void> {
    const { id } = work;
    const signal = AbortSignal.any([work.cancel.signal, AbortSignal.timeout(deps.limits.pianoBudgetMs)]);
    let outcome: PianoState = "none";
    try {
      deps.log(`job ${id}: playing the song on a piano`);
      const cover = await coverOf(service, work.audioPath, signal);
      if (work.cancelled) throw new Cancelled();
      await deps.muxPiano({ dir: deps.store.dir(id), piano: cover, signal });
      if (work.cancelled) throw new Cancelled();
      if ((await deps.store.stat(id, "piano")) === null) throw new Error("the muxer wrote no file");
      outcome = "ready";
    } catch (error) {
      if (work.cancelled) {
        // The delete took the row and the folder; a mux that finished after it
        // wrote into a folder that must not come back.
        await deps.store.remove(id).catch(() => {});
        return;
      }
      if (!work.settled) {
        const reason = (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, " | ");
        deps.log(`job ${id}: no piano: ${clip(reason)}`);
      }
    }
    if (work.settled) return;
    work.settled = true;
    await deps.songs.update(id, { piano: outcome }).catch(() => {});
  }

  /**
   * The cover from the service. It plays one song at a time and answers 503
   * while it is busy (another server's song, or a request a dead process left
   * it) or still loading its model; that is waited out within the budget, and
   * the last refusal is what the log line says when the budget runs out.
   */
  async function coverOf(service: PianoClient, audioPath: string, signal: AbortSignal): Promise<Uint8Array> {
    for (;;) {
      try {
        return await service.piano({ path: audioPath }, signal);
      } catch (error) {
        if (!(error instanceof PianoError && error.status === 503) || signal.aborted) throw error;
        await pause(deps.limits.pianoRetryMs, signal);
        if (signal.aborted) throw error;
      }
    }
  }

  return {
    timings: TIMING_SERVICES.filter((name) => deps.timers[name] !== undefined),
    piano: deps.piano !== undefined,

    async create(id, song) {
      if (pending.length >= deps.limits.maxQueued) {
        throw new QueueFullError(`the queue already holds ${deps.limits.maxQueued} songs`);
      }
      await deps.songs.create({
        id,
        ...(song.youtubeUrl === undefined ? {} : { youtubeUrl: song.youtubeUrl }),
        ...(song.language === undefined ? {} : { language: song.language }),
        ...(song.timing === undefined ? {} : { timing: song.timing }),
        createdAt: deps.now(),
      });
      const work: Work = { id, song, cancel: new AbortController(), cancelled: false, settled: false, reached: "queued" };
      live.set(id, work);
      pending.push(work);
      pump();
    },

    async get(id) {
      const row = await deps.songs.get(id);
      if (row === null) return null;
      if (expired(row)) {
        await drop(id);
        return null;
      }
      return view(row);
    },

    chart(id) {
      return deps.songs.chart(id);
    },

    async stat(id, name) {
      if (!(await serves(id, name))) return null;
      return deps.store.stat(id, name);
    },

    async read(id, name, range) {
      if (!(await serves(id, name))) return null;
      try {
        return await deps.store.read(id, name, range);
      } catch {
        return null;
      }
    },

    async remove(id) {
      const work = live.get(id);
      if (work !== undefined) {
        // Queued or running: stop it, forget it, and take the row and the files
        // away. The run loop unwinds at its next checkpoint and removes the
        // folder again, which is harmless and covers what a killed process left.
        work.cancelled = true;
        work.cancel.abort();
        live.delete(id);
        const at = pending.indexOf(work);
        if (at >= 0) pending.splice(at, 1);
        await drop(id);
        return true;
      }
      if ((await deps.songs.get(id)) === null) return false;
      await drop(id);
      return true;
    },

    idle() {
      if (!busy()) return Promise.resolve();
      return new Promise<void>((resolve) => waiters.push(resolve));
    },

    async prune() {
      const gone = await deps.songs.expire(deps.now() - deps.limits.ttlMs);
      for (const id of gone) stopPiano(id);
      await Promise.all(gone.map((id) => deps.store.remove(id).catch(() => {})));
    },

    async recover() {
      // Their folders go with them: a failed song has nothing to play, and
      // what the fetcher half-wrote is of no use to anyone.
      const interrupted = await deps.songs.failInterrupted(deps.now());
      await Promise.all(interrupted.map((id) => deps.store.remove(id).catch(() => {})));

      const folders = await deps.store.folders();
      const known = new Set(await deps.songs.ids());
      const strays = folders.filter((id) => !known.has(id));
      await Promise.all(strays.map((id) => deps.store.remove(id).catch(() => {})));

      const lost = await deps.songs.forgetLost(folders);

      // A done song whose piano a dead process was making is resumed when its
      // folder still holds the audio and the video the piano is made from (a
      // volume that outlives the pod), and is told it will get none when not.
      // Every song left here has its folder: `forgetLost` took the rest.
      let pianosResumed = 0;
      let pianosDropped = 0;
      for (const id of await deps.songs.pianosComing()) {
        const whole = (await deps.store.stat(id, "audio")) !== null && (await deps.store.stat(id, "video")) !== null;
        if (deps.piano !== undefined && whole) {
          queuePiano(id, join(deps.store.dir(id), STORE_FILES.audio));
          pianosResumed += 1;
        } else {
          await deps.songs.update(id, { piano: "none" });
          pianosDropped += 1;
        }
      }
      return { interrupted: interrupted.length, strays: strays.length, lost, pianosResumed, pianosDropped };
    },
  };
}

/** The error a step raised, as the code the phone shows. */
export function describe(error: unknown, step: JobStatus): { code: ErrorCode; message: string; remainingChecks?: number } {
  if (error instanceof SongError) {
    return {
      code: error.code,
      message: clip(error.message),
      ...(error.remainingChecks === undefined ? {} : { remainingChecks: error.remainingChecks }),
    };
  }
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

/** What a piano's watchdog allows past its budget, for a call that does answer its signal to unwind. */
const PIANO_GRACE_MS = 1_000;

/** Long enough to recognise a failure in the app, short enough to show. */
const MESSAGE_LIMIT = 400;

function clip(message: string): string {
  return message.length > MESSAGE_LIMIT ? `${message.slice(0, MESSAGE_LIMIT)}…` : message;
}
