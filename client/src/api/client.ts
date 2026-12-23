/**
 * The song server, as the phone calls it.
 *
 * Pure: it takes `fetch` and the server's address, so the whole client runs in
 * a test against a fake. The app holds no credential: the server spends its own
 * ElevenLabs key and is reachable only on a private network. Nothing here logs,
 * and an error's message is built from the status and the server's own
 * `error.code`, never from what was sent.
 */

import {
  DEFAULT_TIMING,
  JOB_ID_HEADER,
  isErrorCode,
  isJobId,
  isPianoState,
  isTimingService,
  isYouTubeVideoId,
  type ErrorCode,
  type JobView,
  type LookupResult,
  type LyricsCandidate,
  type SongIdentity,
  type TimingService,
  type YouTubeSearchResult,
  JOB_STATUSES,
} from "@shared/contract";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Why a call failed: one of the server's own codes, or what went wrong before it could answer. */
export type ApiFailure = ErrorCode | "network" | "bad_answer";

export class ApiError extends Error {
  readonly code: ApiFailure;
  /** The HTTP status, or null when no answer arrived. */
  readonly status: number | null;
  /** Checks left for this video, when the server sends it with a mismatch or limit. */
  readonly remainingChecks?: number;

  constructor(code: ApiFailure, status: number | null, message: string, remainingChecks?: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    if (remainingChecks !== undefined) this.remainingChecks = remainingChecks;
  }
}

/** Where the server is. */
export interface ServerConfig {
  readonly baseUrl: string;
}

/** A file part as React Native's FormData takes it. */
export interface NativeFilePart {
  readonly uri: string;
  readonly name: string;
  readonly type: string;
}

/** A song picked from the device, ready to upload. */
export interface UploadFile {
  readonly name: string;
  /** Bytes, when the picker knows. */
  readonly size: number | null;
  /** A Blob on the web, a `{ uri, name, type }` part on the phone. */
  readonly part: Blob | NativeFilePart;
  /** Deletes the copy the picker made in the app's cache, once it is sent; absent when there is none. */
  readonly release?: () => Promise<void>;
}

export type SongSource = { readonly kind: "youtube"; readonly url: string } | { readonly kind: "file"; readonly file: UploadFile };

export interface NewSongRequest {
  readonly source: SongSource;
  readonly lyrics: string;
  readonly language: "pt" | "en";
  readonly title?: string;
  readonly artist?: string;
  /** Skip the server's cheap lyrics check; used after a mismatch or limit. */
  readonly lyricsCheckOverride?: boolean;
  /** Who times the lyrics; absent, the server's default. One of what `health()` lists. */
  readonly timing?: TimingService;
}

/** What `GET /health` says about the server. */
export interface ServerInfo {
  /** The timing services a song may ask for; a server too old to say offers only the default. */
  readonly timing: readonly TimingService[];
  /** True when the server has a YouTube Data API key and can search videos. */
  readonly youtubeSearch: boolean;
}

export interface CreateOptions {
  /** The job id to propose (`JOB_ID_HEADER`), so it is known before the answer. */
  readonly id?: string;
  /** Stops the upload. */
  readonly signal?: AbortSignal;
}

export interface PitchApi {
  /** `GET /health`. Resolves when the server is up, with what it offers. */
  health(): Promise<ServerInfo>;
  /**
   * A tiny request for a job that cannot exist: the song server answers it with
   * its own `not_found`, which proves the address is a pitch server and not
   * some other service that also answers `/health`.
   */
  probe(): Promise<void>;
  /** `POST /songs`; resolves to the job id. */
  createSong(request: NewSongRequest, options?: CreateOptions): Promise<string>;
  /** `POST /songs/lookup`; metadata, identified song and lyrics candidates. */
  lookupSong(youtubeUrl: string, options?: { readonly signal?: AbortSignal }): Promise<LookupResult>;
  /** `GET /youtube/search`; videos matching a free-text query. */
  searchYouTube(query: string, options?: { readonly signal?: AbortSignal }): Promise<readonly YouTubeSearchResult[]>;
  job(id: string): Promise<JobView>;
  /** Cancels a running job or deletes a finished one; an unknown id is not an error. */
  cancel(id: string): Promise<void>;
  /** A path the server gave (`files.video`), as the URL a downloader fetches. */
  fileUrl(path: string): string;
}

