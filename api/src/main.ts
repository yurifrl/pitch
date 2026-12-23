#!/usr/bin/env bun
/**
 * The song server, wired up: this is the only file that reads the environment.
 *
 * A song arrives, yt-dlp fetches it, ElevenLabs times the lyrics with the
 * server's own key, the pitch service measures the line, the piano service (when
 * there is one) plays the song on a piano, and the chart comes out beside a
 * small mp4 and its piano version. Every song is a row in Postgres, so a
 * restart finds them all again; the video and its piano version live on the
 * volume the deployment mounts, one folder per song. Boot reconciles the two:
 * a song left mid-flight by a dead process is failed, and a folder no row
 * claims is deleted.
 *
 * Settings, all of them required unless a default is shown:
 *
 *   DATABASE_URL        the Postgres the songs live in, e.g.
 *                       postgres://pitch:…@pg:5432/pitch. Migrations run at
 *                       boot, before the first request is served
 *   ELEVENLABS_API_KEY  the key every song's lyric timing is paid with; never
 *                       logged, never sent anywhere but ElevenLabs
 *   PITCH_SECRET        the pitch service's own secret, sent as X-Pitch-Secret
 *   PITCH_URL           e.g. http://pitch:8000
 *   PIANO_URL           optional; the piano service, e.g. http://piano:8000.
 *                       With it and PIANO_SECRET every song also gets a piano
 *                       version; without either, songs finish without one and
 *                       the boot log says why
 *   PIANO_SECRET        the piano service's own secret, sent as X-Piano-Secret
 *   ELEVENLABS_URL      default https://api.elevenlabs.io/v1/forced-alignment
 *   OPENROUTER_API_KEY  optional; with it a song may ask for its lyrics to be
 *                       timed by a listening model through OpenRouter instead
 *                       (`timing: "openrouter"`). Never logged, never sent
 *                       anywhere but OpenRouter
 *   OPENROUTER_MODEL    default openai/gpt-6.3-astra; any model there that takes audio
 *   PORT                default 8080
 *   CORS_ORIGINS        default none; comma separated browser origins that may
 *                       call the service, e.g. http://localhost:8081 for the web
 *                       build in development
 *   DATA_DIR            default ./data
 *   MAX_SONG_SECONDS    default 600
 *   MAX_UPLOAD_MB       default 200
 *   MAX_QUEUED          default 3   (how many songs may wait behind the running one)
 *   JOB_TTL_MINUTES     default 1440 (how long a finished song stays on disk)
 *   FETCH_BUDGET_MINUTES  default 15 (download plus the cuts made from it)
 *   TIMING_BUDGET_MINUTES default 6  (one forced-alignment call, or a listening
 *                         model's one call per minute of song)
 *   PITCH_BUDGET_MINUTES  default 10 (one pitch call)
 *   PIANO_BUDGET_MINUTES  default 10 (one piano version, made after its song is
 *                         done: the call, the waits while the service is busy,
 *                         and the mux; past it the song keeps no piano version)
 *   VIDEO_MAX_HEIGHT    default 240
 *   YT_DLP_BIN / FFMPEG_BIN / FFPROBE_BIN   defaults yt-dlp / ffmpeg / ffprobe
 *   YT_DLP_CLIENTS      default default,android,ios,web_safari
 *   LYRICS_USER_AGENT   descriptive User-Agent sent to LRCLIB
 *   MUSIXMATCH_API_KEY  optional; enables the Musixmatch fallback
 *   LYRICS_CHECK_ENABLED default true; false turns the cheap lyrics check off
 *   LYRICS_CHECK_MAX_ATTEMPTS default 3; positive integer per video
 *   LYRICS_CHECK_MODEL  optional; default OPENROUTER_MODEL
 *   LYRICS_CHECK_TIMEOUT_SECONDS default 45
 *   LYRICS_LOOKUP_TIMEOUT_SECONDS default 30
 *   YOUTUBE_API_KEY     optional; enables YouTube video search in the app
 */

