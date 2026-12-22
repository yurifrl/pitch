/**
 * The songs on the phone: one folder per song, named by the server's job id.
 *
 *   job.json     only while the song is being added: what the screen needs to
 *                pick the job up again after the app was closed, or, marked
 *                `abandon`, a job whose server copy is still to be deleted, or,
 *                marked `pianoComing` beside a chart, a saved song whose piano
 *                version the server is still making
 *   video.mp4    the song itself
 *   piano.mp4    the same video with a piano cover of the song as its sound,
 *                when the server could make one, at once or later; a song
 *                without it (every song saved before there were covers) is
 *                complete all the same
 *   meta.json    what is mine and not the song's: best score, when I last sang
 *                it, my octave shift, and a summary of the chart so the list
 *                never parses one
 *   chart.json   written last, so a folder with a chart is a complete song
 *   chart.draft.json
 *                the editor's changes not yet confirmed with "Pronto"; opening
 *                the editor again resumes from it
 *
 * Every file is written whole or not at all (the `SongFs` port's promise), and
 * one damaged folder never hides the others: `list` reads each on its own,
 * rebuilds what it can and skips what it cannot.
 *
 * Pure apart from the `SongFs` port it is given.
 */

import { assertValidChart, chartProblems, needsLook } from "@shared/chart/edit";
import type { SongChart } from "@shared/chart/types";
import {
  isJobId,
  isTimingService,
  type JobView,
  type LyricsCandidate,
  type SongIdentity,
  type TimingService,
} from "@shared/contract";
import type { SongFs } from "./fs";

export const SONG_FILES = {
  job: "job.json",
  video: "video.mp4",
  /** Optional: the piano version, swapped in for `video` by the singing screen. */
  piano: "piano.mp4",
  meta: "meta.json",
  chart: "chart.json",
  /** The chart as it arrives, before it is checked and written as `chart.json`. */
  chartPart: "chart.part",
  /** The editor's work in progress, beside the chart it will replace. */
  draft: "chart.draft.json",
} as const;

/** A picked upload's persisted part, without its native file handle. */
export interface PendingDraftFile {
  readonly uri: string;
  readonly name: string;
  readonly type: string;
  readonly size: number | null;
}

/** The add form as it was when the song was sent: phone-local, never on the server. */
export interface PendingDraft {
  readonly source: "youtube" | "file";
  readonly url: string;
  readonly file?: PendingDraftFile;
  readonly lyrics: string;
  readonly language: "pt" | "en";
  readonly title: string;
  readonly artist: string;
  readonly timing?: TimingService;
  readonly song: SongIdentity | null;
  readonly candidates: readonly LyricsCandidate[];
  readonly selectedCandidateId: string | null;
  readonly remainingChecks: number | null;
  readonly lyricsCheckOverride: boolean;
}

/** A song still being made on the server. */
export interface PendingJob {
  readonly id: string;
  /** What the person typed, or the file's name; the server may know better later. */
  readonly title: string;
  /** ISO 8601. */
  readonly startedAt: string;
  /**
   * Set while the server copy is to be deleted and this folder with it: written
   * before the request is sent (so a song killed mid-upload is found and
   * cancelled at the next start) and when a cancel could not reach the server.
   */
  readonly abandon?: true;
  /**
   * Set once the song is saved while the server is still making its piano
   * version: the folder is a song, and the job is kept only to fetch the piano
   * when it is ready (`Library.piano`).
   */
  readonly pianoComing?: true;
  /** Kept on every failure so the add screen opens prefilled from the list. */
  readonly draft?: PendingDraft;
  /** A failed run's folder stays for its draft; sync does not retry it. */
  readonly failed?: true;
}

/** What the app keeps beside a song's chart. */
export interface SongMeta {
  readonly version: 1;
  readonly title: string;
  /** Seconds. */
  readonly duration: number;
  readonly language: string;
  /** Sung syllables the editor would point at first. */
  readonly unsure: number;
  /** ISO 8601. */
  readonly addedAt: string;
  /** 0..100, or null before the first time it is sung. */
  readonly bestScore: number | null;
  /** ISO 8601, or null. */
  readonly lastSungAt: string | null;
  /** Whole octaves the target is drawn up or down, per song. */
  readonly octaveShift: number;
}

export type LibrarySong =
  | ({ readonly kind: "ready"; readonly id: string; readonly bytes: number; readonly pianoComing?: true } & SongMeta)
  | ({ readonly kind: "pending"; readonly bytes: number } & PendingJob);

export interface Usage {
  readonly bytes: number;
  readonly songs: number;
}

