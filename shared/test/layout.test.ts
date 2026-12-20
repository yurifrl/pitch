import { describe, expect, test } from "bun:test";
import {
  HELD_SECONDS,
  MAX_SCREEN_SYLLABLES,
  STAGE,
  isUnsure,
  layoutPhrase,
  lineWords,
  pitchPolylines,
  syllableLine,
  timeToX,
  type MeasureText,
  type PhraseLayout,
  type Screen,
} from "../src/chart/layout";
import type { ChartPhrase, ChartSyllable, PitchFrame } from "../src/chart/types";

/** Half an em per character: close enough to a real font for placement tests. */
const measure: MeasureText = (text, size) => text.length * size * 0.5;

/** MIDI number -> equal-tempered frequency, A4 = 69 = 440 Hz. */
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** One word, sung on `midi` for its whole span. */
function word(
  text: string,
  start: number,
  midi: number | null,
  { confidence = 0.9, seconds = 0.4, wordStart = true } = {},
): ChartSyllable {
  return {
    text,
    start,
    end: start + seconds,
    notes: midi === null ? [] : [{ midi, start, end: start + seconds }],
    confidence,
    wordStart,
    kind: "sung",
    edited: false,
  };
}

/** One word every half second, so the phrase runs 0, 0.5, 1.0 … */
function line(midis: ReadonlyArray<number | null>): ChartPhrase {
  const syllables = midis.map((midi, index) => word(`la${index}`, index * 0.5, midi));
  return { start: 0, end: syllables.length * 0.5, line: 0, syllables };
}

/** The only screen, for the one-screen phrases most tests use. */
function only(layout: PhraseLayout): Screen {
  expect(layout.screens).toHaveLength(1);
  return layout.screens[0]!;
}

