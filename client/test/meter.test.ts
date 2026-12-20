import { describe, expect, test } from "bun:test";
import { createMeterSession, TRAIL_SECONDS } from "../src/meter/session";
import { noteLabel, smoothPath, stageTop, trailRuns } from "../src/meter/stage";
import { continuingClock, type MicReading } from "../src/mic/pitch-source";

/** Readings every 10 ms from `from` to `to` seconds at `midi` (null for silence). */
function sing(from: number, to: number, midi: number | null): MicReading[] {
  const out: MicReading[] = [];
  for (let t = from; t < to - 1e-9; t += 0.01) out.push({ t, midi, rawMidi: midi, clarity: midi === null ? 0 : 0.95 });
  return out;
}

function feed(session: ReturnType<typeof createMeterSession>, readings: MicReading[]) {
  for (const reading of readings) session.push(reading);
}

describe("meter session", () => {
  test("keeps the lowest and highest held notes", () => {
    const session = createMeterSession();
    feed(session, [...sing(0, 1, 55.1), ...sing(1, 2, 64.2), ...sing(2, 3, 57.08)]);
    expect(session.range()).toEqual({ low: 55, high: 64 });
  });

  test("does not count a note passed through or a one-frame glitch", () => {
    const session = createMeterSession();
    // A slide from A3 to E4 in 70 ms, then a single wild frame.
    feed(session, [...sing(0, 0.5, 57), ...sing(0.5, 0.57, 60), ...sing(0.57, 1, 64), { t: 1, midi: 80, rawMidi: 80, clarity: 0.9 }, ...sing(1.01, 1.5, 64)]);
    expect(session.range()).toEqual({ low: 57, high: 64 });
  });

  test("Zerar sessão forgets the range and the trail, and starts counting again", () => {
    const session = createMeterSession();
    feed(session, [...sing(0, 1, 50), ...sing(1, 2, 70)]);
    session.reset();
    expect(session.range()).toBeNull();
    expect(session.trail()).toHaveLength(0);
    expect(session.current()).toBeNull();
    feed(session, sing(2, 2.5, 60));
    expect(session.range()).toEqual({ low: 60, high: 60 });
  });

  test("keeps only the last six seconds of trail", () => {
    const session = createMeterSession();
    feed(session, sing(0, 10, 60));
    const trail = session.trail();
    expect(trail[0]!.t).toBeGreaterThanOrEqual(session.now() - TRAIL_SECONDS);
    expect(trail.at(-1)!.t).toBeCloseTo(9.99, 6);
  });

  test("shows the note for a moment after the voice stops, then none", () => {
    const session = createMeterSession();
    feed(session, [...sing(0, 1, 57), ...sing(1, 1.2, null)]);
    expect(Math.round(session.current()!.midi!)).toBe(57);
    feed(session, sing(1.2, 1.6, null));
    expect(session.current()).toBeNull();
  });

  test("after a pause the trail goes on from where it stopped, with a break", () => {
    const session = createMeterSession();
    const clock = continuingClock();
    feed(session, sing(0, 2, 60).map(clock.map));
    clock.restart();
    // The microphone's clock starts again at 0; the trail's goes on.
    feed(session, sing(0, 1, 62).map(clock.map));
    expect(session.now()).toBeGreaterThan(3.2);
    const runs = trailRuns(session.trail(), (t) => t, (m) => m);
    expect(runs).toHaveLength(2);
    expect(runs[1]![0]![0] - runs[0]!.at(-1)![0]).toBeCloseTo(0.25, 6);
    expect(session.range()).toEqual({ low: 60, high: 62 });
  });
});

describe("stage", () => {
  test("rows hold still while the voice stays inside them and follow when it leaves", () => {
    const top = stageTop(null, 57);
    expect(top).toBe(62);
    expect(stageTop(top, 59.4)).toBe(top);
    expect(stageTop(top, 52.4)).toBe(top);
    expect(stageTop(top, 62.3)).toBe(top);
    expect(stageTop(top, 51.4)).toBe(56);
    expect(stageTop(top, 63)).toBe(68);
    expect(stageTop(top, null)).toBe(top);
  });

  test("rows fit the whole trail when they can, as the mock shows G3 to E4", () => {
    const trail = [...sing(0, 1, 55.1), ...sing(1, 2, 64.2)];
    expect(stageTop(null, 57.08, trail)).toBe(65);
    // Too wide to fit: the rows follow the note on show.
    const wide = [...sing(0, 1, 48), ...sing(1, 2, 72)];
    expect(stageTop(null, 60, wide)).toBe(65);
    expect(stageTop(65, 61, wide)).toBe(65);
  });

  test("names notes with the mocks' sharp sign", () => {
    expect(noteLabel(57.08)).toEqual({ name: "A", octave: 3 });
    expect(noteLabel(61)).toEqual({ name: "C♯", octave: 4 });
  });

  test("breaks the trail where the voice stopped", () => {
    const runs = trailRuns([...sing(0, 0.05, 60), ...sing(0.05, 0.1, null), ...sing(0.1, 0.15, 62), { t: 0.2, midi: null, rawMidi: null, clarity: 0 }, { t: 0.21, midi: 50, rawMidi: 50, clarity: 0.9 }], (t) => t * 100, (m) => -m);
    expect(runs).toHaveLength(2);
    expect(runs[1]![0]).toEqual([10, -62]);
    expect(smoothPath(runs[0]!)).toStartWith("M0.0,-60.0 C");
  });
});
