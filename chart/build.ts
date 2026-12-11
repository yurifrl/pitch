/**
 * The chart's notes: one per syllable, from the measured pitch line.
 *
 * A syllable is sung on one note. The note is the semitone most of the
 * syllable's voiced readings sit on, so a slide, a vibrato or a single stray
 * frame cannot invent a second note; what the syllable does with the note is the
 * drawing's job, not the document's.
 *
 * The first 80 ms are ignored: the consonant that starts a syllable smears the
 * pitch, and a tracker that reports it puts the reading a semitone or two off.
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
/** A note both neighbours sit this far away from, on the same side, is a slip. */
const OCTAVE = 12;
/** How far from a whole octave a neighbour may sit and still count. */
const OCTAVE_SLACK = 1;

export interface BuildChartInput {
  source: ChartSource;
  language: string;
  provider: ChartProviderInfo;
  /** Aligned units in singing order. A change of `line` begins a new phrase. */
  syllables: readonly AlignedUnit[];
  /** Pitch frames covering the audio, in any order; sorted here. */
  frames: readonly PitchFrame[];
}

/** The semitone most of the readings sit on; a tie goes to the nearest median. */
function noteOf(readings: readonly number[]): number | null {
  if (readings.length === 0) return null;
  const counts = new Map<number, number>();
  for (const midi of readings) {
    const semitone = Math.round(midi);
    counts.set(semitone, (counts.get(semitone) ?? 0) + 1);
  }
  const center = median(readings);
  const candidates = [...counts].map(([midi, count]) => ({ midi, count, distance: Math.abs(midi - center) }));
  candidates.sort((a, b) => b.count - a.count || a.distance - b.distance || a.midi - b.midi);
  return candidates[0]!.midi;
}

/** Share of the readings that sit on `midi`, to two decimals. */
function agreement(readings: readonly number[], midi: number): number {
  let hits = 0;
  for (const reading of readings) {
    if (Math.round(reading) === midi) hits += 1;
  }
  return Math.round((hits / readings.length) * 100) / 100;
}

/** The first note before or after `from`. */
function neighbourNote(notes: readonly (number | null)[], from: number, direction: 1 | -1): number | null {
  for (let j = from + direction; j >= 0 && j < notes.length; j += direction) {
    const note = notes[j];
    if (note !== null && note !== undefined) return note;
  }
  return null;
}

/** Turn aligned syllables plus a pitch track into a SongChart v1. */
export function buildSongChart(input: BuildChartInput): SongChart {
  const frames = [...input.frames].sort((a, b) => a.time - b.time);

  const readings: number[][] = [];
  const notes: Array<number | null> = [];
  // The syllables arrive in song order, so one forward sweep over the frames is
  // enough; a syllable that is out of order would see no readings, not stale ones.
  let cursor = 0;
  for (const unit of input.syllables) {
    while (cursor < frames.length && frames[cursor]!.time < unit.start) cursor += 1;
    const attack = unit.end - unit.start >= 2 * ATTACK_SECONDS ? unit.start + ATTACK_SECONDS : unit.start;
    const heard: number[] = [];
    for (let index = cursor; index < frames.length; index += 1) {
      const frame = frames[index]!;
      if (frame.time >= unit.end) break;
      if (frame.time < attack) continue;
      const midi = hzToMidi(frame.hz);
      if (midi !== null) heard.push(midi);
    }
    readings.push(heard);
    notes.push(noteOf(heard));
  }

  // A syllable both neighbours put an octave away, on the same side, is the
  // tracker dropping or doubling an octave, not a jump. Folding it leaves the
  // readings an octave off the note, so the confidence falls with it.
  for (let index = 0; index < notes.length; index += 1) {
    const note = notes[index];
    if (note === null || note === undefined) continue;
    const previous = neighbourNote(notes, index, -1);
    const next = neighbourNote(notes, index, 1);
    if (previous === null || next === null) continue;
    const direction = Math.sign(previous - note);
    if (direction === 0 || Math.sign(next - note) !== direction) continue;
    if (Math.abs(Math.abs(previous - note) - OCTAVE) > OCTAVE_SLACK) continue;
    if (Math.abs(Math.abs(next - note) - OCTAVE) > OCTAVE_SLACK) continue;
    notes[index] = note + direction * OCTAVE;
  }

  const phrases: ChartPhrase[] = [];
  let phraseLine: number | null = null;
  for (const [index, unit] of input.syllables.entries()) {
    const note = notes[index] ?? null;
    const heard = readings[index]!;
    const chartNotes: ChartNote[] = note === null ? [] : [{ midi: note, start: unit.start, end: unit.end }];

    const syllable: ChartSyllable = {
      text: unit.text,
      start: unit.start,
      end: unit.end,
      notes: chartNotes,
      confidence: note === null ? 0 : agreement(heard, note),
      kind: "sung",
      edited: false,
    };

    const current = phrases[phrases.length - 1];
    if (current && phraseLine === unit.line) {
      current.syllables.push(syllable);
      current.end = syllable.end;
    } else {
      phrases.push({ start: syllable.start, end: syllable.end, line: unit.line, syllables: [syllable] });
      phraseLine = unit.line;
    }
  }

  return {
    version: 1,
    source: input.source,
    language: input.language,
    provider: input.provider,
    phrases,
  };
}