import { mkdir } from "node:fs/promises";
import { pianoClient, type PianoClient } from "./clients/piano";
import { pitchClient } from "./clients/pitch";
import { elevenLabsTimer } from "./timing/elevenlabs";
import { openRouterTimer } from "./timing/openrouter";
import { UPLOAD_SLACK_BYTES, createApp, type LookupFn, type YouTubeSearchFn } from "./app";
import { DEFAULT_MAX_UPLOAD_MB, UPLOAD_MB_BYTES } from "@shared/contract";
import { diskStore } from "./files";
import { createJobs, type Limits } from "./jobs";
import { audioCutter, pianoMuxer, songFetcher, videoInfo } from "./media";
import { closePool, configureDb, getPool } from "./core/db";
import { runMigrations } from "./core/migrate";
import { pgSongs } from "./songs";
import { pgLyricsAttempts } from "./lyrics/attempts";
import { createLyricsChecker } from "./lyrics/check";
import { identifySong } from "./lyrics/identify";
import { searchLrclib } from "./lyrics/lrclib";
import { searchMusixmatch } from "./lyrics/musixmatch";
import { lookupSong, type LyricsSource } from "./lyrics/lookup";
import { searchYouTube } from "./youtube/search";
import type { FetchLike } from "./timing/types";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (value === undefined || value === "") throw new ConfigError(`${name} is not set; the service cannot run without it`);
  return value;
}

/** A setting that may be absent: unset and blank are the same. */
function optional(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

function number(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new ConfigError(`${name} must be a positive number, not ${JSON.stringify(raw)}`);
  return value;
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`${name} must be a positive integer, not ${JSON.stringify(raw)}`);
  }
  return value;
}

function booleanSetting(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  if (raw === "true" || raw === "1" || raw === "yes" || raw === "on") return true;
  if (raw === "false" || raw === "0" || raw === "no" || raw === "off") return false;
  throw new ConfigError(`${name} must be true or false, not ${JSON.stringify(raw)}`);
}

/** `CORS_ORIGINS`, each checked to be an origin exactly as a browser sends it. */
function origins(name: string): string[] {
  const raw = process.env[name]?.trim() ?? "";
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "")
    .map((origin) => {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        throw new ConfigError(`${name} holds ${JSON.stringify(origin)}, which is not an origin like http://localhost:8081`);
      }
      if (parsed.origin !== origin) {
        throw new ConfigError(`${name} holds ${JSON.stringify(origin)}; write it as the browser sends it: ${parsed.origin}`);
      }
      return origin;
    });
}

function log(line: string): void {
  process.stdout.write(`${new Date().toISOString()} ${line}\n`);
}

/** The database, host and name only: a connection string also holds a password. */
function databaseLabel(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    return `${url.host}${url.pathname}`;
  } catch {
    return "postgres";
  }
}

/**
 * Whether the server turned a body away for its size.
 *
 * Bun raises `BodyTooLargeError` from `maxRequestBodySize`; the code and the
 * message are checked as well, because the name is not written down anywhere.
 */
function oversizedBody(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, code, message } = error as { name?: unknown; code?: unknown; message?: unknown };
  return (
    name === "BodyTooLargeError" ||
    code === "ERR_BODY_TOO_LARGE" ||
    (typeof message === "string" && /body.{0,20}(larger|too large)/i.test(message))
  );
}

