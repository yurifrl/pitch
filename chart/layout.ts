/**
 * Where one phrase of a chart goes on the singing screen's stage.
 *
 * The stage is 390 wide (the app's phone frame), with a gutter of note names on
 * the left and pitch on the vertical axis: one row per semitone, a word on the
 * row of its first note, and its x where its time falls. When two words on the
 * same row would touch, the later one slides right; when even that would run off
 * the stage, the text shrinks so that every word can stay on its note. Only when
 * a phrase is too dense for the smallest size does a word leave its row, and
 * `drifted` counts those — the preview exists to show this, not to hide it.
 *
 * Pure: no I/O and no font. Text is measured by the caller, so the build-time
 * preview can approximate it and the page can re-measure with the font it draws,
 * without either one owning the layout.
 */

import { hzToMidi, midiToNoteName } from "./pitch";
import { UNSURE_CONFIDENCE } from "./types";
import type { ChartPhrase, ChartSyllable, PitchFrame } from "./types";

/** Text width in pixels at a font size; the page passes a canvas measurement. */
export type MeasureText = (text: string, fontSize: number) => number;

export interface LayoutOptions {
  /** Stage width, including the gutter. */
  width?: number;
  /** Left column reserved for note names. */
  gutter?: number;
  rightPad?: number;
  /** Tallest the row band may get; more notes than fit shorten the rows. */
  maxHeight?: number;
  /** Rows always drawn, so a small phrase does not stretch to the whole stage. */
  minRows?: number;
  /** Preferred row height, shrunk to honour `maxHeight`. */
  rowHeight?: number;
  /** Space between two words on the same row. */
  gap?: number;
  /** Font sizes to try, largest first. */
  sizes?: readonly number[];
}

const DEFAULTS = {
  width: 390,
  gutter: 44,
  rightPad: 8,
  maxHeight: 435,
  minRows: 11,
  rowHeight: 34,
  gap: 6,
  sizes: [16, 15, 14, 13, 12, 11, 10],
} as const satisfies Required<LayoutOptions>;

/** Space kept inside the stage above the top row and under the last one. */
const EDGE = 4;
/** Text height as a multiple of the font size. */
const BAND = 1.05;
/**
 * A word's drawn box, ascender to descender, is about 1.37 times its size. A row
 * shorter than that puts the text of two neighbouring semitones on top of each
 * other, so the font shrinks to fit the row before that can happen.
 */
const ROW_FIT = 1.4;
/** Size of the preview's "?" relative to the word, matching how the page draws it. */
const MARKER_SCALE = 0.8;
/** How far a word that left its row moves per lane, as a multiple of the font size:
 * more than a text's own height, so two stacked lanes never touch. */
const LANE_STEP = 1.45;
/** Chart confidence under which the eye is told to look: the editor's threshold. */
export { UNSURE_CONFIDENCE as UNSURE_BELOW } from "./types";
/** Baseline offset from a text's vertical centre. */
const BASELINE = 0.35;

export interface LayoutRow {
  midi: number;
  /** Scientific name with the sharp sign the screen draws: "C♯4". */
  name: string;
  /** Vertical centre of the row. */
  y: number;
  sharp: boolean;
}

/** No note at all, or a confidence the editor would not sign off on. */
export function isUnsure(syllable: Pick<ChartSyllable, "confidence" | "notes">): boolean {
  return syllable.notes.length === 0 || syllable.confidence < UNSURE_CONFIDENCE;
}

export interface LayoutNote {
  midi: number;
  start: number;
  end: number;
  /** Left and right of the note bar, in stage pixels. */
  x0: number;
  x1: number;
  /** Vertical centre of the note's row. */
  y: number;
}

export interface LayoutBox {
  x: number;
  width: number;
  /** Vertical centre of the text. */
  y: number;
  top: number;
  bottom: number;
  /** Where an SVG `<text>` puts its baseline. */
  baseline: number;
  /** 0 when the word sits on its own note's row; higher when it had to leave. */
  lane: number;
}

