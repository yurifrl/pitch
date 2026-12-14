import { describe, expect, test } from "bun:test";
import { clickTrain } from "../../audio/delay";
import { assemble, createFakeRig, FAKE_ROUTE, measureDelay, outputKind, recorderOffset, type ClickRig } from "../src/delay/rig";
import { createDelayStore } from "../src/delay/store";
import { MemorySecretStore } from "../src/settings/settings";

describe("measureDelay", () => {
  test("finds the fake headphones' 180 ms", async () => {
    const result = await measureDelay(createFakeRig());
    expect(result.ok).toBe(true);
    if (result.ok) expect(Math.abs(result.delayMs - 180)).toBeLessThan(3);
  });

  test("looks for the clicks at the microphone's own rate when it differs", async () => {
    const fake = createFakeRig({ delayMs: 240, sampleRate: 16000 });
    // The output plays at 48 kHz; the headset microphone hears at 16 kHz.
    const rig: ClickRig = { ...fake, outputRate: async () => 48000, playAndRecord: () => fake.playAndRecord(clickTrain(16000)) };
    const result = await measureDelay(rig);
    expect(result.ok).toBe(true);
    if (result.ok) expect(Math.abs(result.delayMs - 240)).toBeLessThan(3);
  });

  test("refuses headphones whose clicks wander", async () => {
    const result = await measureDelay(createFakeRig({ jitterMs: 15 }));
    expect(result).toMatchObject({ ok: false, reason: "spread" });
  });
});

describe("assemble", () => {
  test("lays timed blocks on one timeline from a start, dropping what falls outside", () => {
    const out = assemble(
      [
        [Float32Array.of(1, 2, 3, 4), 0.9],
        [Float32Array.of(5, 6), 1.2],
        [Float32Array.of(7, 8, 9), 1.4],
      ],
      1,
      0.5,
      10,
    );
    expect([...out]).toEqual([2, 3, 5, 6, 7]);
  });
});

describe("recorderOffset", () => {
  test("ties the recorder clock to the player's by the least-delayed buffer", () => {
    // The recorder runs 0.731 s ahead; each buffer reaches JavaScript 2 to 15 ms late.
    const pairs = [0.015, 0.004, 0.002, 0.009].map((late, index) => [index * 0.01 + 0.731, index * 0.01 + late] as const);
    expect(recorderOffset(pairs)).toBeCloseTo(0.729, 9);
    expect(() => recorderOffset([])).toThrow();
  });
});

describe("delay store", () => {
  test("keeps one delay per pair of headphones", async () => {
    const store = createDelayStore(new MemorySecretStore());
    expect(await store.get(FAKE_ROUTE.id)).toBeNull();
    await store.save(FAKE_ROUTE, 180, new Date("2026-12-12T10:00:00Z"));
    await store.save({ id: "wired", name: "Fones de ouvido", bluetooth: false, output: "headphones" }, 25, new Date("2026-12-13T10:00:00Z"));
    expect(await store.get(FAKE_ROUTE.id)).toEqual({ ms: 180, name: "Fones Bluetooth", measuredAt: "2026-12-12T10:00:00.000Z" });
    expect((await store.get("wired"))!.ms).toBe(25);
  });

  test("reads a damaged value as nothing measured", async () => {
    const store = createDelayStore(new MemorySecretStore({ "pitch.headphoneDelays": "{nope" }));
    expect(await store.get("any")).toBeNull();
  });
});

describe("the audio route", () => {
  test("names where an iOS port sends the sound", () => {
    expect(["Speaker", "Receiver"].map(outputKind)).toEqual(["speaker", "speaker"]);
    expect(["Headphones", "BluetoothA2DPOutput", "BluetoothHFP", "BluetoothLE", "USBAudio"].map(outputKind)).toEqual(Array(5).fill("headphones"));
    expect(["AirPlay", "HDMI", "CarAudio"].map(outputKind)).toEqual(["unknown", "unknown", "unknown"]);
  });
});
