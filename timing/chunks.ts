/**
 * Cutting a song into the pieces OpenRouter will accept, and putting the
 * answers back together.
 *
 * The endpoint times out after 60 seconds of upstream work, so a song goes out
 * as one-minute pieces. Neighbouring pieces overlap, because a word that starts
 * at the very end of one piece is often transcribed by neither it nor the next;
 * with an overlap the word lands whole in at least one piece, and the merge
 * keeps each word once.
 *
 * Nothing here touches audio: the caller cuts and reads the bytes.
 */

import type { TimedWord } from "./types";

/** One request's worth of audio. Seconds on the song's own timeline. */
export interface Chunk {
  index: number;
  start: number;
  end: number;
}

/** A minute fits the endpoint's 60 s upstream timeout. */
export const PIECE_SECONDS = 60;

/**
 * Two seconds covers any single sung word, at both ends of the seam, while
 * keeping the duplicated audio (and the duplicate transcription) small.
 */
export const OVERLAP_SECONDS = 2;

/** Where the pieces fall for a song of `duration` seconds. */
export function planChunks(
  duration: number,
  pieceSeconds: number = PIECE_SECONDS,
  overlapSeconds: number = OVERLAP_SECONDS,
): Chunk[] {
  if (!(duration > 0)) return [];
  if (!(pieceSeconds > 0)) throw new Error("piece seconds must be positive");
  const overlap = Math.min(Math.max(overlapSeconds, 0), pieceSeconds / 2);
  const hop = pieceSeconds - overlap;
  const chunks: Chunk[] = [];
  for (let index = 0, start = 0; start < duration; index += 1, start += hop) {
    const end = Math.min(start + pieceSeconds, duration);
    chunks.push({ index, start, end });
    if (end >= duration) break;
  }
  return chunks;
}

/** One piece's answer, with the times still relative to that piece. */
export interface ChunkWords {
  chunk: Chunk;
  words: readonly TimedWord[];
}

/**
 * Shift each piece's words onto the song's timeline and keep each word once.
 *
 * The seam between two pieces is the middle of their overlap: a word centred
 * before it belongs to the earlier piece, a word centred after it to the later
 * one. That rule never needs the two pieces to agree on spelling, and it cannot
 * drop a word, because every word has a midpoint and every midpoint falls on
 * exactly one side of every seam.
 */
export function mergeChunkWords(pieces: readonly ChunkWords[]): TimedWord[] {
  const merged: TimedWord[] = [];
  for (let index = 0; index < pieces.length; index += 1) {
    const { chunk, words } = pieces[index]!;
    const previous = pieces[index - 1];
    const next = pieces[index + 1];
    // Read the seam off the two chunks, never off the configured overlap: the
    // last piece is cut short by the end of the song, so a seam computed from
    // each side's own length would land in two different places and keep a
    // word twice.
    const floor = previous === undefined ? Number.NEGATIVE_INFINITY : (previous.chunk.end + chunk.start) / 2;
    const cut = next === undefined ? Number.POSITIVE_INFINITY : (chunk.end + next.chunk.start) / 2;
    for (const word of words) {
      const start = Math.max(0, word.start + chunk.start);
      const end = Math.max(start, word.end + chunk.start);
      const middle = (start + end) / 2;
      if (middle < floor || middle >= cut) continue;
      merged.push({ text: word.text, start, end, ...(word.confidence === undefined ? {} : { confidence: word.confidence }) });
    }
  }
  return merged;
}
