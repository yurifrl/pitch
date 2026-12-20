import { describe, expect, test } from "bun:test";
import { midiToHz } from "../src/chart/pitch";
import { DEFAULT_MIN_RMS, frameSizeFor, PitchDetector, type PitchReading } from "../src/audio/detector";
import { PitchSmoother } from "../src/audio/smoother";
import { MicFrames } from "../src/audio/capture";
import { mix, VOICE_HARMONICS, whiteNoise } from "../src/audio/synth";
import { frames, pinkNoise, sine, silence, tone } from "../src/audio/signals";

/** Phone rates, and the 8 and 16 kHz of a Bluetooth headset's microphone. */
const RATES = [8000, 16000, 44100, 48000] as const;

/** Copies of every reading the detector gives over `signal`, 10 ms apart. */
function readAll(signal: Float32Array, sampleRate: number, detector = new PitchDetector()): Array<PitchReading | null> {
  const hop = Math.round(sampleRate / 100);
  return [...frames(signal, frameSizeFor(sampleRate), hop)].map((frame) => {
    const reading = detector.detect(frame, sampleRate);
    return reading && { ...reading };
  });
}

function voiced(readings: Array<PitchReading | null>): PitchReading[] {
  return readings.filter((r): r is PitchReading => r !== null);
}

/** Cents between a reading and `hz`. */
function centsFrom(reading: PitchReading, hz: number): number {
  return 1200 * Math.log2(reading.hz / hz);
}

