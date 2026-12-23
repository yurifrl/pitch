/**
 * The HTTP face of the song server.
 *
 * Three shapes of request: a song goes in as JSON (a link) or as a multipart
 * upload, a job's state and files (the chart, the video and its piano version)
 * come out, and a delete stops one. The phone
 * sends no credential at all: the server spends its own ElevenLabs key, from
 * its environment, and nothing gates a request — what keeps strangers out is
 * that the service is reachable only on a private network (the README says
 * which). The request log holds the method, the path and the status — never a
 * header.
 */

import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { JOB_ID_HEADER, isJobId, isTimingService, newJobId, uploadMegabytes, youtubeVideoId, youtubeWatchUrl, type LookupResult, type TimingService, type YouTubeSearchResult } from "@shared/contract";
import { QueueFullError, SongError, type ByteRange, type ErrorCode, type FileStore, type Jobs, type NewSong } from "./jobs";
import type { LyricsAttempts } from "./lyrics/attempts";
import { YouTubeSearchError } from "./youtube/search";

/**
 * Room over the upload cap for the form's own overhead: the server refuses a
 * body above limit + this, and the app refuses a file above limit.
 */
export const UPLOAD_SLACK_BYTES = 1_048_576;

/** Lyrics longer than this are not a song's lyrics. */
const LYRICS_LIMIT = 20_000;

/** A request the app can fix, answered in the same shape as a job failure. */
export class RequestError extends Error {
  readonly status: 400 | 413 | 415 | 429 | 502 | 503;
  readonly code: ErrorCode;
  readonly remainingChecks: number | undefined;

  constructor(status: 400 | 413 | 415 | 429 | 502 | 503, code: ErrorCode, message: string, remainingChecks?: number) {
    super(message);
    this.name = "RequestError";
    this.status = status;
    this.code = code;
    this.remainingChecks = remainingChecks;
  }
}

/** The lookup port the route calls: metadata, identity, and lyrics candidates. */
export type LookupFn = (youtubeUrl: string, options: { signal: AbortSignal }) => Promise<LookupResult>;

/** The search port the route calls; absent, YouTube search is off. */
export type YouTubeSearchFn = (query: string, options: { signal: AbortSignal }) => Promise<readonly YouTubeSearchResult[]>;

export interface LyricsCheckConfig {
  readonly enabled: boolean;
  readonly maxAttempts: number;
}

export interface AppDeps {
  readonly jobs: Jobs;
  readonly store: FileStore;
  /** Longest upload accepted, mirrored from the job limits. */
  readonly maxUploadBytes: number;
  /**
   * Browser origins allowed to call the service (`CORS_ORIGINS`): the web build
   * in local development. Empty, the default, answers no browser at all.
   */
  readonly corsOrigins?: readonly string[];
  readonly log: (line: string) => void;
  /** The lookup port; absent, `POST /songs/lookup` answers 500. */
  readonly lookup?: LookupFn;
  /** The YouTube search port; absent, `GET /youtube/search` answers 503. */
  readonly youtubeSearch?: YouTubeSearchFn;
  /** Total budget for one search; default 10 s. */
  readonly youtubeSearchTimeoutMs?: number;
  /** Total budget for one lookup; default 30 s. */
  readonly lookupTimeoutMs?: number;
  /** The cheap check's configuration; absent or disabled, no precheck runs. */
  readonly lyricsCheck?: LyricsCheckConfig;
  /** The check attempt store; absent, no precheck runs. */
  readonly lyricsAttempts?: LyricsAttempts;
}

