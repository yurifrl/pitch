/**
 * What the singing screen shows at a moment of the song, worked out from the
 * chart and the clock. Pure: the stage's geometry comes from `@shared/chart/layout`,
 * and this file only picks the phrase and screen on show, applies the octave
 * shift to what is drawn, and names the notes.
 *
 * The octave shift moves where the notes are drawn and which note name is
 * shown. It never reaches the scorer, which is given the chart as it is.
 */

import {
  layoutPhrase,
  lineWords,
  phraseMarks,
  screenWords,
  songRows,
  timeToX,
  type MeasureText,
  type PhraseLayout,
  type Screen,
} from "@shared/chart/layout";
import { estimateTextWidth } from "@shared/chart/measure";
import { foldToOctaveOf, midiToHz, midiToNoteName } from "@shared/chart/pitch";
import type { ChartPhrase, SongChart } from "@shared/chart/types";

/** The octave shifts the control cycles through. */
export const OCTAVE_SHIFTS = [-1, 0, 1] as const;
/** A phrase stays on the stage this long after it ends, before the next one shows. */
export const HOLD_SECONDS = 0.4;

/** The phrase as drawn: every note moved by whole octaves. The chart is not touched. */
export function shiftPhrase(phrase: ChartPhrase, octaves: number): ChartPhrase {
  if (octaves === 0) return phrase;
  return {
    ...phrase,
    syllables: phrase.syllables.map((syllable) => ({
      ...syllable,
      notes: syllable.notes.map((note) => ({ ...note, midi: note.midi + 12 * octaves })),
    })),
  };
}

export interface PhraseView {
  index: number;
  /** The phrase as drawn, shift applied. */
  phrase: ChartPhrase;
  layout: PhraseLayout;
  /** The row the phrase sings most, and its range, shift applied. */
  target: number | null;
  band: [number, number] | null;
  /** Each screen's words: text, first and last syllable on that screen. */
  words: Array<Array<[string, number, number]>>;
  /** The whole lyric line. */
  text: string;
}

/**
 * Lay out one phrase for the stage, with the octave shift applied. `rows` is
 * the song's one row count (`songRows`): given, the phrase is laid out on the
 * grid every other phrase shares, which is what lets the stage scroll.
 */
export function phraseView(chart: Pick<SongChart, "phrases">, index: number, octaves: number, measure: MeasureText = estimateTextWidth, rows?: number): PhraseView {
  const phrase = shiftPhrase(chart.phrases[index]!, octaves);
  const layout = layoutPhrase(phrase, measure, rows === undefined ? {} : { rows, strip: true });
  const { target, band } = phraseMarks(phrase.syllables);
  return {
    index,
    phrase,
    layout,
    target,
    band,
    words: layout.screens.map((screen) => screenWords(phrase, screen)),
    text: lineText(phrase),
  };
}

/** The phrase's lyric line, words joined as sung. */
export function lineText(phrase: Pick<ChartPhrase, "syllables">): string {
  return lineWords(phrase)
    .map((word) => word.map((at) => phrase.syllables[at]!.text).join(""))
    .join(" ");
}

/**
 * The phrase on show at `t`: the one being sung, or the next one once the last
 * has been over for a moment, so the singer can read ahead in a gap.
 */
export function phraseAt(phrases: readonly Pick<ChartPhrase, "start" | "end">[], t: number): number {
  for (let i = 0; i < phrases.length; i += 1) {
    if (t < phrases[i]!.end + HOLD_SECONDS) return i;
  }
  return Math.max(0, phrases.length - 1);
}

/** The screen of a laid-out phrase on show at `t`. */
export function screenAt(layout: PhraseLayout, t: number): number {
  for (let i = 0; i < layout.screens.length - 1; i += 1) {
    if (t < layout.screens[i]!.end + HOLD_SECONDS / 2) return i;
  }
  return layout.screens.length - 1;
}

/** The syllable under the clock on a screen, or -1. */
export function activeSyllable(screen: Screen, t: number): number {
  return screen.syllables.findIndex((syllable) => t >= syllable.start && t < syllable.end);
}

/**
 * The big note: the note sounding now, or the next one when the clock sits in
 * a gap, so it never disagrees with the stage. Shift applied; null when none.
 */
export function noteAt(screen: Screen, t: number): number | null {
  const active = activeSyllable(screen, t);
  const at = active >= 0 ? active : screen.syllables.findIndex((syllable) => syllable.start > t);
  if (at < 0) return null;
  const syllable = screen.syllables[at]!;
  const sounding = syllable.notes.find((note) => t >= note.start && t < note.end);
  return sounding?.midi ?? syllable.midi;
}

/** "E4" as the screen splits it: the letter and the octave set small beside it. */
export function noteParts(midi: number): { letter: string; octave: string } {
  const name = midiToNoteName(midi).replace("#", "♯");
  const match = /^(.+?)(-?\d+)$/.exec(name);
  return { letter: match?.[1] ?? name, octave: match?.[2] ?? "" };
}

export function noteName(midi: number): string {
  return midiToNoteName(midi).replace("#", "♯");
}

/**
 * Where to draw a reading on the stage: moved by whole octaves to the drawn
 * note under it, or to the phrase's target row in a gap, so a voice an octave
 * from the drawn notes still lands on them, as the scorer counts it.
 */