describe("layoutPhrase", () => {
  test("a word sits on the row of its first note", () => {
    const screen = only(layoutPhrase(line([60, 62]), measure));
    const first = screen.syllables[0]!;
    const row = screen.stage.rows.find((candidate) => candidate.midi === 60)!;

    expect(first.midi).toBe(60);
    expect(rootName(row.name)).toBe("C4");
    // The baseline is where an SVG <text> puts it: inside the row, not on its line.
    expect(Math.abs(first.box.baseline - row.y)).toBeLessThan(screen.stage.rowHeight / 2);
  });

  test("a sparse phrase still draws the minimum rows, on a fixed stage", () => {
    const { stage } = layoutPhrase(line([60]), measure);

    expect(stage.rows.length).toBeGreaterThanOrEqual(11);
    expect(stage.width).toBe(STAGE.width);
    expect(stage.height).toBe(STAGE.height);
  });

  test("two words on the same row never overlap", () => {
    const crowded = Array.from({ length: 8 }, (_, index) => word("la", index * 0.02, 60));
    const screen = only(layoutPhrase({ start: 0, end: 1, line: 0, syllables: crowded }, measure));
    const boxes = screen.syllables.map((syllable) => syllable.box).sort((a, b) => a.x - b.x);

    for (let index = 1; index < boxes.length; index += 1) {
      expect(boxes[index]!.x).toBeGreaterThanOrEqual(
        boxes[index - 1]!.x + boxes[index - 1]!.width - 1e-6,
      );
    }
  });

  test("two tucks in a row never land a word on one two places back", () => {
    // Each word is rows away from the one before, so each may tuck; the first
    // and the third share a row, and the narrow word between them is no room.
    const syllables = [word("vi", 0, 72), word("a", 0.5, 48), word("as", 1, 72)];
    const screen = only(layoutPhrase({ start: 0, end: 1.4, line: 0, syllables }, measure));
    const [first, , third] = screen.syllables;

    expect(third!.box.x).toBeGreaterThanOrEqual(first!.box.x + first!.box.width + 8 - 1e-6);
  });

  test("the words share the width without leaving the stage", () => {
    const screen = only(layoutPhrase(line([60, 62, 64, 65]), measure));
    const { stage } = screen;
    const first = screen.syllables[0]!;
    const last = screen.syllables.at(-1)!;

    expect(first.box.x).toBeCloseTo(stage.gutter + 12, 6);
    expect(last.box.x + last.box.width).toBeLessThanOrEqual(stage.width);
  });

  test("a word with no note goes to the strip under the rows", () => {
    const screen = only(layoutPhrase(line([60, null]), measure));
    const stray = screen.syllables[1]!;

    expect(stray.midi).toBeNull();
    expect(stray.onStrip).toBe(true);
    expect(screen.stage.stripHeight).toBeGreaterThan(0);
    expect(stray.box.baseline).toBeGreaterThan(screen.stage.rowsBottom);
    expect(stray.box.baseline).toBeLessThan(screen.stage.height);
  });

  test("words with no note share the strip without running into each other", () => {
    const screen = only(layoutPhrase(line([60, null, 62, null, 64, null]), measure));
    const strip = screen.syllables.filter((syllable) => syllable.onStrip);

    expect(strip).toHaveLength(3);
    for (let i = 1; i < strip.length; i += 1) {
      expect(strip[i]!.box.x).toBeGreaterThanOrEqual(strip[i - 1]!.box.x + strip[i - 1]!.box.width);
    }
  });

  test("a phrase spanning two octaves keeps a readable row rather than stacking", () => {
    const screen = only(layoutPhrase(line([48, 72, 48, 72, 48, 72, 48, 72]), measure));
    const { stage } = screen;
    expect(stage.rowHeight).toBeGreaterThanOrEqual(stage.fontSize * 1.32 - 1e-9);
    // Twenty-five semitones cannot fit at a readable size, so the font stops at
    // its floor and the rows stop multiplying; no note is dropped either way.
    expect(stage.fontSize).toBe(15);
    // The rows are contiguous semitones: one midi per row, top to bottom.
    expect(stage.rows[0]!.midi - stage.rows.at(-1)!.midi + 1).toBe(stage.rows.length);
    for (const syllable of screen.syllables) {
      for (const note of syllable.notes) {
        expect(note.y).toBeGreaterThanOrEqual(stage.pad);
        expect(note.y).toBeLessThanOrEqual(stage.rowsBottom);
      }
    }
  });

  test("the ? mark's width is inside the word's own box", () => {
    const layout = layoutPhrase(
      { start: 0, end: 0.4, line: 0, syllables: [word("la", 0, 60, { confidence: 0.3 })] },
      measure,
    );
    const syllable = only(layout).syllables[0]!;

    expect(syllable.unsure).toBe(true);
    expect(syllable.marker).toBeGreaterThan(0);
    expect(syllable.box.width).toBeCloseTo(
      syllable.textWidth + syllable.connector + syllable.marker,
      6,
    );
  });

  test("a sure word reserves no room for a mark", () => {
    const syllable = only(layoutPhrase(line([60]), measure)).syllables[0]!;

    expect(syllable.unsure).toBe(false);
    expect(syllable.marker).toBe(0);
    expect(syllable.box.width).toBeCloseTo(syllable.textWidth + syllable.connector, 6);
  });

  test("a note held past the threshold asks for the stretch line", () => {
    const long = word("luz", 0, 64, { seconds: HELD_SECONDS + 0.2 });
    const short = word("luz", 0, 64, { seconds: HELD_SECONDS - 0.1 });
    const held = only(layoutPhrase({ start: 0, end: 2, line: 0, syllables: [long] }, measure))
      .syllables[0]!;
    const brief = only(layoutPhrase({ start: 0, end: 2, line: 0, syllables: [short] }, measure))
      .syllables[0]!;

    expect(held.held).toBe(true);
    expect(held.connector).toBeGreaterThan(0);
    expect(brief.held).toBe(false);
    expect(brief.connector).toBe(0);
  });

  test("a melisma splits its word into letters and draws every note", () => {
    const melisma: ChartSyllable = {
      text: "gar",
      start: 0,
      end: 1.2,
      notes: [
        { midi: 57, start: 0, end: 0.6 },
        { midi: 55, start: 0.6, end: 1.2 },
      ],
      confidence: 1,
      wordStart: true,
      kind: "sung",
      edited: false,
    };
    const syllable = only(layoutPhrase({ start: 0, end: 1.2, line: 0, syllables: [melisma] }, measure))
      .syllables[0]!;

    expect(syllable.held).toBe(true);
    expect(syllable.notes).toHaveLength(2);
    expect(syllable.notes[0]!.y).not.toBeCloseTo(syllable.notes[1]!.y, 3);
    // The steps need more room than a plain held note's line.
    const stretched = only(
      layoutPhrase(
        { start: 0, end: 2, line: 0, syllables: [word("luz", 0, 64, { seconds: 1.2 })] },
        measure,
      ),
    ).syllables[0]!;
    expect(syllable.connector).toBeGreaterThan(stretched.connector);
  });
});

describe("screens", () => {
  test("a phrase that fits stays on one screen", () => {
    expect(layoutPhrase(line([60, 62, 64]), measure).screens).toHaveLength(1);
    expect(
      layoutPhrase(line(Array.from({ length: MAX_SCREEN_SYLLABLES }, () => 60)), measure).screens,
    ).toHaveLength(1);
  });

  test("a long phrase is cut in two at a word boundary, in order", () => {
    const long = line(Array.from({ length: MAX_SCREEN_SYLLABLES + 3 }, () => 60));
    const layout = layoutPhrase(long, measure);

    expect(layout.screens).toHaveLength(2);
    const [first, second] = layout.screens as [Screen, Screen];
    expect(first.syllables.length + second.syllables.length).toBe(long.syllables.length);
    expect(first.syllables[0]!.index).toBe(0);
    expect(second.syllables[0]!.index).toBe(first.syllables.length);
    expect(second.start).toBeGreaterThanOrEqual(first.end);
    // Every screen opens on a word, never mid-word.
    expect(second.syllables[0]!.start).toBeGreaterThan(first.syllables.at(-1)!.end);
  });
});