describe("PitchDetector", () => {
  for (const sampleRate of RATES) {
    test(`reads 220 Hz as A3 and 440 Hz as A4 within 5 cents at ${sampleRate} Hz`, () => {
      for (const [hz, midi] of [
        [220, 57],
        [440, 69],
      ] as const) {
        const readings = readAll(sine(hz, sampleRate, 0.3), sampleRate);
        expect(readings.length).toBeGreaterThan(5);
        for (const reading of readings) {
          expect(reading).not.toBeNull();
          expect(Math.round(reading!.midi)).toBe(midi);
          expect(Math.abs(reading!.cents)).toBeLessThan(5);
          expect(Math.abs(centsFrom(reading!, hz))).toBeLessThan(5);
        }
      }
    });

    test(`detects 80 Hz and 1000 Hz at ${sampleRate} Hz`, () => {
      for (const hz of [80, 1000]) {
        const readings = readAll(sine(hz, sampleRate, 0.3), sampleRate);
        for (const reading of readings) {
          expect(reading).not.toBeNull();
          expect(Math.abs(centsFrom(reading!, hz))).toBeLessThan(5);
        }
      }
    });

    test(`reads a tone with a weak fundamental at the fundamental, not an octave up, at ${sampleRate} Hz`, () => {
      // 2nd harmonic twice the fundamental's amplitude.
      expect(VOICE_HARMONICS[1]!).toBeGreaterThan(VOICE_HARMONICS[0]!);
      for (const hz of [110, 196, 330, 523.25]) {
        const readings = readAll(tone(hz, { sampleRate, seconds: 0.3, harmonics: VOICE_HARMONICS }), sampleRate);
        for (const reading of readings) {
          expect(reading).not.toBeNull();
          expect(Math.abs(centsFrom(reading!, hz))).toBeLessThan(5);
        }
      }
    });

    test(`returns null for silence and for white noise at ${sampleRate} Hz`, () => {
      expect(voiced(readAll(silence(sampleRate, 0.3), sampleRate))).toEqual([]);
      for (const seed of [1, 7, 42]) {
        const readings = readAll(whiteNoise(sampleRate, 1, 0.5, seed), sampleRate);
        expect(readings.length).toBeGreaterThan(50);
        expect(voiced(readings)).toEqual([]);
      }
    });
  }

  test("covers 70 to 1100 Hz and nothing outside", () => {
    const sampleRate = 48000;
    for (const midi of [50, 55, 60, 65, 70, 75, 80, 84]) {
      const hz = midiToHz(midi);
      for (const reading of readAll(sine(hz, sampleRate, 0.1), sampleRate)) {
        expect(Math.abs(reading!.midi - midi) * 100).toBeLessThan(5);
      }
    }
    for (const hz of [72, 1080]) expect(voiced(readAll(sine(hz, sampleRate, 0.1), sampleRate)).length).toBeGreaterThan(0);
    expect(voiced(readAll(sine(1400, sampleRate, 0.1), sampleRate))).toEqual([]);
  });

  test("ignores a quiet hiss under a sung tone", () => {
    const sampleRate = 44100;
    const signal = tone(262, { sampleRate, seconds: 0.3, harmonics: VOICE_HARMONICS });
    const hiss = whiteNoise(sampleRate, 0.3, 0.02);
    for (let i = 0; i < signal.length; i++) signal[i]! += hiss[i]!;
    for (const reading of readAll(signal, sampleRate)) expect(Math.abs(centsFrom(reading!, 262))).toBeLessThan(10);
  });

  test("a note change inside a frame reads as one note or the other, in some octave, never between", () => {
    // Known and accepted: a frame across a fifth (220 -> 330 Hz) is periodic at
    // their common subharmonic, 110 Hz, and reads it for up to three frames.
    // That is the first note an octave down, which the scorer and the
    // smoother both fold back, so the test asks for the note, not the octave.
    const pitchClassCents = (reading: PitchReading, hz: number) => {
      const c = centsFrom(reading, hz);
      return Math.abs(c - 1200 * Math.round(c / 1200));
    };
    for (const sampleRate of RATES) {
      for (const [from, to] of [
        [220, 330],
        [330, 247],
        [196, 392],
        [392, 196],
      ] as const) {
        const signal = tone((t) => (t < 0.25 ? from : to), { sampleRate, seconds: 0.5, harmonics: VOICE_HARMONICS });
        const readings = readAll(signal, sampleRate);
        const frame = frameSizeFor(sampleRate) / sampleRate;
        readings.forEach((reading, i) => {
          const start = i * 0.01;
          const spans = start < 0.25 && start + frame > 0.25;
          if (!spans) {
            // Whole frames on one note read it.
            expect(Math.abs(centsFrom(reading!, start + frame <= 0.25 ? from : to))).toBeLessThan(5);
            return;
          }
          if (reading === null) return; // unvoiced is fine across the change
          expect(Math.min(pitchClassCents(reading, from), pitchClassCents(reading, to))).toBeLessThan(20);
          // And never further than an octave below the lower note, or above the higher.
          expect(reading.hz).toBeGreaterThan(Math.min(from, to) / 2 - 1);
          expect(reading.hz).toBeLessThan(Math.max(from, to) + 1);
        });
        // Not everything across the change is dropped: some frames are read.
        const across = readings.filter((r, i) => r !== null && i * 0.01 < 0.25 && i * 0.01 + frame > 0.25);
        expect(across.length).toBeGreaterThan(0);
      }
    }
  });

  test("reads a voice in a realistic room: pink noise, breath and the song's bleed", () => {
    for (const sampleRate of RATES) {
      const seconds = 1;
      // A sung A3 with vibrato, about 16 dB over pink room noise and breath, with a quiet
      // song leaking from the headphones a fifth away.
      const voice = tone(220, { sampleRate, seconds, amplitude: 0.2, harmonics: VOICE_HARMONICS, vibratoHz: 5.5, vibratoCents: 25 });
      const room = pinkNoise(sampleRate, seconds, 0.03, 3);
      const breath = whiteNoise(sampleRate, seconds, 0.01, 5);
      const bleed = tone(330, { sampleRate, seconds, amplitude: 0.01, harmonics: VOICE_HARMONICS });
      const readings = readAll(mix(voice, room, breath, bleed), sampleRate);
      const read = voiced(readings);
      expect(read.length / readings.length).toBeGreaterThan(0.9);
      // Within the vibrato's 25 cents, plus a little.
      for (const reading of read) expect(Math.abs(centsFrom(reading, 220))).toBeLessThan(35);
      // The room alone is not a voice.
      expect(voiced(readAll(mix(room, breath), sampleRate))).toEqual([]);
    }
  });

  test("reads through a DC offset, and a DC offset alone is silence", () => {
    for (const sampleRate of RATES) {
      const readings = readAll(sine(220, sampleRate, 0.3, 0.2).map((sample) => sample + 0.05), sampleRate);
      expect(readings.length).toBeGreaterThan(5);
      for (const reading of readings) {
        expect(reading).not.toBeNull();
        expect(Math.abs(centsFrom(reading!, 220))).toBeLessThan(5);
      }
      expect(voiced(readAll(silence(sampleRate, 0.3).map(() => 0.3), sampleRate))).toEqual([]);
    }
  });

  test("calibrates the silence gate above the song's bleed, and still reads a louder voice", () => {
    for (const sampleRate of [16000, 48000]) {
      const size = frameSizeFor(sampleRate);
      // The song leaking from the headphones into the microphone: a melody, quiet.
      const song = (seconds: number, start: number) => {
        const notes = [330, 392, 294, 349].map((hz) => tone(hz, { sampleRate, seconds: seconds / 4, amplitude: 0.015, harmonics: VOICE_HARMONICS }));
        const out = new Float32Array(notes.reduce((n, part) => n + part.length, 0));
        notes.forEach((part, i) => out.set(part, i * part.length));
        return out.subarray(Math.round(start * sampleRate));
      };
      const detector = new PitchDetector();
      // Uncalibrated, the default gate lets the bleed through as singing.
      expect(voiced(readAll(song(2, 0), sampleRate, detector)).length).toBeGreaterThan(50);
      const gate = detector.calibrateNoiseFloor(frames(song(2, 0), size, size));
      expect(gate).toBeGreaterThan(0.005);
      expect(gate).toBeLessThan(0.03);
      // Later in the song, at the same level: rejected.
      expect(voiced(readAll(song(2, 0.3), sampleRate, detector))).toEqual([]);
      // The singer over it, 16 dB louder: read.
      const singing = mix(tone(220, { sampleRate, seconds: 1, amplitude: 0.1, harmonics: VOICE_HARMONICS }), song(1, 0));
      const readings = readAll(singing, sampleRate, detector);
      expect(readings.length).toBeGreaterThan(40);
      for (const reading of readings) expect(Math.abs(centsFrom(reading!, 220))).toBeLessThan(10);
    }
    // Calibrated in silence, the gate stays at its default.
    expect(new PitchDetector().calibrateNoiseFloor([silence(16000, 0.045)])).toBe(DEFAULT_MIN_RMS);
    expect(new PitchDetector({ minRms: 0.01 }).calibrateNoiseFloor([])).toBe(0.01);
  });

  test("sizes frames at about 45 ms, never under two periods of the lowest pitch", () => {
    expect(frameSizeFor(48000)).toBe(2160);
    expect(frameSizeFor(44100)).toBe(1985);
    expect(frameSizeFor(16000)).toBe(720);
    expect(frameSizeFor(8000)).toBe(360);
    expect(frameSizeFor(48000, 40)).toBe(2402); // two periods of 40 Hz beat 45 ms
  });

  test("reuses one detector across frame sizes and sample rates", () => {
    const shared = new PitchDetector();
    // [rate, Hz, frame size]: sizes change, and the same 1500 samples need a
    // 2048-point FFT at 8 kHz but a 4096-point one at 48 kHz (longer lags).
    const plan: Array<[number, number, number]> = [
      [48000, 220, frameSizeFor(48000)],
      [8000, 147, frameSizeFor(8000)],
      [44100, 330, frameSizeFor(44100)],
      [16000, 98, frameSizeFor(16000)],
      [8000, 262, 1500],
      [48000, 110, 1500],
      [48000, 440, 2048],
    ];
    const cases = plan.map(([sampleRate, hz, size]) => ({
      sampleRate,
      hz,
      frame: tone(hz, { sampleRate, seconds: 0.2, harmonics: VOICE_HARMONICS }).subarray(0, size),
    }));
    for (let round = 0; round < 2; round++)
      for (const { sampleRate, hz, frame } of cases) {
        const reading = shared.detect(frame, sampleRate);
        expect(reading).not.toBeNull();
        expect(Math.abs(centsFrom(reading!, hz))).toBeLessThan(5);
        expect(reading).toEqual(new PitchDetector().detect(frame, sampleRate)!);
      }
  });

  test("processes 1000 frames of 45 ms at 48 kHz in under 1.5 s", () => {
    const sampleRate = 48000;
    const size = frameSizeFor(sampleRate);
    const signal = tone(220, { sampleRate, seconds: 2, harmonics: VOICE_HARMONICS, vibratoHz: 5, vibratoCents: 20 });
    const detector = new PitchDetector();
    const hop = 64;
    const views: Float32Array[] = [];
    for (let i = 0; views.length < 1000; i = (i + hop) % (signal.length - size)) views.push(signal.subarray(i, i + size));
    for (let i = 0; i < 20; i++) detector.detect(views[i]!, sampleRate); // warm-up
    let found = 0;
    const started = performance.now();
    for (const view of views) if (detector.detect(view, sampleRate)) found++;
    const elapsed = performance.now() - started;
    console.log(`detector: 1000 frames of ${size} samples in ${elapsed.toFixed(1)} ms`);
    expect(found).toBe(1000);
    expect(elapsed).toBeLessThan(1500);
  });
});

