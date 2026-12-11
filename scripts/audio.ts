/**
 * ffmpeg, as the script layer uses it: how long a song is, one piece of it, and
 * the click track mixed under it.
 *
 * The timing modules take these as plain functions, so none of them need a
 * process; that keeps them testable with a stub and keeps this file the only
 * place that shells out.
 */

import { CLICK_SAMPLE_RATE } from "../chart/clicks";
import { TimingError } from "../timing/errors";
import type { PieceAudio, PieceCutter } from "../timing/openrouter";
import type { AudioInput } from "../timing/types";

/** 16 kHz mono is what speech models take anyway, so nothing is lost cutting here. */
const PIECE_RATE = 16000;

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
    throw new TimingError("ffprobe", "the file reports no length, so it cannot be cut for the timing services");
  }
  return seconds;
}

/** Cut `audio` between two points, small and uncompressed, ready for one request. */
export async function cutPiece(audio: AudioInput, start: number, end: number): Promise<PieceAudio> {
  const bytes = await run(
    "ffmpeg",
    ["-v", "error", "-ss", start.toFixed(3), "-to", end.toFixed(3), "-i", fileOf(audio), "-ac", "1", "-ar", String(PIECE_RATE), "-c:a", "pcm_s16le", "-f", "wav", "-"],
    "ffmpeg",
  );
  return { bytes, format: "wav" };
}

/** The cutter the OpenRouter timer takes. */
export const ffmpegCutter: PieceCutter = { cut: cutPiece };

/**
 * Put the click track under the song, at full song level, so a click can be
 * compared with the syllable it was written for. The mix is as long as the song.
 */
export async function mixWithSong(song: AudioInput, clicksPath: string, outPath: string): Promise<void> {
  await run(
    "ffmpeg",
    [
      "-v", "error", "-y",
      "-i", fileOf(song),
      "-i", clicksPath,
      "-filter_complex",
      "[0:a][1:a]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]",
      "-map", "[a]",
      "-ar", String(CLICK_SAMPLE_RATE),
      outPath,
    ],
    "ffmpeg",
  );
}

