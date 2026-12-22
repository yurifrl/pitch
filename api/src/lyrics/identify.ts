/**
 * Turns YouTube metadata into the song's title and artist. The cheap model is
 * asked for strict JSON; when no key is configured or the call fails, a
 * deterministic split of the video title keeps lookup usable.
 */

import type { SongIdentity } from "@shared/contract";
import { OPENROUTER_MODEL, OpenRouterError, openRouterChat } from "../openrouter/client";
import { record, stringField } from "../timing/json";
import type { FetchLike } from "../timing/types";

export interface IdentifyVideo {
  readonly title: string;
  readonly uploader: string | null;
  readonly duration: number;
  readonly description: string;
}

export interface IdentifyOptions {
  readonly fetch: FetchLike;
  readonly apiKey?: string;
  readonly model?: string;
  readonly signal?: AbortSignal;
  readonly log?: (line: string) => void;
}

const ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "artist", "album", "confidence"],
  properties: {
    title: { type: "string" },
    artist: { type: "string" },
    album: { type: ["string", "null"] },
    confidence: { type: "string", enum: ["high", "low"] },
  },
} as const;

/** The fallback split: "Artist - Title", otherwise the video title and uploader. */
export function fallbackIdentity(video: IdentifyVideo): SongIdentity {
  const cleaned = video.title.replace(/\s+/g, " ").trim();
  const split = cleaned.split(/\s+[-–—]\s+/);
  if (split.length >= 2 && split[0]!.trim() !== "" && split.slice(1).join(" - ").trim() !== "") {
    return {
      title: split.slice(1).join(" - ").trim(),
      artist: split[0]!.trim(),
      album: null,
      durationSeconds: Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : null,
    };
  }
  return {
    title: cleaned === "" ? "Sem título" : cleaned,
    artist: video.uploader?.trim() ?? "",
    album: null,
    durationSeconds: Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : null,
  };
}

function identifyPrompt(video: IdentifyVideo): string {
  const description = video.description.slice(0, 800);
  return [
    "Identify the song in this YouTube video from its metadata.",
    'Ignore words like "Official Video", "Lyrics", "Remix" only when they are not part of the song title; preserve featured artists when clear.',
    "Return the song title and artist; use null for album when unknown. Use confidence high only when the metadata clearly names one song.",
    "",
    `Video title: ${video.title}`,
    `Uploader/channel: ${video.uploader ?? "(unknown)"}`,
    `Duration: ${Math.round(video.duration)} seconds`,
    `Description (first 800 characters): ${description}`,
  ].join("\n");
}

export async function identifySong(video: IdentifyVideo, options: IdentifyOptions): Promise<SongIdentity> {
  const fallback = fallbackIdentity(video);
  if (options.apiKey === undefined || options.apiKey.trim() === "") {
    options.log?.("identify: no OpenRouter key; using the video title fallback");
    return fallback;
  }
  try {
    const answer = await openRouterChat({
      apiKey: options.apiKey,
      model: options.model ?? OPENROUTER_MODEL,
      fetch: options.fetch,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      messages: [
        { role: "system", content: "You extract song metadata from video metadata and answer with JSON only." },
        { role: "user", content: identifyPrompt(video) },
      ],
      responseFormat: { type: "json_schema", json_schema: { name: "song_identity", strict: true, schema: ANSWER_SCHEMA } },
      maxTokens: 200,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(answer.content);
    } catch {
      throw new OpenRouterError("invalid", "identify answer is not JSON");
    }
    const object = record(parsed);
    const title = stringField(object, ["title"])?.trim() ?? "";
    const artist = stringField(object, ["artist"])?.trim() ?? "";
    if (title === "" || artist === "") throw new OpenRouterError("invalid", "identify answer lacked a title or artist");
    const album = stringField(object, ["album"]);
    return {
      title,
      artist,
      album: album === null || album.trim() === "" ? null : album.trim(),
      durationSeconds: fallback.durationSeconds,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    options.log?.(`identify: failed (${error instanceof Error ? error.message : String(error)}); using the video title fallback`);
    return fallback;
  }
}