describe("PitchSmoother", () => {
  test("follows a 6 Hz +-30 cent vibrato through detector glitches, as one note", () => {
    for (const sampleRate of RATES) {
      const centre = 220;
      const signal = tone(centre, { sampleRate, seconds: 2, harmonics: VOICE_HARMONICS, vibratoHz: 6, vibratoCents: 30 });
      // The detector's usual faults: now and then a reading an octave up, a
      // fifth up, or missing.
      const readings = readAll(signal, sampleRate).map((r, i) => {
        if (r === null) return null;
        if (i % 11 === 5) return { ...r, hz: r.hz * 2, midi: r.midi + 12 };
        if (i % 17 === 9) return { ...r, hz: r.hz * 1.5, midi: r.midi + 7 };
        return i % 23 === 12 ? null : r;
      });
      const smoother = new PitchSmoother();
      const smoothed = voiced(readings.map((r) => smoother.push(r)));
      expect(smoothed.length).toBeGreaterThan(150);
      const cents = smoothed.map((reading) => centsFrom(reading, centre));
      // No glitch gets through...
      for (const c of cents) expect(Math.abs(c)).toBeLessThan(35);
      // ...and the vibrato is followed, not flattened or held off.
      expect(Math.max(...cents) - Math.min(...cents)).toBeGreaterThan(40);
    }
  });

  const reading = (midi: number): PitchReading => ({ hz: midiToHz(midi), midi, cents: 0, clarity: 0.95 });

  test("waits for a new note to hold before reporting it", () => {
    const smoother = new PitchSmoother();
    expect(smoother.push(reading(60))).toBeNull(); // onset hold-off
    expect(smoother.push(reading(60))!.midi).toBe(60);
    for (let i = 0; i < 3; i++) smoother.push(reading(60));
    const out = [64, 64, 64, 64, 64].map((m) => smoother.push(reading(m))!.midi);
    expect(out[0]).toBe(60);
    expect(out[1]).toBe(60);
    expect(out.at(-1)).toBe(64);
  });

  test("drops a single-frame glitch", () => {
    const smoother = new PitchSmoother();
    const out = [60, 60, 60, 67, 60, 60].map((m) => smoother.push(reading(m)));
    expect(out.slice(1).map((r) => r!.midi)).toEqual([60, 60, 60, 60, 60]);
  });

  test("folds back a brief octave jump, but believes one that holds", () => {
    const smoother = new PitchSmoother();
    for (let i = 0; i < 5; i++) smoother.push(reading(57));
    expect(smoother.push(reading(69.1))!.midi).toBeCloseTo(57, 0);
    expect(smoother.push(reading(57))!.midi).toBe(57);
    const held = Array.from({ length: 12 }, () => smoother.push(reading(69))?.midi ?? null);
    expect(held.at(-1)).toBe(69);
  });

  test("ends the note after a gap", () => {
    const smoother = new PitchSmoother();
    for (let i = 0; i < 5; i++) smoother.push(reading(60));
    for (let i = 0; i < 4; i++) expect(smoother.push(null)).toBeNull();
    expect(smoother.push(reading(72))).toBeNull(); // a fresh onset, not an octave jump
    expect(smoother.push(reading(72))!.midi).toBe(72);
  });
});

