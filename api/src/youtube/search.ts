/**
 * YouTube video search through the Data API v3. The key stays in the request's
 * query string and never appears in an error or a log line.
 *
 * `search.list` returns titles and channels but no lengths, so a second
 * `videos.list` call fills the durations in. A failure in that second call
 * keeps the search results and leaves their lengths unknown.
 */

import { isYouTubeVideoId, type YouTubeSearchResult } from "@shared/contract";
import { arrayField, record, stringField } from "../timing/json";
import type { FetchLike } from "../timing/types";

export interface YouTubeSearchOptions {
  readonly apiKey: string;
  readonly fetch: FetchLike;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** Overridden only by tests. */
  readonly endpoint?: string;
  /** Overridden only by tests. */
  readonly videosEndpoint?: string;
}

export class YouTubeSearchError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "YouTubeSearchError";
    this.status = status;
  }
}

const SEARCH_ENDPOINT = "https://www.googleapis.com/youtube/v3/search";
const VIDEOS_ENDPOINT = "https://www.googleapis.com/youtube/v3/videos";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_QUERY_LENGTH = 200;
const MAX_RESULTS = 8;

/**
 * Reads YouTube's ISO 8601 video length (`PT4M13S`, `PT1H2M3S`) as seconds.
 * Live streams and unknown lengths come back null rather than zero.
 */
export function parseIsoDuration(value: string): number | null {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
  if (match === null) return null;
  const [, days, hours, minutes, seconds] = match;
  const total =
    Number(days ?? 0) * 86_400 +
    Number(hours ?? 0) * 3_600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0);
  return Number.isFinite(total) && total > 0 ? total : null;
}

function thumbnailUrl(snippet: Record<string, unknown> | null): string | null {
  const thumbnails = record(snippet?.["thumbnails"]);
  if (thumbnails === null) return null;
  for (const name of ["maxres", "standard", "high", "medium", "default"]) {
    const url = stringField(record(thumbnails[name]), ["url"]);
    if (url !== null && (url.startsWith("https://") || url.startsWith("http://"))) return url;
  }
  return null;
}

function toResult(raw: unknown): YouTubeSearchResult | null {
  const item = record(raw);
  if (item === null) return null;
  const id = record(item["id"]);
  const videoId = stringField(id, ["videoId"]);
  if (videoId === null || !isYouTubeVideoId(videoId)) return null;
  const snippet = record(item["snippet"]);
  const title = stringField(snippet, ["title"]);
  if (title === null || title.trim() === "") return null;
  const channel = stringField(snippet, ["channelTitle"]) ?? "";
  return {
    videoId,
    title: title.trim(),
    channel: channel.trim(),
    durationSeconds: null,
    thumbnailUrl: thumbnailUrl(snippet),
  };
}

function searchUrl(query: string, apiKey: string, endpoint: string): string {
  const url = new URL(endpoint);
  url.searchParams.set("part", "snippet");
  url.searchParams.set("type", "video");
  url.searchParams.set("maxResults", String(MAX_RESULTS));
  url.searchParams.set("safeSearch", "none");
  url.searchParams.set("q", query);
  url.searchParams.set("key", apiKey);
  return url.toString();
}

function videosUrl(ids: readonly string[], apiKey: string, endpoint: string): string {
  const url = new URL(endpoint);
  url.searchParams.set("part", "contentDetails");
  url.searchParams.set("id", ids.join(","));
  url.searchParams.set("key", apiKey);
  return url.toString();
}

function abortMessage(options: YouTubeSearchOptions): never {
  if (options.signal?.aborted === true && options.signal.reason !== undefined) throw options.signal.reason;
  throw new YouTubeSearchError("YouTube search timed out");
}

function networkFailure(error: unknown, options: YouTubeSearchOptions): never {
  if (options.signal?.aborted === true) throw error;
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    abortMessage(options);
  }
  throw new YouTubeSearchError("YouTube search could not be reached");
}

async function fetchJson(
  fetch: FetchLike,
  url: string,
  signal: AbortSignal,
  options: YouTubeSearchOptions,
  what: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: "application/json" }, signal });
  } catch (error) {
    networkFailure(error, options);
  }
  if (!response.ok) throw new YouTubeSearchError(`${what} answered HTTP ${response.status}`, response.status);
  try {
    return await response.json();
  } catch {
    throw new YouTubeSearchError(`${what} answered with invalid JSON`);
  }
}

/**
 * Searches YouTube for videos matching a free-text query. Refuses an empty or
 * oversized query before touching the network.
 */
export async function searchYouTube(query: string, options: YouTubeSearchOptions): Promise<readonly YouTubeSearchResult[]> {
  const trimmed = query.trim();
  if (trimmed === "") throw new YouTubeSearchError("the search query is empty");
  if (trimmed.length > MAX_QUERY_LENGTH) throw new YouTubeSearchError("the search query is too long");

  const timeout = AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);

  const body = await fetchJson(
    options.fetch,
    searchUrl(trimmed, options.apiKey, options.endpoint ?? SEARCH_ENDPOINT),
    signal,
    options,
    "YouTube search",
  );
  const items = arrayField(record(body), ["items"]);
  if (items === null) throw new YouTubeSearchError("YouTube search answered with an unknown shape");

  const results: YouTubeSearchResult[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const result = toResult(item);
    if (result === null || seen.has(result.videoId)) continue;
    seen.add(result.videoId);
    results.push(result);
  }
  if (results.length === 0) return results;

  try {
    const details = await fetchJson(
      options.fetch,
      videosUrl(results.map((result) => result.videoId), options.apiKey, options.videosEndpoint ?? VIDEOS_ENDPOINT),
      signal,
      options,
      "YouTube videos",
    );
    const durations = new Map<string, number | null>();
    for (const raw of arrayField(record(details), ["items"]) ?? []) {
      const item = record(raw);
      const id = stringField(item, ["id"]);
      if (id === null) continue;
      const duration = stringField(record(item?.["contentDetails"]), ["duration"]);
      durations.set(id, duration === null ? null : parseIsoDuration(duration));
    }
    return results.map((result) => ({
      ...result,
      durationSeconds: durations.get(result.videoId) ?? null,
    }));
  } catch (error) {
    if (options.signal?.aborted === true) throw error;
    return results;
  }
}
