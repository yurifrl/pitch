/**
 * The HTTP face of the song server.
 *
 * Three shapes of request: a song goes in as JSON (a link) or as a multipart
 * upload, a job's state and files come out, and a delete stops one. The phone
 * never sends its ElevenLabs key in a URL: it arrives in `X-ElevenLabs-Key` on
 * the create call and nowhere else, the shared secret that gates the service
 * arrives in `X-Pitch-Secret` (the header the pitch service already uses), and
 * the request log holds the method, the path and the status — never a header.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { JOB_ID_HEADER, KEY_HEADER, SECRET_HEADER, isJobId, uploadMegabytes } from "./contract";
import { QueueFullError, type ByteRange, type ErrorCode, type FileStore, type Jobs, type NewSong } from "./jobs";
import { youtubeWatchUrl } from "./media";

export { KEY_HEADER };

/**
 * Room over the upload cap for the form's own overhead: the server refuses a
 * body above limit + this, and the app refuses a file above limit.
 */
export const UPLOAD_SLACK_BYTES = 1_048_576;

/** The longest ElevenLabs key that could be real. */
const KEY_LIMIT = 512;
/** Lyrics longer than this are not a song's lyrics. */
const LYRICS_LIMIT = 20_000;

/** A request the app can fix, answered in the same shape as a job failure. */
export class RequestError extends Error {
  readonly status: 400 | 413 | 415 | 429;
  readonly code: ErrorCode;

  constructor(status: 400 | 413 | 415 | 429, code: ErrorCode, message: string) {
    super(message);
    this.name = "RequestError";
    this.status = status;
    this.code = code;
  }
}

export interface AppDeps {
  readonly jobs: Jobs;
  readonly store: FileStore;
  /** The one secret every request must present. */
  readonly secret: string;
  /** Longest upload accepted, mirrored from the job limits. */
  readonly maxUploadBytes: number;
  readonly log: (line: string) => void;
}

/**
 * Two strings equal, in time that does not depend on where they first differ.
 *
 * Both sides are hashed first: the digest is always 32 bytes, so the compare
 * never leaks the secret's length either.
 */
function sameSecret(given: string, expected: string): boolean {
  const left = createHash("sha256").update(given).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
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
  return { youtubeUrl: watch, ...common };
}

/** The fields both shapes share, checked the same way. */
function commonFields(fields: Record<string, unknown>): Pick<NewSong, "lyrics" | "language" | "title"> {
  const lyrics = fields["lyrics"];
  if (typeof lyrics !== "string" || lyrics.trim() === "") {
    throw new RequestError(400, "bad_request", "send the lyrics in `lyrics`");
  }
  if (lyrics.length > LYRICS_LIMIT) throw new RequestError(413, "bad_request", `the lyrics are longer than ${LYRICS_LIMIT} characters`);
  const language = fields["language"];
  const title = fields["title"];
  return {
    lyrics,
    ...(typeof language === "string" && language.trim() !== "" ? { language: language.trim() } : {}),
    ...(typeof title === "string" && title.trim() !== "" ? { title: title.trim().slice(0, 200) } : {}),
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

  // The service's own liveness, before the gate: the probe carries no secret.
  app.get("/health", (c) => c.json({ status: "ok" }));

  app.use("*", async (c, next) => {
    const given = c.req.header(SECRET_HEADER);
    if (given === undefined || given.length > KEY_LIMIT || !sameSecret(given, deps.secret)) {
      return c.json({ error: { code: "unauthorized", message: "the request did not carry the service secret" } }, 401);
    }
    await next();
  });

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
      });
      return { ...common, ...(watch === null ? {} : { youtubeUrl: watch }) };
    } catch (error) {
      await deps.store.remove(id).catch(() => {});
      throw error;
    } finally {
      uploading = false;
    }
  }

  app.post("/songs", async (c) => {
    const key = c.req.header(KEY_HEADER)?.trim();
    if (key === undefined || key === "") {
      return c.json({ error: { code: "elevenlabs_key_refused", message: `send the caller's key in ${KEY_HEADER}` } }, 400);
    }
    if (key.length > KEY_LIMIT) {
      return c.json({ error: { code: "elevenlabs_key_refused", message: "that key is too long to be one" } }, 400);
    }

    // The id is fixed here so an upload is written into the folder the job will
    // work in: the fetcher only ever finds its own files. The phone may propose
    // it, so it can cancel a job whose answer it never saw; only a fresh UUID.
    const proposed = c.req.header(JOB_ID_HEADER);
    if (proposed !== undefined && (!isJobId(proposed) || deps.jobs.get(proposed) !== null)) {
      throw new RequestError(400, "bad_request", `${JOB_ID_HEADER} must be a new lowercase UUID`);
    }
    const id = proposed ?? crypto.randomUUID();
    const multipart = (c.req.header("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
    const song = multipart ? await receiveUpload(c, id) : songFrom(await jsonBody(c));
    try {
      deps.jobs.create(id, song, key);
    } catch (error) {
      await deps.store.remove(id).catch(() => {});
      throw error;
    }
    deps.log(`job ${id}: queued`);
    return c.json({ id }, 202);
  });

  app.get("/songs/:id", (c) => {
    const job = deps.jobs.get(c.req.param("id"));
    if (job === null) return c.json({ error: { code: "not_found", message: "no such song" } }, 404);
    return c.json(job);
  });

  app.get("/songs/:id/chart", async (c) => {
    const id = c.req.param("id");
    const bytes = await deps.jobs.read(id, "chart");
    if (bytes === null) return c.json({ error: { code: "not_found", message: "no chart for that song yet" } }, 404);
    return new Response(bytes, {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, max-age=3600" },
    });
  });

  app.get("/songs/:id/video", async (c) => {
    const id = c.req.param("id");
    const info = await deps.jobs.stat(id, "video");
    if (info === null) return c.json({ error: { code: "not_found", message: "no video for that song" } }, 404);

    const range = c.req.header("range");
    if (range === undefined) {
      const bytes = await deps.jobs.read(id, "video");
      if (bytes === null) return c.json({ error: { code: "not_found", message: "no video for that song" } }, 404);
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
    const bytes = await deps.jobs.read(id, "video", parsed);
    if (bytes === null) return c.json({ error: { code: "not_found", message: "no video for that song" } }, 404);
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
  });

  app.delete("/songs/:id", (c) => {
    if (!deps.jobs.remove(c.req.param("id"))) {
      return c.json({ error: { code: "not_found", message: "no such song" } }, 404);
    }
    deps.log(`job ${c.req.param("id")}: deleted`);
    return c.body(null, 204);
  });

  app.notFound((c) => c.json({ error: { code: "not_found", message: "no such route" } }, 404));

  app.onError((error: unknown, c: Context) => {
    if (error instanceof RequestError) {
      return c.json({ error: { code: error.code, message: error.message } }, error.status);
    }
    if (error instanceof QueueFullError) {
      return c.json({ error: { code: "busy", message: error.message } }, 429);
    }
    deps.log(`unhandled: ${error instanceof Error ? error.message : String(error)}`);
    return c.json({ error: { code: "internal", message: "the service could not handle that request" } }, 500);
  });

  return app;
}
