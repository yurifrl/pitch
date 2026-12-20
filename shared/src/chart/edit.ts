/**
 * The editor's changes to a chart, as pure functions (plan: "Wrong notes",
 * build step 7). No I/O: the app keeps the draft and the file.
 *
 * Every change returns a new chart and leaves the one it was given alone, so a
 * chart is a value the undo stack can hold by reference. A change that cannot
 * be made (a nudge into the neighbour, a split of a note too short to split)
 * returns the very same chart object, which is how the screen knows to grey the
 * button out and how the history knows there is nothing to remember.
 *
 * A changed syllable is `edited: true` with confidence 1: a person listened to
 * it and decided, which is surer than anything the tracker measured.
 */

import { midiToNoteName } from "./pitch";
import { isUnsure } from "./layout";
import type { ChartNote, ChartPhrase, ChartSyllable, SongChart } from "./types";

/** One nudge of a start or an end: 10 ms. */
export const NUDGE_SECONDS = 0.01;
/** The shortest syllable or note an edit leaves behind: one nudge. */
export const MIN_SECONDS = NUDGE_SECONDS;
/** The lowest and highest note a chart may hold. */
export const MIDI_RANGE = { low: 0, high: 127 } as const;
/** Snapshots the undo stack keeps; older ones fall off. */
export const UNDO_DEPTH = 200;

/** Where a syllable sits: its phrase and its place in that phrase. */
export interface SyllableAt {
  readonly phrase: number;
  readonly syllable: number;
}

export type EditOp =
  /** A note a semitone up (+1) or down (-1). A syllable with no note gets one. */
  | { readonly type: "transpose"; readonly at: SyllableAt; readonly note: number; readonly by: number }
  /** The syllable's start or end moved by whole 10 ms steps. */
  | { readonly type: "nudge"; readonly at: SyllableAt; readonly edge: "start" | "end"; readonly steps: number }
  /** One note cut in two at `time`, or at its middle. */
  | { readonly type: "split"; readonly at: SyllableAt; readonly note: number; readonly time?: number }
  /** A note and the next one in the same syllable become one, at the first one's pitch. */
  | { readonly type: "mergeNotes"; readonly at: SyllableAt; readonly note: number }
  /** The syllable and the next one in its phrase become one syllable. */
  | { readonly type: "join"; readonly at: SyllableAt }
  /** Sung syllables are scored; spoken ones are drawn and never scored. */
  | { readonly type: "kind"; readonly at: SyllableAt; readonly kind: ChartSyllable["kind"] };

/** The change applied, or the same chart object when it cannot be made. */
export function applyEdit(chart: SongChart, op: EditOp): SongChart {
  const syllable = syllableAt(chart, op.at);
  if (syllable === undefined) return chart;
  switch (op.type) {
    case "transpose":
      return transpose(chart, op.at, syllable, op.note, op.by);
    case "nudge":
      return nudge(chart, op.at, syllable, op.edge, op.steps);
    case "split":
      return split(chart, op.at, syllable, op.note, op.time);
    case "mergeNotes":
      return mergeNotes(chart, op.at, syllable, op.note);
    case "join":
      return join(chart, op.at);
    case "kind":
      return syllable.kind === op.kind ? chart : replace(chart, op.at, [{ ...syllable, kind: op.kind }]);
  }
}

/** Whether the change would do anything: the screen's enabled state for its button. */
export function canEdit(chart: SongChart, op: EditOp): boolean {
  return applyEdit(chart, op) !== chart;
}

export function syllableAt(chart: SongChart, at: SyllableAt): ChartSyllable | undefined {
  return chart.phrases[at.phrase]?.syllables[at.syllable];
}

/** "C♯4": the name the screens draw, with a real sharp sign. */
export function noteLabel(midi: number): string {
  return midiToNoteName(midi).replace("#", "♯");
}

/**
 * A syllable the editor points at: sung, not yet looked at, and with no note
 * or a note the tracker was not sure of.
 */
export function needsLook(syllable: ChartSyllable): boolean {
  return syllable.kind === "sung" && !syllable.edited && isUnsure(syllable);
}

