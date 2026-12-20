/**
 * The one shape every microphone takes: the phone's, the browser's and the
 * fake the tests and the `?demo` preview use. Screens never see samples, only
 * readings, so the singing screen and the meter work the same over any of them.
 */

/** One pitch reading. */
export interface MicReading {
  /**
   * When the sound was at the microphone: seconds since `start()`, at the
   * centre of the frame it was read from, with the input latency the platform
   * reports already taken off. The headphone delay is not taken off here; the
   * singing screen does that, since only it knows the song's clock.
   */
  t: number;
  /**
   * The note to draw and show: fractional MIDI, steadied by the smoother
   * (`shared/src/audio/smoother.ts`), or null when silent, not a note, or not yet held.
   * Never for scoring: the smoother's delay varies from reading to reading.
   */
  midi: number | null;
  /**
   * The detector's own reading of the frame, unsmoothed: fractional MIDI, or
   * null when the frame was silent or not a note. The only one the scorer
   * takes (`shared/src/audio/score.ts`).
   */
  rawMidi: number | null;
  /** How periodic the frame was, 0..1; 0 when unvoiced. */
  clarity: number;
}

export interface PitchSource {
  /**
   * Opens the microphone and calls `onReading` for every frame. Rejects with a
   * `MicError` when it cannot. Calling it again while running restarts it.
   */
  start(onReading: (reading: MicReading) => void): Promise<void>;
  /** Closes the microphone. Safe to call twice. */
  stop(): void;
  /** Samples per second actually delivered; 0 before `start()` resolves. */
  readonly sampleRate: number;
  /** The platform's own estimate of input latency, ms; 0 when it gives none. */
  readonly latencyMs: number;
}

/** Why the microphone did not open, in the words the screens show. */
export type MicFailure = "denied" | "unavailable" | "failed";

export class MicError extends Error {
  constructor(
    readonly failure: MicFailure,
    message: string,
  ) {
    super(message);
    this.name = "MicError";
  }
}

export function micFailureSentence(failure: MicFailure): string {
  switch (failure) {
    case "denied":
      return "O pitch não tem permissão para usar o microfone. Libere nos Ajustes do aparelho.";
    case "unavailable":
      return "Nenhum microfone encontrado. Conecte os fones e tente de novo.";
    case "failed":
      return "O microfone não abriu. Tente de novo.";
  }
}

/**
 * Keeps reading times rising across restarts. A source's clock starts at 0 on
 * every `start()`; a screen that pauses and resumes wants one timeline, with
 * the pause showing as a short gap.
 */
export function continuingClock(gapSeconds = 0.25): { restart(): void; map(reading: MicReading): MicReading } {
  let last: number | null = null;
  let offset = 0;
  let fresh = true;
  return {
    restart() {
      fresh = true;
    },
    map(reading) {
      if (fresh) {
        offset = last === null ? 0 : last + gapSeconds - reading.t;
        fresh = false;
      }
      last = reading.t + offset;
      return offset === 0 ? reading : { ...reading, t: last };
    },
  };
}
