/**
 * The web preview's stand-in for a phone with songs on it and a server behind
 * it. Only a development web build uses it (`services.tsx` requires it behind
 * `__DEV__`, so production bundles leave it out), and only when the page is opened with
 * `?demo`: the screenshots compared against the mocks are taken that way, since
 * the web has no phone file system.
 *
 * The fake server answers the real contract: `/health`, `POST /songs`, a job
 * that moves one step every few seconds, and its two files. A link to the
 * video id `bloqueado00` fails at the download as `youtube_blocked`, so the
 * failure card can be looked at too.
 */

import type { FetchLike } from "./api/client";
import type { SongChart } from "@shared/chart/types";
import { demoChart as editorChart } from "./editor/demo";
import { demoChart as singingChart } from "./sing/demo-song";
import {
  jobProgress,
  youtubeWatchUrl,
  type JobView,
  type LookupResult,
  type ProgressStep,
  type YouTubeSearchResult,
} from "@shared/contract";
import type { SongFs } from "./storage/fs";
import { SONG_FILES, type PendingJob, type SongMeta } from "./storage/library";

export function isDemo(): boolean {
  return typeof window !== "undefined" && typeof window.location !== "undefined" && /[?&]demo\b/.test(window.location.search);
}

/** Demo songs are named like real ones, by a song id: the library reads no other folder. */
function demoId(n: number): string {
  return `demo${String(n).padStart(7, "0")}`;
}

const DOMINGO = demoId(5);
/** The demo song with a chart to sing, "Vem que a luz": open it at `/sing/<DEMO_SONG>?demo`. */
const DEMO_SONG = demoId(2);

const STEP_MS = 4000;
const STEPS: ProgressStep[] = ["queued", "fetching", "timing", "pitch", "building", "done"];

function chartOf(title: string, duration: number): SongChart {
  return {
    version: 1,
    source: { id: title, title, duration },
    language: "pt",
    provider: { name: "elevenlabs", builtAt: "2026-12-12T10:00:00.000Z" },
    phrases: [],
  };
}

const READY: { id: string; meta: Omit<SongMeta, "version" | "language" | "octaveShift">; mb: number }[] = [
  { id: demoId(1), meta: { title: "Sereno de abril", duration: 201, unsure: 4, addedAt: "2026-12-12T09:00:00Z", bestScore: null, lastSungAt: null }, mb: 19 },
  { id: DEMO_SONG, meta: { title: "Vem que a luz", duration: 228, unsure: 0, addedAt: "2026-12-01T09:00:00Z", bestScore: 86, lastSungAt: "2026-12-12T21:00:00Z" }, mb: 22 },
  { id: demoId(3), meta: { title: "Cidade de vidro", duration: 252, unsure: 0, addedAt: "2026-11-20T09:00:00Z", bestScore: 72, lastSungAt: "2026-12-10T21:00:00Z" }, mb: 24 },
  { id: demoId(4), meta: { title: "Noite comprida", duration: 185, unsure: 0, addedAt: "2026-11-02T09:00:00Z", bestScore: null, lastSungAt: null }, mb: 17 },
];

/** Puts four sung songs and one being made on the preview's phone. */
export async function seedDemo(fs: SongFs): Promise<void> {
  for (const song of READY) {
    const meta: SongMeta = { version: 1, language: "pt", octaveShift: 0, ...song.meta };
    await fs.write(song.id, SONG_FILES.video, "x".repeat(song.mb * 1_000_000));
    await fs.write(song.id, SONG_FILES.meta, JSON.stringify(meta));
    // "Vem que a luz" is the song the singing screen is looked at with; the
    // others carry the editor's chart, the mock's phrase with unsure syllables.
    const chart = song.id === DEMO_SONG ? singingChart(meta.title) : editorChart(song.id, meta.title, meta.duration);
    await fs.write(song.id, SONG_FILES.chart, JSON.stringify(chart));
  }
  const pending: PendingJob = { id: DOMINGO, title: "Domingo lento", startedAt: new Date().toISOString() };
  await fs.write(pending.id, SONG_FILES.job, JSON.stringify(pending));
}