/** The next syllable that needs a look after `from`, wrapping round; null when none is left. */
export function nextUnsure(chart: SongChart, from: SyllableAt | null): SyllableAt | null {
  const all = chart.phrases.flatMap((phrase, p) => phrase.syllables.map((syllable, s) => ({ at: { phrase: p, syllable: s }, syllable })));
  const start = from === null ? -1 : all.findIndex(({ at }) => at.phrase === from.phrase && at.syllable === from.syllable);
  for (let step = 1; step <= all.length; step += 1) {
    const entry = all[(start + step + all.length) % all.length]!;
    if (needsLook(entry.syllable)) return entry.at;
  }
  return null;
}

/** How many syllables of a phrase need a look. */
export function unsureCount(phrase: ChartPhrase): number {
  return phrase.syllables.filter(needsLook).length;
}

// ---------------------------------------------------------------------------
// The operations

function transpose(chart: SongChart, at: SyllableAt, syllable: ChartSyllable, index: number, by: number): SongChart {
  if (!Number.isInteger(by) || by === 0) return chart;
  if (syllable.notes.length === 0) {
    // Nothing to move yet: the syllable gets the note its neighbours sing,
    // the most likely one, and the next press moves it from there.
    const note: ChartNote = { midi: seedMidi(chart.phrases[at.phrase]!, at.syllable), start: syllable.start, end: syllable.end };
    return replace(chart, at, [{ ...syllable, notes: [note] }]);
  }
  const note = syllable.notes[index];
  if (note === undefined) return chart;
  const midi = note.midi + by;
  if (midi < MIDI_RANGE.low || midi > MIDI_RANGE.high) return chart;
  const notes = syllable.notes.map((each, i) => (i === index ? { ...each, midi } : each));
  return replace(chart, at, [{ ...syllable, notes }]);
}

/** The pitch of the nearest syllable before, else after, else middle C. */
function seedMidi(phrase: ChartPhrase, index: number): number {
  for (let i = index - 1; i >= 0; i -= 1) {
    const last = phrase.syllables[i]!.notes.at(-1);
    if (last) return last.midi;
  }
  for (let i = index + 1; i < phrase.syllables.length; i += 1) {
    const first = phrase.syllables[i]!.notes[0];
    if (first) return first.midi;
  }
  return 60;
}

/**
 * A start or an end moved, never past the neighbour's edge and never leaving
 * a syllable or its first or last note shorter than one nudge.
 *
 * Timings from the aligner can already break those rules (a squeezed line puts
 * every syllable at one instant), so a bound only stops movement towards it:
 * a nudge never makes a broken syllable worse, and a nudge away is always free.
 */
function nudge(chart: SongChart, at: SyllableAt, syllable: ChartSyllable, edge: "start" | "end", steps: number): SongChart {
  if (!Number.isInteger(steps) || steps === 0) return chart;
  const { before, after } = neighbours(chart, at);
  const notes = syllable.notes;
  if (edge === "start") {
    const low = before?.end ?? 0;
    // The syllable's own minimum length may round: half a millisecond of it is
    // never what makes a chart invalid. The neighbour's edge is never rounded.
    const high = round((notes[0]?.end ?? syllable.end) - MIN_SECONDS);
    const start = clampMove(syllable.start, syllable.start + steps * NUDGE_SECONDS, low, high);
    if (start === syllable.start) return chart;
    const moved = notes.map((note, i) => (i === 0 ? { ...note, start } : note));
    return replace(chart, at, [{ ...syllable, start, notes: moved }]);
  }
  const low = round((notes.at(-1)?.start ?? syllable.start) + MIN_SECONDS);
  const high = after?.start ?? chart.source.duration;
  const end = clampMove(syllable.end, syllable.end + steps * NUDGE_SECONDS, low, high);
  if (end === syllable.end) return chart;
  const moved = notes.map((note, i) => (i === notes.length - 1 ? { ...note, end } : note));
  return replace(chart, at, [{ ...syllable, end, notes: moved }]);
}

/**
 * The value moved towards `desired`, stopping at a bound it had not crossed
 * already. The step is rounded before the clamp, never after: aligner times are
 * not whole milliseconds, and a rounded bound can sit half a millisecond past
 * the neighbour it stands for.
 */