async function main(): Promise<void> {
  const databaseUrl = required("DATABASE_URL");
  const pitchSecret = required("PITCH_SECRET");
  const pitchUrl = required("PITCH_URL");
  const elevenLabsKey = required("ELEVENLABS_API_KEY");
  const dataDir = process.env["DATA_DIR"]?.trim() || "data";
  const port = number("PORT", 8080);
  const corsOrigins = origins("CORS_ORIGINS");
  const limits: Limits = {
    maxSeconds: number("MAX_SONG_SECONDS", 600),
    maxUploadBytes: number("MAX_UPLOAD_MB", DEFAULT_MAX_UPLOAD_MB) * UPLOAD_MB_BYTES,
    maxQueued: number("MAX_QUEUED", 3),
    ttlMs: number("JOB_TTL_MINUTES", 1440) * 60_000,
    fetchBudgetMs: number("FETCH_BUDGET_MINUTES", 15) * 60_000,
    timingBudgetMs: number("TIMING_BUDGET_MINUTES", 6) * 60_000,
    pitchBudgetMs: number("PITCH_BUDGET_MINUTES", 10) * 60_000,
    pianoBudgetMs: number("PIANO_BUDGET_MINUTES", 10) * 60_000,
    // A cover takes minutes, so asking a busy piano service again any sooner
    // only adds refusals to its log.
    pianoRetryMs: 15_000,
    lyricsCheckBudgetMs: number("LYRICS_CHECK_TIMEOUT_SECONDS", 45) * 1000,
  };
  const lyricsLookupTimeoutMs = number("LYRICS_LOOKUP_TIMEOUT_SECONDS", 30) * 1000;
  const lyricsCheckMaxAttempts = positiveInteger("LYRICS_CHECK_MAX_ATTEMPTS", 3);
  const lyricsCheckEnabled = booleanSetting("LYRICS_CHECK_ENABLED", true);
  const pianoUrl = optional("PIANO_URL");
  const pianoSecret = optional("PIANO_SECRET");
  const piano: PianoClient | undefined =
    pianoUrl === undefined || pianoSecret === undefined ? undefined : pianoClient({ baseUrl: pianoUrl, secret: pianoSecret });
  const elevenLabsUrl = optional("ELEVENLABS_URL");
  const openRouterKey = optional("OPENROUTER_API_KEY");
  const openRouterModel = optional("OPENROUTER_MODEL");
  const lyricsCheckModel = optional("LYRICS_CHECK_MODEL") ?? openRouterModel;
  const lyricsUserAgent = optional("LYRICS_USER_AGENT") ?? "Pitch/1.0 (+https://github.com/yurifrl/pitch)";
  const musixmatchKey = optional("MUSIXMATCH_API_KEY");
  const youtubeKey = optional("YOUTUBE_API_KEY");
  if (youtubeKey === undefined) log("boot: YouTube search is off (YOUTUBE_API_KEY is not set)");
  const clients = (process.env["YT_DLP_CLIENTS"]?.trim() || "default,android,ios,web_safari")
    .split(",")
    .map((client) => client.trim())
    .filter((client) => client !== "");

  // ffmpeg and ffprobe, as every port that runs them is told where they are.
  const tools = {
    ...(process.env["FFMPEG_BIN"] === undefined ? {} : { ffmpeg: process.env["FFMPEG_BIN"] }),
    ...(process.env["FFPROBE_BIN"] === undefined ? {} : { ffprobe: process.env["FFPROBE_BIN"] }),
  };

  await mkdir(dataDir, { recursive: true });

  configureDb({ connectionString: databaseUrl });
  const pool = getPool();
  await runMigrations(pool, log);
  const songs = pgSongs(pool);
  const lyricsAttempts = pgLyricsAttempts(pool);
  const httpFetch: FetchLike = (input, init) => fetch(input, init);
  const cutter = audioCutter(tools);
  const lyricsCheck =
    lyricsCheckEnabled && openRouterKey !== undefined
      ? createLyricsChecker({
          apiKey: openRouterKey,
          cutter,
          ...(lyricsCheckModel === undefined ? {} : { model: lyricsCheckModel }),
          fetch: httpFetch,
        })
      : undefined;
  if (!lyricsCheckEnabled) log("boot: the lyrics check is off (LYRICS_CHECK_ENABLED=false)");
  else if (openRouterKey === undefined) log("boot: the lyrics check is off (OPENROUTER_API_KEY is not set)");
  const lyricsSources: LyricsSource[] = [
    {
      name: "lrclib",
      search: (query, { signal }) =>
        searchLrclib(query, { fetch: httpFetch, userAgent: lyricsUserAgent, signal }),
    },
    ...(musixmatchKey === undefined
      ? []
      : [
          {
            name: "musixmatch" as const,
            search: (query: Parameters<LyricsSource["search"]>[0], { signal }: { signal: AbortSignal }) =>
              searchMusixmatch(query, { fetch: httpFetch, apiKey: musixmatchKey, signal }),
          },
        ]),
  ];
  const lookup: LookupFn = (youtubeUrl, { signal }) =>
    lookupSong({
      youtubeUrl,
      videoInfo: videoInfo({
        ...(process.env["YT_DLP_BIN"] === undefined ? {} : { ytDlp: process.env["YT_DLP_BIN"] }),
        clients,
        log,
      }),
      identify: (video, options) =>
        identifySong(video, {
          fetch: httpFetch,
          ...(openRouterKey === undefined ? {} : { apiKey: openRouterKey }),
          ...(lyricsCheckModel === undefined ? {} : { model: lyricsCheckModel }),
          signal: options.signal,
          log,
        }),
      sources: lyricsSources,
      attempts: lyricsAttempts,
      checkConfig: { enabled: lyricsCheck !== undefined, maxAttempts: lyricsCheckMaxAttempts },
      log,
      signal,
    });

  const youtubeSearch: YouTubeSearchFn | undefined =
    youtubeKey === undefined
      ? undefined
      : (query, { signal }) => searchYouTube(query, { apiKey: youtubeKey, fetch: httpFetch, signal });

  const store = diskStore(dataDir);
  // The one word on a missing piano service: every song after this finishes
  // without a piano version, and no job logs it again.
  if (piano === undefined) {
    const unset = [pianoUrl === undefined ? "PIANO_URL" : null, pianoSecret === undefined ? "PIANO_SECRET" : null].filter((name) => name !== null);
    log(`boot: the piano is off, ${unset.join(" and ")} ${unset.length === 1 ? "is" : "are"} not set; songs finish without a piano version`);
  }
  const jobs = createJobs({
    fetchSong: songFetcher({
      maxSeconds: limits.maxSeconds,
      maxBytes: limits.maxUploadBytes,
      ...(process.env["YT_DLP_BIN"] === undefined ? {} : { ytDlp: process.env["YT_DLP_BIN"] }),
      ...tools,
      clients,
      maxHeight: number("VIDEO_MAX_HEIGHT", 240),
      log,
    }),
    timers: {
      elevenlabs: elevenLabsTimer({ apiKey: elevenLabsKey, ...(elevenLabsUrl === undefined ? {} : { url: elevenLabsUrl }) }),
      ...(openRouterKey === undefined
        ? {}
        : {
            openrouter: openRouterTimer({
              apiKey: openRouterKey,
              cut: cutter,
              ...(openRouterModel === undefined ? {} : { model: openRouterModel }),
            }),
          }),
    },
    pitch: pitchClient({ baseUrl: pitchUrl, secret: pitchSecret }),
    ...(piano === undefined ? {} : { piano }),
    muxPiano: pianoMuxer(tools),
    store,
    songs,
    now: () => Date.now(),
    log,
    http: httpFetch,
    limits,
    lyricsAttempts,
    lyricsCheckMaxAttempts,
    ...(lyricsCheck === undefined ? {} : { lyricsCheck }),
  });

  // The rows and the volume are put back in step before the first request:
  // whatever a killed process left mid-flight is failed, and no folder or row
  // is left that the other side cannot account for.
  const recovered = await jobs.recover();
  if (recovered.interrupted > 0) log(`boot: failed the ${recovered.interrupted} songs a previous process left mid-flight`);
  if (recovered.strays > 0) log(`boot: dropped the ${recovered.strays} folders no song claims`);
  if (recovered.lost > 0) log(`boot: forgot the ${recovered.lost} songs whose files are gone`);
  if (recovered.pianosResumed > 0) log(`boot: resumed the ${recovered.pianosResumed} piano versions a previous process left coming`);
  if (recovered.pianosDropped > 0) log(`boot: gave up on the ${recovered.pianosDropped} piano versions whose song's files are gone`);

  const app = createApp({
    jobs,
    store,
    maxUploadBytes: limits.maxUploadBytes,
    corsOrigins,
    log,
    lookup,
    lookupTimeoutMs: lyricsLookupTimeoutMs,
    ...(youtubeSearch === undefined ? {} : { youtubeSearch }),
    lyricsCheck: { enabled: lyricsCheck !== undefined, maxAttempts: lyricsCheckMaxAttempts },
    lyricsAttempts,
  });

  // Expired songs are cleared on a timer as well as when they are read, so a
  // phone that never asks again does not keep a song past its ttl.
  const sweep = setInterval(() => {
    void jobs.prune().catch((error: unknown) => log(`prune failed: ${String(error)}`));
    void lyricsAttempts
      .prune(new Date(Date.now() - limits.ttlMs))
      .catch((error: unknown) => log(`attempt prune failed: ${String(error)}`));
  }, 60_000);
  sweep.unref();

  const server = Bun.serve({
    port,
    fetch: app.fetch,
    // The server turns away a body larger than the upload plus the form's own
    // overhead before the app ever sees it, and answers in the same JSON shape
    // as every other refusal rather than with Bun's error page.
    maxRequestBodySize: limits.maxUploadBytes + UPLOAD_SLACK_BYTES,
    error(error) {
      if (oversizedBody(error)) {
        log("refused a body larger than the upload limit");
        return Response.json(
          { error: { code: "bad_request", message: "the upload is larger than this service accepts" } },
          { status: 413 },
        );
      }
      log(`unhandled: ${error instanceof Error ? error.message : String(error)}`);
      return Response.json(
        { error: { code: "internal", message: "the service could not handle that request" } },
        { status: 500 },
      );
    },
    // A song is a few hundred megabytes in the worst case; the default ten
    // second idle timeout would cut a slow upload off mid-body.
    idleTimeout: 120,
  });
  log(
    `song server listening on ${server.port}, songs in ${databaseLabel(databaseUrl)}, timing by ${jobs.timings.join(" or ")}, piano ${jobs.piano ? `from ${pianoUrl}` : "off"}, data in ${dataDir}${corsOrigins.length === 0 ? "" : `, CORS for ${corsOrigins.join(" ")}`}`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    // A boot that got as far as the pool leaves open sockets behind, and an
    // open socket keeps the process alive: let go of them, so a start that
    // failed is a process that stops.
    await closePool();
  }
}