/** Why an address typed in Ajustes is refused. */
export type ServerUrlProblem = "invalid" | "credentials" | "insecure";

/**
 * True for a host that only a local network reaches: localhost, a private or
 * link-local IPv4 address, an IPv6 loopback, unique-local or link-local one, or
 * an mDNS `.local` name. Plain http is allowed there and nowhere else.
 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4 !== null) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
}

/**
 * The address as typed, cleaned to `scheme://host[:port][/path]` without a
 * trailing slash, or why it cannot be used: not a web address, a user and
 * password in it (they would travel with every request), or plain http to a
 * host outside the local network (the songs and lyrics would cross the
 * internet in the clear).
 */
export function checkServerUrl(raw: string): { readonly url: string } | { readonly problem: ServerUrlProblem } {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/i.test(trimmed)) return { problem: "invalid" };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { problem: "invalid" };
  }
  if (parsed.search !== "" || parsed.hash !== "") return { problem: "invalid" };
  if (parsed.username !== "" || parsed.password !== "" || /^https?:\/\/[^/]*@/i.test(trimmed)) return { problem: "credentials" };
  if (parsed.protocol === "http:" && !isLocalHost(parsed.hostname)) return { problem: "insecure" };
  return { url: trimmed };
}

/** The address cleaned, or null when `checkServerUrl` refuses it. */
export function normalizeServerUrl(raw: string): string | null {
  const checked = checkServerUrl(raw);
  return "url" in checked ? checked.url : null;
}

/** True for an address accepted only because it is local: plain http, which Ajustes warns about. */
export function isPlainHttp(url: string): boolean {
  return /^http:\/\//i.test(url.trim());
}

/** The id `probe` asks for: eleven zeros, which no id the server mints will ever be. */
export const PROBE_ID = "00000000000";

/**
 * The redirect guard, in two layers, as syscd-app's provider calls have it: a
 * song, a job and its files only ever come from the server's own address.
 *
 * First layer: `redirect: "error"` on every request, so runtimes that honour it
 * (browsers, Bun) refuse the redirect before it is followed. React Native
 * ignores the option and follows it: there the second layer refuses to read
 * and use the answer. The song server itself never redirects
 * (`api/src/app.ts`).
 */
export const GUARDED_FETCH: RequestInit = { redirect: "error" };

/**
 * Second layer: true when the answer says it was redirected, or came from
 * another origin than `base`. Such an answer is refused before its body is read.
 */
export function leftOrigin(response: Response, base: string): boolean {
  if (response.redirected) return true;
  // An empty url is a Response built in the page (a test's fake server, the demo), not a network answer.
  if (response.url === "") return false;
  try {
    return new URL(response.url).origin !== new URL(base).origin;
  } catch {
    return true;
  }
}

/**
 * What an HTTP status means when that is all there is: the phone's native
 * downloader reports a status and never the body. The one status-to-code
 * mapping in the app; null is a request that got no answer at all.
 */
export function failureForStatus(status: number | null): ApiFailure {
  if (status === null) return "network";
  if (status === 404) return "not_found";
  if (status === 429) return "busy";
  if (status === 400 || status === 413 || status === 415) return "bad_request";
  return "bad_answer";
}

/** A refusal as the server words it: its JSON `error.code`, or `bad_answer` when the body has none. */
export async function failureOf(response: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON: a proxy page, or something that is not the song server.
  }
  const error = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  const message = typeof error === "object" && error !== null ? (error as { message?: unknown }).message : undefined;
  const remaining = typeof error === "object" && error !== null ? (error as { remainingChecks?: unknown }).remainingChecks : undefined;
  const remainingChecks = typeof remaining === "number" && Number.isFinite(remaining) && remaining >= 0 ? remaining : undefined;
  if (isErrorCode(code)) {
    return new ApiError(code, response.status, typeof message === "string" ? message : code, remainingChecks);
  }
  return new ApiError("bad_answer", response.status, `the server answered ${response.status} without a code`);
}

