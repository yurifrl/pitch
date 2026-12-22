/**
 * LRCLIB: free lyrics lookup, a descriptive User-Agent required and 429 with
 * Retry-After possible. Records without real lyrics or marked instrumental are
 * skipped.
 */

import type { LyricsCandidate } from "@shared/contract";
import { numberField, record, stringField } from "../timing/json";
import type { FetchLike } from "../timing/types";

export interface LyricsQuery {
  readonly title: string;
  readonly artist: string;
  readonly album?: string | null;
  readonly durationSeconds?: number | null;
}

export class LyricsRateLimitError extends Error {
  readonly retryAfterMs: number | null;

  constructor(message: string, retryAfterMs: number | null) {
    super(message);
    this.name = "LyricsRateLimitError";
    this.retryAfterMs = retryAfterMs;
  }
}

export interface LrclibOptions {
  readonly fetch: FetchLike;
  readonly userAgent: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

const REQUEST_TIMEOUT_MS = 10_000;

function stripSynced(synced: string): string {
  return synced
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, "").trim())
    .filter((line) => line !== "")
    .join("\n");
}

function retryAfterMs(response: Response): number | null {
  const value = response.headers.get("retry-after");
  if (value === null) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

async function requestJson(url: string, options: LrclibOptions): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await options.fetch(url, {
      headers: { "User-Agent": options.userAgent, Accept: "application/json" },
      signal: withTimeout(options.signal, options.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new Error(`lrclib request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status === 429) {
    throw new LyricsRateLimitError("lrclib rate limit reached", retryAfterMs(response));
  }
  if (response.status === 404) return { status: 404, body: null };
  if (!response.ok) throw new Error(`lrclib answered HTTP ${response.status}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("lrclib answered with invalid JSON");
  }
  return { status: response.status, body };
}

function candidateOf(item: Record<string, unknown>, index: number): LyricsCandidate | null {
  if (item["instrumental"] === true) return null;
  const plain = stringField(item, ["plainLyrics"]);
  const synced = stringField(item, ["syncedLyrics"]);
  const lyrics = plain !== null && plain.trim() !== "" ? plain.trim() : synced !== null ? stripSynced(synced) : "";
  if (lyrics === "") return null;
  const title = stringField(item, ["trackName", "title"])?.trim() ?? "";
  const artist = stringField(item, ["artistName", "artist"])?.trim() ?? "";
  if (title === "" || artist === "") return null;
  const album = stringField(item, ["albumName", "album"]);
  const duration = numberField(item, ["duration"]);
  const id = numberField(item, ["id"]);
  return {
    id: `lrclib:${id === null ? `${title}-${artist}-${index}` : id}`,
    source: "lrclib",
    title,
    artist,
    album: album === null || album.trim() === "" ? null : album.trim(),
    durationSeconds: duration === null ? null : duration,
    lyrics,
  };
}

/** Search LRCLIB, trying the exact signature endpoint first when album and duration are known. */
export async function searchLrclib(query: LyricsQuery, options: LrclibOptions): Promise<LyricsCandidate[]> {
  const duration = query.durationSeconds;
  if (query.album !== undefined && query.album !== null && query.album.trim() !== "" && duration !== undefined && duration !== null) {
    const exact = new URLSearchParams({
      track_name: query.title,
      artist_name: query.artist,
      album_name: query.album,
      duration: String(Math.round(duration)),
    });
    const got = await requestJson(`https://lrclib.net/api/get?${exact.toString()}`, options);
    if (got.status === 200) {
      const item = record(got.body);
      const candidate = item === null ? null : candidateOf(item, 0);
      if (candidate !== null) return [candidate];
    }
  }
  const search = new URLSearchParams({ track_name: query.title, artist_name: query.artist });
  if (query.album !== undefined && query.album !== null && query.album.trim() !== "") search.set("album_name", query.album);
  const got = await requestJson(`https://lrclib.net/api/search?${search.toString()}`, options);
  const list = Array.isArray(got.body) ? got.body : [];
  const candidates: LyricsCandidate[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = record(list[index]);
    if (item === null) continue;
    const candidate = candidateOf(item, index);
    if (candidate !== null) candidates.push(candidate);
  }
  return candidates;
}
