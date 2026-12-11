/**
 * The chart's notes, from the measured pitch line.
 *
 * A syllable is sung on one note, or on several when the voice settles on a new
 * level and stays there. A note's pitch is the median of the densest one-semitone
 * cluster of its readings: the window may sit anywhere, not on semitone edges, so
 * a voice that sits on the edge between two semitones (54.3) still lands on one
 * note, and a voice split between two pitches takes the cluster that holds more
 * of it rather than the meaningless midpoint.
 *
 * The first 80 ms are ignored: the consonant that starts a syllable smears the
 * pitch, and a tracker that reports it puts the reading a semitone or two off.
 * A syllable too short to have readings left after that keeps all of them.
 */

import { hzToMidi, median } from "./pitch";
import type {
  AlignedUnit,
  ChartNote,
  ChartPhrase,
  ChartProviderInfo,
  ChartSource,
  ChartSyllable,
  PitchFrame,
  SongChart,
} from "./types";

/** How much of a syllable's start is ignored, where the consonant is. */
const ATTACK_SECONDS = 0.08;
/**
 * The attack is only skipped when this many readings remain: a short syllable
 * whose whole life is the attack would otherwise end with no note at all.
 */
const MIN_ATTACK_READINGS = 5;
/** Readings within this many semitones of a note are on it. */
const ON_NOTE_SEMITONES = 0.5;
/** A new level has to hold this long before it becomes a note of its own. */
const HOLD_SECONDS = 0.08;
/** ...and has to sit this far from the note being sung. */
const MOVE_SEMITONES = 1;
/** Octave folding: bring a reading within this many semitones of its centre. */
const FOLD_WITHIN = 6;
/** A note this far from its phrase's median may be an octave slip. */
const FOLD_BEYOND = 9;

export interface BuildChartInput {
  source: ChartSource;
  language: string;
  provider: ChartProviderInfo;
  /** Aligned units in singing order. A change of `line` begins a new phrase. */
  syllables: readonly AlignedUnit[];
  /** Pitch frames covering the audio, in any order; sorted here. */
  frames: readonly PitchFrame[];
}

/** One voiced frame, in song time. */
interface Reading {
  time: number;
  midi: number;
}

/** The densest cluster of readings: its median, and the note that median names. */
interface Cluster {
  median: number;
  note: number;
}

/** Move `midi` by whole octaves to within `FOLD_WITHIN` of `center`. */
function foldTo(midi: number, center: number): number {
  let value = midi;
  while (value - center > FOLD_WITHIN) value -= 12;
  while (center - value > FOLD_WITHIN) value += 12;
  return value;
}

/**
 * The densest one-semitone window over `readings`, and the median inside it.
 *
 * Every window worth trying starts on a reading or one semitone below it, so a
 * window that holds the most readings is always among those. A tie goes to the
 * window nearest the readings' own median.
 */
function clusterOf(readings: readonly number[], center: number): Cluster | null {
  if (readings.length === 0) return null;
  const folded = readings.map((midi) => foldTo(midi, center)).sort((a, b) => a - b);
  const middle = median(folded);
  let start = folded[0]!;
  let count = -1;
  let distance = 0;
  for (const value of folded) {
    for (const left of [value, value - 1]) {
      let inside = 0;
      for (const other of folded) if (other >= left && other <= left + 1) inside += 1;
      const away = Math.abs(left + 0.5 - middle);
      if (inside > count || (inside === count && away < distance)) {
        start = left;
        count = inside;
        distance = away;
      }
    }
  }
  const kept = folded.filter((midi) => midi >= start && midi <= start + 1);
  const level = median(kept);
  return { median: level, note: Math.round(level) };
}

/**
 * Where the readings from `index` stop holding one level.
 *
 * The level is the run's own median, so a vibrato stays on it while a slide
 * walks off it. Returns null when the run is shorter than a note may be, which
 * is how a slide and a vibrato fail to become notes of their own.
 */
function plateauEnd(readings: readonly Reading[], index: number): number | null {
  let end = index;
  while (end + 1 < readings.length) {
    const run = readings.slice(index, end + 2).map((reading) => reading.midi);
    if (Math.abs(run[run.length - 1]! - median(run)) > ON_NOTE_SEMITONES) break;
    end += 1;
  }
  if (readings[end]!.time - readings[index]!.time < HOLD_SECONDS) return null;
  // A glide slow enough to look level for a moment still drifts, so the level
  // has to hold from the run's first third to its last.
  const third = Math.max(1, Math.floor((end - index + 1) / 3));
  const head = median(readings.slice(index, index + third).map((reading) => reading.midi));
  const tail = median(readings.slice(end - third + 1, end + 1).map((reading) => reading.midi));
  return Math.abs(tail - head) <= ON_NOTE_SEMITONES ? end : null;
}

/**
 * Where one note gives way to the next inside a syllable.
 *
 * A new note starts only when the voice has left the note being sung by a full
 * semitone and then holds a level for 80 ms, and the note being sung has itself
 * lasted 80 ms. A slide never leaves the level it is passing through, and a
 * vibrato never holds one, so both stay a single note.
 */
