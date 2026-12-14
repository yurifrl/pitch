/**
 * Where one phrase of a chart goes on the singing screen's stage.
 *
 * The stage is the mock's band inside the phone frame: 390 wide and 428 tall,
 * a gutter of note names on the left, one row per semitone, and the words
 * spread across the width in the order they are sung. A word's x is not its
 * time: every word gets the width its text needs, words sit 8px apart when their
 * notes are neighbours and tuck 10px when they are rows apart, and whatever
 * width is left over goes to the notes that are held. The now marker walks that
 * axis line by line, so time maps to x through the words themselves.
 *
 * A phrase too long for one screen is cut in two at the word boundary nearest
 * its time midpoint: nine words of 22px text is what one stage holds.
 *
 * Pure: no I/O and no font. Text is measured by the caller, so the build-time
 * preview can estimate it and the page can re-measure with the font it draws,
 * without either one owning the layout.
 */

import { hzToMidi, midiToNoteName } from "./pitch";
import { UNSURE_CONFIDENCE } from "./types";
import type { ChartPhrase, ChartSyllable, PitchFrame } from "./types";

/** Text width in pixels at a font size; the page passes a canvas measurement. */
export type MeasureText = (text: string, fontSize: number) => number;

export interface LayoutOptions {
  /** Stage width, gutter included. */
  width?: number;
  /** Left column reserved for note names. */
  gutter?: number;
  /** Space kept right of the last word. */
  rightPad?: number;
  /** Stage height; the rows share it with the strip. */
  height?: number;
  /** Space above the first row and under the last. */
  pad?: number;
  /**
   * Rows to draw, whatever this phrase's own range asks for: `songRows` gives a
   * song one count, so every phrase shares the grid and one can follow another
   * across the stage without the rows moving.
   */
  rows?: number;
  /** Keep the strip for words with no note even when this phrase has none. */
  strip?: boolean;
}

type Resolved = Required<Omit<LayoutOptions, "rows" | "strip">> & Pick<LayoutOptions, "rows" | "strip">;

const DEFAULTS = {
  width: 390,
  gutter: 40,
  rightPad: 12,
  height: 428,
  pad: 5,
} as const satisfies Resolved;

/** The phone frame the singing screen draws its stage in, as the mock draws it. */
export const STAGE = {
  width: DEFAULTS.width,
  height: DEFAULTS.height,
  gutter: DEFAULTS.gutter,
  pad: DEFAULTS.pad,
} as const;

/** The mock's 22px, and the size below which a lyric stops being readable. */
export const FONT_MAX = 22;
export const FONT_MIN = 15;
/** A row shorter than this multiple of the font stacks two semitones' text. */
const ROW_FIT = 1.32;
/** Rows always drawn, so a phrase of two notes does not stretch over the stage. */
const MIN_ROWS = 11;
/** A note this long gets the stretch line and its word split into letters. */
export const HELD_SECONDS = 0.5;
/** Space between two words whose notes are on the same or a neighbouring row. */
const GAP_NEAR = 8;
/** Rows further apart than that may tuck: their text never meets. */
const GAP_FAR = -10;
/** Width a held note's stretch line takes, and a stepped melisma connector. */
const STRETCH = 22;
const MELISMA = 40;
/** A run longer than this is a glissando, not a melody: shown as its first note. */
const MAX_NOTES = 3;
/**
 * The "?" of a guessed note: its size as a multiple of the syllable's font, and
 * the clear space between the text and it. The room it takes is measured from
 * the glyph itself rather than guessed from the font, because a mark narrower
 * than the glyph it holds puts the "?" on top of the word.
 */
export const MARKER_FONT = 0.8;
export const MARKER_GAP = 4;
/** The band at the bottom for syllables with no note, and its text size. */
const STRIP_HEIGHT = 32;
const STRIP_FONT = 13;
/** Baseline below a row's centre, as a multiple of the font. */
const BASELINE = 0.35;
/** Above this many syllables a phrase is cut into two screens. */
export const MAX_SCREEN_SYLLABLES = 9;