/** A song server in the page: each job walks the steps, `domingo` starting two steps in. */
export function demoFetch(): FetchLike {
  const started = new Map<string, { at: number; title: string; offset: number; blocked: boolean }>([
    [DOMINGO, { at: Date.now(), title: "Domingo lento", offset: 2, blocked: false }],
  ]);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const searchResults: YouTubeSearchResult[] = [
    { videoId: "dQw4w9WgXcQ", title: "Domingo lento (Clipe oficial)", channel: "Aurora", durationSeconds: 201, thumbnailUrl: null },
    { videoId: "oHg5SJYRHA0", title: "Domingo lento — ao vivo", channel: "Aurora", durationSeconds: 245, thumbnailUrl: null },
  ];
  const lookup = (youtubeUrl: string): LookupResult => ({
    youtubeUrl,
    video: { title: "Domingo lento (Clipe oficial)", uploader: "Aurora", durationSeconds: 201 },
    song: { title: "Domingo lento", artist: "Aurora", album: "Manhã", durationSeconds: 201 },
    candidates: [
      {
        id: "lrclib:demo-1",
        source: "lrclib",
        title: "Domingo lento",
        artist: "Aurora",
        album: "Manhã",
        durationSeconds: 201,
        lyrics: "Domingo lento\nA luz entrando pela janela\nO café ainda quente\nE a casa inteira acordando",
      },
      {
        id: "lrclib:demo-2",
        source: "lrclib",
        title: "Domingo lento",
        artist: "Aurora",
        album: "Manhã",
        durationSeconds: 201,
        lyrics: "Domingo lento\nOutra manhã, outro lugar\nO tempo passa devagar\nE a gente fica aqui",
      },
    ],
    remainingChecks: null,
  });
  return async (input, init) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const url = new URL(input);
    if (url.pathname === "/health") return json(200, { status: "ok", youtubeSearch: true });
    if (url.pathname === "/youtube/search") {
      const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const results = query === "" ? [] : searchResults.filter((result) => result.title.toLowerCase().includes(query) || result.channel.toLowerCase().includes(query));
      return json(200, { results: results.length > 0 ? results : searchResults });
    }
    if (init?.method === "POST" && url.pathname === "/songs/lookup") {
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as { youtubeUrl?: unknown }) : {};
      const link = typeof body.youtubeUrl === "string" ? youtubeWatchUrl(body.youtubeUrl) : null;
      if (link === null) return json(400, { error: { code: "bad_request", message: "that is not a YouTube watch link" } });
      return json(200, lookup(link));
    }
    if (init?.method === "POST" && url.pathname === "/songs") {
      const id = demoId(100 + started.size);
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as { title?: string; youtubeUrl?: string }) : {};
      const blocked = body.youtubeUrl?.includes("bloqueado00") ?? false;
      started.set(id, { at: Date.now(), title: body.title ?? "Música do YouTube", offset: 0, blocked });
      return json(202, { id });
    }
    const match = /^\/songs\/([^/]+)(\/video|\/chart)?$/.exec(url.pathname);
    const job = match === null ? undefined : started.get(match[1] ?? "");
    if (match === null || job === undefined) return json(404, { error: { code: "not_found", message: "no such song" } });
    const id = match[1] ?? "";
    if (init?.method === "DELETE") {
      started.delete(id);
      return new Response(null, { status: 204 });
    }
    if (match[2] === "/video") return new Response("video", { status: 200 });
    if (match[2] === "/chart") return new Response(JSON.stringify(chartOf(job.title, 200)), { status: 200 });
    const at = Math.min(STEPS.length - 1, job.offset + Math.floor((Date.now() - job.at) / STEP_MS));
    if (job.blocked && at >= 1) {
      const failed: JobView = {
        id,
        status: "failed",
        progress: jobProgress("fetching"),
        title: job.title,
        duration: null,
        error: { code: "youtube_blocked", message: "YouTube refused the download from this address" },
      };
      return json(200, failed);
    }
    const status = STEPS[at] ?? "done";
    const view: JobView = {
      id,
      status,
      progress: jobProgress(status),
      title: job.title,
      duration: 200,
      ...(status === "done" ? { files: { video: `/songs/${id}/video`, chart: `/songs/${id}/chart` } } : {}),
    };
    return json(200, view);
  };
}
