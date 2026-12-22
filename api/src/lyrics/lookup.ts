/**
 * Metadata -> identity -> lyrics candidates, in one place. Every provider is a
 * port so the whole lookup runs in tests without a process or a socket.
 */

import {
  youtubeVideoId,
  youtubeWatchUrl,
  type ErrorCode,
  type LookupResult,
  type LyricsCandidate,
  type SongIdentity,
} from "@shared/contract";
import type { LyricsAttempts } from "./attempts";
import type { LyricsQuery } from "./lrclib";

export interface LookupVideoInfo {
  readonly title: string;
  readonly uploader: string | null;
  readonly duration: number;
  readonly description: string;
}

export interface LyricsSource {
  readonly name: "lrclib" | "musixmatch";
  search(query: LyricsQuery, options: { signal: AbortSignal }): Promise<LyricsCandidate[]>;
}

export interface LookupCheckConfig {
  readonly enabled: boolean;
  readonly maxAttempts: number;
}

export interface LookupInput {
  readonly youtubeUrl: string;
  readonly videoInfo: (youtubeUrl: string, options: { signal: AbortSignal }) => Promise<LookupVideoInfo>;
  readonly identify: (video: LookupVideoInfo, options: { signal: AbortSignal }) => Promise<SongIdentity>;
  readonly sources: readonly LyricsSource[];
  readonly attempts?: LyricsAttempts;
  readonly checkConfig: LookupCheckConfig;
  readonly log: (line: string) => void;
  readonly signal: AbortSignal;
}

const MAX_CANDIDATES = 5;
const DURATION_TOLERANCE_SECONDS = 3;

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function rank(query: LyricsQuery, candidates: readonly LyricsCandidate[]): LyricsCandidate[] {
  const wantedTitle = normalize(query.title);
  const wantedArtist = normalize(query.artist);
  const wantedDuration = query.durationSeconds ?? null;
  const scored = candidates.map((candidate, index) => {
    const sameTitle = normalize(candidate.title) === wantedTitle;
    const sameArtist = normalize(candidate.artist) === wantedArtist;
    const durationDiff =
      wantedDuration === null || candidate.durationSeconds === null
        ? Number.POSITIVE_INFINITY
        : Math.abs(wantedDuration - candidate.durationSeconds);
    const durationClose = durationDiff <= DURATION_TOLERANCE_SECONDS;
    const exact = sameTitle && sameArtist && durationClose;
    return { candidate, index, exact, durationDiff };
  });
  scored.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.durationDiff !== b.durationDiff) return a.durationDiff < b.durationDiff ? -1 : 1;
    return a.index - b.index;
  });
  const seen = new Set<string>();
  const out: LyricsCandidate[] = [];
  for (const entry of scored) {
    const key = `${normalize(entry.candidate.title)}|${normalize(entry.candidate.artist)}|${normalize(entry.candidate.album ?? "")}|${entry.candidate.durationSeconds ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry.candidate);
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

export async function lookupSong(input: LookupInput): Promise<LookupResult> {
  const watchUrl = youtubeWatchUrl(input.youtubeUrl);
  if (watchUrl === null) throw new Error("bad_request: that is not a YouTube watch link");
  const video = await input.videoInfo(watchUrl, { signal: input.signal });
  const identified = await input.identify(video, { signal: input.signal });
  const song: SongIdentity = {
    title: identified.title,
    artist: identified.artist,
    album: identified.album,
    durationSeconds:
      identified.durationSeconds ?? (Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : null),
  };
  const query: LyricsQuery = {
    title: song.title,
    artist: song.artist,
    album: song.album,
    durationSeconds: song.durationSeconds,
  };

  const candidates: LyricsCandidate[] = [];
  for (const source of input.sources) {
    try {
      const found = await source.search(query, { signal: input.signal });
      candidates.push(...found);
      if (found.length > 0) break;
    } catch (error) {
      if (input.signal.aborted) throw error;
      input.log(`lookup: ${source.name} failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  let remainingChecks: number | null = null;
  const videoId = youtubeVideoId(input.youtubeUrl);
  if (input.checkConfig.enabled && input.attempts !== undefined && videoId !== null) {
    try {
      const state = await input.attempts.state(videoId);
      remainingChecks = Math.max(0, input.checkConfig.maxAttempts - state.used);
    } catch (error) {
      input.log(`lookup: attempts state failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  const lyricsError: ErrorCode | undefined = candidates.length === 0 ? "lyrics_unavailable" : undefined;
  return {
    youtubeUrl: watchUrl,
    video: {
      title: video.title,
      uploader: video.uploader,
      durationSeconds: video.duration,
    },
    song,
    candidates: rank(query, candidates),
    ...(lyricsError === undefined ? {} : { lyricsError }),
    remainingChecks,
  };
}