/** Chart confidence under which the eye is told to look: the editor's threshold. */
export { UNSURE_CONFIDENCE as UNSURE_BELOW } from "./types";

export interface StageRow {
  midi: number;
  /** Scientific name with the sharp the screen draws: "C♯4". */
  name: string;
  /** The row is a black key, drawn darker with a quieter label. */
  sharp: boolean;
  /** Vertical centre of the row. */
  y: number;
}

export interface Stage {
  width: number;
  height: number;
  gutter: number;
  pad: number;
  rowHeight: number;
  fontSize: number;
  /** The midi of the top row; the rows count down from it. */
  top: number;
  /** The rows drawn, top first. */
  rows: StageRow[];
  /** Bottom of the last row, where the strip starts. */
  rowsBottom: number;
  /** Height kept for syllables with no note; 0 when the phrase has none. */
  stripHeight: number;
  /** The size the strip's words are drawn at; smaller than the rows'. */
  stripFont: number;
}

/** One note of a syllable, placed on its row. */
export interface LayoutNote {
  midi: number;
  start: number;
  end: number;
  y: number;
}

/** Where a syllable's text is drawn. */
export interface LayoutBox {
  x: number;
  width: number;
  /** Where an SVG `<text>` puts its baseline. */
  baseline: number;
}

export interface ScreenSyllable {
  /** The syllable's text, spelled as the chart spells it. */
  text: string;
  /** The chart guessed this note: drawn in the guessing colour, with a mark. */
  unsure: boolean;
  /** Index into the phrase's syllables, for the page's own facts about it. */
  index: number;
  start: number;
  end: number;
  /** The row the word starts on: its first note, or null when it has none. */
  midi: number | null;
  /** Split into first and last letters, with a line between them. */
  held: boolean;
  /** Width reserved after the text for the stretch line or the steps. */
  connector: number;
  /** Width reserved after the text and the line for the "?" of a guessed note. */
  marker: number;
  /** Width the text itself was given; narrower than measured when the row is full. */
  textWidth: number;
  /** No note: the word lives on the strip at the bottom, not on a row. */
  onStrip: boolean;
  notes: LayoutNote[];
  box: LayoutBox;
}

/** One screen of a phrase: one still of the stage, and the words on it. */
export interface Screen {
  start: number;
  end: number;
  stage: Stage;
  syllables: ScreenSyllable[];
}

export interface PhraseLayout {
  start: number;
  end: number;
  stage: Stage;
  /** One screen, or two when the phrase is too long for one. */
  screens: Screen[];
}

/** No note at all, or a confidence the editor would not sign off on. */
export function isUnsure(syllable: Pick<ChartSyllable, "confidence" | "notes">): boolean {
  return syllable.notes.length === 0 || syllable.confidence < UNSURE_CONFIDENCE;
}

/**
 * A note the tracker only half heard. Drawn amber with a "?", so the eye knows
 * the chart is guessing; a syllable with no note is a different thing and goes
 * to the strip instead.
 */
export function isGuess(syllable: Pick<ChartSyllable, "confidence" | "notes">): boolean {
  return syllable.notes.length > 0 && syllable.confidence < UNSURE_CONFIDENCE;
}

/** Left and right of the axis the words are spread over, which every screen shares. */
export function axisOf(options: LayoutOptions = {}): { left: number; right: number } {
  const opts = { ...DEFAULTS, ...options };
  return { left: opts.gutter + 12, right: opts.width - opts.rightPad };
}

/**
 * The line's syllables grouped into the words they were split from.
 *
 * The timing step is the only place a word break is known, because it is the
 * step that cut each word into syllables; it records the break on the syllable
 * as `wordStart`. Nothing here reads the times or the spelling: an alignment
 * that put a whole line in one instant gives every syllable the same time, and
 * a comma closes a word with no space after it, so a grouping inferred from
 * either glues or splits the wrong things.
 */
