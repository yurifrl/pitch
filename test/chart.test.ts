import { describe, expect, test } from "bun:test";
import { buildSongChart } from "../chart/build";
import type { AlignedUnit, PitchFrame } from "../chart/types";

const source = { id: "test", title: "Test song", duration: 10 };
const provider = { name: "fixture", builtAt: "2026-12-10T00:00:00.000Z" };

/** MIDI number -> equal-tempered frequency, A4 = 69 = 440 Hz. */
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Frames at a fixed 100 Hz rate across [from, to). */
function steady(from: number, to: number, midi: number | null): PitchFrame[] {
  const frames: PitchFrame[] = [];
  for (let t = from; t < to - 1e-9; t += 0.01) {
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
    expect(syllable.notes[0]!.midi).toBe(69);
    expect(syllable.notes[0]!.start).toBe(0);
    expect(syllable.notes[0]!.end).toBe(0.5);
    expect(syllable.confidence).toBeGreaterThan(0.9);
    expect(syllable.edited).toBe(false);
  });

  test("a syllable sung over two notes gets two notes split where the pitch moves", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("la", 0, 0.8)],
      frames: [...steady(0, 0.4, 57), ...steady(0.4, 0.8, 64)],
    });

    const notes = chart.phrases[0]!.syllables[0]!.notes;
    expect(notes).toHaveLength(2);
    expect(notes.map((n) => n.midi)).toEqual([57, 64]);
    expect(notes[0]!.end).toBeGreaterThan(0.35);
    expect(notes[0]!.end).toBeLessThan(0.45);
    expect(notes[1]!.start).toBe(notes[0]!.end);
    expect(notes[1]!.end).toBe(0.8);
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

  test("a line change starts a new phrase", () => {
    const chart = buildSongChart({
      source,
      language: "en",
      provider,
      syllables: [unit("one", 0, 0.2, 0), unit("two", 0.2, 0.4, 0), unit("three", 0.4, 0.6, 1)],
      frames: steady(0, 0.6, 62),
    });

    expect(chart.phrases).toHaveLength(2);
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
