import { describe, expect, test } from "bun:test";
import { GREEN_CENTS, MEAN_SECONDS, SingingScorer, centsFromTarget, colourFor, graceFor, type ScorerOptions } from "../src/audio/score";
import { PitchDetector } from "../src/audio/detector";
import { PitchSmoother } from "../src/audio/smoother";
import { VOICE_HARMONICS } from "../src/audio/synth";
import { frames, tone } from "../src/audio/signals";
import { midiToHz } from "../src/chart/pitch";
import type { ChartPhrase, ChartSyllable } from "../src/chart/types";

const HOP = 0.01;

/** A syllable holding one note per entry of `midis`, splitting its time evenly. */
function syllable(text: string, start: number, end: number, midis: number[], kind: ChartSyllable["kind"] = "sung"): ChartSyllable {
  const step = (end - start) / midis.length;
  return {
    text,
    start,
    end,
    notes: midis.map((midi, i) => ({ midi, start: start + i * step, end: start + (i + 1) * step })),
    confidence: 1,
    wordStart: true,
    kind,
    edited: false,
  };
}

/** Two phrases of three half-second syllables each, a second apart. */
const PHRASES: ChartPhrase[] = [
  { start: 0, end: 1.5, line: 0, syllables: [syllable("la", 0, 0.5, [60]), syllable("la", 0.5, 1, [62]), syllable("la", 1, 1.5, [64])] },
  { start: 2.5, end: 4, line: 1, syllables: [syllable("do", 2.5, 3, [67]), syllable("re", 3, 3.5, [65]), syllable("mi", 3.5, 4, [64])] },
];

/** The chart's target at `t`, or null between notes. */
function targetAt(phrases: ChartPhrase[], t: number): number | null {
  for (const phrase of phrases)
    for (const s of phrase.syllables) for (const note of s.notes) if (t >= note.start && t < note.end) return note.midi;
  return null;
}

/** Feed a reading every 10 ms from 0 to `until`; `sing(t)` gives the singer's MIDI or null. */
function perform(
  sing: (t: number) => number | null,
  options: ScorerOptions = {},
  phrases = PHRASES,
  until = 4.2,
): SingingScorer {
  const scorer = new SingingScorer({ phrases }, options);
  for (let i = 0; i * HOP <= until; i++) {
    const t = i * HOP;
    const midi = sing(t);
    scorer.feed(t, midi === null ? null : { midi });
  }
  return scorer;
}

const onPitch = (offset = 0, phrases = PHRASES) => (t: number) => {
  const target = targetAt(phrases, t);
  return target === null ? null : target + offset;
};

describe("colours", () => {
  test("fold to the nearest octave, then split at 33 and 100 cents", () => {
    expect(centsFromTarget(48.2, 60)).toBeCloseTo(20);
    expect(centsFromTarget(71.7, 60)).toBeCloseTo(-30);
    expect(colourFor(32.9)).toBe("green");
    expect(colourFor(-33)).toBe("amber");
    expect(colourFor(99.9)).toBe("amber");
    expect(colourFor(100)).toBe("red");
  });
});