export function lineWords(phrase: { syllables: readonly ChartSyllable[] }): number[][] {
  const words: number[][] = [];
  phrase.syllables.forEach((syllable, index) => {
    if (index === 0 || syllable.wordStart) words.push([]);
    words[words.length - 1]!.push(index);
  });
  return words;
}

/** Lay out one phrase: its stage, and one or two screens of words on it. */
export function layoutPhrase(
  phrase: ChartPhrase,
  measure: MeasureText,
  options: LayoutOptions = {},
): PhraseLayout {
  const opts = { ...DEFAULTS, ...options };
  const syllables = [...phrase.syllables].sort((a, b) => a.start - b.start);
  const start = Math.min(phrase.start, syllables[0]?.start ?? phrase.start);
  const end = Math.max(phrase.end, syllables.at(-1)?.end ?? phrase.end, start + 0.001);
  const stage = stageOf(syllables, opts);
  const ranges = screensOf(syllables, start, end);
  const { left, right } = axisOf(opts);
  const avail = right - left;

  // The rows set the tallest font; the fullest screen may still ask for less.
  for (let font = stage.fontSize; font >= FONT_MIN; font -= 0.5) {
    stage.fontSize = font;
    const fits = ranges.every(
      ([from, to]) => usedWidth(syllables.slice(from, to), font, stage, measure) <= avail,
    );
    if (fits) break;
  }

  const screens = ranges.map(([from, to]) => {
    const onScreen = syllables.slice(from, to);
    return {
      start: onScreen[0]!.start,
      end: onScreen.at(-1)!.end,
      stage,
      syllables: place(onScreen, from, stage, measure, opts),
    };
  });
  return { start, end, stage, screens };
}

/** Rows for a range of `span` semitones in a band that tall. */
function rowsFor(span: number, band: number): number {
  // Three rows of air above and below, like the mock, until the range needs them.
  const room = Math.max(MIN_ROWS, Math.floor(band / (FONT_MIN * ROW_FIT)));
  return Math.min(Math.max(MIN_ROWS, span + 3), room);
}

/**
 * One row count for a whole song: what its widest phrase needs, with the strip
 * kept. Laid out with `{ rows: songRows(...), strip: true }`, every phrase has
 * the same grid, so the stage can scroll from one to the next.
 */
export function songRows(phrases: readonly Pick<ChartPhrase, "syllables">[], options: LayoutOptions = {}): number {
  const opts = { ...DEFAULTS, ...options };
  let span = 0;
  for (const phrase of phrases) {
    const midis = phrase.syllables.flatMap((syllable) => syllable.notes.map((note) => note.midi));
    if (midis.length > 0) span = Math.max(span, Math.max(...midis) - Math.min(...midis) + 1);
  }
  return rowsFor(span, opts.height - 2 * opts.pad - STRIP_HEIGHT);
}

/** The rows, their height and the font the phrase's semitone range allows. */
function stageOf(syllables: readonly ChartSyllable[], opts: Resolved): Stage {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const syllable of syllables) {
    for (const note of syllable.notes) {
      low = Math.min(low, note.midi);
      high = Math.max(high, note.midi);
    }
  }
  const pitched = high >= low;
  const stripHeight = opts.strip || syllables.some((syllable) => syllable.notes.length === 0) ? STRIP_HEIGHT : 0;
  const band = opts.height - 2 * opts.pad - stripHeight;
  const span = pitched ? high - low + 1 : 0;
  const rows = opts.rows ?? rowsFor(span, band);
  const rowHeight = band / rows;
  // Rows always fit FONT_MIN, because the row count is capped by that size.
  const fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.floor((rowHeight / ROW_FIT) * 2) / 2));
  // Centre the range in the rows; a phrase with no note sits around C4.
  const top = pitched ? high + Math.max(0, Math.floor((rows - span) / 2)) : 60 + Math.floor(rows / 2);
  const stage: Stage = {
    width: opts.width,
    height: opts.height,
    gutter: opts.gutter,
    pad: opts.pad,
    rowHeight,
    fontSize,
    top,
    rows: [],
    rowsBottom: opts.pad + rows * rowHeight,
    stripHeight,
    stripFont: STRIP_FONT,
  };
  for (let i = 0; i < rows; i += 1) {
    const midi = top - i;
    const name = midiToNoteName(midi).replace("#", "♯");
    stage.rows.push({ midi, name, sharp: name.includes("♯"), y: rowY(stage, midi) });
  }
  return stage;
}