/** A single `bytes=` range, resolved against the file's size. */
export function parseRange(header: string, size: number): ByteRange | null {
  if (size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return null;
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return null;
  if (first === "") {
    // A suffix range: `bytes=-500` is the last 500 bytes.
    const length = Number(last);
    if (!Number.isSafeInteger(length) || length <= 0) return null;
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return null;
  const wanted = last === "" ? size - 1 : Number(last);
  if (!Number.isSafeInteger(wanted) || wanted < start) return null;
  return { start, end: Math.min(wanted, size - 1) };
}

function songFrom(json: unknown): NewSong {
  if (typeof json !== "object" || json === null) {
    throw new RequestError(400, "bad_request", "send a JSON object, or a multipart form");
  }
  const fields = json as Record<string, unknown>;
  const link = fields["youtubeUrl"];
  if (typeof link !== "string" || link.trim() === "") {
    throw new RequestError(400, "youtube_unavailable", "send the YouTube link in `youtubeUrl`");
  }
  const watch = youtubeWatchUrl(link);
  if (watch === null) {
    throw new RequestError(400, "youtube_unavailable", "that is not a YouTube watch link");
  }
  const common = commonFields(fields);
  return {
    youtubeUrl: watch,
    ...common,
    ...(fields["lyricsCheckOverride"] === true ? { lyricsCheckOverride: true } : {}),
  };
}

/** The fields both shapes share, checked the same way. */
function commonFields(fields: Record<string, unknown>): Pick<NewSong, "lyrics" | "language" | "title" | "artist" | "timing"> {
  const lyrics = fields["lyrics"];
  if (typeof lyrics !== "string" || lyrics.trim() === "") {
    throw new RequestError(400, "bad_request", "send the lyrics in `lyrics`");
  }
  if (lyrics.length > LYRICS_LIMIT) throw new RequestError(413, "bad_request", `the lyrics are longer than ${LYRICS_LIMIT} characters`);
  const language = fields["language"];
  const title = fields["title"];
  const artist = fields["artist"];
  const timing = fields["timing"];
  if (timing !== undefined && timing !== "" && !isTimingService(timing)) {
    throw new RequestError(400, "bad_request", "`timing` is not a timing service this server knows");
  }
  return {
    lyrics,
    ...(isTimingService(timing) ? { timing } : {}),
    ...(typeof language === "string" && language.trim() !== "" ? { language: language.trim() } : {}),
    ...(typeof title === "string" && title.trim() !== "" ? { title: title.trim().slice(0, 200) } : {}),
    ...(typeof artist === "string" && artist.trim() !== "" ? { artist: artist.trim().slice(0, 200) } : {}),
  };
}

function textField(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    const started = Date.now();
    await next();
    // Path only: a query string is caller-controlled, a header may hold a key.
    deps.log(`${c.req.method} ${c.req.path} ${c.res.status} ${Date.now() - started}ms`);
  });

  // CORS for the listed origins only. Any other origin, or none, passes by
  // untouched: no Access-Control header at all, and a preflight from it is a
  // plain 404, so a browser on another page cannot read an answer.
  const origins = new Set(deps.corsOrigins ?? []);
  const allowCors = cors({
    origin: [...origins],
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Range", JOB_ID_HEADER],
    exposeHeaders: ["Content-Range", "Accept-Ranges", "Content-Length"],
    maxAge: 600,
  });
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    if (origin !== undefined && origins.has(origin)) return allowCors(c, next);
    await next();
  });

  // The service's own liveness, for the kubelet's probe and the app's "Testar".
  // `timing` is what a song may ask for on this server: the app offers no more.
  // `piano` says whether this server has a piano service configured, so
  // whether a song can come back with `files.piano` at all. It says nothing of
  // whether that service is up: a song finds that out, and loses only its piano.
  app.get("/health", (c) =>
    c.json({
      status: "ok",
      timing: deps.jobs.timings,
      piano: deps.jobs.piano,
      ...(deps.lyricsCheck === undefined
        ? {}
        : { lyricsCheck: { enabled: deps.lyricsCheck.enabled, maxAttempts: deps.lyricsCheck.maxAttempts } }),
      ...(deps.youtubeSearch === undefined ? {} : { youtubeSearch: true }),
    }),
  );

  // Video search through YouTube's Data API. The key lives on the server; the
  // phone only sends the words. Off when no key is configured.
  app.get("/youtube/search", async (c) => {
    if (deps.youtubeSearch === undefined) {
      throw new RequestError(503, "youtube_unavailable", "YouTube search is not configured on this server");
    }
    const query = (c.req.query("q") ?? "").trim();
    if (query === "" || query.length > 200) {
      throw new RequestError(400, "bad_request", "send a search query in `q`");
    }
    try {
      const results = await deps.youtubeSearch(query, {
        signal: AbortSignal.timeout(deps.youtubeSearchTimeoutMs ?? 10_000),
      });
      return c.json({ results });
    } catch (error) {
      const aborted = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
      if (error instanceof YouTubeSearchError || aborted) {
        deps.log(`youtube search: ${error instanceof Error ? error.message : "aborted"}`);
        throw new RequestError(502, "youtube_unavailable", "YouTube search is unavailable right now");
      }
      throw error;
    }
  });

  // Metadata, identity, and lyrics candidates for a pasted link. Lyric provider
  // failures come back as 200 with an empty list and `lyricsError`; only the
  // link and YouTube failures refuse the request itself.
  app.post("/songs/lookup", async (c) => {
    const body = await jsonBody(c);
    if (typeof body !== "object" || body === null) {
      throw new RequestError(400, "bad_request", "send a JSON object with `youtubeUrl`");
    }
    const link = (body as Record<string, unknown>)["youtubeUrl"];
    if (typeof link !== "string" || youtubeWatchUrl(link) === null) {
      throw new RequestError(400, "bad_request", "that is not a YouTube watch link");
    }
    if (deps.lookup === undefined) throw new Error("lookup is not configured on this server");
    try {
      const result = await deps.lookup(link, { signal: AbortSignal.timeout(deps.lookupTimeoutMs ?? 30_000) });
      return c.json(result);
    } catch (error) {
      if (error instanceof SongError) {
        if (error.code === "youtube_unavailable" || error.code === "youtube_blocked" || error.code === "too_long" || error.code === "bad_request") {
          throw new RequestError(400, error.code, error.message);
        }
      }
      throw error;
    }
  });

  /** A song may only ask for a timing service this server has a key for. */
  function offered(song: NewSong): NewSong {
    const asked: TimingService | undefined = song.timing;
    if (asked !== undefined && !deps.jobs.timings.includes(asked)) {
      throw new RequestError(400, "bad_request", `this server has no key for the timing service "${asked}"`);
    }
    return song;
  }

  /**
   * One upload in flight at a time: the body and a copy of the file are both in
   * memory while it is read, so two at once holds two of everything.
   */
  let uploading = false;

  const uploadLimit = `the upload is larger than ${uploadMegabytes(deps.maxUploadBytes)}`;

  async function jsonBody(c: Context): Promise<unknown> {
    try {
      return await c.req.json();
    } catch {
      throw new RequestError(400, "bad_request", "the request body is not JSON");
    }
  }

  /** Read the upload into the job's folder, and describe the song it carries. */
  async function receiveUpload(c: Context, id: string): Promise<NewSong> {
    if (uploading) throw new RequestError(429, "busy", "another upload is still arriving");
    uploading = true;
    try {
      const declared = Number(c.req.header("content-length") ?? "0");
      if (Number.isFinite(declared) && declared > deps.maxUploadBytes + UPLOAD_SLACK_BYTES) {
        throw new RequestError(413, "bad_request", uploadLimit);
      }
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        throw new RequestError(400, "bad_request", "the upload could not be read as a form");
      }
      const file = form.get("file");
      if (!(file instanceof File)) throw new RequestError(400, "bad_request", "send the song as the `file` part");
      if (file.size === 0) throw new RequestError(400, "unsupported_media", "the upload is empty");
      if (file.size > deps.maxUploadBytes) throw new RequestError(413, "bad_request", uploadLimit);

      // Written before the job is queued, so a full queue leaves no folder behind.
      await deps.store.put(id, "upload", file);
      const pasted = textField(form, "youtubeUrl");
      const watch = pasted === undefined ? null : youtubeWatchUrl(pasted);
      if (pasted !== undefined && watch === null) {
        throw new RequestError(400, "youtube_unavailable", "that is not a YouTube watch link");
      }
      const common = commonFields({
        lyrics: textField(form, "lyrics"),
        language: textField(form, "language"),
        title: textField(form, "title") ?? file.name.replace(/\.[^.]+$/, ""),
        artist: textField(form, "artist"),
        timing: textField(form, "timing"),
      });
      const override = textField(form, "lyricsCheckOverride") === "true";
      return { ...common, ...(watch === null ? {} : { youtubeUrl: watch, ...(override ? { lyricsCheckOverride: true } : {}) }) };
    } catch (error) {
      await deps.store.remove(id).catch(() => {});
      throw error;
    } finally {
      uploading = false;
    }
  }

  app.post("/songs", async (c) => {
    // The id is fixed here so an upload is written into the folder the job will
    // work in: the fetcher only ever finds its own files. The phone may propose
    // it, so it can cancel a job whose answer it never saw; only a fresh one.
    const proposed = c.req.header(JOB_ID_HEADER);
    if (proposed !== undefined && (!isJobId(proposed) || (await deps.jobs.get(proposed)) !== null)) {
      throw new RequestError(400, "bad_request", `${JOB_ID_HEADER} must be a new song id`);
    }
    const id = proposed ?? newJobId();
    const multipart = (c.req.header("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
    const song = multipart ? await receiveUpload(c, id) : songFrom(await jsonBody(c));
    try {
      // The limit is read here, before the queue: a full queue must not spend an
      // attempt. The job itself consumes atomically right before the model call.
      if (
        song.youtubeUrl !== undefined &&
        song.lyricsCheckOverride !== true &&
        deps.lyricsCheck?.enabled === true &&
        deps.lyricsAttempts !== undefined
      ) {
        const videoId = youtubeVideoId(song.youtubeUrl);
        if (videoId !== null) {
          const maxAttempts = deps.lyricsCheck.maxAttempts;
          const state = await deps.lyricsAttempts.state(videoId);
          if (state.used >= maxAttempts) {
            throw new RequestError(400, "lyrics_check_limit", "no check attempts left; send anyway or edit the lyrics", 0);
          }
        }
      }
      await deps.jobs.create(id, offered(song));
    } catch (error) {
      await deps.store.remove(id).catch(() => {});
      throw error;
    }
    deps.log(`job ${id}: queued`);
    return c.json({ id }, 202);
  });

  app.get("/songs/:id", async (c) => {
    const job = await deps.jobs.get(c.req.param("id"));
    if (job === null) return c.json({ error: { code: "not_found", message: "no such song" } }, 404);
    return c.json(job);
  });

  // The chart is a column, not a file: the row holds the exact text the
  // pipeline built, so this hands back those bytes and nothing re-serialized.
  app.get("/songs/:id/chart", async (c) => {
    const chart = await deps.jobs.chart(c.req.param("id"));
    if (chart === null) return c.json({ error: { code: "not_found", message: "no chart for that song yet" } }, 404);
    return new Response(chart, {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, max-age=3600" },
    });
  });

  /**
   * A video, whole or in the ranges the player asks for while it seeks. The
   * song's own video and its piano version are served alike, so the phone can
   * swap one for the other mid-song.
   */
  function serveVideo(name: "video" | "piano"): (c: Context) => Promise<Response> {
    const missing = { error: { code: "not_found" as const, message: `no ${name} for that song` } };
    return async (c) => {
      const id = c.req.param("id") ?? "";
      const info = await deps.jobs.stat(id, name);
      if (info === null) return c.json(missing, 404);

      const range = c.req.header("range");
      if (range === undefined) {
        const bytes = await deps.jobs.read(id, name);
        if (bytes === null) return c.json(missing, 404);
        return new Response(bytes, {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "content-length": String(bytes.byteLength),
            "accept-ranges": "bytes",
            "cache-control": "private, max-age=3600",
          },
        });
      }

      const parsed = parseRange(range, info.size);
      if (parsed === null) {
        return new Response(null, {
          status: 416,
          headers: { "content-range": `bytes */${info.size}`, "accept-ranges": "bytes" },
        });
      }
      const bytes = await deps.jobs.read(id, name, parsed);
      if (bytes === null) return c.json(missing, 404);
      return new Response(bytes, {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": `bytes ${parsed.start}-${parsed.end}/${info.size}`,
          "content-length": String(bytes.byteLength),
          "accept-ranges": "bytes",
          "cache-control": "private, max-age=3600",
        },
      });
    };
  }

  app.get("/songs/:id/video", serveVideo("video"));
  app.get("/songs/:id/piano", serveVideo("piano"));

  app.delete("/songs/:id", async (c) => {
    const id = c.req.param("id");
    if (!(await deps.jobs.remove(id))) {
      return c.json({ error: { code: "not_found", message: "no such song" } }, 404);
    }
    deps.log(`job ${id}: deleted`);
    return c.body(null, 204);
  });

  app.notFound((c) => c.json({ error: { code: "not_found", message: "no such route" } }, 404));

  app.onError((error: unknown, c: Context) => {
    if (error instanceof RequestError) {
      return c.json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error.remainingChecks === undefined ? {} : { remainingChecks: error.remainingChecks }),
          },
        },
        error.status,
      );
    }
    if (error instanceof QueueFullError) {
      return c.json({ error: { code: "busy", message: error.message } }, 429);
    }
    deps.log(`unhandled: ${error instanceof Error ? error.message : String(error)}`);
    return c.json({ error: { code: "internal", message: "the service could not handle that request" } }, 500);
  });

  return app;
}
