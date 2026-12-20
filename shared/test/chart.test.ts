import { describe, expect, test } from "bun:test";
import { buildSongChart } from "../src/chart/build";
import type { AlignedUnit, PitchFrame } from "../src/chart/types";

const source = { id: "test", title: "Test song", duration: 10 };
const provider = { name: "fixture", builtAt: "2026-12-10T00:00:00.000Z" };

/** MIDI number -> equal-tempered frequency, A4 = 69 = 440 Hz. */
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Frames at a fixed rate across [from, to); 100 Hz unless told otherwise. */
function steady(from: number, to: number, midi: number | null, step = 0.01): PitchFrame[] {
  const frames: PitchFrame[] = [];
  for (let t = from; t < to - 1e-9; t += step) {
    frames.push({ time: Math.round(t * 1000) / 1000, hz: midi === null ? null : hz(midi) });
  }
  return frames;
}

/** Frames that walk from `from` to `to` semitones across the span. */
function glide(start: number, end: number, from: number, to: number, step = 0.01): PitchFrame[] {
  const frames: PitchFrame[] = [];
  const count = Math.round((end - start) / step);
  for (let index = 0; index < count; index += 1) {
    const midi = from + ((to - from) * index) / count;
    frames.push({ time: Math.round((start + index * step) * 1000) / 1000, hz: hz(midi) });
  }
  return frames;
}

const unit = (text: string, start: number, end: number, line = 0): AlignedUnit => ({
  text,
  start,
  end,
  line,
  wordStart: true,
});

/** The one syllable of a one-syllable chart. */
function only(syllables: AlignedUnit[], frames: PitchFrame[]) {
  const chart = buildSongChart({ source, language: "en", provider, syllables, frames });
  return chart.phrases[0]!.syllables[0]!;
}

describe("buildSongChart", () => {
  test("a held note is one note at its pitch, spanning its own readings", () => {
    const syllable = only([unit("la", 0, 0.5)], steady(0, 0.5, 69));

    expect(syllable.notes).toHaveLength(1);
    // The note starts where the vowel does, after the 80 ms attack, and ends on
    // the last reading rather than on the syllable's edge.
    expect(syllable.notes[0]!.midi).toBe(69);
    expect(syllable.notes[0]!.start).toBe(0.08);
    expect(syllable.notes[0]!.end).toBe(0.49);
    expect(syllable.confidence).toBe(1);
    expect(syllable.edited).toBe(false);
  });

  test("a syllable with no voiced pitch gets no notes and zero confidence", () => {
    const syllable = only([unit("shh", 0, 0.4)], steady(0, 0.4, null));

    expect(syllable.notes).toEqual([]);
    expect(syllable.confidence).toBe(0);
  });

  test("the first 80 ms are ignored, where the consonant smears the pitch", () => {
    const syllable = only(
      [unit("la", 0, 0.3)],
      // 16 frames of attack at the wrong pitch, then 8 on the vowel.
      [...steady(0, 0.08, 71, 0.005), ...steady(0.08, 0.12, 64, 0.005), ...steady(0.12, 0.3, null, 0.005)],
    );

    expect(syllable.notes[0]!.midi).toBe(64);
  });

  test("a syllable too short to have an attack keeps all its readings", () => {
    const syllable = only([unit("la", 0, 0.1)], [...steady(0, 0.08, 71), ...steady(0.08, 0.1, 64)]);

    // Under twice the attack there is nothing safe to throw away.
    expect(syllable.notes[0]!.midi).toBe(71);
  });

  test("a long syllable keeps its attack rather than ending with no note", () => {
    // 0.2 s, but every reading is in the consonant: dropping the attack would
    // leave nothing to sing on, so the attack counts too.
    const syllable = only([unit("la", 0, 0.2)], steady(0, 0.05, 71, 0.005));

    expect(syllable.notes).toHaveLength(1);
    expect(syllable.notes[0]!.midi).toBe(71);
    expect(syllable.confidence).toBe(1);
  });

  test("the attack is dropped as soon as five readings remain after it", () => {
    // 16 readings in the consonant, then exactly 5 on the vowel.
    const syllable = only(
      [unit("la", 0, 0.2)],
      [...steady(0, 0.08, 71, 0.005), ...steady(0.08, 0.105, 64, 0.005)],
    );

    expect(syllable.notes).toHaveLength(1);
    expect(syllable.notes[0]!.midi).toBe(64);
  });

  test("a line change starts a new phrase, and the phrase carries its line", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("one", 0, 0.2, 0), unit("two", 0.2, 0.4, 0), unit("three", 0.4, 0.6, 1)],
      frames: steady(0, 0.6, 62),
    });

    expect(chart.phrases).toHaveLength(2);
    expect(chart.phrases[0]!.line).toBe(0);
    expect(chart.phrases[1]!.line).toBe(1);
    expect(chart.phrases[0]!.syllables.map((s) => s.text)).toEqual(["one", "two"]);
    expect(chart.phrases[1]!.syllables.map((s) => s.text)).toEqual(["three"]);
    expect(chart.phrases[1]!.start).toBe(0.4);
    expect(chart.phrases[1]!.end).toBe(0.6);
  });

  test("carries the timing's word breaks into the chart, unguessed", () => {
    // Two syllables of one word, then a word of its own: the break is the timing
    // step's, so the builder copies it rather than reading anything into the times.
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [
        { ...unit("The", 0, 0.2), wordStart: true },
        { ...unit("re's", 0.2, 0.4), wordStart: false },
        { ...unit("no", 0.4, 0.6), wordStart: true },
      ],
      frames: steady(0, 0.6, 62),
    });

    expect(chart.phrases[0]!.syllables.map((syllable) => syllable.wordStart)).toEqual([
      true,
      false,
      true,
    ]);
  });

  test("frames arriving out of order still produce the same chart", () => {
    const syllable = only([unit("la", 0, 0.4)], [...steady(0, 0.4, 65)].reverse());

    expect(syllable.notes[0]!.midi).toBe(65);
  });
});

