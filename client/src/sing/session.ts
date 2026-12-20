/**
 * One song being sung: the player, the clock read from it, the scoring, the
 * phrase loop and the voice line, without any screen. The singing screen calls
 * `frame()` on every animation frame and `hear()` on every microphone reading,
 * and draws what `frame()` returns.
 *
 * Everything follows the video's position: the phrase on show, the "now"
 * marker, the loop and the time a reading is judged at.
 *
 * Time (the convention of `mic/pitch-source.ts`): a reading's `t` is when its
 * sound was at the microphone, on the source's own clock. It reaches the
 * screen a little later, by however long the frame and the hand-over took, so
 * `MicTimeline` ties the source's clock to the wall clock and the reading is
 * placed on the song where the song was at that moment. The headphone delay
 * (`latencyMs`, from the delay setup: the app sending a sound out to it being
 * at the microphone) is then taken off for drawing here and for judging in
 * the scorer.
 *
 * Each reading is judged on the detector's own note (`rawMidi`) and drawn
 * with the smoother's (`midi`).
 */

import { SongClock } from "./clock";
import { phraseAt } from "./display";
import type { SongPlayer } from "./player";
import { SongScoring, type Judgement, type SongScore } from "./scoring";
import type { MicReading } from "../mic/pitch-source";
import type { ChartPhrase, SongChart } from "@shared/chart/types";

/** A looped phrase starts this long before its first syllable, to breathe in. */
export const LOOP_LEAD_SECONDS = 1.2;
/** And goes round again this long after its last one ends. */
export const LOOP_TAIL_SECONDS = 0.6;
/** The song is over this long after its last phrase, if the video runs on. */
export const END_TAIL_SECONDS = 2;
/** A judgement older than this no longer shows in the readout. */
const JUDGEMENT_FRESH_SECONDS = 0.3;
/** Voice readings kept for drawing, in seconds before the phrase on show. */
const TRAIL_KEEP_SECONDS = 8;
/** How long the least-delayed reading ties the microphone's clock to the wall's. */
const TIE_SECONDS = 2;
/** A reading that took longer than this to arrive is placed as if it took this long. */
const MAX_HANDOVER_SECONDS = 0.5;

/**
 * Ties a microphone's clock to the wall clock. Handing a reading over only
 * ever adds delay, so of the readings of the last `TIE_SECONDS` the one with
 * the smallest `wall - t` was handed over fastest: that difference is the
 * offset between the clocks. A source that starts again (its `t` going back)
 * starts the tie again.
 */
class MicTimeline {
  private ties: Array<{ wall: number; offset: number }> = [];
  private lastT = Number.NEGATIVE_INFINITY;

  /** How long ago, in wall seconds, the sound of a reading at `t` that arrived at `wall` was at the microphone. */
  age(t: number, wall: number): number {
    if (t < this.lastT) this.ties = [];
    this.lastT = t;
    const offset = wall - t;
    while (this.ties.length > 0 && (this.ties[0]!.wall < wall - TIE_SECONDS || this.ties.at(-1)!.offset >= offset)) {
      // Drop ties that are too old from the front, and ties this one beats from the back.
      if (this.ties[0]!.wall < wall - TIE_SECONDS) this.ties.shift();
      else this.ties.pop();
    }
    this.ties.push({ wall, offset });
    return Math.min(MAX_HANDOVER_SECONDS, Math.max(0, offset - this.ties[0]!.offset));
  }
}

export interface SungReading {
  /** Song seconds. */
  t: number;
  /** The singer's note, unshifted and unfolded; null for silence. */
  midi: number | null;
}

export interface Frame {
  /** Song seconds. */
  t: number;
  /** The phrase on show. */
  phrase: number;
  playing: boolean;
  rate: number;
  /** The phrase going round, or null. */
  loop: number | null;
  /** The stretch of the song going round, in song seconds, or null. */
  section: Section | null;
  /** How the voice compares with the note under it now; null in silence. */
  judgement: Judgement | null;
  /** The score so far, 0 to 100; null before a syllable is over. */
  score: number | null;
  /** The song is over (never while a phrase loops). */
  ended: boolean;
  /** Every phrase so far was sung from its start: no seek or loop skipped one. */
  whole: boolean;
}

/** A stretch of the song to go round: from `from` to `to`, song seconds. */
export interface Section {
  readonly from: number;
  readonly to: number;
}

/** A section is never shorter than this: a slip of the finger is not a loop. */
export const MIN_SECTION_SECONDS = 1;

export class SingSession {
  readonly chart: Pick<SongChart, "phrases">;
  readonly scoring: SongScoring;
  private readonly player: SongPlayer;
  private readonly clock = new SongClock();
  private readonly end: number;
  private looping: number | null = null;
  private section: Section | null = null;
  private judgement: { at: number; value: Judgement } | null = null;
  private readonly readings: SungReading[] = [];
  private finished = false;
  private skipped = false;
  private readonly latency: number;
  private readonly timeline = new MicTimeline();

  constructor(chart: Pick<SongChart, "phrases">, player: SongPlayer, options: { latencyMs?: number } = {}) {
    this.chart = chart;
    this.player = player;
    this.scoring = new SongScoring(chart, options);
    this.latency = (options.latencyMs ?? 0) / 1000;
    this.end = (chart.phrases.at(-1)?.end ?? 0) + END_TAIL_SECONDS;
  }

