/**
 * The real song ports: yt-dlp for the song, ffmpeg for the video, for the audio
 * the timing and pitch services read, and for the piano version of the video.
 *
 * Every argument list is built by a pure function above, from data that has
 * already been validated. The YouTube link is taken apart down to its id and
 * rebuilt here, so what yt-dlp is given is never the caller's string; the output
 * template is built from the job id. Nothing is passed through a shell: the
 * process always runs from an array, so a title or a URL cannot become a second
 * argument.
 *
 * This is the only file in the server that starts a process, and the only one
 * that knows what a video file is.
 */

import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { youtubeWatchUrl } from "@shared/contract";
import type { AudioCutter } from "./timing/openrouter";
import { STORE_FILES, SongError, type FetchSongInput, type FetchedSong, type PianoMuxer, type SongFetcher } from "./jobs";

export { youtubeWatchUrl };

/**
 * What yt-dlp is asked for: a small mp4 that keeps a picture and a soundtrack.
 *
 * The height is `VIDEO_MAX_HEIGHT`, the same cap the served mp4 is scaled to, so
 * a picture is never fetched larger than the phone plays. The bare `/b` at the
 * end is the escape hatch for a video with no stream under the cap; the probe and
 * the byte cap still hold that one back.
 */
export function ytDlpFormat(maxHeight: number): string {
  const under = `height<=${maxHeight}`;
  return `bv*[${under}][ext=mp4]+ba[ext=m4a]/bv*[${under}]+ba/b[${under}]/b`;
}

/** Where the download lands, and where ffmpeg reads the title back from. */
const SOURCE_STEM = "source";

export interface YtDlpInput {
  /** The canonical link, from `youtubeWatchUrl`. */
  readonly url: string;
  /** The job's folder. */
  readonly dir: string;
  /**
   * The `player_client` to ask as, when one is named. `default` is yt-dlp's own
   * name for its default set, so it is passed through like any other.
   */
  readonly client?: string;
  /** The longest song accepted: a longer one is refused before it is fetched. */
  readonly maxSeconds: number;
  /** The largest song accepted, in bytes, refused the same way. */
  readonly maxBytes: number;
  /** The tallest picture to fetch: the cap the served mp4 is scaled to. */
  readonly maxHeight: number;
}

/**
 * The JavaScript runtime yt-dlp solves YouTube's challenges with. Since late
 * 2025 YouTube cannot be fully extracted without one; deno is the runtime
 * yt-dlp recommends and enables by default, and the image installs it on the
 * path. It is named anyway, so the command says what it depends on.
 * https://github.com/yt-dlp/yt-dlp/wiki/EJS
 */
export const JS_RUNTIME = "deno";

/**
 * The value of `--extractor-args` for a player client. yt-dlp wants
 * `IE_KEY:ARGS`; a bare `player_client=...` is a usage error (exit 2).
 */
export function playerClientArg(client: string): string {
  return `youtube:player_client=${client}`;
}

/**
 * The download command. Pure, so a test can read it without a network.
 *
 * Warnings are left on: they are where yt-dlp says a challenge could not be
 * solved or a client was skipped, which is what a failed download needs to say.
 */
export function buildYtDlpArgs(input: YtDlpInput): string[] {
  const args = [
    "--no-playlist",
    "--js-runtimes",
    JS_RUNTIME,
    "--no-progress",
    "--no-continue",
    "--socket-timeout",
    "30",
    "--retries",
    "3",
    // Both caps are the downloader's own: a song the service would refuse is
    // never paid for by the byte or by the minute. The probe below is the
    // backstop for what yt-dlp cannot know before it starts.
    "--match-filter",
    `duration<=${input.maxSeconds}`,
    "--max-filesize",
    String(input.maxBytes),
    "--merge-output-format",
    "mp4",
    "-f",
    ytDlpFormat(input.maxHeight),
    "-o",
    join(input.dir, `${SOURCE_STEM}.%(ext)s`),
    "--write-info-json",
    "--no-clean-info-json",
  ];
  if (input.client !== undefined) args.push("--extractor-args", playerClientArg(input.client));
  args.push(input.url);
  return args;
}

/** The metadata yt-dlp gives without downloading any media. */
export interface VideoInfo {
  readonly title: string;
  readonly uploader: string | null;
  readonly duration: number;
  readonly description: string;
}

export type VideoInfoFetcher = (youtubeUrl: string, options: { signal: AbortSignal }) => Promise<VideoInfo>;