describe("the note a syllable is sung on", () => {
  test("a voice sitting on the edge between two semitones lands on the lower one", () => {
    // Readings around 54.3: most of them round to 55, so counting rounded
    // semitones would call this a 55. The cluster is one level, and its median
    // says 54.
    const syllable = only(
      [unit("la", 0, 0.14)],
      [...steady(0, 0.06, 53.9), ...steady(0.06, 0.12, 54.5), ...steady(0.12, 0.14, 55.4)],
    );

    expect(syllable.notes).toHaveLength(1);
    expect(syllable.notes[0]!.midi).toBe(54);
  });

  test("a voice split between two pitches takes the cluster that holds more of it", () => {
    // Alternating 54 and 56: the median is 55, a pitch nobody sang.
    const frames: PitchFrame[] = [];
    for (let index = 0; index < 14; index += 1) {
      frames.push(...steady(index * 0.01, index * 0.01 + 0.01, index % 2 === 0 ? 54 : 56));
    }
    const syllable = only([unit("la", 0, 0.14)], frames);

    expect(syllable.notes).toHaveLength(1);
    expect(syllable.notes[0]!.midi).toBe(54);
  });

  test("a tracker octave flip inside one syllable is folded onto the syllable", () => {
    // 100 ms an octave low, then 200 ms where the voice is.
    const syllable = only([unit("la", 0, 0.4)], [...steady(0, 0.18, 54), ...steady(0.18, 0.38, 66)]);

    expect(syllable.notes).toHaveLength(1);
    expect(syllable.notes[0]!.midi).toBe(66);
  });
});

describe("several notes in one syllable", () => {
  test("two held levels become two notes, one after the other, without overlap", () => {
    // 90 ms of 57 after the attack, then 170 ms of 59: both last longer than a
    // note may be, and they are two semitones apart.
    const syllable = only([unit("la", 0, 0.34)], [...steady(0, 0.17, 57), ...steady(0.17, 0.34, 59)]);
    const [first, second] = syllable.notes;

    expect(syllable.notes).toHaveLength(2);
    expect([first!.midi, second!.midi]).toEqual([57, 59]);
    expect(first!.start).toBe(0.08);
    expect(first!.end).toBe(0.16);
    expect(second!.start).toBe(0.17);
    expect(second!.end).toBe(0.33);
    expect(first!.end).toBeLessThan(second!.start);
    // Every reading sits on one of the two notes.
    expect(syllable.confidence).toBe(1);
  });

  test("a slide that never settles stays one note", () => {
    const syllable = only([unit("la", 0, 0.4)], glide(0, 0.4, 54, 58));

    expect(syllable.notes).toHaveLength(1);
  });

  test("a vibrato stays one note", () => {
    const frames: PitchFrame[] = [];
    for (let index = 0; index < 40; index += 1) {
      const t = index * 0.01;
      frames.push({ time: Math.round(t * 1000) / 1000, hz: hz(57 + 0.4 * Math.sin(2 * Math.PI * 5 * t)) });
    }
    const syllable = only([unit("la", 0, 0.4)], frames);

    expect(syllable.notes).toHaveLength(1);
    expect(syllable.notes[0]!.midi).toBe(57);
  });
});

describe("the phrase's octave rule", () => {
  test("a note an octave above the phrase's median is folded into the phrase", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("a", 0, 0.3), unit("b", 0.3, 0.6), unit("c", 0.6, 0.9)],
      frames: [...steady(0, 0.3, 60), ...steady(0.3, 0.6, 60), ...steady(0.6, 0.9, 72)],
    });

    expect(chart.phrases[0]!.syllables.map((s) => s.notes[0]!.midi)).toEqual([60, 60, 60]);
    // The readings were an octave off the note the phrase sings, and confidence
    // is what the syllable itself heard, so the fold does not rewrite it.
    expect(chart.phrases[0]!.syllables[2]!.confidence).toBe(1);
  });

  test("a real leap is left alone", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("a", 0, 0.3), unit("b", 0.3, 0.6)],
      frames: [...steady(0, 0.3, 60), ...steady(0.3, 0.6, 67)],
    });

    expect(chart.phrases[0]!.syllables.map((s) => s.notes[0]!.midi)).toEqual([60, 67]);
  });
});