describe("SingingScorer", () => {
  test("on-pitch singing scores 100 with every syllable green and nothing missed", () => {
    const result = perform(onPitch()).final();
    expect(result.score).toBeCloseTo(100, 6);
    expect(result.missed).toEqual([]);
    expect(result.phrases.map((p) => p.greenShare)).toEqual([1, 1]);
  });

  test("detector octave errors cost nothing, even inside the running mean", () => {
    // Vibrato 20 cents either side, read now and then an octave up or two down,
    // as a detector does on a weak fundamental. Each reading is folded before it
    // enters the mean; averaging raw MIDI would put the mean semitones away.
    const vibrato = (t: number) => {
      const target = targetAt(PHRASES, t);
      return target === null ? null : target + 0.2 * Math.sin(2 * Math.PI * 5.5 * t);
    };
    const clean = perform(vibrato);
    let i = 0;
    const misread = perform((t) => {
      const midi = vibrato(t);
      i++;
      return midi === null ? null : i % 4 === 0 ? midi + 12 : i % 9 === 0 ? midi - 24 : midi;
    });
    expect(clean.final().score).toBeCloseTo(100, 6);
    expect(misread.final().score).toBeCloseTo(100, 6);
    for (let p = 0; p < 2; p++) for (let s = 0; s < 3; s++) expect(misread.syllableState(p, s)).toEqual(clean.syllableState(p, s));
  });

  test("a constant 50-cent offset is all amber and scores 50", () => {
    const scorer = perform(onPitch(0.5));
    const result = scorer.final();
    expect(result.score).toBeCloseTo(50, 6);
    for (let p = 0; p < 2; p++) for (let s = 0; s < 3; s++) expect(scorer.syllableState(p, s).colour).toBe("amber");
    expect(result.missed.map((p) => p.index)).toEqual([0, 1]);
  });

  test("silence scores 0, every syllable red, every phrase missed", () => {
    const scorer = perform(() => null);
    const result = scorer.final();
    expect(result.score).toBe(0);
    expect(scorer.syllableState(0, 0).colour).toBe("red");
    expect(result.missed.length).toBe(2);
  });

  test("the first 120 ms of each note are not judged", () => {
    const wrongFor = (seconds: number) => (t: number) => {
      const target = targetAt(PHRASES, t);
      if (target === null) return null;
      const note = PHRASES.flatMap((p) => p.syllables).find((s) => t >= s.start && t < s.end)!;
      return t - note.start < seconds ? target + 3 : target;
    };
    // Wrong only inside the grace: perfect.
    expect(perform(wrongFor(0.11)).final().score).toBeCloseTo(100, 6);
    // Wrong for 220 ms: the 100 judged ms are red, and stay red in the
    // 150 ms running mean for a while after.
    const scorer = perform(wrongFor(0.22));
    const state = scorer.syllableState(0, 0);
    expect(state.red).toBeGreaterThanOrEqual(0.1);
    expect(state.red).toBeLessThan(0.1 + MEAN_SECONDS);
    // The wrong grace readings play no part, not even in the running mean.
    const judgedOnly = perform((t) => {
      const s = PHRASES.flatMap((p) => p.syllables).find((x) => t >= x.start && t < x.end);
      return s && t - s.start >= 0.12 ? wrongFor(0.22)(t) : onPitch()(t);
    });
    expect(judgedOnly.syllableState(0, 0)).toEqual(state);
    expect(judgedOnly.final().score).toBeCloseTo(scorer.final().score, 9);
  });

  test("short notes: the grace is a third of the note, and the 50 ms minimum counts the grace", () => {
    expect(graceFor(0.5)).toBe(0.12);
    expect(graceFor(0.15)).toBeCloseTo(0.05, 9);
    // Four 150 ms syllables, sung on pitch.
    const quick: ChartPhrase[] = [
      { start: 0, end: 0.6, line: 0, syllables: [60, 62, 64, 65].map((m, i) => syllable("ta", i * 0.15, (i + 1) * 0.15, [m])) },
    ];
    const scorer = perform(onPitch(0, quick), {}, quick, 0.7);
    expect(scorer.final().score).toBeCloseTo(100, 6);
    for (let s = 0; s < 4; s++) expect(scorer.syllableState(0, s)).toMatchObject({ scored: true, colour: "green" });
    // Sung for the first 70 ms only: 50 of them are grace, yet it was sung.
    const brief = perform((t) => (t % 0.15 < 0.07 ? onPitch(0, quick)(t) : null), {}, quick, 0.7);
    for (let s = 0; s < 4; s++) {
      const state = brief.syllableState(0, s);
      expect(state.voiced).toBeGreaterThanOrEqual(0.05);
      expect(state.colour).toBe("green");
    }
  });

  test("time left unsung in a syllable counts as 0", () => {
    // Every syllable sung on pitch for its first 310 ms, then silent: 190 of 380 judged ms.
    const scorer = perform((t) => {
      const s = PHRASES.flatMap((p) => p.syllables).find((x) => t >= x.start && t < x.end);
      return s && t - s.start < 0.31 ? onPitch()(t) : null;
    });
    expect(scorer.syllableState(0, 0)).toMatchObject({ colour: "green" });
    expect(scorer.syllableState(0, 0).score!).toBeCloseTo(0.5, 1);
    expect(scorer.final().score).toBeCloseTo(50, 0);
  });

  test("a phrase is missed when its green time is under half its judged time", () => {
    // Syllables 1 and 2 of each phrase: on pitch, then 50 cents off from 250 ms
    // in, so green by a small majority; syllable 3 silent.
    const sing = (t: number) => {
      const s = PHRASES.flatMap((p) => p.syllables).find((x) => t >= x.start && t < x.end);
      if (!s || s === PHRASES[0]!.syllables[2] || s === PHRASES[1]!.syllables[2]) return null;
      return onPitch(t - s.start < 0.25 ? 0 : 0.5)(t);
    };
    const scorer = perform(sing);
    const [first, second] = [scorer.syllableState(0, 0), scorer.syllableState(0, 1)];
    expect(first.colour).toBe("green");
    expect(second.colour).toBe("green");
    // Two of three syllables green, yet under half the judged time was.
    const phrase = scorer.phraseResult(0);
    expect(phrase.greenShare).toBeCloseTo((first.green + second.green) / 1.14, 9);
    expect(phrase.greenShare).toBeLessThan(0.5);
    expect(phrase.missed).toBe(true);
  });

  test("looping a phrase: a seek back clears the notes after it, and the second try counts", () => {
    const scorer = new SingingScorer({ phrases: PHRASES });
    const sing = (from: number, to: number, offset: number) => {
      for (let i = Math.round(from / HOP); i * HOP < to; i++) {
        const midi = onPitch(offset)(i * HOP);
        scorer.feed(i * HOP, midi === null ? null : { midi });
      }
    };
    sing(0, 2, 3); // phrase 0 sung three semitones off: red
    expect(scorer.syllableState(0, 2)).toMatchObject({ done: true, colour: "red" });
    sing(0, 4.2, 0); // back to the start, then the whole song on pitch
    const result = scorer.final();
    expect(scorer.syllableState(0, 0)).toMatchObject({ colour: "green", red: 0 });
    expect(result.score).toBeCloseTo(100, 6);
    expect(result.missed).toEqual([]);
  });

  test("a seek back clears only the notes ending after the new time, and moves the clock back", () => {
    const scorer = new SingingScorer({ phrases: PHRASES });
    for (let t = 0; t < 1.6; t += HOP) scorer.feed(t, { midi: onPitch()(t) ?? 60 });
    scorer.feed(0.5, null); // loop from the second syllable
    expect(scorer.syllableState(0, 0)).toMatchObject({ done: true, colour: "green" });
    expect(scorer.syllableState(0, 1)).toMatchObject({ done: false, colour: null, voiced: 0 });
  });

  test("12 ms of backward clock jitter is not a seek and credits nothing twice", () => {
    const scorer = new SingingScorer({ phrases: PHRASES });
    for (let i = 0; i * HOP <= 4.2; i++) {
      const t = i * HOP;
      const jittered = i % 4 === 3 ? t - 0.022 : t; // 12 ms before the previous reading
      const midi = onPitch()(t);
      scorer.feed(jittered, midi === null ? null : { midi });
    }
    const state = scorer.syllableState(0, 0);
    expect(state.green).toBeLessThanOrEqual(0.38 + 1e-9);
    expect(state.green).toBeGreaterThan(0.3);
    expect(scorer.final().score).toBeGreaterThan(80);
  });

  describe("irregular reading times", () => {
    /** On-pitch readings at each of `times`, through a fresh scorer. */
    const at = (times: number[], options: ScorerOptions = {}) => {
      const scorer = new SingingScorer({ phrases: PHRASES }, options);
      for (const t of times) {
        const midi = onPitch()(t);
        scorer.feed(t, midi === null ? null : { midi });
      }
      return scorer;
    };
    const every = (step: number, until = 4.2) => Array.from({ length: Math.floor(until / step) + 1 }, (_, i) => i * step);

    test("readings 250 ms apart each stand for 100 ms by default; the rest is unsung", () => {
      const scorer = at(every(0.25));
      // Syllable 0: readings at 0 and 0.25 hold [0, 0.1) and [0.25, 0.35); 100 of 380 judged ms.
      const state = scorer.syllableState(0, 0);
      expect(state.green).toBeCloseTo(0.1, 9);
      expect(state.score!).toBeCloseTo(0.1 / 0.38, 9);
      expect(scorer.final().score).toBeLessThan(40);
    });

    test("with the cap raised, readings 250 ms apart count in full", () => {
      expect(at(every(0.25), { maxGapSeconds: 0.25 }).final().score).toBeCloseTo(100, 6);
    });

    test("each reading counts for the actual time since the previous one, whatever the spacing", () => {
      // 5, 15 and 40 ms steps in turn.
      const times: number[] = [];
      for (let t = 0, i = 0; t <= 4.2; t += [0.005, 0.015, 0.04][i++ % 3]!) times.push(t);
      const scorer = at(times);
      expect(scorer.syllableState(0, 0).green).toBeCloseTo(0.38, 2);
      expect(scorer.final().score).toBeCloseTo(100, 0);
    });

    test("a repeated timestamp adds nothing", () => {
      const once = at(every(HOP));
      const twice = at(every(HOP).flatMap((t) => [t, t]));
      expect(twice.syllableState(0, 0)).toEqual(once.syllableState(0, 0));
      expect(twice.final().score).toBeCloseTo(once.final().score, 9);
    });
  });

  test("vibrato of +-60 cents centred on the note is green; a steady 50-cent offset is amber", () => {
    for (const rate of [5, 5.5, 6.5]) {
      const vibrato = (t: number) => {
        const target = targetAt(PHRASES, t);
        return target === null ? null : target + 0.6 * Math.sin(2 * Math.PI * rate * t);
      };
      const scorer = perform(vibrato);
      for (let p = 0; p < 2; p++) for (let s = 0; s < 3; s++) expect(scorer.syllableState(p, s).colour).toBe("green");
      // Not 100: the mean starts after the grace, so the first judged readings
      // average over less than a vibrato cycle and can show amber.
      expect(scorer.final().score).toBeGreaterThan(85);
    }
    // The live judgement shows the mean, and the reading itself.
    const scorer = new SingingScorer({ phrases: PHRASES });
    let judgement = null;
    for (let t = 0; t < 0.4; t += HOP) judgement = scorer.feed(t, { midi: 60 + 0.6 * Math.sin(2 * Math.PI * 5.5 * t) });
    expect(Math.abs(judgement!.meanCents)).toBeLessThan(GREEN_CENTS);
    expect(judgement!.colour).toBe("green");
    const offset = perform(onPitch(0.5));
    for (let p = 0; p < 2; p++) for (let s = 0; s < 3; s++) expect(offset.syllableState(p, s).colour).toBe("amber");
  });

  test("a spoken syllable is never scored", () => {
    const phrases: ChartPhrase[] = [
      { start: 0, end: 1.5, line: 0, syllables: [syllable("la", 0, 0.5, [60]), syllable("hey", 0.5, 1, [62], "spoken"), syllable("la", 1, 1.5, [64])] },
    ];
    const sing = (t: number) => (t >= 0.5 && t < 1 ? null : onPitch(0, phrases)(t));
    const scorer = perform(sing, {}, phrases, 1.6);
    expect(scorer.syllableState(0, 1).scored).toBe(false);
    expect(scorer.syllableState(0, 1).score).toBeNull();
    expect(scorer.final().score).toBeCloseTo(100, 6);
    // Singing it badly changes nothing either.
    const badly = perform((t) => (t >= 0.5 && t < 1 ? 50 : onPitch(0, phrases)(t)), {}, phrases, 1.6);
    expect(badly.final().score).toBeCloseTo(100, 6);
  });

  test("the headphone delay is taken off before judging", () => {
    // The app hears the singer 200 ms after they sing.
    const late = (t: number) => onPitch()(t - 0.2);
    const unaligned = perform(late).final().score;
    expect(unaligned).toBeLessThan(95);
    expect(perform(late, { latencyMs: 200 }).final().score).toBeCloseTo(100, 6);
    // The wrong delay is no better than none.
    expect(perform(late, { latencyMs: -200 }).final().score).toBeLessThan(unaligned);
  });

  test("a syllable with under 50 ms of singing is red, even when that singing was green", () => {
    const sing = (t: number) => (t >= 0.2 && t < 0.24 ? 60 : t >= 0.5 ? onPitch()(t) : null);
    const scorer = perform(sing);
    const state = scorer.syllableState(0, 0);
    expect(state.voiced).toBeLessThan(0.05);
    expect(state.colour).toBe("red");
    expect(state.score).toBe(0);
    expect(scorer.final().score).toBeCloseTo((100 * 5) / 6, 6);
  });

  test("a syllable's colour is the colour of most of its voiced time", () => {
    // 0.5..1 s targets 62: 60 cents off for 0.12..0.4 of it (280 ms), two semitones after (100 ms).
    const sing = (t: number) => (t >= 0.5 && t < 1 ? (t < 0.9 ? 62.6 : 64) : onPitch()(t));
    const state = perform(sing).syllableState(0, 1);
    expect(state.colour).toBe("amber");
    expect(state.amber).toBeGreaterThan(state.red);
    expect(state.red).toBeGreaterThan(0);
    expect(state.score).toBeCloseTo((0.5 * state.amber) / 0.38, 9);
  });

  test("a syllable over two notes is judged against each", () => {
    const phrases: ChartPhrase[] = [{ start: 0, end: 1, line: 0, syllables: [syllable("o", 0, 1, [60, 64])] }];
    expect(perform(onPitch(0, phrases), {}, phrases, 1.1).final().score).toBeCloseTo(100, 6);
    expect(perform(() => 60, {}, phrases, 1.1).final().score).toBeCloseTo(50, 0);
  });

  test("takes raw detector readings; the smoother's, which are for drawing, do not type-check", () => {
    const detector = new PitchDetector();
    const smoother = new PitchSmoother();
    const scorer = new SingingScorer({ phrases: PHRASES });
    const frame = tone(midiToHz(60), { sampleRate: 48000, seconds: 0.05, harmonics: VOICE_HARMONICS });
    const raw = detector.detect(frame, 48000)!;
    expect(scorer.feed(0.2, raw)).toMatchObject({ target: 60, colour: "green" });
    smoother.push({ ...raw });
    const smoothed = smoother.push({ ...raw })!;
    expect(smoothed.smoothed).toBe(true);
    // @ts-expect-error: smoothed readings have a varying delay; score raw ones.
    scorer.feed(0.21, smoothed);
  });

  test("ignores non-finite readings and times", () => {
    const scorer = new SingingScorer({ phrases: PHRASES });
    for (let i = 0; i * HOP < 0.5; i++) {
      const t = i * HOP;
      expect(scorer.feed(t, { midi: i % 5 === 0 ? Infinity : i % 7 === 0 ? NaN : 60 })?.target ?? 60).toBe(60);
      expect(scorer.feed(NaN, { midi: 60 })).toBeNull();
    }
    expect(scorer.syllableState(0, 0).red).toBe(0);
    expect(scorer.syllableState(0, 0).colour).toBe("green");
  });

  test("reports live: colours and phrase results fill in as the song plays", () => {
    const scorer = new SingingScorer({ phrases: PHRASES });
    expect(scorer.syllableState(0, 0)).toMatchObject({ done: false, colour: null });
    let judgement = null;
    for (let t = 0; t < 0.3; t += HOP) judgement = scorer.feed(t, { midi: 60.1 });
    expect(judgement).toMatchObject({ phrase: 0, syllable: 0, target: 60, colour: "green", judged: true });
    expect(scorer.syllableState(0, 0)).toMatchObject({ done: false, colour: "green" });
    for (let t = 0.3; t < 1.6; t += HOP) scorer.feed(t, null);
    expect(scorer.syllableState(0, 0).done).toBe(true);
    expect(scorer.phraseResult(0)).toMatchObject({ done: true, missed: true, scored: true });
    expect(scorer.phraseResult(1)).toMatchObject({ done: false, missed: false });
    expect(scorer.final().missed.map((p) => p.index)).toEqual([0, 1]);
  });
});