/**
 * The metadata command: no media is downloaded, no output template is needed,
 * and the same player-client loop as the song fetch is tried by the caller.
 */
export function buildInfoArgs(url: string, client?: string): string[] {
  const args = [
    "--skip-download",
    "--dump-single-json",
    "--no-playlist",
    "--js-runtimes",
    JS_RUNTIME,
    "--no-progress",
    "--socket-timeout",
    "30",
    "--retries",
    "3",
  ];
  if (client !== undefined) args.push("--extractor-args", playerClientArg(client));
  args.push(url);
  return args;
}

/** Validate the JSON yt-dlp prints; missing title or duration is unavailable. */
export function parseVideoInfo(json: unknown): VideoInfo {
  const object = typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  const title = typeof object?.["title"] === "string" ? object["title"].trim() : "";
  if (title === "") throw new SongError("youtube_unavailable", "YouTube gave no title for that video");
  const duration = Number(object?.["duration"]);
  if (object?.["duration"] === null || object?.["duration"] === undefined || !Number.isFinite(duration) || duration <= 0) {
    throw new SongError("youtube_unavailable", "YouTube gave no duration for that video");
  }
  const uploaderValue = object?.["uploader"] ?? object?.["channel"];
  const uploader = typeof uploaderValue === "string" && uploaderValue.trim() !== "" ? uploaderValue.trim() : null;
  const description = typeof object?.["description"] === "string" ? object["description"] : "";
  return { title, uploader, duration, description };
}

/** ffprobe asking for the container's length, in seconds. */
export function buildProbeArgs(input: string): string[] {
  return ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", input];
}

/** ffprobe asking which streams the file carries, one per line. */
export function buildStreamsArgs(input: string): string[] {
  return ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", input];
}

export interface VideoArgsInput {
  readonly input: string;
  readonly output: string;
  /** False when the song arrived as audio only; a still frame takes its place. */
  readonly hasVideo: boolean;
  readonly maxHeight: number;
}

/** The soundtrack of every video the phone plays: stereo AAC, the same mix everywhere. */
const SOUNDTRACK = ["-c:a", "aac", "-b:a", "96k", "-ac", "2"];

/** An mp4 the phone can start before it has all of it. */
const PLAYABLE_MP4 = ["-movflags", "+faststart", "-f", "mp4"];

/**
 * The video the phone plays: h264, 240p, faststart. The audio is re-encoded to
 * stereo AAC so it is the same mix the singer hears everywhere, and so a file
 * whose soundtrack the browser cannot decode still plays.
 */
