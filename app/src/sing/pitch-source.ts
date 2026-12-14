/**
 * What the singing screen expects from the microphone, and a fake singer that
 * stands in for it in tests and in the web preview.
 *
 * The real source is built in `src/mic/` (`useMicPitch()`); this file is the
 * only place the singing screen names its shape, so the two meet here and
 * nowhere else. A reading's `t` is the source's own clock: the screen does not
 * use it for song time. Song time comes from the video, and a reading is placed
 * on it when it arrives; the headphone delay (`latencyMs`) is what takes the
 * difference back off, in the scorer.
 */

import { midiToHz, type SongChart } from "../shared/chart";

export interface PitchReading {
  /** Seconds on the source's own clock. */
  t: number;
  /** The sung note as fractional MIDI; null when nothing is sung. */
  midi: number | null;
  /** 0 to 1: how sure the detector is. */
  clarity: number;
}

export interface PitchSource {
  start(onReading: (reading: PitchReading) => void): Promise<void>;
  stop(): void;
  sampleRate: number;
  /** The headphone delay, taken off every reading before it is judged. */
  latencyMs: number;
}

/**
 * Where the song's sound goes. Singing wants headphones: through the speaker
 * the microphone hears the song and judges it instead of the singer.
 * `none` is a platform with nothing to check, the web preview.
 */
export type AudioRoute = "headphones" | "speaker" | "unknown" | "none";

/**
 * What the composition root (`services.tsx`) gives the singing screen: a pitch
 * source for a song, or null where there is no microphone yet, and the audio
 * route. `songTime` is the screen's clock, for sources that need one (the fake).
 */
export interface SingingPorts {
  pitchSource(context: { chart: Pick<SongChart, "phrases">; songTime: () => number }): PitchSource | null;
  audioRoute(): Promise<AudioRoute>;
  /** The song's video is a real file that plays; false in the web preview. */
  readonly playsVideo: boolean;
}

/** Readings below this clarity are treated as silence. */
export const MIN_CLARITY = 0.5;

/** The sung note of a reading, or null when it is silence or too unsure to use. */
export function sungMidi(reading: Pick<PitchReading, "midi" | "clarity">): number | null {
  return reading.midi !== null && reading.clarity >= MIN_CLARITY ? reading.midi : null;
}

export interface FakeSinger {
  /** Cents the singer sits off each note; may be a function of the note's index. */
  cents?: number | ((noteIndex: number) => number);
  /** Whole octaves the singer sings away from the chart. */
  octave?: number;
  /** Notes the singer leaves out, by index in song order. */
  skip?: (noteIndex: number) => boolean;
  /** Seconds late the singer comes in on each note. */
  lateBy?: number;
}

/**
 * The fake singer's note at a moment of the song: the chart's note there, off by
 * the singer's cents and octave, with a small wobble so the voice line is alive.
 * Pure, so a test can ask any time.
 */
export function singerAt(chart: Pick<SongChart, "phrases">, t: number, singer: FakeSinger = {}): number | null {
  let index = 0;
  for (const phrase of chart.phrases) {
    if (t < phrase.start - 0.5 || t > phrase.end + 0.5) {
      index += phrase.syllables.reduce((n, syllable) => n + syllable.notes.length, 0);
      continue;
    }
    for (const syllable of phrase.syllables) {
      if (syllable.kind === "spoken") {
        index += syllable.notes.length;
        continue;
      }
      for (const note of syllable.notes) {
        const from = note.start + (singer.lateBy ?? 0);
        if (t >= from && t < note.end) {
          if (singer.skip?.(index)) return null;
          const cents = typeof singer.cents === "function" ? singer.cents(index) : (singer.cents ?? 0);
          const wobble = Math.sin(t * 2 * Math.PI * 5.5) * 0.08;
          return note.midi + 12 * (singer.octave ?? 0) + cents / 100 + wobble;
        }
        index += 1;
      }
    }
  }
  return null;
}

/**
 * A source that sings the chart: it asks `songTime` where the song is, about 40
 * times a second, and answers with the fake singer's note there.
 */
export function fakePitchSource(
  chart: Pick<SongChart, "phrases">,
  songTime: () => number,
  singer: FakeSinger = {},
  timers: { every: (ms: number, run: () => void) => () => void } = {
    every: (ms, run) => {
      const id = setInterval(run, ms);
      return () => clearInterval(id);
    },
  },
): PitchSource {
  let cancel: (() => void) | null = null;
  let clock = 0;
  return {
    sampleRate: 44_100,
    latencyMs: 0,
    async start(onReading) {
      cancel?.();
      cancel = timers.every(25, () => {
        clock += 0.025;
        const midi = singerAt(chart, songTime(), singer);
        onReading({ t: clock, midi, clarity: midi === null ? 0 : 0.95 });
      });
    },
    stop() {
      cancel?.();
      cancel = null;
    },
  };
}

/** A sung MIDI note as the frame the chart's pitch drawing reads. */
export function frameOf(time: number, midi: number | null): { time: number; hz: number | null } {
  return { time, hz: midi === null ? null : midiToHz(midi) };
}
