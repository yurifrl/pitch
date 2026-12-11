/**
 * OpenRouter speech to text: audio in, a time per word out.
 *
 * Documentation read on 2026-12-11:
 *  - guide: https://openrouter.ai/docs/guides/overview/multimodal/stt.md
 *  - endpoint: https://openrouter.ai/docs/api/api-reference/stt/create-transcription.md
 *  - model list: https://openrouter.ai/api/v1/audio/transcriptions/models
 *
 * Confirmed there: `POST /api/v1/audio/transcriptions`, `Authorization: Bearer`,
 * audio as base64 inside `input_audio`, `timestamp_granularities: ["word"]` (only
 * with `response_format: "verbose_json"`, and no character granularity exists),
 * a 25 MB request cap, an upstream 60 s timeout, and `usage.cost` in USD.
 *
 * Left open by the docs, and handled here so a surprise is a message and not a
 * silent wrong time: what a `words[]` entry looks like when a provider omits
 * `confidence`, whether `language` comes back, and whether a provider prices per
 * second or per request. Those live in `readOpenRouterResponse` and
 * `readUsageCost`, which fail with the raw body rather than guess.
 *
 * A song does not fit one request, so it goes out in overlapping pieces
 * (`chunks.ts`); this module cuts nothing itself — the caller passes a cutter,
 * because shelling out to ffmpeg is the script layer's job.
 */
import { mergeChunkWords, planChunks, type Chunk, type ChunkWords } from "./chunks";
import { TimingError } from "./errors";
import { arrayField, numberField, record, stringField } from "./json";
import type { AudioInput, LyricTimer, TimedWord, TimingResult } from "./types";
import { openRouterCost } from "./prices";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/audio/transcriptions";

/**
 * The cheapest model that returns word timestamps, read from the price table on
 * the day this was written: $0.0000075 per second of audio, so about $0.002 for
 * a four-minute song. It is the large Whisper — the turbo variants make more
 * mistakes on singing, which is what this test exists to measure.
 */
export const DEFAULT_MODEL = "openai/whisper-large-v3";

/** The documented cap on one request body, before base64 inflation is counted. */
export const MAX_PIECE_BYTES = 25 * 1024 * 1024;

/** Bytes of audio for one piece, and the format they are in. */
export interface PieceAudio {
  bytes: Uint8Array;
  /** A container name the endpoint accepts, e.g. "mp3" or "flac". */
  format: string;
}

/** How the caller cuts audio; the script layer backs this with ffmpeg. */
export interface PieceCutter {
  cut(audio: AudioInput, start: number, end: number): Promise<PieceAudio>;
}

/** One request's answer: the words as the service timed them, and its bill. */
export interface PieceResponse {
  text: string;
  language: string | null;
  words: TimedWord[];
  costUsd: number | null;
  raw: unknown;
}

export interface OpenRouterOptions {
  apiKey: string;
  model?: string;
  pieceSeconds?: number;
  overlapSeconds?: number;
  cutter: PieceCutter;
}

/** The request body the endpoint documents. */
export function openRouterBody(model: string, audio: PieceAudio, language: string | undefined): Record<string, unknown> {
  const data = Buffer.from(audio.bytes).toString("base64");
  return {
    model,
    input_audio: { data, format: audio.format },
    ...(language === undefined ? {} : { language }),
    response_format: "verbose_json",
    timestamp_granularities: ["word"],
  };
}

/** A body larger than the cap would be refused by the endpoint; say so first. */
function checkSize(bytes: number): void {
  if (bytes > MAX_PIECE_BYTES) {
    throw new TimingError(
      "openrouter",
      `one piece is ${(bytes / 1024 / 1024).toFixed(1)} MB, over the documented ${MAX_PIECE_BYTES / 1024 / 1024} MB request cap: lower --piece-seconds`,
    );
  }
}

/** Cut the body for an error message: enough to see the complaint. */
function clip(body: string): string {
  return body.length <= 4000 ? body : `${body.slice(0, 4000)}…`;
}

/**
 * `usage.cost`, or null when the response does not carry one.
 *
 * The docs publish the field but not every provider fills it, and a provider
 * that bills per request still reports the same field, so this is only ever a
 * reading of what was reported — never an estimate.
 */
export function readUsageCost(value: unknown): number | null {
  const usage = record(record(value)?.usage);
  if (usage === null) return null;
  const cost = numberField(usage, ["cost"]);
  return cost === null ? null : cost;
}

/**
 * Turn a documented response into words.
 *
 * A `words[]` entry is `{word, start, end}` with an optional `confidence`. A
 * response without `words` is not a failure of this program's parsing — it is a
 * model that ignored `timestamp_granularities` — so the message says which model
 * and shows the body.
 */