/**
 * Vertical centre of a row; a fractional midi lands between two of them, and
 * one off the stage is held at its edge.
 */
export function rowY(stage: Stage, midi: number): number {
  const y = stage.pad + (stage.top - midi) * stage.rowHeight + stage.rowHeight / 2;
  return Math.min(Math.max(y, stage.pad + 1), stage.rowsBottom - 1);
}

/** Syllable ranges of the phrase's screens: one, or two split at a word boundary. */
function screensOf(
  syllables: readonly ChartSyllable[],
  start: number,
  end: number,
): Array<[number, number]> {
  if (syllables.length <= MAX_SCREEN_SYLLABLES) return [[0, syllables.length]];
  const middle = (start + end) / 2;
  const boundaries = lineWords({ syllables })
    .slice(1)
    .map((word) => word[0]!);
  const split =
    boundaries.length === 0
      ? Math.ceil(syllables.length / 2)
      : boundaries.reduce((best, at) =>
          Math.abs(syllables[at]!.start - middle) < Math.abs(syllables[best]!.start - middle) ? at : best,
        );
  return [
    [0, split],
    [split, syllables.length],
  ];
}
/** A syllable's share of the width, before it is placed. */
interface Part {
  index: number;
  start: number;
  end: number;
  midi: number | null;
  held: boolean;
  onStrip: boolean;
  /** The chart guessed, or gave the syllable more notes than a stage may show. */
  unsure: boolean;
  /** Width of the text alone. */
  text: number;
  connector: number;
  marker: number;
  /** What the word asks for: text, line and mark. */
  natural: number;
  /** Share of the leftover width, which only held notes claim. */
  weight: number;
  notes: LayoutNote[];
}

function partOf(
  syllable: ChartSyllable,
  index: number,
  font: number,
  stage: Stage,
  measure: MeasureText,
): Part {
  const onStrip = syllable.notes.length === 0;
  // A stage shows a note or two of a run: a glissando through seven semitones has
  // nothing to read, so the run collapses to the note it starts on and the word
  // says so with the guess mark instead.
  const many = syllable.notes.length > MAX_NOTES;
  const melisma = syllable.notes.length >= 2 && !many;
  const held = !onStrip && (melisma || syllable.end - syllable.start >= HELD_SECONDS);
  const size = onStrip ? STRIP_FONT : font;
  const text = measure(syllable.text, size);
  const connector = held ? (melisma ? MELISMA : STRETCH) : 0;
  // The guess mark is the syllable's own honesty, not the row's: a word the
  // tracker could not place sits on the strip, and that is the same uncertainty
  // the amber mark says on a row.
  const guess = many || syllable.confidence < UNSURE_CONFIDENCE;
  const marker = guess ? measure("?", size * MARKER_FONT) + MARKER_GAP : 0;
  return {
    index,
    start: syllable.start,
    end: syllable.end,
    midi: syllable.notes[0]?.midi ?? null,
    held,
    onStrip,
    unsure: guess,
    text,
    connector,
    marker,
    natural: text + connector + marker,
    weight: held ? syllable.end - syllable.start : 0,
    notes: (many ? syllable.notes.slice(0, 1) : syllable.notes).map((note) => ({
      midi: note.midi,
      start: note.start,
      end: note.end,
      y: rowY(stage, note.midi),
    })),
  };
}

/**
 * Space between two words: rows apart may tuck, neighbours keep their distance.
 *
 * A word with no note sits on the strip, alone in its band, so tucking it
 * buys nothing and would run its text into the word beside it.
 */
/** Two words whose text would meet if they shared an x: one row or neighbours. */
function crowds(a: Part, b: Part): boolean {
  if (a.midi === null || b.midi === null) return a.midi === b.midi;
  return Math.abs(a.midi - b.midi) <= 1;
}

