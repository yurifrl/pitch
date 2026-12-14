/**
 * The songs on the phone: one folder per song, named by the server's job id.
 *
 *   job.json     only while the song is being added: what the screen needs to
 *                pick the job up again after the app was closed
 *   video.mp4    the song itself
 *   meta.json    what is mine and not the song's: best score, when I last sang
 *                it, my octave shift, and a summary of the chart so the list
 *                never parses one
 *   chart.json   written last, so a folder with a chart is a complete song
 *   chart.draft.json
 *                the editor's changes not yet confirmed with "Pronto"; opening
 *                the editor again resumes from it
 *
 * Pure apart from the `SongFs` port it is given.
 */

import { assertValidChart, chartProblems, needsLook, type SongChart } from "../shared/chart";
import type { Download } from "../api/client";
import type { SongFs } from "./fs";

export const SONG_FILES = {
  job: "job.json",
  video: "video.mp4",
  meta: "meta.json",
  chart: "chart.json",
  /** The chart as it arrives, before it is checked and written as `chart.json`. */
  chartPart: "chart.part",
  /** The editor's work in progress, beside the chart it will replace. */
  draft: "chart.draft.json",
} as const;

/** A song still being made on the server. */
export interface PendingJob {
  readonly id: string;
  /** What the person typed, or the file's name; the server may know better later. */
  readonly title: string;
  /** ISO 8601. */
  readonly startedAt: string;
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
  | ({ readonly kind: "ready"; readonly id: string; readonly bytes: number } & SongMeta)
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

export interface Library {
  /** Pending songs first, newest first; then ready songs, last sung or added first. */
  list(): Promise<LibrarySong[]>;
  /** Marks a job as being added, so it survives the app closing. */
  begin(job: PendingJob): Promise<void>;
  /** Downloads a finished job's files into its folder, `chart.json` last. */
  save(id: string, files: { readonly video: Download; readonly chart: Download }): Promise<SongMeta>;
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
  if (chart.version !== 1) throw new LibraryError(`chart version ${String(chart.version)} is not one this app reads`);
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

/** Newest of two ISO dates first; null last. */
function byDateDesc(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? 1 : -1;
}

export function createLibrary(fs: SongFs, now: () => Date = () => new Date()): Library {
  async function meta(id: string): Promise<SongMeta> {
    return parseJson<SongMeta>(await fs.read(id, SONG_FILES.meta), "meta");
  }

  async function writeMeta(id: string, value: SongMeta): Promise<void> {
    await fs.write(id, SONG_FILES.meta, JSON.stringify(value));
  }

  return {
    async list() {
      const songs: LibrarySong[] = [];
      for (const id of await fs.folders()) {
        const files = await fs.files(id);
        const names = new Set(files.map((file) => file.name));
        const bytes = files.reduce((sum, file) => sum + file.size, 0);
        // A draft only ever sits beside a saved chart, so a folder with a draft
        // and no chart is a song caught between the two steps of `replace`.
        if ((names.has(SONG_FILES.chart) || names.has(SONG_FILES.draft)) && names.has(SONG_FILES.meta)) {
          songs.push({ kind: "ready", id, bytes, ...(await meta(id)) });
        } else if (names.has(SONG_FILES.job)) {
          const job = parseJson<PendingJob>(await fs.read(id, SONG_FILES.job), "job");
          songs.push({ kind: "pending", bytes, ...job, id });
        } else {
          // Neither a song nor a job: what a crash mid-save leaves. Nothing reads it.
          await fs.remove(id);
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
      await fs.write(job.id, SONG_FILES.job, JSON.stringify(job));
    },

    async save(id, files) {
      await fs.download(id, SONG_FILES.video, files.video.url, files.video.headers);
      await fs.download(id, SONG_FILES.chartPart, files.chart.url, files.chart.headers);
      const text = await fs.read(id, SONG_FILES.chartPart);
      if (text === null) throw new LibraryError("the chart did not arrive");
      const chart = parseChart(text);
      const pending = await fs.read(id, SONG_FILES.job);
      const started = pending === null ? null : parseJson<PendingJob>(pending, "job");
      const summary = summarize(chart);
      const saved: SongMeta = {
        version: 1,
        ...summary,
        title: summary.title.trim() !== "" ? summary.title : (started?.title ?? "Sem título"),
        addedAt: now().toISOString(),
        bestScore: null,
        lastSungAt: null,
        octaveShift: 0,
      };
      await writeMeta(id, saved);
      await fs.write(id, SONG_FILES.chart, text);
      await fs.remove(id, SONG_FILES.chartPart);
      await fs.remove(id, SONG_FILES.job);
      return saved;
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
      await fs.replace(id, SONG_FILES.draft, JSON.stringify(chart));
    },

    async saveChart(id, chart) {
      assertValidChart(chart);
      const current = await meta(id);
      const summary = summarize(chart);
      const saved: SongMeta = { ...current, unsure: summary.unsure, duration: summary.duration };
      await writeMeta(id, saved);
      await fs.replace(id, SONG_FILES.chart, JSON.stringify(chart));
      await fs.remove(id, SONG_FILES.draft);
      return saved;
    },

    meta,

    videoUri(id) {
      return fs.uri(id, SONG_FILES.video);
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
      for (const id of await fs.folders()) {
        const files = await fs.files(id);
        bytes += files.reduce((sum, file) => sum + file.size, 0);
        if (files.some((file) => file.name === SONG_FILES.chart)) songs += 1;
      }
      return { bytes, songs };
    },
  };
}
