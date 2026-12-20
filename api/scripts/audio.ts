/**
 * ffmpeg, as the script layer uses it: how long a song is, and the click track
 * mixed under it.
 *
 * The timing modules take these as plain functions, so none of them need a
 * process; that keeps them testable with a stub and keeps this file the only
 * place that shells out.
 */

import { CLICK_SAMPLE_RATE } from "../../shared/src/chart/clicks";
import { TimingError } from "../src/timing/errors";
import type { AudioInput } from "../src/timing/types";

/** Run a binary and hand back stdout bytes; a non-zero exit is a TimingError. */
async function run(command: string, args: readonly string[], source: string): Promise<Uint8Array> {
  const process = Bun.spawn([command, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(process.stdout).arrayBuffer(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  if (code !== 0) {
    throw new TimingError(source, `exited with code ${code}`, stderr.trim() || null);
  }
  return new Uint8Array(stdout);
}

function fileOf(audio: AudioInput): string {
  if ("path" in audio) return audio.path;
  throw new TimingError("ffmpeg", "audio has to be a file on disk for ffmpeg; write the bytes out first");
}

/** The song's length in seconds, as ffprobe reads it from the container. */
export async function audioDuration(audio: AudioInput): Promise<number> {
  const bytes = await run(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", fileOf(audio)],
    "ffprobe",
  );
  const seconds = Number(Buffer.from(bytes).toString().trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new TimingError("ffprobe", "the file reports no length, so its click track cannot be laid out");
  }
  return seconds;
}

/**
 * Put a second track under the song at full level, so a click or a guide tone
 * can be compared with the syllable it was written for. The mix is as long as
 * the song.
 */
export async function mixWithSong(song: AudioInput, trackPath: string, outPath: string): Promise<void> {
  await run(
    "ffmpeg",
    [
      "-v", "error", "-y",
      "-i", fileOf(song),
      "-i", trackPath,
      "-filter_complex",
      "[0:a][1:a]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]",
      "-map", "[a]",
      "-ar", String(CLICK_SAMPLE_RATE),
      outPath,
    ],
    "ffmpeg",
  );
}

/** Mono speech-band mp3: the preview carries its audio inside its own HTML. */
const PREVIEW_RATE = 24000;
const PREVIEW_BITRATE = "40k";

/**
 * Write `seconds` of the song from `start` as a small mono mp3.
 *
 * The file is embedded in the preview page, so it has to stay well under a
 * megabyte for a minute and a half; 40 kbps mono is under half that, and this
 * page is judged against a sung voice, not for how it sounds.
 */
export async function cutExcerpt(
  song: AudioInput,
  start: number,
  seconds: number,
  outPath: string,
): Promise<void> {
  await run(
    "ffmpeg",
    [
      // Seeking after the input decodes from the start and discards: the cut is
      // sample-accurate, and this preview exists to judge words against sound.
      "-v", "error", "-y",
      "-i", fileOf(song),
      "-vn",
      "-ss", String(start),
      "-t", String(seconds),
      "-ac", "1",
      "-ar", String(PREVIEW_RATE),
      "-b:a", PREVIEW_BITRATE,
      "-f", "mp3",
      outPath,
    ],
    "ffmpeg",
  );
}