function clampMove(current: number, desired: number, low: number, high: number): number {
  const target = round(desired);
  return target > current ? Math.min(target, Math.max(current, high)) : Math.max(target, Math.min(current, low));
}

/** The syllables sung just before and just after, across phrase lines. */
function neighbours(chart: SongChart, at: SyllableAt): { before?: ChartSyllable; after?: ChartSyllable } {
  const phrase = chart.phrases[at.phrase]!;
  const before = phrase.syllables[at.syllable - 1] ?? chart.phrases[at.phrase - 1]?.syllables.at(-1);
  const after = phrase.syllables[at.syllable + 1] ?? chart.phrases[at.phrase + 1]?.syllables[0];
  return { ...(before ? { before } : {}), ...(after ? { after } : {}) };
}

function split(chart: SongChart, at: SyllableAt, syllable: ChartSyllable, index: number, time?: number): SongChart {
  const note = syllable.notes[index];
  if (note === undefined) return chart;
  const cut = round(time ?? (note.start + note.end) / 2);
  if (cut - note.start < MIN_SECONDS - 1e-9 || note.end - cut < MIN_SECONDS - 1e-9) return chart;
  const notes = [...syllable.notes.slice(0, index), { ...note, end: cut }, { ...note, start: cut }, ...syllable.notes.slice(index + 1)];
  return replace(chart, at, [{ ...syllable, notes }]);
}

function mergeNotes(chart: SongChart, at: SyllableAt, syllable: ChartSyllable, index: number): SongChart {
  const first = syllable.notes[index];
  const second = syllable.notes[index + 1];
  if (first === undefined || second === undefined) return chart;
  const notes = [...syllable.notes.slice(0, index), { ...first, end: second.end }, ...syllable.notes.slice(index + 2)];
  return replace(chart, at, [{ ...syllable, notes }]);
}

/**
 * Two syllables become one. Only inside a phrase: a phrase is a lyric line,
 * and a syllable across two lines is not something a song sings. A word break
 * between them is kept as a space, so the line still reads.
 */
function join(chart: SongChart, at: SyllableAt): SongChart {
  const phrase = chart.phrases[at.phrase]!;
  const first = phrase.syllables[at.syllable]!;
  const second = phrase.syllables[at.syllable + 1];
  if (second === undefined) return chart;
  const notes = [...first.notes];
  for (const note of second.notes) {
    const last = notes.at(-1);
    // One pitch held across the old break is one note, not two.
    if (last && last.midi === note.midi) notes[notes.length - 1] = { ...last, end: note.end };
    else notes.push(note);
  }
  const joined: ChartSyllable = {
    ...first,
    text: `${first.text}${second.wordStart ? " " : ""}${second.text}`,
    end: Math.max(first.end, second.end),
    notes,
  };
  return replace(chart, at, [joined], 2);
}

/**
 * `count` syllables from `at` replaced by `next`, each marked edited and sure,
 * and the phrase's own span kept equal to its syllables', as the builder makes it.
 */
function replace(chart: SongChart, at: SyllableAt, next: ChartSyllable[], count = 1): SongChart {
  const phrase = chart.phrases[at.phrase]!;
  const syllables = [...phrase.syllables];
  syllables.splice(at.syllable, count, ...next.map((syllable) => ({ ...syllable, edited: true, confidence: 1 })));
  const changed: ChartPhrase = { ...phrase, syllables, start: syllables[0]!.start, end: Math.max(...syllables.map((s) => s.end)) };
  return { ...chart, phrases: chart.phrases.map((each, i) => (i === at.phrase ? changed : each)) };
}

