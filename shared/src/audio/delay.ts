/**
 * The headphone delay: how long from the app playing a sound to the app
 * hearing it through the microphone. The setup plays a train of clicks, records
 * them, and this module finds where each one landed. Pure; no I/O.
 *
 * Each click is found in two passes. First an energy onset: the recording in
 * the click's search window is cut into 1 ms blocks and the first block well
 * above the window's noise floor marks it. Then cross-correlation against the
 * click itself, a few milliseconds either side of that block, places it to the
 * sample. The energy pass keeps the search cheap enough for a phone (the
 * correlation runs over a few hundred lags, not the whole window); the
 * correlation pass keeps a slow-rising click, as a headset's microphone
 * returns it, from reading late.
 *
 * The delay is the median of the clicks found, and only when they agree: a
 * spread of 20 ms or more means something else was heard (a word, a bump, a
 * click missed), so the measurement is refused rather than guessed.
 */

import { clickSamples } from "../chart/clicks";
import { median } from "../chart/pitch";

/** Eight clicks, as the plan asks. */
export const DELAY_CLICKS = 8;
/** Clicks this far apart leave room for the slowest Bluetooth headset. */
export const CLICK_INTERVAL = 0.75;
/** Quiet before the first click, so the floor of the room is heard first. */
const LEAD_SECONDS = 0.5;
/** Room after the last click for it to come back. */
const TAIL_SECONDS = 0.7;
/** A click is looked for this long after it was played. */
const MAX_DELAY_SECONDS = 0.6;
/** Clicks that disagree by this much or more are refused. */
export const MAX_SPREAD_MS = 20;
/** At least this many of the eight must be heard. */
const MIN_FOUND = 6;
/** Energy block. */
const BLOCK_SECONDS = 0.001;
/** A click must rise this far above the floor (energy ratio, about 12 dB). */
const MIN_RISE = 16;
/** Share of the way from the floor to the peak that marks the onset. */
const ONSET_SHARE = 0.2;
/** Where the correlation looks, around the energy onset. */
const REFINE_BEFORE = 0.004;
const REFINE_AFTER = 0.003;

export interface ClickTrain {
  sampleRate: number;
  /** PCM to play, -1..1. */
  samples: Float32Array;
  /** When each click starts, seconds from the first sample. */
  onsets: number[];
  /** One click alone, the shape the recording is searched for. */
  template: Float32Array;
}

/**
 * The clicks the setup plays. They are the chart's timing clicks
 * (`chart/clicks.ts`), each on its own "line" so every one is the same
 * higher click.
 */
export function clickTrain(sampleRate: number, count: number = DELAY_CLICKS, interval: number = CLICK_INTERVAL): ClickTrain {
  const onsets = Array.from({ length: count }, (_, index) => LEAD_SECONDS + index * interval);
  const duration = LEAD_SECONDS + (count - 1) * interval + TAIL_SECONDS;
  const units = onsets.map((start, line) => ({ text: "", start, end: start, line, wordStart: true }));
  const one = clickSamples([{ text: "", start: 0, end: 0, line: 0, wordStart: true }], 0.02, sampleRate);
  return { sampleRate, samples: toFloat(clickSamples(units, duration, sampleRate)), onsets, template: toFloat(one) };
}

function toFloat(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) out[index] = samples[index]! / 32767;
  return out;
}

export type DelayResult =
  | {
      ok: true;
      /** The median delay, in milliseconds. */
      delayMs: number;
      /** Largest minus smallest delay among the clicks heard. */
      spreadMs: number;
      /** Each click's delay, null for one not heard, in milliseconds. */
      clicks: Array<number | null>;
    }
  | {
      ok: false;
      /** "spread": the clicks disagreed. "missing": too few were heard. */
      reason: "spread" | "missing";
      spreadMs: number | null;
      clicks: Array<number | null>;
    };

/**
 * The delay of a recording made while `train` played. The recording's first
 * sample must be the instant the train's first sample was sent to the output.
 */
export function findDelay(recording: Float32Array, train: ClickTrain): DelayResult {
  const clicks = train.onsets.map((onset) => findClick(recording, train, onset));
  const heard = clicks.filter((delay): delay is number => delay !== null);
  if (heard.length < Math.min(MIN_FOUND, train.onsets.length)) {
    return { ok: false, reason: "missing", spreadMs: heard.length > 1 ? spread(heard) : null, clicks };
  }
  const spreadMs = spread(heard);
  if (spreadMs >= MAX_SPREAD_MS) return { ok: false, reason: "spread", spreadMs, clicks };
  return { ok: true, delayMs: Math.round(median(heard) * 10) / 10, spreadMs, clicks };
}

function spread(values: readonly number[]): number {
  return Math.round((Math.max(...values) - Math.min(...values)) * 10) / 10;
}

/** One click's delay in milliseconds, or null when nothing rose out of the noise. */
function findClick(recording: Float32Array, train: ClickTrain, onset: number): number | null {
  const rate = train.sampleRate;
  const from = Math.round(onset * rate);
  const to = Math.min(recording.length, Math.round((onset + MAX_DELAY_SECONDS) * rate));
  const block = Math.max(1, Math.round(BLOCK_SECONDS * rate));
  const blocks = Math.floor((to - from) / block);
  if (blocks < 8) return null;

  const energy = new Float64Array(blocks);
  for (let b = 0; b < blocks; b += 1) {
    let sum = 0;
    const start = from + b * block;
    for (let i = start; i < start + block; i += 1) sum += recording[i]! * recording[i]!;
    energy[b] = sum / block;
  }
  // A click is a few blocks of a long window: the median block is the floor.
  const floor = median(Array.from(energy));
  let peak = 0;
  for (const value of energy) peak = Math.max(peak, value);
  if (peak <= 0 || peak < floor * MIN_RISE) return null;
  const threshold = floor + ONSET_SHARE * (peak - floor);
  let rise = 0;
  while (rise < blocks && energy[rise]! < threshold) rise += 1;
  const coarse = from + rise * block;

  // Place the template where it matches best around the coarse onset.
  const template = train.template;
  const first = Math.max(from, coarse - Math.round(REFINE_BEFORE * rate));
  const last = Math.min(recording.length - template.length, coarse + Math.round(REFINE_AFTER * rate));
  let best = coarse;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let lag = first; lag <= last; lag += 1) {
    let score = 0;
    for (let i = 0; i < template.length; i += 1) score += template[i]! * recording[lag + i]!;
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  return ((best - from) / rate) * 1000;
}
