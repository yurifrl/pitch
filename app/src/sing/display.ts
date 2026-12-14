/**
 * What the singing screen shows at a moment of the song, worked out from the
 * chart and the clock. Pure: the stage's geometry comes from `chart/layout.ts`,
 * and this file only picks the phrase and screen on show, applies the octave
 * shift to what is drawn, and names the notes.
 *
 * The octave shift moves where the notes are drawn and which note name is
 * shown. It never reaches the scorer, which is given the chart as it is.
 */

import {
  estimateTextWidth,
  foldToOctaveOf,
  layoutPhrase,
  lineWords,
  midiToHz,
  midiToNoteName,
  phraseMarks,
  screenWords,
  type ChartPhrase,
  type MeasureText,
  type PhraseLayout,
  type Screen,
  type SongChart,
} from "../shared/chart";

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

/** Lay out one phrase for the stage, with the octave shift applied. */
export function phraseView(chart: Pick<SongChart, "phrases">, index: number, octaves: number, measure: MeasureText = estimateTextWidth): PhraseView {
  const phrase = shiftPhrase(chart.phrases[index]!, octaves);
  const layout = layoutPhrase(phrase, measure);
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
