import { describe, expect, test } from "bun:test";
import {
  InvalidChartError,
  MIN_SECONDS,
  UNDO_DEPTH,
  applyEdit,
  assertValidChart,
  canEdit,
  canUndo,
  chartProblems,
  needsLook,
  nextUnsure,
  noteLabel,
  record,
  startHistory,
  syllableAt,
  undo,
  unsureCount,
  type EditOp,
  type SyllableAt,
} from "../src/chart/edit";
import type { ChartSyllable, SongChart } from "../src/chart/types";

function syl(text: string, start: number, end: number, midis: number[], confidence = 0.9, wordStart = true): ChartSyllable {
  const step = (end - start) / Math.max(1, midis.length);
  return {
    text,
    start,
    end,
    notes: midis.map((midi, i) => ({ midi, start: round(start + i * step), end: round(start + (i + 1) * step) })),
    confidence: midis.length === 0 ? 0 : confidence,
    wordStart,
    kind: "sung",
    edited: false,
  };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Two lines. "Vem que a luz" with an unsure "a"; then "vai che-gar" where "gar"
 * is sung over two notes and "che" has no note at all.
 */
function chart(): SongChart {
  return {
    version: 1,
    source: { id: "t", title: "Teste", duration: 10 },
    language: "pt",
    provider: { name: "test", builtAt: "2026-12-14T00:00:00.000Z" },
    phrases: [
      {
        start: 1,
        end: 3,
        line: 0,
        syllables: [syl("Vem", 1, 1.4, [57]), syl("que", 1.5, 1.9, [57]), syl("a", 2, 2.2, [59], 0.4), syl("luz", 2.3, 3, [64])],
      },
      {
        start: 3.2,
        end: 5,
        line: 1,
        syllables: [syl("vai", 3.2, 3.6, [61], 0.5), syl("che", 3.6, 4, [], 0, false), syl("gar", 4.2, 5, [57, 55], 0.8, false)],
      },
    ],
  };
}

const at = (phrase: number, syllable: number): SyllableAt => ({ phrase, syllable });
const get = (c: SongChart, p: number, s: number) => syllableAt(c, at(p, s))!;

/** Every op must leave a valid chart and mark the syllable it changed. */
function applied(c: SongChart, op: EditOp): SongChart {
  const next = applyEdit(c, op);
  expect(next).not.toBe(c);
  expect(chartProblems(next)).toEqual([]);
  const touched = syllableAt(next, op.at)!;
  expect(touched.edited).toBe(true);
  expect(touched.confidence).toBe(1);
  return next;
}

describe("note up and down", () => {
  test("moves one note a semitone and leaves the original chart alone", () => {
    const before = chart();
    const up = applied(before, { type: "transpose", at: at(0, 2), note: 0, by: 1 });
    expect(get(up, 0, 2).notes[0]!.midi).toBe(60);
    expect(get(before, 0, 2).notes[0]!.midi).toBe(59);
    expect(get(before, 0, 2).edited).toBe(false);
    const down = applied(up, { type: "transpose", at: at(0, 2), note: 0, by: -1 });
    expect(get(down, 0, 2).notes[0]!.midi).toBe(59);
  });

  test("moves only the note asked for in a two-note syllable", () => {
    const next = applied(chart(), { type: "transpose", at: at(1, 2), note: 1, by: -1 });
    expect(get(next, 1, 2).notes.map((n) => n.midi)).toEqual([57, 54]);
  });

  test("gives a syllable with no note the note of the one before", () => {
    const next = applied(chart(), { type: "transpose", at: at(1, 1), note: 0, by: 1 });
    expect(get(next, 1, 1).notes).toEqual([{ midi: 61, start: 3.6, end: 4 }]);
  });

  test("stops at the edge of the MIDI range", () => {
    const c = chart();
    const top: SongChart = { ...c, phrases: [{ ...c.phrases[0]!, syllables: [syl("Vem", 1, 1.4, [127])] }] };
    expect(canEdit(top, { type: "transpose", at: at(0, 0), note: 0, by: 1 })).toBe(false);
  });

  test("names the note with a real sharp", () => {
    expect(noteLabel(61)).toBe("C♯4");
    expect(noteLabel(57)).toBe("A3");
  });
});

describe("nudging a start or an end", () => {
  test("moves by 10 ms and carries the first or last note with it", () => {
    const c = applied(chart(), { type: "nudge", at: at(0, 1), edge: "start", steps: -1 });
    expect(get(c, 0, 1).start).toBe(1.49);
    expect(get(c, 0, 1).notes[0]!.start).toBe(1.49);
    const e = applied(c, { type: "nudge", at: at(0, 1), edge: "end", steps: 3 });
    expect(get(e, 0, 1).end).toBe(1.93);
    expect(get(e, 0, 1).notes.at(-1)!.end).toBe(1.93);
  });

  test("ten nudges add up to exactly 100 ms", () => {
    let c = chart();
    for (let i = 0; i < 10; i += 1) c = applyEdit(c, { type: "nudge", at: at(0, 3), edge: "end", steps: 1 });
    expect(get(c, 0, 3).end).toBe(3.1);
  });

  test("never crosses the neighbour, inside a line or across lines", () => {
    // "que" starts at 1.5 and "Vem" ends at 1.4: ten steps back is the limit.
    let c = chart();
    for (let i = 0; i < 20; i += 1) c = applyEdit(c, { type: "nudge", at: at(0, 1), edge: "start", steps: -1 });
    expect(get(c, 0, 1).start).toBe(1.4);
    expect(canEdit(c, { type: "nudge", at: at(0, 1), edge: "start", steps: -1 })).toBe(false);
    // "luz" ends at 3 and the next line starts at 3.2.
    const far = applyEdit(chart(), { type: "nudge", at: at(0, 3), edge: "end", steps: 50 });
    expect(get(far, 0, 3).end).toBe(3.2);
    expect(chartProblems(far)).toEqual([]);
  });

  test("never reaches zero length, nor past the song's start or end", () => {
    const short = applyEdit(chart(), { type: "nudge", at: at(0, 2), edge: "start", steps: 100 });
    expect(get(short, 0, 2).start).toBe(round(2.2 - MIN_SECONDS));
    const shortEnd = applyEdit(chart(), { type: "nudge", at: at(0, 2), edge: "end", steps: -100 });
    expect(get(shortEnd, 0, 2).end).toBe(round(2 + MIN_SECONDS));
    const first = applyEdit(chart(), { type: "nudge", at: at(0, 0), edge: "start", steps: -500 });
    expect(get(first, 0, 0).start).toBe(0);
    const last = applyEdit(chart(), { type: "nudge", at: at(1, 2), edge: "end", steps: 5000 });
    expect(get(last, 1, 2).end).toBe(10);
  });

  test("stops exactly on a neighbour whose edge is not a whole millisecond", () => {
    const c = chart();
    const odd: SongChart = {
      ...c,
      source: { ...c.source, duration: 1.5003 },
      phrases: [
        {
          start: 1,
          end: 1.5,
          line: 0,
          syllables: [
            { ...syl("a", 1, 1.2346, []), notes: [{ midi: 60, start: 1, end: 1.2346 }], confidence: 0.9 },
            { ...syl("b", 1.2346, 1.5, []), notes: [{ midi: 60, start: 1.2346, end: 1.5 }], confidence: 0.9 },
          ],
        },
      ],
    };
    expect(canEdit(odd, { type: "nudge", at: at(0, 0), edge: "end", steps: 1 })).toBe(false);
    expect(canEdit(odd, { type: "nudge", at: at(0, 1), edge: "start", steps: -1 })).toBe(false);
    const last = applyEdit(odd, { type: "nudge", at: at(0, 1), edge: "end", steps: 1 });
    expect(get(last, 0, 1).end).toBe(1.5003);
    expect(chartProblems(last)).toEqual([]);
    const shorter = applyEdit(odd, { type: "nudge", at: at(0, 0), edge: "end", steps: -1 });
    expect(get(shorter, 0, 0).end).toBe(1.225);
    expect(chartProblems(shorter)).toEqual([]);
  });

  test("keeps a two-note syllable's inner note at least one nudge long", () => {
    // "gar" 4.2–5 is two notes 4.2–4.6 and 4.6–5: the start stops at 4.59.
    const c = applyEdit(chart(), { type: "nudge", at: at(1, 2), edge: "start", steps: 100 });
    expect(get(c, 1, 2).start).toBe(4.59);
    expect(chartProblems(c)).toEqual([]);
  });

  test("keeps the phrase's span equal to its syllables'", () => {
    const c = applied(chart(), { type: "nudge", at: at(0, 0), edge: "start", steps: -5 });
    expect(c.phrases[0]!.start).toBe(0.95);
  });
});

describe("split, merge and join", () => {
  test("splits a note in two at a time", () => {
    const c = applied(chart(), { type: "split", at: at(0, 3), note: 0, time: 2.5 });
    expect(get(c, 0, 3).notes).toEqual([
      { midi: 64, start: 2.3, end: 2.5 },
      { midi: 64, start: 2.5, end: 3 },
    ]);
  });

  test("splits at the middle when no time is given, and refuses a cut too near an edge", () => {
    const c = applied(chart(), { type: "split", at: at(0, 3), note: 0 });
    expect(get(c, 0, 3).notes.map((n) => [n.start, n.end])).toEqual([
      [2.3, 2.65],
      [2.65, 3],
    ]);
    expect(canEdit(chart(), { type: "split", at: at(0, 3), note: 0, time: 2.305 })).toBe(false);
    expect(canEdit(chart(), { type: "split", at: at(0, 3), note: 0, time: 4 })).toBe(false);
    expect(canEdit(chart(), { type: "split", at: at(1, 1), note: 0 })).toBe(false);
  });

  test("merges a note with the next in the same syllable, at the first one's pitch", () => {
    const c = applied(chart(), { type: "mergeNotes", at: at(1, 2), note: 0 });
    expect(get(c, 1, 2).notes).toEqual([{ midi: 57, start: 4.2, end: 5 }]);
    expect(canEdit(c, { type: "mergeNotes", at: at(1, 2), note: 0 })).toBe(false);
  });

  test("split then merge gives the note back", () => {
    const split = applyEdit(chart(), { type: "split", at: at(0, 3), note: 0, time: 2.6 });
    const merged = applyEdit(split, { type: "mergeNotes", at: at(0, 3), note: 0 });
    expect(get(merged, 0, 3).notes).toEqual(get(chart(), 0, 3).notes);
  });

  test("joins a syllable with the next: one text, one span, a held pitch as one note", () => {
    const c = applied(chart(), { type: "join", at: at(0, 0) });
    expect(c.phrases[0]!.syllables).toHaveLength(3);
    expect(get(c, 0, 0)).toMatchObject({ text: "Vem que", start: 1, end: 1.9, notes: [{ midi: 57, start: 1, end: 1.9 }] });
    // Inside a word there is no space, and different pitches stay two notes.
    const word = applied(chart(), { type: "join", at: at(1, 1) });
    expect(get(word, 1, 1).text).toBe("chegar");
    expect(get(word, 1, 1).notes.map((n) => n.midi)).toEqual([57, 55]);
  });

  test("never joins across lines", () => {
    expect(canEdit(chart(), { type: "join", at: at(0, 3) })).toBe(false);
  });
});

describe("spoken or sung", () => {
  test("marks a syllable spoken and back, and a spoken one is never pointed at", () => {
    const spoken = applied(chart(), { type: "kind", at: at(0, 2), kind: "spoken" });
    expect(get(spoken, 0, 2).kind).toBe("spoken");
    expect(needsLook(get(spoken, 0, 2))).toBe(false);
    const sung = applied(spoken, { type: "kind", at: at(0, 2), kind: "sung" });
    expect(get(sung, 0, 2).kind).toBe("sung");
    expect(canEdit(chart(), { type: "kind", at: at(0, 2), kind: "sung" })).toBe(false);
  });
});

describe("finding the unsure syllables", () => {
  test("walks forward through the song and wraps round", () => {
    const c = chart();
    expect(unsureCount(c.phrases[0]!)).toBe(1);
    expect(unsureCount(c.phrases[1]!)).toBe(2);
    expect(nextUnsure(c, null)).toEqual(at(0, 2));
    expect(nextUnsure(c, at(0, 2))).toEqual(at(1, 0));
    expect(nextUnsure(c, at(1, 0))).toEqual(at(1, 1));
    expect(nextUnsure(c, at(1, 1))).toEqual(at(0, 2));
  });

  test("an edited syllable is sure, and none left gives null", () => {
    let c = chart();
    c = applyEdit(c, { type: "transpose", at: at(0, 2), note: 0, by: 1 });
    c = applyEdit(c, { type: "transpose", at: at(1, 0), note: 0, by: 1 });
    expect(nextUnsure(c, null)).toEqual(at(1, 1));
    c = applyEdit(c, { type: "transpose", at: at(1, 1), note: 0, by: 1 });
    expect(nextUnsure(c, null)).toBeNull();
  });
});

describe("undo", () => {
  test("goes back one change at a time to the very chart it started from", () => {
    const start = chart();
    let h = startHistory(start);
    expect(canUndo(h)).toBe(false);
    h = record(h, { type: "join", at: at(0, 0) });
    h = record(h, { type: "split", at: at(0, 0), note: 0 });
    h = record(h, { type: "transpose", at: at(1, 2), note: 1, by: 2 });
    expect(h.past).toHaveLength(3);
    h = undo(h);
    expect(get(h.present, 1, 2).notes[1]!.midi).toBe(55);
    h = undo(undo(h));
    expect(h.present).toBe(start);
    expect(canUndo(h)).toBe(false);
    expect(undo(h)).toBe(h);
  });

  test("a change that changes nothing is not remembered", () => {
    const h = startHistory(chart());
    expect(record(h, { type: "join", at: at(0, 3) })).toBe(h);
  });

  test("keeps the last UNDO_DEPTH changes", () => {
    let h = startHistory(chart());
    for (let i = 0; i < UNDO_DEPTH + 5; i += 1) h = record(h, { type: "transpose", at: at(0, 0), note: 0, by: i % 2 === 0 ? 1 : -1 });
    expect(h.past).toHaveLength(UNDO_DEPTH);
  });

  test("shares untouched phrases between snapshots", () => {
    const start = chart();
    const next = applyEdit(start, { type: "transpose", at: at(1, 0), note: 0, by: 1 });
    expect(next.phrases[0]).toBe(start.phrases[0]);
    expect(next.phrases[1]).not.toBe(start.phrases[1]);
  });
});

describe("validation", () => {
  test("a chart from the builder is valid", () => {
    expect(chartProblems(chart())).toEqual([]);
    expect(assertValidChart(chart())).toEqual(chart());
  });

  test("names what is wrong", () => {
    const c = chart();
    const bad: SongChart = {
      ...c,
      phrases: [
        {
          ...c.phrases[0]!,
          syllables: [
            { ...syl("Vem", 1, 1.4, [57]), notes: [{ midi: 57.5, start: 1, end: 1.6 }] },
            syl("que", 1.2, 1.9, [57]),
          ],
        },
      ],
    };
    const problems = chartProblems(bad);
    expect(problems).toContain('phrase 1, syllable 1 "Vem", note 1 is not a semitone in range');
    expect(problems).toContain('phrase 1, syllable 1 "Vem", note 1 ends after its syllable');
    expect(problems).toContain('phrase 1, syllable 2 "que" starts before the one before it ends');
    expect(() => assertValidChart(bad)).toThrow(InvalidChartError);
  });

  test("refuses an unknown version and a syllable past the song", () => {
    const c = chart();
    expect(chartProblems({ ...c, version: 2 as 1 })).toContain("version 2 is not 1");
    expect(chartProblems({ ...c, source: { ...c.source, duration: 4 } }).some((p) => p.endsWith("ends after the song"))).toBe(true);
  });
});