  /** Read the clock and move the loop on; what the screen draws this frame. */
  frame(wall: number): Frame {
    let t = this.read(wall);
    const loop = this.looping === null ? undefined : this.chart.phrases[this.looping];
    if (loop !== undefined && t >= loop.end + LOOP_TAIL_SECONDS) {
      this.restart(this.looping!, wall);
      t = this.clock.now;
    }
    const playerDone = this.player.duration > 0 && t >= this.player.duration - 0.05 && !this.running;
    if (this.section !== null && (t >= this.section.to || playerDone)) {
      this.again(this.section, wall, playerDone);
      t = this.clock.now;
    }
    if (this.looping === null && this.section === null && (t >= this.end || playerDone)) this.finished = true;
    const fresh = this.judgement !== null && Math.abs(t - this.judgement.at) <= JUDGEMENT_FRESH_SECONDS;
    return {
      t,
      phrase: phraseAt(this.chart.phrases, t),
      playing: this.player.playing,
      rate: this.player.rate,
      loop: this.looping,
      section: this.section,
      judgement: fresh ? this.judgement!.value : null,
      score: this.scoring.live(),
      ended: this.finished,
      whole: !this.skipped,
    };
  }

  /** A microphone reading, placed on the song where the song was when its sound was at the microphone. */
  hear(reading: MicReading, wall: number): Judgement | null {
    const age = this.timeline.age(reading.t, wall);
    if (!this.running) return null;
    const t = this.read(wall) - age * this.player.rate;
    return this.hearAt(t, reading.rawMidi, reading.midi);
  }

  /**
   * A reading at a known song time (when its sound was at the microphone):
   * `midi` is judged, `drawn` is drawn, both null for silence. The headphone
   * delay is taken off for drawing here, and for judging in the scorer.
   */
  hearAt(t: number, midi: number | null, drawn: number | null = midi): Judgement | null {
    const judgement = this.scoring.feed(t, midi, this.looping ?? undefined);
    if (judgement !== null) this.judgement = { at: t, value: judgement };
    this.readings.push({ t: t - this.latency, midi: drawn });
    const keepFrom = (this.chart.phrases[phraseAt(this.chart.phrases, t)]?.start ?? t) - TRAIL_KEEP_SECONDS;
    while (this.readings.length > 0 && this.readings[0]!.t < keepFrom) this.readings.shift();
    return judgement;
  }

  /** The voice so far, inside a phrase's time, at the time it was sung. */
  voice(phrase: Pick<ChartPhrase, "start" | "end">): SungReading[] {
    return this.readings.filter((reading) => reading.t >= phrase.start - 0.2 && reading.t <= phrase.end + 0.2);
  }

  /** The song time of the last frame or reading. */
  get now(): number {
    return this.clock.now;
  }

  /** The headphone delay in seconds: a reading drawn at `now - latencySeconds` is the one sung now. */
  get latencySeconds(): number {
    return this.latency;
  }

  /** The singer asked for the song to play (held through a swap or not). */
  get playing(): boolean {
    return this.player.playing;
  }

  play(): void {
    this.player.play();
  }

  pause(): void {
    this.player.pause();
  }

  setRate(rate: number, wall: number): void {
    this.read(wall);
    this.player.setRate(rate);
  }

  /** Move the song. A move back sings what follows again, from nothing. */
  seek(t: number, wall: number): void {
    const target = Math.max(0, t);
    if (target < this.clock.now) this.scoring.resetFrom(target);
    this.move(target, wall);
  }

  /** Go round one phrase until `loop(null)`; each round is judged afresh. */
  loop(phrase: number | null, wall: number): void {
    this.looping = phrase;
    if (phrase !== null) {
      this.section = null;
      this.restart(phrase, wall);
    }
  }

  /**
   * Go round a stretch of the song until `repeat(null)`; each round is judged
   * afresh. The stretch is kept inside the song and at least
   * MIN_SECTION_SECONDS long, and the song goes to its start at once.
   */
  repeat(section: Section | null, wall: number): void {
    if (section === null) {
      this.section = null;
      return;
    }
    const length = this.player.duration > 0 ? this.player.duration : this.end;
    const from = Math.min(Math.max(0, Math.min(section.from, section.to)), Math.max(0, length - MIN_SECTION_SECONDS));
    const to = Math.min(length, Math.max(from + MIN_SECTION_SECONDS, Math.max(section.from, section.to)));
    this.looping = null;
    this.section = { from, to };
    this.again(this.section, wall, false);
  }

  /** The final score; closes the song. */
  final(): SongScore {
    return this.scoring.final();
  }

  /** Back to just before the phrase; only the phrase itself is judged again. */
  private restart(phrase: number, wall: number): void {
    this.move(Math.max(0, this.chart.phrases[phrase]!.start - LOOP_LEAD_SECONDS), wall);
    this.scoring.resetPhrase(phrase);
  }

  /** Back to the section's start, everything in it judged again; a song that ran out is set going. */
  private again(section: Section, wall: number, stopped: boolean): void {
    this.scoring.resetFrom(section.from);
    this.move(section.from, wall);
    if (stopped) this.player.play();
  }

  private move(target: number, wall: number): void {
    const from = this.clock.now;
    if (target > from && this.chart.phrases.some((phrase) => phrase.start >= from - 0.05 && phrase.start < target)) this.skipped = true;
    while (this.readings.length > 0 && this.readings.at(-1)!.t >= target - this.latency) this.readings.pop();
    this.player.seek(target);
    this.clock.seek(target, wall);
    this.judgement = null;
    this.finished = false;
  }

  /** The song is moving: playing, and not held by the player (a file being swapped in), when the clock waits as if paused. */
  private get running(): boolean {
    return this.player.playing && this.player.holding !== true;
  }

  private read(wall: number): number {
    return this.clock.read({ position: this.player.position, playing: this.running, rate: this.player.rate }, wall);
  }
}