export interface LayoutSyllable {
  text: string;
  start: number;
  end: number;
  /** The row the word sits on: its first note, or null when it has no note. */
  midi: number | null;
  confidence: number;
  /** Below 0.6, or no note at all: the preview marks it for the eye. */
  unsure: boolean;
  /**
   * Width reserved after the text for the preview's "?" mark, 0 when the word is
   * not unsure. It is part of `box.width`, so the next word on the row slides
   * past the mark instead of over it.
   */
  marker: number;
  notes: LayoutNote[];
  box: LayoutBox;
}

export interface PhraseLayout {
  start: number;
  end: number;
  /** Marks of the time axis: the excerpt's edges, in stage pixels. */
  left: number;
  right: number;
  fontSize: number;
  rowHeight: number;
  /** The rows drawn, top first. */
  low: number;
  high: number;
  /** The phrase's own notes, without the rows added as air. */
  notes: { low: number; high: number };
  /** Top of the row band and the stage's full height. */
  top: number;
  height: number;
  rowsBottom: number;
  rows: LayoutRow[];
  syllables: LayoutSyllable[];
  /** Where words with no note live; null when every word has one. */
  strip: { top: number; bottom: number } | null;
  /** Words that left their own row because the phrase was too dense. */
  drifted: number;
}

/** Left and right of the time axis, which every phrase in an excerpt shares. */
export function axisOf(options: LayoutOptions = {}): { left: number; right: number } {
  const opts = { ...DEFAULTS, ...options };
  return { left: Math.min(opts.gutter, opts.width / 3), right: opts.width - opts.rightPad };
}

/**
 * Lay out one phrase: the smallest of `sizes` (largest first) at which every
 * word stays on its own row, or the smallest size when none manages it.
 */
export function layoutPhrase(
  phrase: ChartPhrase,
  measure: MeasureText,
  options: LayoutOptions = {},
): PhraseLayout {
  const opts = { ...DEFAULTS, ...options };
  const syllables = [...phrase.syllables].sort((a, b) => a.start - b.start);
  const start = Math.min(phrase.start, syllables[0]?.start ?? phrase.start);
  const end = Math.max(phrase.end, syllables.at(-1)?.end ?? phrase.end, start + 0.001);

  let smallest: PhraseLayout | null = null;
  for (const fontSize of opts.sizes) {
    const layout = layOut(syllables, start, end, fontSize, measure, opts);
    if (layout.drifted === 0) return layout;
    smallest = layout;
  }
  return smallest!;
}