export class LibraryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LibraryError";
  }
}

/** A chart of a version this app does not read: the app needs an update, the song is fine. */
export class ChartVersionError extends LibraryError {
  constructor(version: unknown) {
    super(`chart version ${String(version)} is not one this app reads`);
    this.name = "ChartVersionError";
  }
}

/** A finished job's files (`JobView.files`), as URLs to fetch; `piano` only when the server made one. */
export type SongDownloads = NonNullable<JobView["files"]>;

export interface Library {
  /** Pending songs first, newest first; then ready songs, last sung or added first. */
  list(): Promise<LibrarySong[]>;
  /** Marks a job as being added, so it survives the app closing. */
  begin(job: PendingJob): Promise<void>;
  /** Marks a job's server copy and folder as to be deleted, so a cancel that could not finish is finished later. */
  abandon(id: string): Promise<void>;
  /** Keeps a failed job's draft in `job.json` so the add screen can reopen prefilled. */
  fail(id: string, draft: PendingDraft): Promise<void>;
  /**
   * Downloads a finished job's files into its folder, `chart.json` last. When
   * `signal` aborts it stops, before the folder stops being a pending job. A
   * piano version that does not arrive is left out: the song is saved without it.
   * With `pianoComing` the job is kept beside the saved song, marked, so the
   * piano the server is still making can be fetched later, after a restart too.
   */
  save(id: string, files: SongDownloads, signal?: AbortSignal, pianoComing?: boolean): Promise<SongMeta>;
  /**
   * Ends the wait for a saved song's piano version: downloads it into the
   * folder when `url` is given, then forgets the job. A download that fails
   * throws and leaves the song exactly as it was, still waiting. A song deleted
   * meanwhile is not brought back. Returns whether the piano arrived.
   */
  piano(id: string, url: string | null, signal?: AbortSignal): Promise<boolean>;
  /** Deletes a song, or a pending one's leftovers. */
  remove(id: string): Promise<void>;
  chart(id: string): Promise<SongChart>;
  /** The editor's unfinished changes, or null when there are none or they cannot be read. */
  draft(id: string): Promise<SongChart | null>;
  /** Keeps the editor's changes so far, without touching `chart.json`. */
  saveDraft(id: string, chart: SongChart): Promise<void>;
  /**
   * The edited chart becomes the song's: checked, the summary in `meta.json`
   * updated, `chart.json` replaced whole and last of the two, then the draft gone.
   */
  saveChart(id: string, chart: SongChart): Promise<SongMeta>;
  meta(id: string): Promise<SongMeta>;
  /** Where the player opens the song's video. */
  videoUri(id: string): string;
  /** Where the player opens the song's piano version, or null when it has none. */
  pianoUri(id: string): Promise<string | null>;
  /** Keeps the best score and the date; returns whether it is a new best. */
  recordScore(id: string, score: number, at: Date): Promise<boolean>;
  setOctaveShift(id: string, shift: number): Promise<void>;
  usage(): Promise<Usage>;
}

/** A song's summary, read once from the chart when it arrives. */
export function summarize(chart: SongChart): Pick<SongMeta, "title" | "duration" | "language" | "unsure"> {
  let unsure = 0;
  for (const phrase of chart.phrases) {
    for (const syllable of phrase.syllables) {
      if (needsLook(syllable)) unsure += 1;
    }
  }
  return { title: chart.source.title, duration: chart.source.duration, language: chart.language, unsure };
}

/** The chart's text, if it is one this app can read. */
export function parseChart(text: string): SongChart {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new LibraryError("the chart is not JSON");
  }
  if (typeof value !== "object" || value === null) throw new LibraryError("the chart is not an object");
  const chart = value as Partial<SongChart>;
  if (chart.version !== 1) throw new ChartVersionError(chart.version);
  if (!Array.isArray(chart.phrases) || typeof chart.source !== "object" || chart.source === null) {
    throw new LibraryError("the chart has no phrases or no source");
  }
  return chart as SongChart;
}