function isJobView(value: unknown): value is JobView {
  if (typeof value !== "object" || value === null) return false;
  const job = value as Record<string, unknown>;
  return (
    typeof job["id"] === "string" &&
    typeof job["status"] === "string" &&
    (JOB_STATUSES as readonly string[]).includes(job["status"]) &&
    typeof job["progress"] === "number"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isSongIdentity(value: unknown): value is SongIdentity {
  if (!isRecord(value)) return false;
  return (
    typeof value["title"] === "string" &&
    typeof value["artist"] === "string" &&
    isStringOrNull(value["album"]) &&
    isNumberOrNull(value["durationSeconds"])
  );
}

function isLyricsCandidate(value: unknown): value is LyricsCandidate {
  if (!isRecord(value)) return false;
  return (
    typeof value["id"] === "string" &&
    (value["source"] === "lrclib" || value["source"] === "musixmatch") &&
    typeof value["title"] === "string" &&
    typeof value["artist"] === "string" &&
    isStringOrNull(value["album"]) &&
    isNumberOrNull(value["durationSeconds"]) &&
    typeof value["lyrics"] === "string"
  );
}

function isLookupResult(value: unknown): value is LookupResult {
  if (!isRecord(value) || !isRecord(value["video"])) return false;
  const video = value["video"];
  const candidates = value["candidates"];
  return (
    typeof value["youtubeUrl"] === "string" &&
    typeof video["title"] === "string" &&
    isStringOrNull(video["uploader"]) &&
    typeof video["durationSeconds"] === "number" &&
    Number.isFinite(video["durationSeconds"]) &&
    isSongIdentity(value["song"]) &&
    Array.isArray(candidates) &&
    candidates.every(isLyricsCandidate) &&
    (value["lyricsError"] === undefined || isErrorCode(value["lyricsError"])) &&
    isNumberOrNull(value["remainingChecks"])
  );
}

function isYouTubeSearchResult(value: unknown): value is YouTubeSearchResult {
  if (!isRecord(value)) return false;
  return (
    isYouTubeVideoId(value["videoId"]) &&
    typeof value["title"] === "string" &&
    typeof value["channel"] === "string" &&
    isNumberOrNull(value["durationSeconds"]) &&
    isStringOrNull(value["thumbnailUrl"])
  );
}

function isYouTubeSearchAnswer(value: unknown): value is { results: readonly YouTubeSearchResult[] } {
  if (!isRecord(value) || !Array.isArray(value["results"])) return false;
  return value["results"].every(isYouTubeSearchResult);
}

export function createPitchApi(config: ServerConfig, fetch: FetchLike): PitchApi {
  const base = normalizeServerUrl(config.baseUrl);

  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    if (base === null) throw new ApiError("network", null, "the server address is not a web address");
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, { ...init, ...GUARDED_FETCH });
    } catch (error) {
      // The cause is the platform's; only its kind is kept.
      const kind = error instanceof Error ? error.name : "error";
      throw new ApiError("network", null, `the server could not be reached (${kind})`);
    }
    if (leftOrigin(response, base)) throw new ApiError("bad_answer", response.status, "the server sent the request somewhere else");
    if (!response.ok) throw await failureOf(response);
    return response;
  }

  async function json(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new ApiError("bad_answer", response.status, "the server's answer is not JSON");
    }
  }

  return {
    async health() {
      const body = await json(await call("/health"));
      if (typeof body !== "object" || body === null || !("status" in body) || body.status !== "ok") {
        throw new ApiError("bad_answer", 200, "the health answer is not the song server's");
      }
      const listed = "timing" in body ? body.timing : undefined;
      const timing = Array.isArray(listed) ? listed.filter(isTimingService) : [];
      return {
        timing: timing.length > 0 ? timing : [DEFAULT_TIMING],
        youtubeSearch: "youtubeSearch" in body && body.youtubeSearch === true,
      };
    },

    async probe() {
      try {
        await call(`/songs/${PROBE_ID}`);
      } catch (error) {
        if (error instanceof ApiError && error.code === "not_found") return;
        throw error;
      }
      throw new ApiError("bad_answer", 200, "the server knows a job it cannot have");
    },

    async createSong(request, options = {}) {
      const headers: Record<string, string> = {};
      if (options.id !== undefined) headers[JOB_ID_HEADER] = options.id;
      const fields: Record<string, string> = {
        lyrics: request.lyrics,
        language: request.language,
        ...(request.title !== undefined && request.title.trim() !== "" ? { title: request.title.trim() } : {}),
        ...(request.artist !== undefined && request.artist.trim() !== "" ? { artist: request.artist.trim() } : {}),
        ...(request.timing === undefined ? {} : { timing: request.timing }),
      };
      let body: BodyInit;
      if (request.source.kind === "youtube") {
        headers["content-type"] = "application/json";
        body = JSON.stringify({
          youtubeUrl: request.source.url,
          ...fields,
          ...(request.lyricsCheckOverride === undefined ? {} : { lyricsCheckOverride: request.lyricsCheckOverride }),
        });
      } else {
        // No content-type: the platform writes the multipart boundary itself.
        const form = new FormData();
        const { part, name } = request.source.file;
        if (part instanceof Blob) form.append("file", part, name);
        else form.append("file", part as unknown as Blob);
        for (const [field, value] of Object.entries(fields)) form.append(field, value);
        if (request.lyricsCheckOverride !== undefined) form.append("lyricsCheckOverride", request.lyricsCheckOverride ? "true" : "false");
        body = form;
      }
      const stop = options.signal === undefined ? {} : { signal: options.signal };
      const answer = await json(await call("/songs", { method: "POST", headers, body, ...stop }));
      const id = typeof answer === "object" && answer !== null ? (answer as { id?: unknown }).id : undefined;
      if (!isJobId(id)) throw new ApiError("bad_answer", 202, "the server gave no job id of the right shape");
      return id;
    },

    async lookupSong(youtubeUrl, options = {}) {
      const stop = options.signal === undefined ? {} : { signal: options.signal };
      const answer = await json(
        await call("/songs/lookup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ youtubeUrl }),
          ...stop,
        }),
      );
      if (!isLookupResult(answer)) throw new ApiError("bad_answer", 200, "the lookup answer has an unknown shape");
      return answer;
    },

    async searchYouTube(query, options = {}) {
      const stop = options.signal === undefined ? {} : { signal: options.signal };
      const answer = await json(await call(`/youtube/search?q=${encodeURIComponent(query)}`, stop));
      if (!isYouTubeSearchAnswer(answer)) throw new ApiError("bad_answer", 200, "the search answer has an unknown shape");
      return answer.results;
    },

    async job(id) {
      const answer = await json(await call(`/songs/${encodeURIComponent(id)}`));
      if (!isJobView(answer)) throw new ApiError("bad_answer", 200, "the job's state has an unknown shape");
      // A piano state this app does not know is read as none said at all: the
      // song is saved as an older server's would be, never failed for it.
      if (answer.piano === undefined || isPianoState(answer.piano)) return answer;
      const { piano: _unknown, ...known } = answer;
      return known;
    },

    async cancel(id) {
      try {
        await call(`/songs/${encodeURIComponent(id)}`, { method: "DELETE" });
      } catch (error) {
        if (error instanceof ApiError && error.code === "not_found") return;
        throw error;
      }
    },

    fileUrl(path) {
      if (base === null) throw new ApiError("network", null, "the server address is not a web address");
      if (!path.startsWith("/")) throw new ApiError("bad_answer", null, "the server gave a file path that is not its own");
      return `${base}${path}`;
    },
  };
}
