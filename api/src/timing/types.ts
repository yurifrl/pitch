import type { AlignedUnit } from "../../../shared/src/chart/types";
import { TimingError } from "./errors";

/**
 * What the timing service hands back.
 *
 * ElevenLabs forced alignment is given the lyrics and returns a time per
 * character and per word. Everything downstream reads `TimingResult` or
 * `TimedLyrics` and never touches the service again.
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
  /** Per-character times, which are what time a syllable properly. */
  characters?: TimedCharacter[];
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
  /** Aborts the request: the job was dropped, or the step's budget ran out. */
  signal?: AbortSignal;
}

export interface LyricTimer {
  /** Short name used for folders and reports, e.g. "elevenlabs". */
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
   * How sure the time is, 0..1: 1 for a word the service aligned exactly, lower
   * when the service's own confidence is lower, 0 when the word was never
   * placed and its time was spread between its neighbours, or when its whole
   * line was squeezed into less time than its syllables need.
   */
  confidence: number;
  /**
   * The lyric word's first syllable. The aligner gives syllable text and time
   * only, so a word break is carried here rather than guessed from the gaps: a
   * squeezed line has every syllable at the same instant, and punctuation can
   * sit where a space would.
   */
  wordStart: boolean;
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
  /** Syllables whose time is not trusted: never placed, or on a squeezed line. */
  lowConfidence: number;
  /** What the run cost, and how that is known. */
  cost: { usd: number | null; note: string };
}

/** Every syllable in order, flattened for `shared/src/chart/build.ts`. */
export function flattenPhrases(timed: TimedLyrics): AlignedUnit[] {
  const units: AlignedUnit[] = [];
  for (const phrase of timed.phrases) {
    for (const syllable of phrase.syllables) {
      units.push({ ...syllable, line: phrase.line });
    }
  }
  return units;
}

/**
 * Read a `*.timing.json` back, refusing a file that is not one.
 *
 * The document is written by this program, so the check is strict rather than
 * forgiving: a syllable with no time is a bug in the writer, not a variant to
 * accommodate, and a chart built from it would be quietly wrong.
 */
export function readTimedLyrics(body: string): TimedLyrics {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new TimingError("timing file", "not JSON");
  }
  const document = parsed as Partial<TimedLyrics> | null;
  if (typeof document !== "object" || document === null || !Array.isArray(document.phrases)) {
    throw new TimingError("timing file", "has no phrases");
  }
  const duration = document.duration;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
    throw new TimingError("timing file", "has no usable duration");
  }
  const phrases: TimedPhrase[] = document.phrases.map((phrase, index) => {
    const syllables = Array.isArray(phrase?.syllables) ? phrase.syllables : null;
    if (syllables === null || syllables.length === 0) {
      throw new TimingError("timing file", `phrase ${index} has no syllables`);
    }
    return {
      line: typeof phrase.line === "number" ? phrase.line : index,
      start: Number(phrase.start),
      end: Number(phrase.end),
      syllables: syllables.map((syllable, position) => {
        const start = Number(syllable?.start);
        const end = Number(syllable?.end);
        if (typeof syllable?.text !== "string" || !Number.isFinite(start) || !Number.isFinite(end)) {
          throw new TimingError("timing file", `phrase ${index}, syllable ${position} has no text or time`);
        }
        // A file written before word breaks were carried has no way to say where
        // a word starts, and guessing one glues words together; re-timing from the
        // saved answer is the only honest fix.
        if (typeof syllable.wordStart !== "boolean") {
          throw new TimingError(
            "timing file",
            `phrase ${index}, syllable ${position} has no wordStart; re-run the timing step to add it`,
          );
        }
        return {
          text: syllable.text,
          start,
          end,
          confidence: typeof syllable.confidence === "number" ? syllable.confidence : 0,
          wordStart: syllable.wordStart,
        };
      }),
    };
  });
  return {
    service: typeof document.service === "string" ? document.service : "unknown",
    ...(typeof document.model === "string" ? { model: document.model } : {}),
    language: typeof document.language === "string" ? document.language : null,
    duration,
    phrases,
    lowConfidence: typeof document.lowConfidence === "number" ? document.lowConfidence : 0,
    cost: document.cost ?? { usd: null, note: "not recorded in the file" },
  };
}
