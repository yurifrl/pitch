import { describe, expect, test } from "bun:test";
import { isUnsure, layoutPhrase, pitchPolylines, type MeasureText } from "../chart/layout";
import type { ChartPhrase, ChartSyllable, PitchFrame } from "../chart/types";

/** Half an em per character: close enough to a real font for placement tests. */
const measure: MeasureText = (text, size) => text.length * size * 0.5;

/** MIDI number -> equal-tempered frequency, A4 = 69 = 440 Hz. */
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** One word, 0.4s long, sung on `midi` for its whole span. */
function word(text: string, start: number, midi: number | null, confidence = 0.9): ChartSyllable {
  return {
    text,
    start,
    end: start + 0.4,
    notes: midi === null ? [] : [{ midi, start, end: start + 0.4 }],
    confidence,
    kind: "sung",
    edited: false,
  };
}

/** One word every half second, so the phrase runs 0, 0.5, 1.0 … */
function line(midis: ReadonlyArray<number | null>): ChartPhrase {
  const syllables = midis.map((midi, index) => word(`la${index}`, index * 0.5, midi));
  return { start: 0, end: syllables.length * 0.5, line: 0, syllables };
}

describe("layoutPhrase", () => {
  test("a word sits on the row of its first note", () => {
    const layout = layoutPhrase(line([60, 62]), measure);
    const row = layout.rows.find((candidate) => candidate.midi === 60)!;
    const first = layout.syllables[0]!;

    expect(first.midi).toBe(60);
    expect(first.box.y).toBeCloseTo(row.y, 6);
    expect(row.name).toBe("C4");
  });

  test("a sparse phrase still draws the minimum rows", () => {
    expect(layoutPhrase(line([60]), measure).rows.length).toBeGreaterThanOrEqual(11);
  });

  test("two words on the same row never overlap", () => {
    const crowded = Array.from({ length: 8 }, (_, index) => word("la", index * 0.02, 60));
    const layout = layoutPhrase({ start: 0, end: 1, line: 0, syllables: crowded }, measure);
    const boxes = layout.syllables.map((syllable) => syllable.box).sort((a, b) => a.x - b.x);

    for (let index = 1; index < boxes.length; index += 1) {
      expect(boxes[index]!.x).toBeGreaterThanOrEqual(boxes[index - 1]!.x + boxes[index - 1]!.width - 1e-6);
    }
  });

  test("a word with no note goes to the strip under the rows", () => {
    const layout = layoutPhrase(line([60, null]), measure);
    const stray = layout.syllables[1]!;

    expect(stray.midi).toBeNull();
    expect(layout.strip).not.toBeNull();
    expect(stray.box.y).toBeGreaterThan(layout.rowsBottom);
    expect(stray.box.y).toBeLessThan(layout.strip!.bottom + 1e-6);
  });

  test("a phrase spanning two octaves shrinks its text instead of colliding", () => {
    const layout = layoutPhrase(line([48, 72, 48, 72, 48, 72, 48, 72]), measure);

    expect(layout.fontSize).toBeLessThan(16);
    expect(layout.rowHeight).toBeGreaterThanOrEqual(layout.fontSize * 1.05 - 1e-9);
  });

  test("the ? mark's width belongs to the word's box", () => {
    const layout = layoutPhrase({ start: 0, end: 0.4, line: 0, syllables: [word("la", 0, 60, 0.3)] }, measure);
    const syllable = layout.syllables[0]!;

    expect(syllable.unsure).toBe(true);
    expect(syllable.marker).toBeGreaterThan(0);
    expect(syllable.box.width).toBeCloseTo(measure("la", layout.fontSize) + syllable.marker, 6);
  });

  test("a sure word reserves no room for a mark", () => {
    const syllable = layoutPhrase(line([60]), measure).syllables[0]!;

    expect(syllable.unsure).toBe(false);
    expect(syllable.marker).toBe(0);
  });
});

describe("isUnsure", () => {
  const note = { midi: 60, start: 0, end: 1 };

  test("confidence under the editor's threshold is unsure", () => {
    expect(isUnsure({ confidence: 0.59, notes: [note] })).toBe(true);
    expect(isUnsure({ confidence: 0.6, notes: [note] })).toBe(false);
  });

  test("a syllable with no note is unsure however sure its time is", () => {
    expect(isUnsure({ confidence: 1, notes: [] })).toBe(true);
  });
});

describe("pitchPolylines", () => {
  test("the line breaks where the voice stops and skips frames far off the rows", () => {
    const layout = layoutPhrase(line([60, 60]), measure);
    const frames: PitchFrame[] = [
      { time: 0, hz: hz(60) },
      { time: 0.1, hz: hz(60) },
      { time: 0.2, hz: null },
      { time: 0.3, hz: null },
      { time: 0.4, hz: hz(60) },
      { time: 0.5, hz: hz(60) },
      { time: 0.6, hz: hz(90) },
      { time: 0.7, hz: hz(90) },
    ];

    const lines = pitchPolylines(layout, frames);

    expect(lines).toHaveLength(2);
    for (const point of lines.flat()) {
      expect(point[0]).toBeGreaterThanOrEqual(layout.left);
      expect(point[0]).toBeLessThanOrEqual(layout.right);
      expect(point[1]).toBeGreaterThanOrEqual(0);
      expect(point[1]).toBeLessThanOrEqual(layout.height);
    }
  });

  test("a single voiced frame draws nothing, because a point is not a line", () => {
    const layout = layoutPhrase(line([60]), measure);

    expect(pitchPolylines(layout, [{ time: 0, hz: hz(60) }])).toEqual([]);
  });
});
