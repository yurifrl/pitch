/**
 * Musixmatch fallback, built only when an API key is configured. The matcher
 * endpoint answers with a lyrics body and a track id; anything else is treated
 * as no candidates so LRCLIB remains the primary source.
 */

import type { LyricsCandidate } from "@shared/contract";
import { numberField, record, stringField } from "../timing/json";
import type { FetchLike } from "../timing/types";
import type { LyricsQuery } from "./lrclib";

export interface MusixmatchOptions {
  readonly fetch: FetchLike;
  readonly apiKey: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

const REQUEST_TIMEOUT_MS = 10_000;

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

export async function searchMusixmatch(query: LyricsQuery, options: MusixmatchOptions): Promise<LyricsCandidate[]> {
  const params = new URLSearchParams({
    q_track: query.title,
    q_artist: query.artist,
    apikey: options.apiKey,
    format: "json",
  });
  if (query.album !== undefined && query.album !== null && query.album.trim() !== "") params.set("q_album", query.album);
  let response: Response;
  try {
    response = await options.fetch(`https://api.musixmatch.com/ws/1.1/matcher.lyrics.get?${params.toString()}`, {
      headers: { Accept: "application/json" },
      signal: withTimeout(options.signal, options.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new Error(`musixmatch request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new Error(`musixmatch answered HTTP ${response.status}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("musixmatch answered with invalid JSON");
  }
  const message = record(record(body)?.["message"]);
  const header = record(message?.["header"]);
  const status = numberField(header, ["status_code"]);
  if (status !== 200) return [];
  const lyrics = record(record(message?.["body"])?.["lyrics"]);
  const text = stringField(lyrics, ["lyrics_body"])?.trim() ?? "";
  if (text === "") return [];
  const trackId = numberField(lyrics, ["lyrics_track_id", "track_id"]);
  return [
    {
      id: `musixmatch:${trackId === null ? `${query.title}-${query.artist}` : trackId}`,
      source: "musixmatch",
      title: query.title,
      artist: query.artist,
      album: query.album ?? null,
      durationSeconds: query.durationSeconds ?? null,
      lyrics: text,
    },
  ];
}
