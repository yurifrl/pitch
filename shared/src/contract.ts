/**
 * What the phone and the song server agree on: the one header, the job's
 * shape, its steps, the closed set of error codes, and which links count as a
 * YouTube song.
 *
 * Dependency-free on purpose. The server builds on it, and the app imports it
 * straight from here, so a code the server adds is a type error in the app
 * until the app says what it means.
 */

/**
 * The job id the phone proposes on `POST /songs`, so it knows the id before
 * the answer arrives: a song killed mid-upload can still be found and
 * cancelled. Optional; without it the server mints one. Either way an id of
 * this shape.
 */
export const JOB_ID_HEADER = "X-Pitch-Job-Id";

/** The characters a song id is made of: URL-safe, like YouTube's video ids. */
const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** How long a song id is. Eleven of those characters: 66 bits. */
export const JOB_ID_LENGTH = 11;

/** The only shape a song id has. Short enough to read out, wide enough to guess at never. */
const JOB_ID = /^[A-Za-z0-9_-]{11}$/;

export function isJobId(value: unknown): value is string {
  return typeof value === "string" && JOB_ID.test(value);
}

/**
 * A new song id, made the same way wherever it is made: the phone proposes one
 * so it can cancel a song whose answer never arrived, and the server mints one
 * when the phone proposes nothing.
 *
 * One random byte per character, masked to six bits. 64 divides 256, so every
 * character is as likely as every other and there is no encoder to carry. A
 * runtime without `crypto` — an old React Native one — falls back to
 * `Math.random`, which is weaker but never collides in one person's library.
 */
export function newJobId(): string {
  const bytes = new Uint8Array(JOB_ID_LENGTH);
  const platform = globalThis.crypto as Crypto | undefined;
  if (typeof platform?.getRandomValues === "function") platform.getRandomValues(bytes);
  else for (let at = 0; at < bytes.length; at += 1) bytes[at] = Math.floor(Math.random() * 256);
  let id = "";
  for (const byte of bytes) id += ID_CHARS[byte & 63];
  return id;
}

/**
 * The upload cap, in the unit both sides say it in: the server's
 * `MAX_UPLOAD_MB` counts mebibytes, and the phone writes the same number.
 */
export const UPLOAD_MB_BYTES = 1_048_576;
/** `MAX_UPLOAD_MB` when the server is not told otherwise. */
export const DEFAULT_MAX_UPLOAD_MB = 200;
export const DEFAULT_MAX_UPLOAD_BYTES = DEFAULT_MAX_UPLOAD_MB * UPLOAD_MB_BYTES;

/** Bytes in the upload's unit, "200 MB", the way the server's refusal says it. */
export function uploadMegabytes(bytes: number): string {
  return `${Math.max(0, Math.round(bytes / UPLOAD_MB_BYTES))} MB`;
}

/** Every state a job passes through, in order, then the one it may end in instead. */
export const JOB_STATUSES = ["queued", "fetching", "timing", "pitch", "building", "done", "failed"] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/** The steps a job walks, in order: also the scale its `progress` is measured on. */
const PROGRESS_STEPS = ["queued", "fetching", "timing", "pitch", "building", "done"] as const satisfies readonly JobStatus[];

export type ProgressStep = (typeof PROGRESS_STEPS)[number];

/** What `progress` says for a job that has reached `step`: queued 0, each step 1/5 more, done 1. */
export function jobProgress(step: ProgressStep): number {
  return PROGRESS_STEPS.indexOf(step) / (PROGRESS_STEPS.length - 1);
}

/** The furthest step a `progress` stands for, the inverse of `jobProgress`: where a failed job stopped. */
export function stepAtProgress(progress: number): ProgressStep {
  const at = Math.round(Math.max(0, Math.min(1, progress)) * (PROGRESS_STEPS.length - 1));
  return PROGRESS_STEPS[at] ?? "queued";
}

/**
 * The codes the phone shows. The set is closed: a job's failure carries one of
 * the first nine, and the server answers the requests it refuses with
 * `bad_request`, `not_found` or `busy` — the same shape, so one
 * decoder on the phone reads every refusal this service can make.
 */