describe("timeToX", () => {
  test("x runs forward through the words and stays on the stage", () => {
    const screen = only(layoutPhrase(line([60, 62, 64, 65]), measure));
    const times = [0, 0.2, 0.5, 0.9, 1.5, 2];
    const xs = times.map((time) => timeToX(screen, time));

    for (let index = 1; index < xs.length; index += 1) {
      expect(xs[index]!).toBeGreaterThanOrEqual(xs[index - 1]!);
    }
    expect(xs[0]!).toBeGreaterThanOrEqual(0);
    expect(xs.at(-1)!).toBeLessThanOrEqual(screen.stage.width);
  });
});

describe("lineWords", () => {
  /** One syllable at one instant, as a squeezed line reaches the layout. */
  const at = (text: string, wordStart: boolean): ChartSyllable => ({ ...word(text, 0, 60), wordStart });

  test("groups by the word break the timing recorded, not by the times", () => {
    // "There's nothing" as an alignment failure leaves it: every syllable at the
    // same instant, so no gap tells where one word ends.
    const squeezed = { syllables: [at("The", true), at("re's", false), at("no", false), at("thing", true)] };
    expect(lineWords(squeezed)).toEqual([[0, 1, 2], [3]]);
  });

  test("keeps a word's letters together and its punctuation attached", () => {
    const written = { syllables: [at("ver,", true), at("da", false), at("(luz)", true)] };
    expect(lineWords(written)).toEqual([[0, 1], [2]]);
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
  test("the line breaks where the voice stops, jumps, or leaves the rows", () => {
    const screen = only(layoutPhrase(line([60, 60]), measure));
    // Ten milliseconds apart, as the tracker reports: thinning is off so the
    // count of runs is what the test reads, not how few points survive it.
    const frames: PitchFrame[] = [
      { time: 0.0, hz: hz(60) },
      { time: 0.01, hz: hz(60) },
      { time: 0.02, hz: hz(60) },
      { time: 0.03, hz: null },
      { time: 0.04, hz: hz(60) },
      { time: 0.05, hz: hz(60) },
      { time: 0.06, hz: hz(64) },
      { time: 0.07, hz: hz(64) },
      { time: 0.08, hz: hz(90) },
      { time: 0.09, hz: hz(90) },
    ];

    const lines = pitchPolylines(screen, frames, { minStep: 0 });

    // A silence, a four-semitone jump and a reading above the top row each end
    // the line; readings off the rows are never drawn, so the last two frames
    // contribute nothing at all.
    expect(lines.map((points) => points.length)).toEqual([3, 2, 2]);
    for (const point of lines.flat()) {
      expect(point[0]).toBeGreaterThanOrEqual(screen.stage.gutter);
      expect(point[0]).toBeLessThanOrEqual(screen.stage.width);
      expect(point[1]).toBeGreaterThanOrEqual(0);
      expect(point[1]).toBeLessThanOrEqual(screen.stage.height);
    }
  });

  test("a single voiced frame draws nothing, because a point is not a line", () => {
    const screen = only(layoutPhrase(line([60]), measure));

    expect(pitchPolylines(screen, [{ time: 0, hz: hz(60) }])).toEqual([]);
  });
});

/** "C♯4" -> "C4": the row names carry the sharp the screen draws. */
function rootName(name: string): string {
  return name.replace("♯", "");
}

describe("syllableLine", () => {
  test("a held note stretches level from past its text to the end of its box", () => {
    const phrase = line([60, 62]);
    phrase.syllables[0] = word("luz", 0, 60, { seconds: 1.2 });
    phrase.syllables[1] = word("vai", 1.25, 62);
    const screen = only(layoutPhrase(phrase, measure));
    const held = screen.syllables[0]!;
    const drawn = syllableLine(screen, held)!;
    expect(drawn.kind).toBe("stretch");
    expect(drawn.lx0).toBeCloseTo(held.box.x + held.textWidth + 4, 6);
    expect(drawn.lx1).toBeCloseTo(held.box.x + held.box.width, 6);
    expect(drawn.y).toBe(held.notes[0]!.y);
    expect(drawn.dots).toEqual([]);
    expect(syllableLine(screen, screen.syllables[1]!)).toBeNull();
  });

  test("a melisma steps from row to row inside its room, a dot at each end of the step", () => {
    const phrase = line([57]);
    phrase.syllables[0] = {
      ...word("gar", 0, 57, { seconds: 0.8 }),
      notes: [
        { midi: 57, start: 0, end: 0.4 },
        { midi: 55, start: 0.4, end: 0.8 },
      ],
    };
    const screen = only(layoutPhrase(phrase, measure));
    const sung = screen.syllables[0]!;
    const drawn = syllableLine(screen, sung)!;
    expect(drawn.kind).toBe("melisma");
    expect(drawn.dots).toHaveLength(2);
    expect(drawn.dots[0]![1]).toBe(sung.notes[0]!.y);
    expect(drawn.dots[1]![1]).toBe(sung.notes[1]!.y);
    for (const [x] of drawn.dots) {
      expect(x).toBeGreaterThanOrEqual(drawn.lx0);
      expect(x).toBeLessThanOrEqual(drawn.lx1);
    }
    expect(drawn.path.startsWith(`M${drawn.lx0},${sung.notes[0]!.y}`)).toBe(true);
  });
});