export function readOpenRouterResponse(body: string, model: string): PieceResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new TimingError("openrouter", `response is not JSON (model ${model})`, clip(body));
  }
  const object = record(parsed);
  if (object === null) throw new TimingError("openrouter", "response is not a JSON object", clip(body));

  const rows = arrayField(object, ["words"]);
  if (rows === null) {
    throw new TimingError(
      "openrouter",
      `${model} returned no word timestamps; it may not support timestamp_granularities=["word"]`,
      clip(body),
    );
  }

  const words: TimedWord[] = [];
  for (const [index, row] of rows.entries()) {
    const entry = record(row);
    const text = stringField(entry, ["word", "text"]);
    const start = numberField(entry, ["start"]);
    const end = numberField(entry, ["end"]);
    if (entry === null || text === null || start === null || end === null) {
      throw new TimingError("openrouter", `words[${index}] has no word, start or end`, clip(body));
    }
    const confidence = numberField(entry, ["confidence"]);
    // `type` is documented as `word` or `audio_event`; an event is not a lyric.
    const kind = stringField(entry, ["type"]);
    if (kind !== null && kind !== "word") continue;
    const clean = text.trim();
    if (clean === "") continue;
    words.push(confidence === null ? { text: clean, start, end } : { text: clean, start, end, confidence });
  }

  return {
    text: stringField(object, ["text"]) ?? "",
    language: stringField(object, ["language"]),
    words,
    costUsd: readUsageCost(parsed),
    raw: parsed,
  };
}

/** One piece of a song, as it is saved to `<service>.raw.json` and re-read by `--from`. */
export interface SavedPiece {
  chunk: Chunk;
  format: string;
  response: PieceResponse;
}

/** Everything an offline run needs from a live one. */
export interface SavedOpenRouter {
  service: "openrouter";
  model: string;
  language: string | null;
  durationSeconds: number;
  pieces: SavedPiece[];
}

/** The saved document for a finished run. */
export function savedOpenRouter(
  model: string,
  language: string | null,
  durationSeconds: number,
  pieces: readonly SavedPiece[],
): SavedOpenRouter {
  return { service: "openrouter", model, language, durationSeconds, pieces: [...pieces] };
}

/** Fold the pieces onto the song's timeline. */
export function openRouterTiming(
  saved: SavedOpenRouter,
  options: { language: string | null; durationSeconds: number },
): TimingResult {
  const pieces: ChunkWords[] = saved.pieces.map((piece) => ({ chunk: piece.chunk, words: piece.response.words }));
  const words = mergeChunkWords(pieces);
  const costs = saved.pieces.map((piece) => piece.response.costUsd);
  const billed = costs.every((cost) => cost !== null);
  const total = billed ? costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) : null;
  const estimate = openRouterCost(saved.durationSeconds, saved.model);

  return {
    service: "openrouter",
    model: saved.model,
    language: saved.language ?? options.language,
    words,
    costUsd: total ?? estimate?.usd ?? null,
    costNote:
      total !== null
        ? `summed from usage.cost over ${saved.pieces.length} request(s)`
        : (estimate?.note ?? "no usage.cost in the responses and no published price for this model"),
    raw: saved,
  };
}

/** Post one piece and read the answer. Non-200 bodies are shown whole. */
async function timePiece(
  options: OpenRouterOptions,
  model: string,
  audio: AudioInput,
  chunk: Chunk,
  language: string | undefined,
  fetchImpl: typeof fetch,
): Promise<SavedPiece> {
  const piece = await options.cutter.cut(audio, chunk.start, chunk.end);
  checkSize(piece.bytes.length);
  const body = openRouterBody(model, piece, language);
  const response = await fetchImpl(OPENROUTER_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new TimingError("openrouter", `${response.status} ${response.statusText}`, clip(text));
  }
  return { chunk, format: piece.format, response: readOpenRouterResponse(text, model) };
}

/** The OpenRouter stage, as the command and the app both use it. */
export function openRouterTimer(options: OpenRouterOptions): LyricTimer {
  const model = options.model ?? DEFAULT_MODEL;
  return {
    name: "openrouter",
    model,
    async time(input): Promise<TimingResult> {
      const chunks = planChunks(input.durationSeconds, options.pieceSeconds, options.overlapSeconds);
      if (chunks.length === 0) throw new TimingError("openrouter", "the song has no length to cut");
      const fetchImpl = input.fetch as unknown as typeof fetch;
      const pieces: SavedPiece[] = [];
      for (const chunk of chunks) {
        input.log?.(
          `piece ${chunk.index + 1}/${chunks.length}: ${chunk.start.toFixed(1)}s to ${chunk.end.toFixed(1)}s`,
        );
        pieces.push(await timePiece(options, model, input.audio, chunk, input.language, fetchImpl));
      }
      const reported = pieces.find((piece) => piece.response.language !== null)?.response.language ?? null;
      const saved = savedOpenRouter(model, reported, input.durationSeconds, pieces);
      return openRouterTiming(saved, { language: input.language ?? null, durationSeconds: input.durationSeconds });
    },
  };
}
