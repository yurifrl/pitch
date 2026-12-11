import { describe, expect, test } from "bun:test";
import { buildSongChart } from "../chart/build";
import type { AlignedUnit, PitchFrame } from "../chart/types";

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

const unit = (text: string, start: number, end: number, line = 0): AlignedUnit => ({ text, start, end, line });

describe("buildSongChart", () => {
  test("held note becomes one note at its pitch", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("la", 0, 0.5)],
      frames: steady(0, 0.5, 69),
    });

    const syllable = chart.phrases[0]!.syllables[0]!;
    expect(syllable.notes).toHaveLength(1);
    expect(syllable.notes[0]).toEqual({ midi: 69, start: 0, end: 0.5 });
    expect(syllable.confidence).toBe(1);
    expect(syllable.edited).toBe(false);
  });

  test("a syllable sung across two pitches keeps one note, the one most readings sit on", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("la", 0, 0.8)],
      frames: [...steady(0, 0.4, 57), ...steady(0.4, 0.8, 64)],
    });

    const syllable = chart.phrases[0]!.syllables[0]!;
    // One note per syllable: a slide is drawn from the pitch line, not written
    // into the document as two notes.
    expect(syllable.notes).toHaveLength(1);
    expect(syllable.notes[0]!.midi).toBe(64);
    expect(syllable.notes[0]!.start).toBe(0);
    expect(syllable.notes[0]!.end).toBe(0.8);
    // 40 of the 72 readings that count sit on 64.
    expect(syllable.confidence).toBe(0.56);
  });

  test("a tie between two semitones goes to the one nearest the median", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("la", 0, 0.14)],
      frames: [...steady(0, 0.07, 60), ...steady(0.07, 0.14, 62)],
    });

    // Seven readings on each, the median between them: the lower one wins, and
    // the choice does not depend on frame order.
    expect(chart.phrases[0]!.syllables[0]!.notes[0]!.midi).toBe(60);
  });

  test("the first 80 ms are ignored, where the consonant smears the pitch", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      // 200 Hz: 16 frames of attack at the wrong pitch, then 8 on the vowel.
      syllables: [unit("la", 0, 0.3)],
      frames: [...steady(0, 0.08, 71, 0.005), ...steady(0.08, 0.12, 64, 0.005), ...steady(0.12, 0.3, null, 0.005)],
    });

    expect(chart.phrases[0]!.syllables[0]!.notes[0]!.midi).toBe(64);
  });

  test("a syllable too short to have an attack keeps all its readings", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("la", 0, 0.1)],
      frames: [...steady(0, 0.08, 71), ...steady(0.08, 0.1, 64)],
    });

    // Under twice the attack there is nothing safe to throw away.
    expect(chart.phrases[0]!.syllables[0]!.notes[0]!.midi).toBe(71);
  });

  test("a pitch tracker octave jump is folded onto the neighbours", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("a", 0, 0.3), unit("b", 0.3, 0.6), unit("c", 0.6, 0.9)],
      frames: [...steady(0, 0.3, 60), ...steady(0.3, 0.6, 72), ...steady(0.6, 0.9, 59)],
    });

    const syllables = chart.phrases[0]!.syllables;
    expect(syllables.map((s) => s.notes[0]!.midi)).toEqual([60, 60, 59]);
    // The readings were an octave off the note, so the fold shows up as doubt.
    expect(syllables[1]!.confidence).toBe(0);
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

  test("a syllable with no voiced pitch gets no notes and zero confidence", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("shh", 0, 0.4)],
      frames: steady(0, 0.4, null),
    });

    const syllable = chart.phrases[0]!.syllables[0]!;
    expect(syllable.notes).toEqual([]);
    expect(syllable.confidence).toBe(0);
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

  test("frames arriving out of order still produce the same chart", () => {
    const frames = [...steady(0, 0.4, 65)].reverse();
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("la", 0, 0.4)],
      frames,
    });

    expect(chart.phrases[0]!.syllables[0]!.notes[0]!.midi).toBe(65);
  });
});
