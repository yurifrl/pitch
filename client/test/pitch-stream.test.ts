import { describe, expect, test } from "bun:test";
import { frameSizeFor } from "../../shared/src/audio/detector";
import { sine } from "../../shared/src/audio/signals";
import { createFakeSource } from "../src/mic/fake-source";
import { createPitchStream } from "../src/mic/pitch-stream";
import type { MicReading } from "../src/mic/pitch-source";

/** Feeds `signal` in chunks of `chunk` samples, stamped from `start`. */
function run(signal: Float32Array, sampleRate: number, chunk: number, start = 0): MicReading[] {
  const readings: MicReading[] = [];
  const stream = createPitchStream(sampleRate, (reading) => readings.push(reading));
  for (let at = 0; at < signal.length; at += chunk) stream.push(signal.subarray(at, at + chunk), start + at / sampleRate);
  return readings;
}

describe("pitch stream (the detector adapter)", () => {
  test("stamps each reading at the centre of its frame", () => {
    const rate = 48000;
    const stream = createPitchStream(rate, () => {});
    const readings = run(sine(220, rate, 0.5), rate, 480, 2.5);
    expect(stream.frameSize).toBe(frameSizeFor(rate));
    readings.forEach((reading, index) => {
      expect(reading.t).toBeCloseTo(2.5 + (index * stream.hop + stream.frameSize / 2) / rate, 9);
    });
  });

  test("gives the same readings whatever the chunk size", () => {
    const rate = 44100;
    const signal = sine(440, rate, 0.4);
    const a = run(signal, rate, 128);
    const b = run(signal, rate, 4410);
    expect(a.length).toBe(b.length);
    a.forEach((reading, index) => {
      expect(reading.t).toBeCloseTo(b[index]!.t, 9);
      expect(reading.midi).toBe(b[index]!.midi);
    });
  });

  test("reads A3 and A4 within 10 cents, a hundred times a second", () => {
    for (const rate of [48000, 44100, 16000]) {
      for (const [hz, midi] of [
        [220, 57],
        [440, 69],
      ] as const) {
        const readings = run(sine(hz, rate, 1), rate, 512);
        const voiced = readings.filter((reading) => reading.midi !== null);
        expect(readings.length).toBeGreaterThan(90);
        expect(voiced.length).toBeGreaterThan(90);
        for (const reading of voiced) expect(Math.abs(reading.midi! - midi) * 100).toBeLessThan(10);
      }
    }
  });

  test("starts afresh after a gap in the chunks' stamps", () => {
    const rate = 48000;
    const readings: MicReading[] = [];
    const stream = createPitchStream(rate, (reading) => readings.push(reading));
    const tone = sine(220, rate, 0.2);
    stream.push(tone, 0);
    const before = readings.length;
    stream.push(tone, 5);
    const after = readings.slice(before);
    expect(after[0]!.t).toBeCloseTo(5 + stream.frameSize / 2 / rate, 9);
  });

  test("sizes frames as the detector does, down to a Bluetooth headset's", () => {
    for (const rate of [48000, 44100, 16000, 8000]) expect(createPitchStream(rate, () => {}).frameSize).toBe(frameSizeFor(rate));
  });

  test("hands the scorer the detector's own note and the screens the smoother's", () => {
    // A3, then 80 ms an octave up (an octave error, as far as the smoother can tell), then A3 again.
    const rate = 48000;
    const signal = new Float32Array(Math.round(rate * 0.68));
    signal.set(sine(220, rate, 0.3), 0);
    signal.set(sine(440, rate, 0.08), Math.round(rate * 0.3));
    signal.set(sine(220, rate, 0.3), Math.round(rate * 0.38));
    const readings = run(signal, rate, 480);
    const near = (midi: number | null, target: number) => midi !== null && Math.abs(midi - target) < 0.5;
    // The raw readings show the jump, so the scorer judges what was sung...
    expect(readings.some((reading) => near(reading.rawMidi, 69))).toBe(true);
    // ...while the drawn line holds A3 through it.
    expect(readings.some((reading) => near(reading.midi, 69))).toBe(false);
    expect(readings.filter((reading) => reading.midi !== null).every((reading) => near(reading.midi, 57))).toBe(true);
  });
});

describe("fake source", () => {
  test("sings its contour through the real detector, stamped from start()", async () => {
    const source = createFakeSource({ midiAt: (t) => (t < 1 ? 57 : 64), sampleRate: 48000 });
    const readings: MicReading[] = [];
    await source.start((reading) => readings.push(reading));
    expect(source.sampleRate).toBe(48000);
    source.feed(2);
    source.stop();
    expect(source.sampleRate).toBe(0);
    const at = (t: number) => readings.find((reading) => reading.t >= t)!;
    expect(Math.round(at(0.5).midi!)).toBe(57);
    expect(Math.round(at(1.5).midi!)).toBe(64);
    expect(readings.at(-1)!.t).toBeLessThan(2);
  });

  test("sings its preroll at once", async () => {
    const source = createFakeSource({ midiAt: () => 60, preroll: 3 });
    const readings: MicReading[] = [];
    await source.start((reading) => readings.push(reading));
    source.stop();
    expect(readings.length).toBeGreaterThan(280);
    expect(readings.at(-1)!.t).toBeGreaterThan(2.9);
  });
});