function gapBetween(previous: Part, next: Part): number {
  if (previous.midi === null || next.midi === null) return GAP_NEAR;
  return Math.abs(previous.midi - next.midi) <= 1 ? GAP_NEAR : GAP_FAR;
}

function usedWidth(
  syllables: readonly ChartSyllable[],
  font: number,
  stage: Stage,
  measure: MeasureText,
): number {
  let used = 0;
  let previous: Part | null = null;
  syllables.forEach((syllable, i) => {
    const part = partOf(syllable, i, font, stage, measure);
    if (previous) used += gapBetween(previous, part);
    used += part.natural;
    previous = part;
  });
  return used;
}

/**
 * Spread the words across the axis. The air between words goes first when the
 * row is full, then the words themselves shrink into their boxes; the page
 * squeezes any text that still overflows the box it was given.
 */
function place(
  syllables: readonly ChartSyllable[],
  base: number,
  stage: Stage,
  measure: MeasureText,
  opts: Resolved,
): ScreenSyllable[] {
  const { left, right } = axisOf(opts);
  const avail = right - left;
  const parts = syllables.map((syllable, i) => partOf(syllable, i + base, stage.fontSize, stage, measure));
  const gaps = parts.map((part, i) => (i === 0 ? 0 : gapBetween(parts[i - 1]!, part)));
  const natural = parts.reduce((total, part) => total + part.natural, 0);
  const positive = gaps.reduce((total, gap) => total + Math.max(0, gap), 0);
  const weight = parts.reduce((total, part) => total + part.weight, 0);
  // A tuck is judged against the word before; two tucks in a row can still land a
  // word on one two places back on its own row. Such a word is lifted clear of
  // it by the missing room, which no squeeze takes back. The squeeze changes
  // the widths the lift was measured with, so the pass repeats until it holds.
  const lift = parts.map(() => 0);
  let xs: Array<[number, number]> = [];
  let squeeze = 1;
  let gapScale = 1;
  let spare = 0;
  for (let pass = 0; pass < 8; pass += 1) {
    const fixed = gaps.reduce((total, gap, i) => total + Math.min(0, gap) + lift[i]!, 0);
    gapScale = 1;
    if (natural + positive + fixed > avail && positive > 0) {
      gapScale = Math.max(0, (avail - natural - fixed) / positive);
    }
    const used = natural + positive * gapScale + fixed;
    squeeze = used > avail ? avail / used : 1;
    spare = Math.max(0, avail - used);
    let cursor = left;
    xs = parts.map((part, i) => {
      const gap = gaps[i]!;
      cursor += (gap > 0 ? gap * gapScale : gap) + lift[i]!;
      const grow = weight > 0 && part.weight > 0 ? (spare * part.weight) / weight : 0;
      const at: [number, number] = [cursor, part.natural * squeeze + grow];
      cursor += at[1];
      return at;
    });
    let moved = false;
    parts.forEach((part, i) => {
      if (gaps[i]! >= 0) return;
      for (let k = 0; k < i - 1; k += 1) {
        if (!crowds(parts[k]!, part)) continue;
        const short = xs[k]![0] + xs[k]![1] + GAP_NEAR - xs[i]![0];
        if (short > 1e-6) {
          lift[i] = lift[i]! + short;
          moved = true;
        }
      }
    });
    if (!moved) break;
  }

  return parts.map((part, i) => {
    const [x, width] = xs[i]!;
    const box: LayoutBox = {
      x,
      width,
      baseline: part.onStrip
        ? stage.rowsBottom + stage.stripHeight / 2 + STRIP_FONT * BASELINE
        : rowY(stage, part.midi ?? stage.rows[0]!.midi) + stage.fontSize * BASELINE,
    };
    const syllable = syllables[i]!;
    return {
      text: syllable.text,
      unsure: part.unsure,
      index: part.index,
      start: part.start,
      end: part.end,
      midi: part.midi,
      held: part.held,
      connector: part.connector * squeeze,
      marker: part.marker * squeeze,
      textWidth: part.text * squeeze,
      onStrip: part.onStrip,
      notes: part.notes,
      box,
    };
  });
}

