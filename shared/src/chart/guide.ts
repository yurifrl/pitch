/** The guide track: every chart note as a plain sine tone. Pure; no I/O. */

import { midiToHz } from "./pitch";
import type { SongChart } from "./types";

/** 44.1 kHz keeps the file playable everywhere and the tone free of aliasing. */
export const GUIDE_SAMPLE_RATE = 44100;

/** Peak of one guide tone, about -9 dBFS, so it sits under a voice in a mix. */
const GUIDE_AMPLITUDE = 0.35;

/** 10 ms of ramp at each end: no click when a tone starts or stops. */
const FADE_SECONDS = 0.01;

export interface GuideOptions {
  sampleRate?: number;
  amplitude?: number;
  fadeSeconds?: number;
}

/**
 * Mono 16-bit PCM covering the whole song, in which each chart note is a sine
 * tone at that note's pitch between its start and its end. Time not covered by
 * a note is silence, so playing this beside the voice stem is the by-ear check
 * the printed table cannot give.
 */
export function guideSamples(chart: SongChart, options: GuideOptions = {}): Int16Array {
  const sampleRate = options.sampleRate ?? GUIDE_SAMPLE_RATE;
  const peak = (options.amplitude ?? GUIDE_AMPLITUDE) * 32767;
  const fadeSamples = Math.max(1, Math.round((options.fadeSeconds ?? FADE_SECONDS) * sampleRate));
  const samples = new Int16Array(Math.max(1, Math.round(chart.source.duration * sampleRate)));

  for (const phrase of chart.phrases) {
    for (const syllable of phrase.syllables) {
      for (const note of syllable.notes) {
        const hz = midiToHz(note.midi);
        const start = Math.max(0, Math.round(note.start * sampleRate));
        const end = Math.min(samples.length, Math.round(note.end * sampleRate));
        for (let index = start; index < end; index += 1) {
          const envelope = Math.min(1, (index - start) / fadeSamples, (end - index) / fadeSamples);
          const tone = peak * envelope * Math.sin((2 * Math.PI * hz * index) / sampleRate);
          // Notes that overlap would add; clamping keeps the waveform from wrapping.
          const mixed = samples[index]! + tone;
          samples[index] = mixed > peak ? peak : mixed < -peak ? -peak : mixed;
        }
      }
    }
  }

  return samples;
}