function parseJson<T>(text: string | null, what: string): T {
  if (text === null) throw new LibraryError(`no ${what}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new LibraryError(`the ${what} is not JSON`);
  }
}

const isText = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isNumberOrNull = (value: unknown): value is number | null => value === null || isNumber(value);

/** The meta's text as a `SongMeta`, or null when it is damaged. */
function readMeta(text: string | null): SongMeta | null {
  let value: Partial<Record<keyof SongMeta, unknown>>;
  try {
    value = parseJson(text, "meta");
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || value.version !== 1) return null;
  const ok =
    isText(value.title) &&
    isNumber(value.duration) &&
    isText(value.language) &&
    isNumber(value.unsure) &&
    isText(value.addedAt) &&
    (value.bestScore === null || isNumber(value.bestScore)) &&
    (value.lastSungAt === null || isText(value.lastSungAt)) &&
    isNumber(value.octaveShift);
  return ok ? (value as SongMeta) : null;
}

/** The job's text as a `PendingJob` for folder `id`, or null when it is damaged. */
function readJob(id: string, text: string | null): PendingJob | null {
  let value: Partial<Record<keyof PendingJob, unknown>>;
  try {
    value = parseJson(text, "job");
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !isText(value.title) || !isText(value.startedAt)) return null;
  const draft = readPendingDraft(value.draft);
  return {
    id,
    title: value.title,
    startedAt: value.startedAt,
    ...(value.abandon === true ? { abandon: true } : {}),
    ...(value.pianoComing === true ? { pianoComing: true } : {}),
    ...(draft === null ? {} : { draft }),
    ...(value.failed === true ? { failed: true } : {}),
  };
}

/** A persisted draft, or null when it is absent or damaged. */
function readPendingDraft(raw: unknown): PendingDraft | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const source = value["source"];
  if (source !== "youtube" && source !== "file") return null;
  if (!isText(value["url"]) || !isText(value["lyrics"]) || !isText(value["title"]) || !isText(value["artist"])) return null;
  if (value["language"] !== "pt" && value["language"] !== "en") return null;
  if (!(value["song"] === null || isSongIdentity(value["song"]))) return null;
  if (!Array.isArray(value["candidates"]) || !value["candidates"].every(isLyricsCandidate)) return null;
  if (!(value["selectedCandidateId"] === null || isText(value["selectedCandidateId"]))) return null;
  if (!isNumberOrNull(value["remainingChecks"])) return null;
  if (typeof value["lyricsCheckOverride"] !== "boolean") return null;
  if (value["timing"] !== undefined && !isTimingService(value["timing"])) return null;
  let file: PendingDraftFile | undefined;
  if (value["file"] !== undefined) {
    const rawFile = value["file"];
    if (typeof rawFile !== "object" || rawFile === null || Array.isArray(rawFile)) return null;
    const f = rawFile as Record<string, unknown>;
    if (!isText(f["uri"]) || !isText(f["name"]) || !isText(f["type"]) || !isNumberOrNull(f["size"])) return null;
    file = { uri: f["uri"], name: f["name"], type: f["type"], size: f["size"] };
  }
  return {
    source,
    url: value["url"],
    ...(file === undefined ? {} : { file }),
    lyrics: value["lyrics"],
    language: value["language"],
    title: value["title"],
    artist: value["artist"],
    ...(value["timing"] === undefined ? {} : { timing: value["timing"] }),
    song: value["song"],
    candidates: value["candidates"],
    selectedCandidateId: value["selectedCandidateId"],
    remainingChecks: value["remainingChecks"],
    lyricsCheckOverride: value["lyricsCheckOverride"],
  };
}

function isSongIdentity(value: unknown): value is SongIdentity {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    isText(v["title"]) &&
    isText(v["artist"]) &&
    (v["album"] === null || isText(v["album"])) &&
    (v["durationSeconds"] === null || isNumber(v["durationSeconds"]))
  );
}

function isLyricsCandidate(value: unknown): value is LyricsCandidate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    isText(v["id"]) &&
    (v["source"] === "lrclib" || v["source"] === "musixmatch") &&
    isText(v["title"]) &&
    isText(v["artist"]) &&
    (v["album"] === null || isText(v["album"])) &&
    (v["durationSeconds"] === null || isNumber(v["durationSeconds"])) &&
    isText(v["lyrics"])
  );
}

/** Newest of two ISO dates first; null last. */
function byDateDesc(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? 1 : -1;
}

/** Thrown when a save is cancelled; the caller sees its signal aborted. */
function stopIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new LibraryError("the save was cancelled");
}

export function createLibrary(fs: SongFs, now: () => Date = () => new Date()): Library {
  /**
   * The song folders: named by a job id, and only that shape. A folder named
   * anything else is deleted, as `entry()` deletes one that is neither a song
   * nor a job: songs made before ids got short are dropped, not migrated, and
   * a folder the list never reads would otherwise sit there, uncounted by
   * `usage()`, for good. A delete that fails costs nothing: the name is left
   * out of the list either way.
   */
  async function songFolders(): Promise<string[]> {
    const ours: string[] = [];
    for (const name of await fs.folders()) {
      if (isJobId(name)) ours.push(name);
      else await fs.remove(name).catch(() => {});
    }
    return ours;
  }

  async function meta(id: string): Promise<SongMeta> {
    const found = readMeta(await fs.read(id, SONG_FILES.meta));
    if (found === null) throw new LibraryError("the song's meta is missing or damaged");
    return found;
  }

  async function writeMeta(id: string, value: SongMeta): Promise<void> {
    await fs.write(id, SONG_FILES.meta, JSON.stringify(value));
  }

  /** A fresh meta for a chart, the person's own fields at their starting values. */
  function freshMeta(chart: SongChart, fallbackTitle: string | null): SongMeta {
    const summary = summarize(chart);
    return {
      version: 1,
      ...summary,
      title: summary.title.trim() !== "" ? summary.title : (fallbackTitle ?? "Sem título"),
      addedAt: now().toISOString(),
      bestScore: null,
      lastSungAt: null,
      octaveShift: 0,
    };
  }

  /**
   * One folder as the list shows it, or null for one it skips. A damaged
   * meta.json beside a readable chart is rebuilt from the chart (the best score
   * is lost, the song is not); a damaged job.json still names its job by the
   * folder, so the job is picked up again. Anything else damaged is skipped and
   * left on disk, never deleted on a guess.
   */
  async function entry(id: string): Promise<LibrarySong | null> {
    const files = await fs.files(id);
    const names = new Set(files.map((file) => file.name));
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    const job = names.has(SONG_FILES.job)
      ? (readJob(id, await fs.read(id, SONG_FILES.job)) ?? { id, title: "Música sendo preparada", startedAt: new Date(0).toISOString() })
      : null;
    if (job?.abandon === true) return { kind: "pending", bytes, ...job };
    // A draft only ever sits beside a saved chart, so a folder with a draft and
    // no chart is a song whose edited chart was being moved in: read it from the draft.
    if (names.has(SONG_FILES.chart) || names.has(SONG_FILES.draft)) {
      const coming = job?.pianoComing === true ? { pianoComing: true as const } : {};
      const found = readMeta(await fs.read(id, SONG_FILES.meta));
      if (found !== null) return { kind: "ready", id, bytes, ...found, ...coming };
      const chartText = (await fs.read(id, SONG_FILES.chart)) ?? (await fs.read(id, SONG_FILES.draft));
      if (chartText !== null) {
        const rebuilt = freshMeta(parseChart(chartText), job?.title ?? null);
        await writeMeta(id, rebuilt);
        return { kind: "ready", id, bytes, ...rebuilt, ...coming };
      }
    }
    if (job !== null) return { kind: "pending", bytes, ...job };
    // Neither a song nor a job: what a crash mid-save leaves. Nothing reads it.
    await fs.remove(id);
    return null;
  }

  return {
    async list() {
      const songs: LibrarySong[] = [];
      for (const id of await songFolders()) {
        try {
          const song = await entry(id);
          if (song !== null) songs.push(song);
        } catch {
          // One damaged folder costs that song, never the list.
        }
      }
      return songs.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "pending" ? -1 : 1;
        if (a.kind === "pending" && b.kind === "pending") return byDateDesc(a.startedAt, b.startedAt);
        if (a.kind === "ready" && b.kind === "ready") {
          return byDateDesc(a.lastSungAt ?? a.addedAt, b.lastSungAt ?? b.addedAt);
        }
        return 0;
      });
    },

    async begin(job) {
      const { id, title, startedAt, abandon, draft, failed } = job;
      await fs.write(
        id,
        SONG_FILES.job,
        JSON.stringify({
          id,
          title,
          startedAt,
          ...(abandon === true ? { abandon } : {}),
          ...(draft === undefined ? {} : { draft }),
          ...(failed === true ? { failed } : {}),
        }),
      );
    },

    async abandon(id) {
      const found = readJob(id, await fs.read(id, SONG_FILES.job));
      const job: PendingJob = { id, title: found?.title ?? "Música cancelada", startedAt: found?.startedAt ?? now().toISOString(), abandon: true };
      await fs.write(id, SONG_FILES.job, JSON.stringify(job));
    },

    async fail(id, draft) {
      const found = readJob(id, await fs.read(id, SONG_FILES.job));
      const job: PendingJob = {
        id,
        title: found?.title ?? (draft.title || "Música"),
        startedAt: found?.startedAt ?? now().toISOString(),
        draft,
        failed: true,
      };
      await fs.write(id, SONG_FILES.job, JSON.stringify(job));
    },

    async save(id, files, signal, pianoComing = false) {
      await fs.download(id, SONG_FILES.video, files.video, signal);
      stopIfAborted(signal);
      if (files.piano !== undefined) {
        try {
          await fs.download(id, SONG_FILES.piano, files.piano, signal);
        } catch {
          // The piano version is extra: one that does not arrive costs only itself.
          await fs.remove(id, SONG_FILES.piano).catch(() => {});
        }
        stopIfAborted(signal);
      }
      await fs.download(id, SONG_FILES.chartPart, files.chart, signal);
      stopIfAborted(signal);
      const text = await fs.read(id, SONG_FILES.chartPart);
      if (text === null) throw new LibraryError("the chart did not arrive");
      const chart = parseChart(text);
      const started = readJob(id, await fs.read(id, SONG_FILES.job));
      const saved = freshMeta(chart, started?.title ?? null);
      await writeMeta(id, saved);
      // Marked before the chart makes the folder a song, so no moment passes
      // in which the song exists and its coming piano is forgotten.
      if (pianoComing) {
        const job: PendingJob = { id, title: started?.title ?? saved.title, startedAt: started?.startedAt ?? now().toISOString(), pianoComing: true };
        await fs.write(id, SONG_FILES.job, JSON.stringify(job));
      }
      await fs.write(id, SONG_FILES.chart, text);
      await fs.remove(id, SONG_FILES.chartPart);
      // The last moment a cancel can land: past this the folder is a song, not a job.
      stopIfAborted(signal);
      if (!pianoComing) await fs.remove(id, SONG_FILES.job);
      return saved;
    },

    async piano(id, url, signal) {
      const job = readJob(id, await fs.read(id, SONG_FILES.job));
      // Deleted from the library, or already settled: nothing to come back to.
      if (job?.pianoComing !== true) return false;
      if (url !== null) {
        try {
          await fs.download(id, SONG_FILES.piano, url, signal);
        } catch (error) {
          // What a cut-off download left is no piano; the song beside it is untouched.
          await fs.remove(id, SONG_FILES.piano).catch(() => {});
          throw error;
        }
      }
      await fs.remove(id, SONG_FILES.job);
      return url !== null;
    },

    async remove(id) {
      await fs.remove(id);
    },

    async chart(id) {
      const text = (await fs.read(id, SONG_FILES.chart)) ?? (await fs.read(id, SONG_FILES.draft));
      if (text === null) throw new LibraryError("no chart for that song");
      return parseChart(text);
    },

    async draft(id) {
      const text = await fs.read(id, SONG_FILES.draft);
      if (text === null) return null;
      try {
        const chart = parseChart(text);
        // A draft is only ever written whole, but one that fails the checks is
        // not worth resuming: the chart it came from is still there.
        return chartProblems(chart).length === 0 ? chart : null;
      } catch {
        return null;
      }
    },

    async saveDraft(id, chart) {
      await fs.write(id, SONG_FILES.draft, JSON.stringify(chart));
    },

    async saveChart(id, chart) {
      assertValidChart(chart);
      const current = await meta(id);
      const summary = summarize(chart);
      const saved: SongMeta = { ...current, unsure: summary.unsure, duration: summary.duration };
      await writeMeta(id, saved);
      await fs.write(id, SONG_FILES.chart, JSON.stringify(chart));
      await fs.remove(id, SONG_FILES.draft);
      return saved;
    },

    meta,

    videoUri(id) {
      return fs.uri(id, SONG_FILES.video);
    },

    async pianoUri(id) {
      const files = await fs.files(id);
      return files.some((file) => file.name === SONG_FILES.piano) ? fs.uri(id, SONG_FILES.piano) : null;
    },

    async recordScore(id, score, at) {
      const current = await meta(id);
      const rounded = Math.max(0, Math.min(100, Math.round(score)));
      const best = current.bestScore === null || rounded > current.bestScore;
      await writeMeta(id, { ...current, bestScore: best ? rounded : current.bestScore, lastSungAt: at.toISOString() });
      return best;
    },

    async setOctaveShift(id, shift) {
      if (!Number.isInteger(shift)) throw new LibraryError("an octave shift is a whole number");
      await writeMeta(id, { ...(await meta(id)), octaveShift: shift });
    },

    async usage() {
      let bytes = 0;
      let songs = 0;
      for (const id of await songFolders()) {
        try {
          const files = await fs.files(id);
          bytes += files.reduce((sum, file) => sum + file.size, 0);
          if (files.some((file) => file.name === SONG_FILES.chart)) songs += 1;
        } catch {
          // A folder that cannot be listed adds nothing it could be wrong about.
        }
      }
      return { bytes, songs };
    },
  };
}
