/**
 * Cutting a chart and its pitch track down to the seconds a preview plays.
 *
 * The preview is one HTML file that must open anywhere, so it carries a short
 * excerpt: every time it holds is relative to the excerpt's start, and nothing
 * outside the window is written into it.
 *
 * Pure; no I/O.
 */

import type { PitchFrame, SongChart } from "./types";

/** Where an excerpt starts in the song and where it ends. Seconds, song time. */
export interface ExcerptWindow {
  start: number;
  end: number;
}

export interface ExcerptOptions {
  /** Song seconds the window starts at; omitted, it starts near the 30% mark. */
  start?: number;
  /** Length of the window. */
  seconds?: number;
}

/** Ninety seconds keeps the embedded mp3 and the whole file small. */
export const DEFAULT_SECONDS = 90;
/** Where the second verse roughly begins: the phrase nearest this share of the song. */
const START_FRACTION = 0.3;

/**
 * The window an excerpt covers.
 *
 * Without `start`, the window begins at the phrase nearest `START_FRACTION` of
 * the song, which lands in the second verse of a typical pop song; the window
 * still spans whole seconds, and a phrase is never cut in half by the choice.
 */
export function excerptWindow(chart: SongChart, options: ExcerptOptions = {}): ExcerptWindow {
  const duration = chart.source.duration;
  const seconds = Math.max(options.seconds ?? DEFAULT_SECONDS, 1);
  let start = options.start;
  if (start === undefined) {
    if (chart.phrases.length === 0) {
      start = 0;
    } else {
      const target = duration * START_FRACTION;
      let nearest = chart.phrases[0]!.start;
      for (const phrase of chart.phrases) {
        if (Math.abs(phrase.start - target) < Math.abs(nearest - target)) nearest = phrase.start;
      }
      start = nearest;
    }
  }
  if (!Number.isFinite(start) || start < 0) throw new Error(`excerpt start must be seconds ≥ 0, got ${start}`);
  if (duration > 0 && start >= duration) throw new Error(`excerpt starts at ${start}s, past the song's ${duration}s`);
  const end = duration > 0 ? Math.min(start + seconds, duration) : start + seconds;
  return { start, end };
}

/**
 * One span's edges relative to the window, or null when it falls outside.
 *
 * A span the aligner gave no width — a syllable whose start is its end, which
 * is common where a line was squeezed into one instant — is kept when it lies
 * inside the window. Dropping it would drop a word's first letters and glue the
 * lyric line around the hole.
 */
function sliceSpan(start: number, end: number, window: ExcerptWindow): [number, number] | null {
  if (end < start) return null;
  // A span starting in the window is in it, however wide; one that starts before
  // the window is in it only if it reaches past the window's start.
  if (start >= window.start) {
    if (start >= window.end) return null;
  } else if (end <= window.start) {
    return null;
  }
  const from = Math.max(start, window.start);
  const to = Math.min(end, window.end);
  if (to < from) return null;
  return [from - window.start, to - window.start];
}

/**
 * The chart with only what the window covers, every time relative to its start.
 *
 * A phrase is kept when any part of it falls inside the window, and so is each
 * syllable and note; their edges are clipped to the window, so a phrase that
 * straddles the start begins at 0 rather than at a negative time.
 */
export function sliceChart(chart: SongChart, window: ExcerptWindow): SongChart {
  const phrases = [];
  for (const phrase of chart.phrases) {
    const start = Math.max(phrase.start, window.start);
    const end = Math.min(phrase.end, window.end);
    if (end <= start) continue;
    const syllables = [];
    for (const syllable of phrase.syllables) {
      const span = sliceSpan(syllable.start, syllable.end, window);
      if (span === null) continue;
      const notes = [];
      for (const note of syllable.notes) {
        const noteSpan = sliceSpan(note.start, note.end, window);
        if (noteSpan === null) continue;
        notes.push({ midi: note.midi, start: noteSpan[0], end: noteSpan[1] });
      }
      syllables.push({ ...syllable, start: span[0], end: span[1], notes });
    }
    if (syllables.length === 0) continue;
    phrases.push({ start: start - window.start, end: end - window.start, line: phrase.line, syllables });
  }
  return { ...chart, phrases };
}

/**
 * The frames the window covers, with their times relative to its start.
 *
 * The window's edges fall between frames, so a frame exactly on the start is
 * kept and one exactly on the end is not: a frame at 0 is the pitch there.
 */
export function sliceFrames(frames: readonly PitchFrame[], window: ExcerptWindow): PitchFrame[] {
  const kept: PitchFrame[] = [];
  for (const frame of frames) {
    if (frame.time < window.start || frame.time >= window.end) continue;
    kept.push({ time: frame.time - window.start, hz: frame.hz });
  }
  return kept;
}
