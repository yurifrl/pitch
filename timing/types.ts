import type { AlignedUnit } from "../chart/types";

/**
 * What the two timing services have in common.
 *
 * Both answer one question — where in the song does each word start and end —
 * but they answer it differently. ElevenLabs forced alignment is given the
 * lyrics and returns a time per character; OpenRouter speech-to-text is given
 * only audio and returns a time per word. Everything downstream reads
 * `TimingResult` or `TimedLyrics` and never touches a service again.
 *
 * Times are seconds from the start of the song, everywhere.
 */

/** Just the part of `fetch` the clients use; tests pass a stub. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The song, as the caller has it: a file on disk, or its bytes and format. */
export type AudioInput =
  | { readonly path: string }
  | { readonly bytes: Uint8Array; readonly format: string };

/** The name to give the audio in a multipart form or a temp file. */
export function audioName(audio: AudioInput): string {
  if ("path" in audio) return audio.path.split(/[\\/]/).pop() ?? "song";
  return `song.${audio.format}`;
}

/** The audio's bytes, reading the file when it is one. */
export async function readAudio(audio: AudioInput): Promise<Uint8Array> {
  if ("path" in audio) return new Uint8Array(await Bun.file(audio.path).arrayBuffer());
  return audio.bytes;
}

export interface TimedWord {
  text: string;
  start: number;
  end: number;
  /** Provider confidence for this word, 0..1, when it gives one. */
  confidence?: number;
}

export interface TimedCharacter {
  text: string;
  start: number;
  end: number;
}

/** One service's answer, before the lyrics are folded into it. */
export interface TimingResult {
  /** Which service answered, e.g. "elevenlabs". */
  service: string;
  /** Model or endpoint the service named, when it names one. */
  model?: string;
  /** Language the service reported or was told; null when unknown. */
  language: string | null;
  /** Recognised or aligned words, in order. Empty when the service gave none. */
  words: TimedWord[];
  /** Per-character times, when the service gives them (ElevenLabs only). */
  characters?: TimedCharacter[];
  /** What the service billed for this run, in US dollars; null when it says nothing. */
  costUsd: number | null;
  /** How `costUsd` was arrived at, or why there is none. */
  costNote: string;
  /** The response, kept whole: `--from` rebuilds everything from it. */
  raw: unknown;
}

export interface TimerInput {
  audio: AudioInput;
  /** Plain-text lyrics, one line per sung line. */
  lyrics: string;
  /** ISO-639-1 hint; omitted lets the service decide. */
  language?: string;
  /** The song's length in seconds, probed once by the caller. */
  durationSeconds: number;
  fetch: FetchLike;
  /** One line per long step, printed by the command. */
  log?: (line: string) => void;
}

export interface LyricTimer {
  /** Short name used for folders and reports, e.g. "openrouter". */
  readonly name: string;
  /** Model or endpoint, as the report names it. */
  readonly model: string;
  time(input: TimerInput): Promise<TimingResult>;
}

/** One syllable, timed. The unit the chart builder and the click track read. */
export interface TimedSyllable {
  text: string;
  start: number;
  end: number;
  /**
   * How sure the time is, 0..1: 1 for a word matched exactly, 0.7 for a near
   * match, lower when the service's own confidence is lower, 0 when the word was
   * never heard and its time was spread between its neighbours.
   */
  confidence: number;
}

/** One sung lyric line. */
export interface TimedPhrase {
  /** Zero-based index among the sung (non-blank) lines of the lyrics. */
  line: number;
  start: number;
  end: number;
  syllables: TimedSyllable[];
}

/** The timing step's output: the same shape whichever service answered. */
export interface TimedLyrics {
  service: string;
  model?: string;
  language: string | null;
  /** Seconds. */
  duration: number;
  phrases: TimedPhrase[];
  /** Syllables whose time was interpolated rather than measured. */
  lowConfidence: number;
  /** What the run cost, and how that is known. */
  cost: { usd: number | null; note: string };
}

/** Every syllable in order, flattened for `chart/build.ts`. */
export function flattenPhrases(timed: TimedLyrics): AlignedUnit[] {
  const units: AlignedUnit[] = [];
  for (const phrase of timed.phrases) {
    for (const syllable of phrase.syllables) {
      units.push({ ...syllable, line: phrase.line });
    }
  }
  return units;
}
