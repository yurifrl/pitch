/**
 * The meter's note-row stage as numbers: which rows show, where a note and a
 * moment land, and the smooth line through the voice. Pure; `Stage.tsx` draws it.
 */

import { noteParts } from "../../../shared/src/chart/pitch";
import type { MicReading } from "../mic/pitch-source";
import { TRAIL_GAP_SECONDS } from "./session";

/** Rows on the stage, one per semitone. */
export const STAGE_ROWS = 11;

/**
 * The top row (MIDI) for a stage that should show the notes of `trail` and the
 * note on show, `midi`. The rows hold still (`previous`) while all of those
 * fit; when they stop fitting, the rows move to centre them, and when they
 * cannot all fit, to centre the note on show. So a wavering voice never makes
 * the rows jitter, and a melody stays on screen whole when it can.
 */
export function stageTop(previous: number | null, midi: number | null, trail: readonly MicReading[] = [], rows: number = STAGE_ROWS): number {
  const notes = trail.flatMap((reading) => (reading.midi === null ? [] : [Math.round(reading.midi)]));
  if (midi !== null) notes.push(Math.round(midi));
  if (notes.length === 0) return previous ?? 57 + Math.floor(rows / 2);
  const low = Math.min(...notes);
  const high = Math.max(...notes);
  if (previous !== null && high <= previous && low > previous - rows) return previous;
  if (high - low + 1 <= rows) return high + Math.ceil((rows - (high - low + 1)) / 2);
  const note = Math.round(midi ?? high);
  if (previous !== null && note < previous && note > previous - rows + 1) return previous;
  return note + Math.floor(rows / 2);
}

/** "C♯" for "C#": the mocks' sharp sign. */
export function noteLabel(midi: number): { name: string; octave: number } {
  const { name, octave } = noteParts(midi);
  return { name: name.replace("#", "♯"), octave };
}

export function isSharp(midi: number): boolean {
  return noteParts(midi).name.includes("#");
}

/** The voice's unbroken runs (broken by silence or a pause), each at least two readings, as `[x, y]` points. */
export function trailRuns(trail: readonly MicReading[], x: (t: number) => number, y: (midi: number) => number): Array<Array<[number, number]>> {
  const runs: Array<Array<[number, number]>> = [];
  let run: Array<[number, number]> = [];
  let previous: number | null = null;
  for (const reading of trail) {
    if (previous !== null && reading.t - previous > TRAIL_GAP_SECONDS) {
      if (run.length > 1) runs.push(run);
      run = [];
    }
    previous = reading.t;
    if (reading.midi === null) {
      if (run.length > 1) runs.push(run);
      run = [];
    } else {
      run.push([x(reading.t), y(reading.midi)]);
    }
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

/** A Catmull-Rom curve through `points` as an SVG path, as the mock draws the trail. */
export function smoothPath(points: ReadonlyArray<readonly [number, number]>): string {
  if (points.length === 0) return "";
  const f = (n: number) => n.toFixed(1);
  let d = `M${f(points[0]![0])},${f(points[0]![1])}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    d += ` C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d;
}