export function drawnMidi(view: Pick<PhraseView, "phrase" | "target">, t: number, midi: number): number {
  for (const syllable of view.phrase.syllables) {
    for (const note of syllable.notes) {
      if (t >= note.start && t < note.end) return foldToOctaveOf(midi, note.midi);
    }
  }
  return view.target === null ? midi : foldToOctaveOf(midi, view.target);
}

/** The hint under "alvo": which way to move, from the latest judgement. */
export function hintFor(judgement: { cents: number; colour: "green" | "amber" | "red" } | null): string {
  if (judgement === null) return "";
  if (judgement.colour === "green") return "no tom";
  const far = judgement.colour === "red";
  return judgement.cents < 0 ? (far ? "suba" : "suba um pouco") : far ? "desça" : "desça um pouco";
}

/** "−42¢", with the minus sign the mock uses. */
export function formatCents(cents: number): string {
  const rounded = Math.round(cents);
  return `${rounded < 0 ? "−" : rounded > 0 ? "+" : "±"}${Math.abs(rounded)}¢`;
}

/** "+1", "±0", "−1": the octave control's label. */
export function formatShift(octaves: number): string {
  return octaves === 0 ? "±0" : octaves > 0 ? `+${octaves}` : `−${-octaves}`;
}

/** A sung MIDI note as the frame the chart's pitch drawing reads. */
export function frameOf(time: number, midi: number | null): { time: number; hz: number | null } {
  return { time, hz: midi === null ? null : midiToHz(midi) };
}

/**
 * The song as one strip that moves under a fixed line: every screen of every
 * phrase, one after the other, each at its place along the strip.
 */
export interface Tile {
  view: PhraseView;
  /** Which of the phrase's screens this is. */
  screen: number;
  shown: Screen;
  /** Added to the screen's own x to place it on the strip. */
  offset: number;
  start: number;
  end: number;
  /** The screen's own x of its first word's start and its last word's end. */
  firstX: number;
  lastX: number;
}

/** Strip pixels a second of silence between two screens takes, and its limits. */
export const GAP_PX_PER_SECOND = 60;
export const GAP_MIN = 36;
export const GAP_MAX = 200;

/** Every phrase of the song laid out on one grid, in order, as the strip's tiles. */
export function songStrip(chart: Pick<SongChart, "phrases">, octaves: number, measure: MeasureText = estimateTextWidth): Tile[] {
  const rows = songRows(chart.phrases);
  const tiles: Tile[] = [];
  chart.phrases.forEach((_, index) => {
    const view = phraseView(chart, index, octaves, measure, rows);
    view.layout.screens.forEach((shown, screen) => {
      const first = shown.syllables[0];
      const last = shown.syllables.at(-1);
      if (!first || !last) return;
      const firstX = first.box.x;
      const lastX = last.box.x + last.box.width;
      const before = tiles.at(-1);
      let offset = 0;
      if (before) {
        const gap = Math.min(GAP_MAX, Math.max(GAP_MIN, (shown.start - before.end) * GAP_PX_PER_SECOND));
        // Room for the last word's line and "?" too, which are drawn past its box.
        const tail = before.shown.syllables.at(-1)!;
        offset = before.offset + before.lastX + tail.connector + tail.marker + gap - firstX;
      }
      tiles.push({ view, screen, shown, offset, start: shown.start, end: shown.end, firstX, lastX });
    });
  });
  return tiles;
}

/** The tile being sung at `t`, or the last one sung: the one the strip's place is measured from. */
export function tileAt(tiles: readonly Tile[], t: number): number {
  let at = 0;
  for (let i = 0; i < tiles.length; i += 1) {
    if (tiles[i]!.start <= t) at = i;
    else break;
  }
  return at;
}

/**
 * Where on the strip the song is at `t`: through a tile's words while they are
 * sung, and steadily across the space to the next tile in the silence between.
 */
export function stripX(tiles: readonly Tile[], t: number): number {
  const at = tileAt(tiles, t);
  const tile = tiles[at];
  if (!tile) return 0;
  if (t <= tile.end) return tile.offset + timeToX(tile.shown, t);
  const from = tile.offset + tile.lastX;
  const next = tiles[at + 1];
  if (!next || next.start <= tile.end) return from;
  const to = next.offset + next.firstX;
  return from + ((t - tile.end) / (next.start - tile.end)) * (to - from);
}

/**
 * The tile whose rows the gutter names at `t`: the one being sung, and in the
 * silence after it the next one once the line is nearer to it.
 */
export function tileOnShow(tiles: readonly Tile[], t: number): number {
  const at = tileAt(tiles, t);
  const tile = tiles[at];
  const next = tiles[at + 1];
  if (!tile || !next || t <= tile.end) return at;
  return t - tile.end > (next.start - tile.end) / 2 ? at + 1 : at;
}

/**
 * The note the top row stands for at `t`. Each phrase has its own, centred on
 * its range; in the silence between two phrases the rows slide from one to the
 * other, so a word is always drawn at the row of its true note. Whole while a
 * phrase is sung, fractional only while sliding.
 */
export function topAt(tiles: readonly Tile[], t: number): number {
  const at = tileAt(tiles, t);
  const tile = tiles[at];
  if (!tile) return 60;
  const from = tile.view.layout.stage.top;
  const next = tiles[at + 1];
  if (!next || t <= tile.end || next.start <= tile.end) return from;
  const share = Math.min(1, (t - tile.end) / (next.start - tile.end));
  const eased = share * share * (3 - 2 * share);
  return from + (next.view.layout.stage.top - from) * eased;
}