function layOut(
  syllables: readonly ChartPhrase["syllables"][number][],
  start: number,
  end: number,
  fontSize: number,
  measure: MeasureText,
  opts: Required<LayoutOptions>,
): PhraseLayout {
  const { left, right } = axisOf(opts);
  const span = end - start;
  const xOf = (time: number): number => left + ((Math.min(Math.max(time, start), end) - start) / span) * (right - left);

  const midis = syllables.flatMap((syllable) => syllable.notes.map((note) => note.midi));
  const low = midis.length === 0 ? 60 : Math.min(...midis);
  const high = midis.length === 0 ? 60 : Math.max(...midis);

  // One row of air above and below, then rows until the stage is tall enough
  // that a small phrase does not stretch into a huge arc.
  let rowLow = low - 1;
  let rowHigh = high + 1;
  while (rowHigh - rowLow + 1 < opts.minRows) {
    rowHigh += 1;
    if (rowHigh - rowLow + 1 < opts.minRows) rowLow -= 1;
  }
  const rowCount = rowHigh - rowLow + 1;
  const rowHeight = Math.max(12, Math.min(opts.rowHeight, Math.floor(opts.maxHeight / rowCount)));
  // A phrase spanning two octaves gets short rows, and a 16px word on a 12px row
  // would touch the rows above and below: the font gives way before the rows do.
  const size = Math.min(fontSize, rowHeight / ROW_FIT);
  const yOf = (midi: number): number => (rowHigh - midi + 0.5) * rowHeight;

  const band = size * BAND;
  const half = band / 2;
  const laneStep = size * LANE_STEP;
  const rowsBottom = rowCount * rowHeight;
  const stripTop = rowsBottom + EDGE;
  const inner = right - left;

  const placed: LayoutBox[] = [];
  const collides = (x: number, y: number, width: number): LayoutBox | undefined =>
    placed.find(
      (box) =>
        x < box.x + box.width + opts.gap &&
        box.x < x + width + opts.gap &&
        y - half < box.bottom &&
        box.top < y + half,
    );

  /**
   * First x near the word's time where a box of `width` clears its neighbours.
   *
   * Right first, then left. A word whose time falls so close to the right edge
   * that it cannot be drawn there starts clamped to the edge; and when several
   * words share an instant — a line the aligner collapsed — they line up beside
   * each other on their own row instead of piling into a column, which keeps the
   * pitch readable and still shows the crowd for what it is.
   */
  const slide = (from: number, y: number, width: number): number | null => {
    const start = Math.max(left, Math.min(from, right - width));
    let x = start;
    for (let guard = 0; guard <= placed.length; guard += 1) {
      const hit = collides(x, y, width);
      if (hit === undefined) return x;
      x = hit.x + hit.width + opts.gap;
      if (x + width > right) break;
    }
    x = start;
    for (let guard = 0; guard <= placed.length; guard += 1) {
      const hit = collides(x, y, width);
      if (hit === undefined) return x;
      x = hit.x - width - opts.gap;
      if (x < left) break;
    }
    return null;
  };

  /**
   * The first lane whose row is free, from the word's true x rightwards. Each
   * blocked lane is blocked by a different box, so one try per placed box finds
   * a free lane when there is one; null means every lane is taken.
   */
  const placeBox = (from: number, width: number, centreOf: (lane: number) => number): LayoutBox | null => {
    for (let lane = 0; lane <= placed.length; lane += 1) {
      const y = centreOf(lane);
      const x = slide(from, y, width);
      if (x !== null) {
        return { x, width, y, top: y - half, bottom: y + half, baseline: y + size * BASELINE, lane };
      }
    }
    return null;
  };

  let stripLanes = 0;
  let stacked = 0;
  for (const syllable of syllables) {
    // The "?" is drawn after the word, so its width belongs to the word's box:
    // reserving it here is what keeps a short unsure syllable from being squeezed
    // to make room for the mark.
    const marker = isUnsure(syllable) ? measure("?", size * MARKER_SCALE) + 2 : 0;
    const midi = syllable.notes[0]?.midi ?? null;
    const width = Math.min(Math.max(measure(syllable.text, size) + marker, 1), inner);
    const from = xOf(syllable.start);
    const centreOf =
      midi === null
        ? (lane: number): number => stripTop + half + lane * laneStep
        : (lane: number): number => yOf(midi) - lane * laneStep;
    let box = placeBox(from, width, centreOf);
    if (box === null) {
      // Every lane is taken. A word the singer needs is never dropped and never
      // drawn on top of another, so it takes a fresh lane of its own; `stacked`
      // is what tells the size loop this phrase needs a smaller font.
      const lane = placed.length;
      const y = centreOf(lane);
      const x = Math.max(left, Math.min(from, right - width));
      box = { x, width, y, top: y - half, bottom: y + half, baseline: y + size * BASELINE, lane };
      stacked += 1;
    }
    if (midi === null) stripLanes = Math.max(stripLanes, box.lane + 1);
    placed.push(box);
  }

  const strip = stripLanes === 0 ? null : { top: stripTop, bottom: stripTop + stripLanes * laneStep };
  const minTop = Math.min(0, ...placed.map((box) => box.top));
  const maxBottom = Math.max(rowsBottom, strip?.bottom ?? rowsBottom, ...placed.map((box) => box.bottom));
  const shift = EDGE - minTop;
  const height = maxBottom - minTop + EDGE * 2;
  const top = shift;

  const y = (midi: number): number => top + (rowHigh - midi + 0.5) * rowHeight;

  const rows: LayoutRow[] = [];
  for (let midi = rowHigh; midi >= rowLow; midi -= 1) {
    const name = midiToNoteName(midi).replace("#", "♯");
    rows.push({ midi, name, y: y(midi), sharp: name.includes("♯") });
  }

  const laid: LayoutSyllable[] = syllables.map((syllable, index) => {
    const box = placed[index]!;
    return {
      text: syllable.text,
      start: syllable.start,
      end: syllable.end,
      midi: syllable.notes[0]?.midi ?? null,
      confidence: syllable.confidence,
      marker: isUnsure(syllable) ? Math.min(measure("?", size * MARKER_SCALE) + 2, box.width) : 0,
      unsure: isUnsure(syllable),
      notes: syllable.notes.map((note) => {
        const x0 = xOf(note.start);
        const x1 = Math.max(xOf(note.end), x0 + 1);
        return { midi: note.midi, start: note.start, end: note.end, x0, x1, y: y(note.midi) };
      }),
      box: { ...box, y: box.y + shift, top: box.top + shift, bottom: box.bottom + shift, baseline: box.baseline + shift },
    };
  });

  return {
    start,
    end,
    left,
    right,
    fontSize: size,
    rowHeight,
    low: rowLow,
    high: rowHigh,
    notes: { low, high },
    top,
    height,
    rowsBottom: rowsBottom + shift,
    rows,
    syllables: laid,
    strip: strip === null ? null : { top: strip.top + shift, bottom: strip.bottom + shift },
    drifted: stacked + laid.filter((syllable) => syllable.midi !== null && syllable.box.lane > 0).length,
  };
}

