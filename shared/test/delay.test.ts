import { describe, expect, test } from "bun:test";
import { DELAY_CLICKS, MAX_SPREAD_MS, clickTrain, findDelay, type ClickTrain } from "../src/audio/delay";
import { mix, whiteNoise } from "../src/audio/synth";

const RATE = 48000;

/**
 * What the microphone would hear: each click of `train` coming back
 * `delaysMs[i]` later, scaled by `gain`, over room noise.
 */
function heard(train: ClickTrain, delaysMs: readonly number[], { gain = 0.3, noise = 0.01, seed = 7 } = {}): Float32Array {
  const out = new Float32Array(train.samples.length + Math.round(RATE * 0.7));
  const click = train.template;
  train.onsets.forEach((onset, index) => {
    const at = Math.round((onset + delaysMs[index]! / 1000) * RATE);
    for (let i = 0; i < click.length && at + i < out.length; i += 1) out[at + i]! += gain * click[i]!;
  });
  return mix(out, whiteNoise(RATE, out.length / RATE, noise, seed)).subarray(0, out.length);
}

function jitter(base: number, spread: number, seed = 3): number[] {
  let state = seed;
  return Array.from({ length: DELAY_CLICKS }, () => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return base + (state / 2 ** 31 - 0.5) * spread;
  });
}

describe("clickTrain", () => {
  test("plays eight clicks, the first after a quiet lead, all inside the track", () => {
    const train = clickTrain(RATE);
    expect(train.onsets).toHaveLength(8);
    expect(train.onsets[0]).toBeGreaterThan(0.2);
    expect(train.samples.length / RATE).toBeGreaterThan(train.onsets.at(-1)! + 0.6);
    const first = Math.round(train.onsets[0]! * RATE);
    expect(Math.max(...train.samples.subarray(0, first).map(Math.abs))).toBe(0);
    expect(Math.max(...train.samples.subarray(first, first + 200).map(Math.abs))).toBeGreaterThan(0.1);
  });
});

describe("findDelay", () => {
  test("finds a known 180 ms delay within 3 ms over noise", () => {
    const train = clickTrain(RATE);
    const result = findDelay(heard(train, jitter(180, 4)), train);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Math.abs(result.delayMs - 180)).toBeLessThan(3);
    expect(result.spreadMs).toBeLessThan(MAX_SPREAD_MS);
    expect(result.clicks.every((delay) => delay !== null)).toBe(true);
  });

  test("finds it through a dull headset microphone at 44.1 kHz too", () => {
    const train = clickTrain(44100);
    const recording = new Float32Array(train.samples.length + 30000);
    const at = Math.round(0.18 * 44100);
    const click = train.template;
    for (const onset of train.onsets) {
      const start = Math.round(onset * 44100) + at;
      for (let i = 0; i < click.length; i += 1) recording[start + i]! += 0.25 * click[i]!;
    }
    let state = 0;
    for (let i = 0; i < recording.length; i += 1) {
      state += 0.5 * (recording[i]! - state);
      recording[i] = state + 0.008 * Math.sin(i * 0.37);
    }
    const result = findDelay(recording, train);
    expect(result.ok).toBe(true);
    if (result.ok) expect(Math.abs(result.delayMs - 180)).toBeLessThan(3);
  });

  test("keeps the median when one click is missed", () => {
    const train = clickTrain(RATE);
    const recording = heard(train, jitter(120, 3));
    // Silence the third click where it came back.
    const from = Math.round((train.onsets[2]! + 0.1) * RATE);
    recording.fill(0, from, from + Math.round(0.05 * RATE));
    const result = findDelay(recording, train);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.clicks[2]).toBeNull();
    expect(Math.abs(result.delayMs - 120)).toBeLessThan(3);
  });

  test("refuses when the clicks disagree by 20 ms or more", () => {
    const train = clickTrain(RATE);
    const result = findDelay(heard(train, [150, 152, 151, 180, 150, 149, 151, 152]), train);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("spread");
    expect(result.spreadMs!).toBeGreaterThanOrEqual(MAX_SPREAD_MS);
  });

  test("refuses when it hears nothing", () => {
    const train = clickTrain(RATE);
    const result = findDelay(whiteNoise(RATE, train.samples.length / RATE + 0.7, 0.01), train);
    expect(result).toMatchObject({ ok: false, reason: "missing" });
  });
});