export const ERROR_CODES = [
  "youtube_blocked",
  "youtube_unavailable",
  "too_long",
  "unsupported_media",
  "elevenlabs_key_refused",
  "elevenlabs_failed",
  "openrouter_failed",
  "pitch_failed",
  "lyrics_mismatch",
  "lyrics_check_failed",
  "lyrics_check_limit",
  "lyrics_unavailable",
  "internal",
  "bad_request",
  "not_found",
  "busy",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

/**
 * Who times the lyrics, chosen per song on `POST /songs` as `timing`:
 * ElevenLabs forced alignment (the default), or a model that listens, through
 * OpenRouter. The notes are measured by the pitch service either way.
 * `GET /health` lists the ones this server has a key for, as `timing`.
 */
export const TIMING_SERVICES = ["elevenlabs", "openrouter"] as const;
export type TimingService = (typeof TIMING_SERVICES)[number];
export const DEFAULT_TIMING: TimingService = "elevenlabs";

export function isTimingService(value: unknown): value is TimingService {
  return typeof value === "string" && (TIMING_SERVICES as readonly string[]).includes(value);
}

/**
 * Where a done song's piano version stands, as `JobView.piano`. The piano is
 * made after the song is `done`, in the background, so a song is singable
 * without waiting for it:
 *
 *   coming  still being made; `files.piano` appears when it is ready
 *   ready   made, and named in `files.piano`
 *   none    it will not come: it failed, or the server has no piano service
 *
 * A server too old to say leaves the field out, and the app treats the song as
 * it always did: `files.piano` at `done`, or no piano.
 */
export const PIANO_STATES = ["coming", "ready", "none"] as const;

export type PianoState = (typeof PIANO_STATES)[number];

export function isPianoState(value: unknown): value is PianoState {
  return typeof value === "string" && (PIANO_STATES as readonly string[]).includes(value);
}

export interface SongIdentity {
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSeconds: number | null;
}

export interface LyricsCandidate {
  readonly id: string;
  readonly source: "lrclib" | "musixmatch";
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSeconds: number | null;
  readonly lyrics: string;
}

export interface LookupResult {
  readonly youtubeUrl: string;
  readonly video: {
    readonly title: string;
    readonly uploader: string | null;
    readonly durationSeconds: number;
  };
  readonly song: SongIdentity;
  readonly candidates: readonly LyricsCandidate[];
  readonly lyricsError?: ErrorCode;
  readonly remainingChecks: number | null;
}

/** One video in the add screen's YouTube search, as `GET /youtube/search` returns it. */
export interface YouTubeSearchResult {
  readonly videoId: string;
  readonly title: string;
  readonly channel: string;
  readonly durationSeconds: number | null;
  readonly thumbnailUrl: string | null;
}

/** What `GET /songs/:id` answers. */
export interface JobView {
  readonly id: string;
  readonly status: JobStatus;
  /** 0..1: one step of the five between queued and done; done is 1. */
  readonly progress: number;
  readonly title: string | null;
  readonly duration: number | null;
  readonly error?: { readonly code: ErrorCode; readonly message: string; readonly remainingChecks?: number };
  /**
   * `piano` is the same video with the song's sound replaced by a piano cover
   * of it, same length, so the phone swaps one for the other mid-song. It is
   * absent until the cover is ready, and for good when it could not be made: a
   * song never fails for it. It has no step of its own: the steps are a closed
   * set every installed app checks, so a new one would fail their imports.
   */
  readonly files?: { readonly video: string; readonly chart: string; readonly piano?: string };
  /** Only on a `done` song: whether its piano version is coming, ready, or will not come. */
  readonly piano?: PianoState;
}

/** The body of every refusal: a request the server turned away, or a route it lacks. */
export interface ErrorBody {
  readonly error: { readonly code: ErrorCode; readonly message: string; readonly remainingChecks?: number };
}

/** The longest watch link accepted; anything longer is not a link. */
const URL_LIMIT = 2048;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

/**
 * The canonical watch link for a YouTube URL, or null.
 *
 * Host is matched exactly (so `youtube.com.evil.example` falls out) and the id
 * is matched against YouTube's own alphabet, then the link is rebuilt from that
 * id: the rest of what was pasted — query, fragment, playlist, timestamp — never
 * reaches the downloader.
 */
export function youtubeVideoId(raw: string): string | null {
  if (raw.length === 0 || raw.length > URL_LIMIT) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;
  const id = host.endsWith("youtu.be") ? (parsed.pathname.split("/")[1] ?? "") : (parsed.searchParams.get("v") ?? "");
  if (!VIDEO_ID.test(id)) return null;
  return id;
}

export function youtubeWatchUrl(raw: string): string | null {
  const id = youtubeVideoId(raw);
  if (id === null) return null;
  return `https://www.youtube.com/watch?v=${id}`;
}

/** Whether a bare string is a YouTube video id (eleven characters of YouTube's alphabet). */
export function isYouTubeVideoId(value: unknown): value is string {
  return typeof value === "string" && VIDEO_ID.test(value);
}

/** The canonical watch link for a bare video id, or null when the id is not one. */
export function youtubeWatchUrlFromId(id: string): string | null {
  if (!isYouTubeVideoId(id)) return null;
  return `https://www.youtube.com/watch?v=${id}`;
}