describe("MicFrames", () => {
  /** Write `signal` in `chunk`-sample pieces; detect on the latest frame every 10 ms. */
  function stream(signal: Float32Array, sampleRate: number, mic: MicFrames, chunk = 128): Array<number | null> {
    const detector = new PitchDetector();
    const hop = Math.round(sampleRate / 100);
    const out: Array<number | null> = [];
    let next = mic.frameSize;
    for (let at = 0; at < signal.length; at += chunk) {
      mic.write(signal.subarray(at, Math.min(signal.length, at + chunk)));
      if (at + chunk >= next) {
        const frame = mic.frame();
        out.push(frame && (detector.detect(frame, sampleRate)?.hz ?? null));
        next += hop;
      }
    }
    return out;
  }

  test("filters a slow rumble out of the stream, so the voice under it is read", () => {
    const sampleRate = 48000;
    const voice = () => tone(220, { sampleRate, seconds: 0.5, amplitude: 0.2, harmonics: VOICE_HARMONICS });
    for (const [hz, amplitude] of [
      [20, 0.2],
      [30, 0.2],
      [40, 0.1],
    ] as const) {
      const signal = mix(voice(), sine(hz, sampleRate, 0.5, amplitude));
      // Unfiltered, the rumble hides the voice in some frames at least.
      expect(readAll(signal, sampleRate).some((r) => r === null || Math.abs(centsFrom(r, 220)) > 5)).toBe(true);
      const readings = stream(signal, sampleRate, new MicFrames(sampleRate));
      expect(readings.length).toBeGreaterThan(20);
      for (const hzRead of readings.slice(5)) expect(Math.abs(1200 * Math.log2(hzRead! / 220))).toBeLessThan(5);
      // The rumble alone is not a voice.
      expect(stream(sine(hz, sampleRate, 0.5, 0.3), sampleRate, new MicFrames(sampleRate)).filter((r) => r !== null)).toEqual([]);
    }
  });

  test("gives the same frame whatever the chunking", () => {
    const sampleRate = 16000;
    const signal = mix(tone(180, { sampleRate, seconds: 0.4, harmonics: VOICE_HARMONICS }), whiteNoise(sampleRate, 0.4, 0.05));
    const whole = new MicFrames(sampleRate, { frameSize: 700 });
    whole.write(signal);
    const chunked = new MicFrames(sampleRate, { frameSize: 700 });
    expect(chunked.frame()).toBeNull();
    for (let at = 0, size = 1; at < signal.length; at += size, size = (size * 7) % 997 || 1) chunked.write(signal.subarray(at, at + size));
    expect([...chunked.frame()!]).toEqual([...whole.frame()!]);
  });
});
