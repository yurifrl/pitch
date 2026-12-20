import { describe, expect, test } from "bun:test";
import { centsOff, foldToOctaveOf } from "../src/chart/pitch";

describe("foldToOctaveOf", () => {
  test("moves by whole octaves to within 6 semitones, keeping a tritone where it is", () => {
    expect(foldToOctaveOf(48.2, 60)).toBeCloseTo(60.2, 9);
    expect(foldToOctaveOf(95.5, 60)).toBeCloseTo(59.5, 9);
    expect(foldToOctaveOf(66, 60)).toBe(66);
    expect(foldToOctaveOf(54, 60)).toBe(54);
    expect(foldToOctaveOf(78, 60)).toBe(66); // 18 up: one octave down lands on the tritone
    expect(foldToOctaveOf(66.001, 60)).toBeCloseTo(54.001, 9);
    for (let midi = -200; midi <= 300; midi += 0.37) {
      const folded = foldToOctaveOf(midi, 60);
      expect(Math.abs(folded - 60)).toBeLessThanOrEqual(6 + 1e-9);
      expect(Math.abs((folded - midi) / 12 - Math.round((folded - midi) / 12))).toBeLessThan(1e-9);
    }
  });

  test("returns at once for far and non-finite inputs", () => {
    expect(foldToOctaveOf(1e12 + 60, 60)).toBeLessThanOrEqual(66);
    expect(foldToOctaveOf(Infinity, 60)).toBe(Infinity);
    expect(foldToOctaveOf(-Infinity, 60)).toBe(-Infinity);
    expect(foldToOctaveOf(NaN, 60)).toBeNaN();
    expect(foldToOctaveOf(60, Infinity)).toBe(60);
  });
});

describe("centsOff", () => {
  test("gives the distance from the nearest semitone", () => {
    expect(centsOff(60)).toBe(0);
    expect(centsOff(60.25)).toBeCloseTo(25, 9);
    expect(centsOff(59.6)).toBeCloseTo(-40, 9);
  });
});
