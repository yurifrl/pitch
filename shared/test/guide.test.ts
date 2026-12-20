import { describe, expect, test } from "bun:test";
import { GUIDE_SAMPLE_RATE, guideSamples } from "../src/chart/guide";
import type { SongChart } from "../src/chart/types";
import { encodeWav } from "../src/wav";

const SAMPLE_RATE = 8000;

/** One syllable, one note, from `start` to `end` seconds. */
function chartWithNote(midi: number, start: number, end: number, duration: number): SongChart {
  return {
    version: 1,
    source: { id: "test", title: "Test", duration },
    language: "pt",
    provider: { name: "fixture", builtAt: "2026-12-10T00:00:00.000Z" },
    phrases: [
      {
        start,
        end,
        line: 0,
        syllables: [
          {
            text: "la",
            start,
            end,
            notes: [{ midi, start, end }],
            confidence: 1,
            wordStart: true,
            kind: "sung",
            edited: false,
          },
        ],
      },
    ],
  };
}

/** Rising zero crossings per second of the signal inside [from, to) samples. */
function frequency(samples: Int16Array, from: number, to: number, sampleRate: number): number {
  let crossings = 0;
  for (let index = from + 1; index < to; index += 1) {
    if (samples[index - 1]! <= 0 && samples[index]! > 0) crossings += 1;
  }
  return crossings / ((to - from) / sampleRate);
}

describe("guideSamples", () => {
  test("is as long as the song and silent where no note plays", () => {
    const samples = guideSamples(chartWithNote(69, 1, 2, 3), { sampleRate: SAMPLE_RATE });

    expect(samples.length).toBe(3 * SAMPLE_RATE);
    expect(samples.slice(0, SAMPLE_RATE).every((value) => value === 0)).toBe(true);
    expect(samples.slice(2 * SAMPLE_RATE).every((value) => value === 0)).toBe(true);
  });

  test("holds each note's pitch for that note's span", () => {
    const samples = guideSamples(chartWithNote(69, 1, 2, 3), { sampleRate: SAMPLE_RATE });
    const measured = frequency(samples, SAMPLE_RATE, 2 * SAMPLE_RATE, SAMPLE_RATE);

    // A4 = 440 Hz; one crossing either way over a 1 s window.
    expect(measured).toBeGreaterThanOrEqual(438);
    expect(measured).toBeLessThanOrEqual(442);
  });

  test("ramps in and out instead of clicking", () => {
    const samples = guideSamples(chartWithNote(69, 1, 2, 3), { sampleRate: SAMPLE_RATE });
    const start = SAMPLE_RATE;
    const end = 2 * SAMPLE_RATE;

    expect(Math.abs(samples[start]!)).toBeLessThanOrEqual(64);
    expect(Math.abs(samples[end - 1]!)).toBeLessThanOrEqual(64);
    // The ramp covers the first 10 ms, so the first 20 samples stay well below
    // the tone's peak while the middle of the note reaches it.
    const peak = (from: number, to: number) =>
      Math.max(...Array.from(samples.slice(from, to), (value) => Math.abs(value)));
    expect(peak(start, start + 20)).toBeLessThan(peak(start + 100, start + 300) / 2);
  });

  test("leaves a rest between two notes silent", () => {
    const chart = chartWithNote(60, 1, 2, 4);
    chart.phrases.push({ start: 3, end: 4, line: 0, syllables: [
      {
        text: "la",
        start: 3,
        end: 4,
        notes: [{ midi: 67, start: 3, end: 4 }],
        confidence: 1,
        wordStart: true,
        kind: "sung",
        edited: false,
      },
    ] });
    const samples = guideSamples(chart, { sampleRate: SAMPLE_RATE });

    expect(samples.slice(2 * SAMPLE_RATE, 3 * SAMPLE_RATE).every((value) => value === 0)).toBe(true);
    expect(frequency(samples, 3 * SAMPLE_RATE, 4 * SAMPLE_RATE, SAMPLE_RATE)).toBeGreaterThanOrEqual(
      392,
    );
  });
});

describe("encodeWav", () => {
  test("writes a mono 16-bit header the samples fit inside", () => {
    const samples = new Int16Array([0, 1000, -1000, 32767, -32768]);
    const bytes = encodeWav(samples, GUIDE_SAMPLE_RATE);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = (offset: number) => String.fromCharCode(...bytes.slice(offset, offset + 4));

    expect(bytes.length).toBe(44 + samples.length * 2);
    expect(text(0)).toBe("RIFF");
    expect(text(8)).toBe("WAVE");
    expect(text(36)).toBe("data");
    expect(view.getUint32(4, true)).toBe(bytes.length - 8);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(GUIDE_SAMPLE_RATE);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
    expect([0, 1, 2, 3, 4].map((index) => view.getInt16(44 + index * 2, true))).toEqual([
      0, 1000, -1000, 32767, -32768,
    ]);
  });
});