function cutsOf(readings: readonly Reading[], center: number): number[] {
  const cuts: number[] = [];
  let start = 0;
  for (let index = 1; index < readings.length; index += 1) {
    // The stretch from `start` is one level by construction, so its median is
    // the median of the cluster it holds.
    const sung = foldTo(median(readings.slice(start, index).map((reading) => reading.midi)), center);
    const moved = Math.abs(foldTo(readings[index]!.midi, center) - sung) >= MOVE_SEMITONES;
    if (!moved) continue;
    if (readings[index]!.time - readings[start]!.time < HOLD_SECONDS) continue;
    if (plateauEnd(readings, index) === null) continue;
    cuts.push(index);
    start = index;
  }
  return cuts;
}

/** The notes one syllable is sung on, in order and without overlap. */
function notesOf(readings: readonly Reading[], center: number): ChartNote[] {
  if (readings.length === 0) return [];
  const cuts = [0, ...cutsOf(readings, center), readings.length];
  const notes: ChartNote[] = [];
  for (let index = 1; index < cuts.length; index += 1) {
    const stretch = readings.slice(cuts[index - 1]!, cuts[index]!);
    const cluster = clusterOf(stretch.map((reading) => reading.midi), center);
    if (cluster === null) continue;
    const previous = notes[notes.length - 1];
    // Two stretches folded onto the same level are one note, not two.
    if (previous !== undefined && previous.midi === cluster.note) {
      previous.end = stretch[stretch.length - 1]!.time;
    } else {
      notes.push({ midi: cluster.note, start: stretch[0]!.time, end: stretch[stretch.length - 1]!.time });
    }
  }
  return notes;
}

/** Share of the readings that sit on one of the syllable's notes, to two decimals. */
function agreement(readings: readonly Reading[], notes: readonly ChartNote[], center: number): number {
  if (readings.length === 0 || notes.length === 0) return 0;
  let hits = 0;
  for (const reading of readings) {
    const midi = foldTo(reading.midi, center);
    if (notes.some((note) => Math.abs(midi - note.midi) <= ON_NOTE_SEMITONES)) hits += 1;
  }
  return Math.round((hits / readings.length) * 100) / 100;
}

/**
 * Move the phrase's octave slips back into its register.
 *
 * A note within 9 semitones of the phrase's median is left exactly as heard: 9
 * is the first interval past a sixth, and everything up to a sixth is a real
 * thing to sing, so a smaller gap is a melody rather than a tracker slip. Past
 * that the note moves by whole octaves until it sits within 6 of the median,
 * which is the register the phrase is sung in.
 */
function foldPhrase(notes: ChartNote[]): void {
  if (notes.length === 0) return;
  const middle = median(notes.map((note) => note.midi));
  for (const note of notes) {
    if (Math.abs(note.midi - middle) > FOLD_BEYOND) note.midi = foldTo(note.midi, middle);
  }
}

/** Turn aligned syllables plus a pitch track into a SongChart v1. */
export function buildSongChart(input: BuildChartInput): SongChart {
  const frames = [...input.frames].sort((a, b) => a.time - b.time);
  const phrases: ChartPhrase[] = [];
  let phraseLine: number | null = null;
  // The syllables arrive in song order, so one forward sweep over the frames is
  // enough; a syllable that is out of order would see no readings, not stale ones.
  let cursor = 0;
  for (const unit of input.syllables) {
    while (cursor < frames.length && frames[cursor]!.time < unit.start) cursor += 1;
    const heard: Reading[] = [];
    for (let index = cursor; index < frames.length; index += 1) {
      const frame = frames[index]!;
      if (frame.time >= unit.end) break;
      const midi = hzToMidi(frame.hz);
      if (midi !== null) heard.push({ time: frame.time, midi });
    }
    // The consonant at the start is not the note, so it is dropped when enough
    // of the syllable is left to sing: a syllable too short for the skip, or
    // one whose whole life is the attack, keeps every reading. A syllable that
    // was heard must not come back with no note.
    const afterAttack = heard.filter((reading) => reading.time >= unit.start + ATTACK_SECONDS);
    const skipAttack =
      unit.end - unit.start >= 2 * ATTACK_SECONDS && afterAttack.length >= MIN_ATTACK_READINGS;
    const readings = skipAttack ? afterAttack : heard;

    const center = readings.length === 0 ? 0 : median(readings.map((reading) => reading.midi));
    const notes = notesOf(readings, center);
    const syllable: ChartSyllable = {
      text: unit.text,
      start: unit.start,
      end: unit.end,
      notes,
      confidence: agreement(readings, notes, center),
      wordStart: unit.wordStart,
      kind: "sung",
      edited: false,
    };

    const current = phrases[phrases.length - 1];
    if (current !== undefined && phraseLine === unit.line) {
      current.syllables.push(syllable);
      current.end = syllable.end;
    } else {
      phrases.push({ start: syllable.start, end: syllable.end, line: unit.line, syllables: [syllable] });
      phraseLine = unit.line;
    }
  }

  // Confidence stays as the syllable heard it: a note moved by an octave is the
  // same note to the voice that sang it.
  for (const phrase of phrases) foldPhrase(phrase.syllables.flatMap((syllable) => syllable.notes));

  return {
    version: 1,
    source: input.source,
    language: input.language,
    provider: input.provider,
    phrases,
  };
}