/**
 * The measured pitch drawn onto a laid-out phrase, as polylines in stage pixels.
 *
 * A phrase's window can carry the tail of the line before it, and a single frame
 * far from the phrase's own notes would flatten every visible step, so frames
 * more than `semitones` outside the phrase's range (and outside the rows drawn)
 * are dropped. Unvoiced frames break the line rather than bridging the gap, and
 * long windows are sampled down to `maxPoints`, because these lines travel to
 * the preview page inside its own HTML.
 */
export function pitchPolylines(
  layout: PhraseLayout,
  frames: readonly PitchFrame[],
  options: { semitones?: number; maxPoints?: number } = {},
): Array<Array<[number, number]>> {
  const semitones = options.semitones ?? 3;
  const maxPoints = options.maxPoints ?? 260;
  const lowest = Math.max(layout.notes.low - semitones, layout.low);
  const highest = Math.min(layout.notes.high + semitones, layout.high);

  const inside: PitchFrame[] = [];
  for (const frame of frames) {
    if (frame.time < layout.start || frame.time > layout.end) continue;
    inside.push(frame);
  }
  const step = Math.max(1, Math.ceil(inside.length / Math.max(maxPoints, 1)));

  const lines: Array<Array<[number, number]>> = [];
  let run: Array<[number, number]> = [];
  for (let index = 0; index < inside.length; index += step) {
    const frame = inside[index]!;
    const midi = hzToMidi(frame.hz);
    if (midi === null || midi < lowest || midi > highest) {
      if (run.length > 1) lines.push(run);
      run = [];
      continue;
    }
    const x = layout.left + ((frame.time - layout.start) / (layout.end - layout.start)) * (layout.right - layout.left);
    const y = layout.top + (layout.high - midi + 0.5) * layout.rowHeight;
    run.push([Math.round(x), Math.round(y)]);
  }
  if (run.length > 1) lines.push(run);
  return lines;
}