/**
 * Where on the axis a time falls: through each word while it is sung, and
 * across the space to the next one between them, so the place never jumps.
 */
export function timeToX(screen: Screen, time: number): number {
  const first = screen.syllables[0];
  const last = screen.syllables.at(-1);
  if (!first || !last) return screen.stage.gutter;
  if (time <= first.start) return first.box.x;
  let before = first;
  for (const syllable of screen.syllables) {
    if (time < syllable.start) {
      const from = before.box.x + before.box.width;
      const gap = syllable.start - before.end;
      return gap <= 0 ? syllable.box.x : from + ((time - before.end) / gap) * (syllable.box.x - from);
    }
    if (time <= syllable.end) {
      return syllable.box.x + ((time - syllable.start) / Math.max(syllable.end - syllable.start, 0.001)) * syllable.box.width;
    }
    before = syllable;
  }
  return last.box.x + last.box.width;
}

export interface TrailOptions {
  /** Points are thinned to this many per screen. */
  maxPoints?: number;
  /** A silence longer than this ends the line rather than bridging it. */
  gapSeconds?: number;
  /** Two readings further apart than this are two notes, not one glide. */
  maxJump?: number;
  /** Distance two points must differ by, in pixels, to both be kept. */
  minStep?: number;
}

/**
 * The measured pitch drawn onto a laid-out screen, as polylines in stage pixels.
 *
 * Every line break is a fact the eye needs: a frame with no voice, a silence,
 * a jump no voice makes in one frame, or a reading off the rows the stage draws.
 * Each of those ends the line instead of being bridged, because bridging draws a
 * vertical bar where the tracker was wrong, and clamping draws a false one along
 * the edge. Only the readings inside the rows are drawn at all.
 */
export function pitchPolylines(
  screen: Screen,
  frames: readonly PitchFrame[],
  options: TrailOptions = {},
): Array<Array<[number, number]>> {
  const { maxPoints = 240, gapSeconds = 0.03, maxJump = 3, minStep = 1.6 } = options;
  const stage = screen.stage;
  const top = stage.rows[0]!.midi;
  const bottom = stage.rows.at(-1)!.midi;
  const lines: Array<Array<[number, number]>> = [];
  let run: Array<[number, number]> = [];
  let previous: [number, number] | null = null;
  let lastTime = Number.NEGATIVE_INFINITY;
  let lastMidi: number | null = null;

  const flush = (): void => {
    if (run.length > 1) lines.push(run);
    run = [];
    previous = null;
    lastMidi = null;
  };

  for (const frame of frames) {
    if (frame.time < screen.start - 0.001 || frame.time > screen.end + 0.001) continue;
    const midi = hzToMidi(frame.hz);
    if (midi === null || midi > top || midi < bottom) {
      flush();
      lastTime = frame.time;
      continue;
    }
    if (frame.time - lastTime > gapSeconds) flush();
    if (lastMidi !== null && Math.abs(midi - lastMidi) > maxJump) flush();
    lastTime = frame.time;
    lastMidi = midi;
    const point: [number, number] = [
      Math.round(timeToX(screen, frame.time) * 10) / 10,
      Math.round(rowY(stage, midi) * 10) / 10,
    ];
    if (previous && Math.abs(point[0] - previous[0]) < minStep && Math.abs(point[1] - previous[1]) < minStep) {
      continue;
    }
    run.push(point);
    previous = point;
  }
  flush();

  return lines.map((line) => decimate(line, maxPoints));
}

/** Keep a long line's shape while writing fewer points. */
function decimate(line: Array<[number, number]>, maxPoints: number): Array<[number, number]> {
  if (line.length <= maxPoints) return line;
  const step = line.length / maxPoints;
  const kept: Array<[number, number]> = [];
  for (let i = 0; i < maxPoints; i += 1) kept.push(line[Math.floor(i * step)]!);
  kept.push(line.at(-1)!);
  return kept;
}