export function buildVideoArgs(input: VideoArgsInput): string[] {
  const encode = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-pix_fmt", "yuv420p", ...SOUNDTRACK, ...PLAYABLE_MP4];
  if (input.hasVideo) {
    return [
      "-v",
      "error",
      "-y",
      "-i",
      input.input,
      // The quotes are ffmpeg's own, not the shell's: they keep `min()` one
      // argument to the filter parser.
      "-vf",
      `scale=-2:'min(${input.maxHeight},ih)'`,
      ...encode,
      input.output,
    ];
  }
  return [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=0x101014:s=320x${input.maxHeight}:r=15`,
    "-i",
    input.input,
    "-shortest",
    ...encode,
    input.output,
  ];
}

/** Mono 44.1 kHz AAC in an mp4: what the aligner and the tracker both read. */
export function buildAudioArgs(input: string, output: string): string[] {
  return ["-v", "error", "-y", "-i", input, "-vn", "-ac", "1", "-ar", "44100", "-c:a", "aac", "-b:a", "128k", "-f", "mp4", output];
}

export const AUDIO_FILE = STORE_FILES.audio;

/** Where the piano cover the service answered waits for the mux; gone once it is done. */
export const PIANO_AUDIO_FILE = "piano.mp3";

export interface PianoArgsInput {
  /** The song's `video.mp4`. */
  readonly video: string;
  /** The piano cover. */
  readonly piano: string;
  readonly output: string;
  /** The video's length, from ffprobe: what the output is held to. */
  readonly seconds: number;
}

/**
 * The piano version: the video's picture copied untouched, the piano as its
 * only sound, in the same soundtrack settings as the song's own. The piano is
 * padded with silence and the whole file cut at the video's length, so a cover
 * a little short or a little long still swaps with the video second for second.
 */
export function buildPianoArgs(input: PianoArgsInput): string[] {
  return [
    "-v",
    "error",
    "-y",
    "-i",
    input.video,
    "-i",
    input.piano,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-af",
    "apad",
    ...SOUNDTRACK,
    "-t",
    input.seconds.toFixed(3),
    ...PLAYABLE_MP4,
    input.output,
  ];
}

/** A stretch of the song as a small mono mp3, on stdout: what a listening model is sent a window at a time. */
export function buildWindowArgs(input: string, fromSeconds: number, seconds: number): string[] {
  return ["-v", "error", "-ss", fromSeconds.toFixed(3), "-t", seconds.toFixed(3), "-i", input, "-vn", "-ac", "1", "-ar", "22050", "-c:a", "libmp3lame", "-b:a", "64k", "-f", "mp3", "pipe:1"];
}

/** Long enough for a ten minute song on a slow link, short enough to give up. */
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const TRANSCODE_TIMEOUT_MS = 5 * 60_000;
const PROBE_TIMEOUT_MS = 30_000;

/** As much of a tool's complaint as is worth keeping in a log line. */
const STDERR_LIMIT = 4000;

/**
 * What the downloader's complaint means, as a code the phone shows.
 *
 * A bot check is what a datacenter address gets from YouTube; an owner who meets
 * it can paste a different client or move the service, and either way it is not
 * the same as a link that points at nothing.
 */
export function ytDlpError(stderr: string): SongError {
  // yt-dlp refused the command line itself (exit 2): the service built a bad
  // argument, which no other link or client would fix.
  if (/^yt-dlp: error:|^Usage: yt-dlp/m.test(stderr)) {
    return new SongError("internal", "the downloader was called wrongly");
  }
  if (/confirm you'?re not a bot|sign in to confirm|HTTP Error 403|The current session has been rate-limited/i.test(stderr)) {
    return new SongError("youtube_blocked", "YouTube refused the download from this address");
  }
  // The two caps are refused before anything is downloaded: the filter names a
  // song that does not pass it, the size cap names the bytes it would have cost.
  if (/does not pass filter|larger than max-filesize|exceeds max-filesize/i.test(stderr)) {
    return new SongError("too_long", "the song is longer or bigger than this service accepts");
  }
  if (/Video unavailable|This video is unavailable|Private video|members-only|has been removed|does not exist/i.test(stderr)) {
    return new SongError("youtube_unavailable", "YouTube has no such video");
  }
  // Without a JS runtime YouTube's challenges go unsolved and formats go
  // missing: the image is broken, not the link.
  if (/No supported JavaScript runtime could be found/i.test(stderr)) {
    return new SongError("internal", "the downloader has no JavaScript runtime");
  }
  return new SongError("youtube_unavailable", "the download failed");
}

/** How many of a failed attempt's last lines go into its log line. */
const TAIL_LINES = 5;

/** The last lines of a tool's complaint, on one line, for the log. */
export function tail(text: string, lines = TAIL_LINES): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(-lines)
    .join(" | ");
}

export interface MediaOptions {
  /** The longest song accepted; the downloader refuses a longer one outright. */
  readonly maxSeconds: number;
  /** The largest song accepted, in bytes; the same cap the upload endpoint holds. */
  readonly maxBytes: number;
  /** Overrides for the binaries; the image installs them on the path. */
  readonly ytDlp?: string;
  readonly ffmpeg?: string;
  readonly ffprobe?: string;
  /** Player clients to try in order; YouTube changes which one works. */
  readonly clients?: readonly string[];
  readonly maxHeight?: number;
  readonly log?: (line: string) => void;
}

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function run(
  command: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Run> {
  const deadline = AbortSignal.timeout(timeoutMs);
  const proc = Bun.spawn([command, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    signal: signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

/** What a tool said, both streams: a filtered-out song is named on stdout. */
function clipped(run: Run): string {
  const text = `${run.stdout.trim()}\n${run.stderr.trim()}`.trim();
  return text.length > STDERR_LIMIT ? text.slice(-STDERR_LIMIT) : text;
}

/**
 * The metadata-only port the lookup route uses. It tries each configured
 * player client in order and maps failures exactly as the song fetch does.
 */
export function videoInfo(
  options: Pick<MediaOptions, "ytDlp" | "clients" | "log"> = {},
): VideoInfoFetcher {
  const ytDlp = options.ytDlp ?? "yt-dlp";
  const clients = options.clients ?? ["default", "android", "ios", "web_safari"];
  const log = options.log ?? (() => {});
  return async (youtubeUrl, { signal }) => {
    const url = youtubeWatchUrl(youtubeUrl);
    if (url === null) throw new SongError("youtube_unavailable", "that is not a YouTube watch link");
    let complaint = "";
    for (const client of clients) {
      const attempt = await run(ytDlp, buildInfoArgs(url, client), PROBE_TIMEOUT_MS, signal);
      if (attempt.code === 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(attempt.stdout);
        } catch {
          complaint = "the downloader gave invalid metadata";
          continue;
        }
        return parseVideoInfo(parsed);
      }
      complaint = clipped(attempt);
      log(`yt-dlp: info with client ${client} failed with ${attempt.code}: ${tail(complaint)}`);
      if (signal.aborted) throw new SongError("internal", "cancelled");
    }
    const failure = ytDlpError(complaint);
    log(`yt-dlp: giving up info as ${failure.code}: ${tail(complaint, 1)}`);
    throw failure;
  };
}

export function songFetcher(options: MediaOptions): SongFetcher {
  const ytDlp = options.ytDlp ?? "yt-dlp";
  const ffmpeg = options.ffmpeg ?? "ffmpeg";
  const ffprobe = options.ffprobe ?? "ffprobe";
  const clients = options.clients ?? ["default", "android", "ios", "web_safari"];
  const maxHeight = options.maxHeight ?? 240;
  const { maxSeconds, maxBytes } = options;
  const log = options.log ?? (() => {});

  /** Download the song, trying one player client after another. */
  async function download(url: string, dir: string, signal: AbortSignal): Promise<string> {
    let complaint = "";
    for (const client of clients) {
      const attempt = await run(
        ytDlp,
        buildYtDlpArgs({ url, dir, client, maxSeconds, maxBytes, maxHeight }),
        DOWNLOAD_TIMEOUT_MS,
        signal,
      );
      if (attempt.code === 0) {
        const written = await readdir(dir);
        const found = written.find((name) => name.startsWith(`${SOURCE_STEM}.`) && !name.endsWith(".json") && !name.endsWith(".part"));
        if (found !== undefined) return join(dir, found);
        complaint = "the downloader wrote no file";
        continue;
      }
      complaint = clipped(attempt);
      log(`yt-dlp: client ${client} failed with ${attempt.code}: ${tail(complaint)}`);
      if (signal.aborted) throw new SongError("internal", "cancelled");
    }
    const failure = ytDlpError(complaint);
    log(`yt-dlp: giving up as ${failure.code}: ${tail(complaint, 1)}`);
    throw failure;
  }

  return async function fetchSong(input: FetchSongInput): Promise<FetchedSong> {
    const { dir, signal } = input;
    await mkdir(dir, { recursive: true });

    let source: string;
    let title = "song";
    if (input.youtubeUrl !== undefined) {
      const url = youtubeWatchUrl(input.youtubeUrl);
      if (url === null) throw new SongError("youtube_unavailable", "that is not a YouTube watch link");
      source = await download(url, dir, signal);
      const info = await readInfo(join(dir, `${SOURCE_STEM}.info.json`));
      if (info.title !== null) title = info.title;
    } else {
      // The upload was written into the job's folder before the job started.
      source = join(dir, STORE_FILES.upload);
      const present = await stat(source).catch(() => null);
      if (present === null || present.size === 0) throw new SongError("unsupported_media", "the upload did not arrive");
    }

    const probe = await run(ffprobe, buildProbeArgs(source), PROBE_TIMEOUT_MS, signal);
    const duration = Number.parseFloat(probe.stdout.trim());
    if (probe.code !== 0 || !Number.isFinite(duration) || duration <= 0) {
      throw new SongError("unsupported_media", "the file is not a song ffprobe can read");
    }

    const streams = await run(ffprobe, buildStreamsArgs(source), PROBE_TIMEOUT_MS, signal);
    if (streams.code !== 0 || !/\baudio\b/.test(streams.stdout)) {
      throw new SongError("unsupported_media", "the file has no sound in it");
    }
    const hasVideo = /\bvideo\b/.test(streams.stdout);

    const videoPath = join(dir, STORE_FILES.video);
    const transcode = await run(
      ffmpeg,
      buildVideoArgs({ input: source, output: videoPath, hasVideo, maxHeight }),
      TRANSCODE_TIMEOUT_MS,
      signal,
    );
    if (transcode.code !== 0) {
      log(`ffmpeg: the video failed: ${clipped(transcode).split("\n").slice(-1)[0] ?? ""}`);
      throw new SongError("unsupported_media", "the video could not be encoded");
    }

    const audioPath = join(dir, AUDIO_FILE);
    const cut = await run(ffmpeg, buildAudioArgs(source, audioPath), TRANSCODE_TIMEOUT_MS, signal);
    if (cut.code !== 0) {
      log(`ffmpeg: the audio failed: ${clipped(cut).split("\n").slice(-1)[0] ?? ""}`);
      throw new SongError("unsupported_media", "the audio could not be encoded");
    }

    // Both cuts were made from it and nothing below reads it: a song is hundreds
    // of megabytes the volume would otherwise hold until the ttl swept it.
    await rm(source, { force: true });
    await rm(join(dir, `${SOURCE_STEM}.info.json`), { force: true });

    return { audioPath, title, duration };
  };
}

/** The title yt-dlp recorded, when it wrote one. */
async function readInfo(path: string): Promise<{ title: string | null }> {
  const file = Bun.file(path);
  if (!(await file.exists())) return { title: null };
  try {
    const parsed: unknown = await file.json();
    if (typeof parsed === "object" && parsed !== null && "title" in parsed) {
      const title = parsed.title;
      if (typeof title === "string" && title.trim() !== "") return { title: title.trim().slice(0, 200) };
    }
  } catch {
    // An unreadable sidecar only costs the title; the caller's own name is used.
  }
  return { title: null };
}

/** Cuts a window out of a song on disk with ffmpeg: the `AudioCutter` the OpenRouter timer is given. */
export function audioCutter(options: { ffmpeg?: string } = {}): AudioCutter {
  const ffmpeg = options.ffmpeg ?? "ffmpeg";
  return async (audio, fromSeconds, seconds, signal) => {
    if (!("path" in audio)) throw new SongError("internal", "a window can only be cut from a song on disk");
    const deadline = AbortSignal.timeout(TRANSCODE_TIMEOUT_MS);
    const proc = Bun.spawn([ffmpeg, ...buildWindowArgs(audio.path, fromSeconds, seconds)], {
      stdout: "pipe",
      stderr: "pipe",
      signal: signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
    });
    const [bytes, stderr, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0 || bytes.byteLength === 0) {
      throw new SongError("internal", `ffmpeg could not cut ${seconds.toFixed(1)}s at ${fromSeconds.toFixed(1)}s: ${tail(stderr) || `exit ${code}`}`);
    }
    return { bytes: new Uint8Array(bytes), format: "mp3" };
  };
}

export interface PianoMuxerOptions {
  /** Overrides for the binaries; the image installs them on the path. */
  readonly ffmpeg?: string;
  readonly ffprobe?: string;
}

/**
 * Lays the piano cover under the job's video with ffmpeg: the `PianoMuxer` the
 * pipeline is given. ffmpeg writes beside the result and the file is renamed
 * into place only once it is whole, so a failed or cancelled mux leaves no
 * `piano.mp4` for the server to offer.
 */
export function pianoMuxer(options: PianoMuxerOptions = {}): PianoMuxer {
  const ffmpeg = options.ffmpeg ?? "ffmpeg";
  const ffprobe = options.ffprobe ?? "ffprobe";
  return async ({ dir, piano, signal }) => {
    const video = join(dir, STORE_FILES.video);
    const cover = join(dir, PIANO_AUDIO_FILE);
    const output = join(dir, STORE_FILES.piano);
    const partial = `${output}.part`;
    try {
      const probe = await run(ffprobe, buildProbeArgs(video), PROBE_TIMEOUT_MS, signal);
      const seconds = Number.parseFloat(probe.stdout.trim());
      if (probe.code !== 0 || !Number.isFinite(seconds) || seconds <= 0) {
        throw new SongError("internal", `ffprobe could not read the video's length: ${tail(probe.stderr) || `exit ${probe.code}`}`);
      }
      await Bun.write(cover, piano);
      const mux = await run(ffmpeg, buildPianoArgs({ video, piano: cover, output: partial, seconds }), TRANSCODE_TIMEOUT_MS, signal);
      if (mux.code !== 0) throw new SongError("internal", `ffmpeg could not lay the piano under the video: ${tail(mux.stderr) || `exit ${mux.code}`}`);
      await rename(partial, output);
    } finally {
      await rm(cover, { force: true });
      await rm(partial, { force: true });
    }
  };
}