describe("microphone to score", () => {
  /** Render the chart's notes as a voice-like tone, shifted by `offset` semitones. */
  function render(sampleRate: number, offset: number): Float32Array {
    const out = new Float32Array(Math.round(4.2 * sampleRate));
    for (const s of PHRASES.flatMap((p) => p.syllables))
      for (const note of s.notes) {
        const part = tone(midiToHz(note.midi + offset), { sampleRate, seconds: note.end - note.start, harmonics: VOICE_HARMONICS, vibratoHz: 5.5, vibratoCents: 20 });
        out.set(part, Math.round(note.start * sampleRate));
      }
    return out;
  }

  function scoreAudio(offset: number): number {
    const sampleRate = 48000;
    const size = 2048;
    const hop = 480;
    const detector = new PitchDetector();
    const scorer = new SingingScorer({ phrases: PHRASES });
    const signal = render(sampleRate, offset);
    let start = 0;
    for (const frame of frames(signal, size, hop)) {
      // Raw readings; a frame's reading describes its middle.
      scorer.feed((start + size / 2) / sampleRate, detector.detect(frame, sampleRate));
      start += hop;
    }
    return scorer.final().score;
  }

  test("a sung rendering of the chart scores above 90, and the same an octave lower", () => {
    const right = scoreAudio(0);
    console.log(`microphone to score: ${right.toFixed(2)} on pitch, ${scoreAudio(-12).toFixed(2)} an octave low`);
    expect(right).toBeGreaterThan(90);
    expect(Math.abs(scoreAudio(-12) - right)).toBeLessThan(1);
  });

  test("sung 50 cents off it scores about 50; a semitone off, little; further off, 0", () => {
    const half = scoreAudio(0.5);
    const semitone = scoreAudio(1);
    const beyond = scoreAudio(-1.2);
    console.log(`microphone to score: ${half.toFixed(2)} at 50 cents off, ${semitone.toFixed(2)} a semitone off, ${beyond.toFixed(2)} 120 cents flat`);
    // A little over 50: the running mean starts after the grace, so the first
    // judged readings follow the 20-cent vibrato and dip into green.
    expect(Math.abs(half - 50)).toBeLessThan(5);
    // A semitone is exactly where red starts (100 cents or more), so the
    // vibrato's remainder in the mean tips it between amber and red: well
    // under half marks, but not 0.
    expect(semitone).toBeLessThan(35);
    expect(beyond).toBeLessThan(1);
  });
});