/** The rows the gutter marks: the note the phrase sings most, and its range. */
export function phraseMarks(syllables: readonly ChartSyllable[]): {
  target: number | null;
  band: [number, number] | null;
} {
  const counts = new Map<number, number>();
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const syllable of syllables) {
    for (const note of syllable.notes) {
      low = Math.min(low, note.midi);
      high = Math.max(high, note.midi);
    }
    const midi = syllable.notes[0]?.midi;
    if (midi !== undefined) counts.set(midi, (counts.get(midi) ?? 0) + 1);
  }
  let target: number | null = null;
  let most = 0;
  for (const [midi, count] of counts) {
    if (count <= most) continue;
    most = count;
    target = midi;
  }
  return { target, band: low <= high ? [low, high] : null };
}

/** The screen's words, as text with its first and last syllable on the screen. */
export function screenWords(phrase: ChartPhrase, screen: Screen): Array<[string, number, number]> {
  const first = screen.syllables[0]?.index ?? 0;
  const last = screen.syllables.at(-1)?.index ?? -1;
  const words: Array<[string, number, number]> = [];
  for (const word of lineWords(phrase)) {
    const from = Math.max(word[0]!, first);
    const to = Math.min(word.at(-1)!, last);
    if (from > to) continue;
    const text = phrase.syllables
      .slice(from, to + 1)
      .map((syllable) => syllable.text)
      .join("");
    words.push([text, from - first, to - first]);
  }
  return words;
}

/** The line drawn past a syllable's text: a held note's stretch, or a melisma's steps. */
export interface SyllableLine {
  kind: "stretch" | "melisma";
  /** Where the line starts (past the text and its "?") and ends. */
  lx0: number;
  lx1: number;
  /** The row the line starts on. */
  y: number;
  /** SVG path of the whole line. */
  path: string;
  /** The dots at either end of each melisma step; none for a stretch. */
  dots: Array<[number, number]>;
}

/**
 * The line past a syllable's text, as the mock draws "luz" and "gar": level on
 * each note's row, then a short curve to the next, each step where its note
 * starts and kept inside the room so the line never runs back over the word.
 * Null when the syllable has no line or no room for one.
 */
export function syllableLine(screen: Screen, syllable: ScreenSyllable): SyllableLine | null {
  const reach = syllable.box.x + syllable.box.width;
  const fromText = syllable.box.x + syllable.textWidth + (syllable.unsure ? syllable.marker : 0) + 4;
  const first = syllable.notes[0];
  if (first === undefined) return null;
  if (syllable.notes.length > 1 && reach - fromText > 12) {
    const lx0 = fromText;
    const lx1 = reach - 2;
    const k = syllable.notes.length - 1;
    const r = Math.min(14, (lx1 - lx0) / (2 * k + 1));
    let path = `M${lx0},${first.y}`;
    const dots: Array<[number, number]> = [];
    for (let i = 1; i <= k; i += 1) {
      const lo = lx0 + r + (i - 1) * 2 * r;
      const hi = Math.max(lo, lx1 - r - (k - i) * 2 * r);
      const at = Math.min(Math.max(timeToX(screen, syllable.notes[i]!.start), lo), hi);
      const fromY = syllable.notes[i - 1]!.y;
      const toY = syllable.notes[i]!.y;
      const toX = at + (r * 10) / 14;
      path += ` L${at - r},${fromY} C${at},${fromY} ${at - (r * 4) / 14},${toY} ${toX},${toY}`;
      dots.push([at - r, fromY], [toX, toY]);
    }
    path += ` L${lx1},${syllable.notes.at(-1)!.y}`;
    return { kind: "melisma", lx0, lx1, y: first.y, path, dots };
  }
  if (syllable.connector > 0 && reach - fromText > 8) {
    return { kind: "stretch", lx0: fromText, lx1: reach, y: first.y, path: `M${fromText},${first.y} L${reach},${first.y}`, dots: [] };
  }
  return null;
}