/** Song times kept to the millisecond, so ten nudges of 10 ms add up to exactly 100. */
function round(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Undo

/**
 * The undo stack holds whole charts. Because every edit copies only the phrase
 * and syllable it touches and shares the rest, a snapshot costs one phrase, not
 * one song; and going back is handing over the old object, so undo cannot drift
 * from what was there the way a hand-written inverse of `join` or `split` can.
 */
export interface History {
  readonly past: readonly SongChart[];
  readonly present: SongChart;
}

export function startHistory(chart: SongChart): History {
  return { past: [], present: chart };
}

/** The history with `op` applied; unchanged when the op changes nothing. */
export function record(history: History, op: EditOp): History {
  const next = applyEdit(history.present, op);
  if (next === history.present) return history;
  return { past: [...history.past, history.present].slice(-UNDO_DEPTH), present: next };
}

export function canUndo(history: History): boolean {
  return history.past.length > 0;
}

export function undo(history: History): History {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return { past: history.past.slice(0, -1), present: previous };
}

// ---------------------------------------------------------------------------
// Validation

const EPS = 1e-6;

/**
 * What is wrong with a chart, or an empty list when it is one the app can sing.
 *
 * The rules are the builder's: times in order and inside the song, notes inside
 * their syllable and in order, whole semitones in range, a phrase spanning its
 * syllables. A syllable or note of no length is allowed, because the aligner
 * makes them (a line squeezed into one instant); edits never make new ones.
 */
export function chartProblems(chart: SongChart): string[] {
  const problems: string[] = [];
  if (chart.version !== 1) problems.push(`version ${String(chart.version)} is not 1`);
  const duration = chart.source?.duration;
  if (typeof duration !== "number" || !(duration > 0)) problems.push("the song has no duration");
  if (!Array.isArray(chart.phrases)) return [...problems, "no phrases"];
  let previousEnd = Number.NEGATIVE_INFINITY;
  chart.phrases.forEach((phrase, p) => {
    const where = `phrase ${p + 1}`;
    if (phrase.syllables.length === 0) {
      problems.push(`${where} has no syllables`);
      return;
    }
    if (Math.abs(phrase.start - phrase.syllables[0]!.start) > EPS) problems.push(`${where} does not start with its first syllable`);
    if (phrase.end + EPS < Math.max(...phrase.syllables.map((s) => s.end))) problems.push(`${where} ends before its syllables`);
    phrase.syllables.forEach((syllable, s) => {
      const at = `${where}, syllable ${s + 1} "${syllable.text}"`;
      if (!Number.isFinite(syllable.start) || !Number.isFinite(syllable.end)) problems.push(`${at} has no time`);
      if (syllable.end + EPS < syllable.start) problems.push(`${at} ends before it starts`);
      if (syllable.start + EPS < previousEnd) problems.push(`${at} starts before the one before it ends`);
      if (typeof duration === "number" && syllable.end > duration + EPS) problems.push(`${at} ends after the song`);
      if (syllable.start < -EPS) problems.push(`${at} starts before the song`);
      if (syllable.text.trim() === "") problems.push(`${at} has no text`);
      if (syllable.kind !== "sung" && syllable.kind !== "spoken") problems.push(`${at} is neither sung nor spoken`);
      if (!(syllable.confidence >= 0 && syllable.confidence <= 1)) problems.push(`${at} has a confidence outside 0..1`);
      let noteEnd = syllable.start;
      syllable.notes.forEach((note, n) => {
        const which = `${at}, note ${n + 1}`;
        if (!Number.isInteger(note.midi) || note.midi < MIDI_RANGE.low || note.midi > MIDI_RANGE.high) problems.push(`${which} is not a semitone in range`);
        if (note.end + EPS < note.start) problems.push(`${which} ends before it starts`);
        if (note.start + EPS < noteEnd) problems.push(`${which} starts before the one before it ends`);
        if (note.end > syllable.end + EPS) problems.push(`${which} ends after its syllable`);
        noteEnd = note.end;
      });
      previousEnd = Math.max(previousEnd, syllable.end);
    });
  });
  return problems;
}

export class InvalidChartError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`the chart is not valid: ${problems.slice(0, 3).join("; ")}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ""}`);
    this.name = "InvalidChartError";
    this.problems = problems;
  }
}

/** The chart, if it is valid; otherwise an `InvalidChartError` listing why. */
export function assertValidChart(chart: SongChart): SongChart {
  const problems = chartProblems(chart);
  if (problems.length > 0) throw new InvalidChartError(problems);
  return chart;
}
