/**
 * The cheap-model check: a 45 second window of the song, its metadata and the
 * chosen lyrics go to a listening model, which answers match, mismatch or
 * unsure. The model hears audio only through the injected cutter and fetch.
 */

import { OPENROUTER_MODEL, OpenRouterError, openRouterChat } from "../openrouter/client";
import { record, stringField } from "../timing/json";
import type { AudioCutter } from "../timing/openrouter";
import type { FetchLike } from "../timing/types";

export type LyricsVerdict = "match" | "mismatch" | "unsure";

export interface LyricsCheckResult {
  readonly verdict: LyricsVerdict;
  readonly reason: string;
  readonly model: string;
  readonly costUsd: number | null;
}

export interface LyricsChecker {
  readonly model: string;
  check(input: {
    readonly audioPath: string;
    readonly song: { readonly title: string; readonly artist?: string; readonly durationSeconds: number };
    readonly lyrics: string;
    readonly language?: string;
    readonly signal: AbortSignal;
    readonly fetch: FetchLike;
    readonly log: (line: string) => void;
  }): Promise<LyricsCheckResult>;
}

export class LyricsCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LyricsCheckError";
  }
}

export interface LyricsCheckerOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly cutter: AudioCutter;
  readonly maxLyricsChars?: number;
  readonly fetch?: FetchLike;
  readonly url?: string;
}

const WINDOW_SECONDS = 45;
const DEFAULT_MAX_LYRICS_CHARS = 8000;

const ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "reason"],
  properties: {
    verdict: { type: "string", enum: ["match", "mismatch", "unsure"] },
    reason: { type: "string", maxLength: 240 },
  },
} as const;

function audioFormat(format: string): string {
  const name = format.toLowerCase();
  return name === "mpeg" ? "mp3" : name;
}

function promptFor(input: {
  song: { title: string; artist?: string; durationSeconds: number };
  lyrics: string;
  language?: string;
}): string {
  return [
    "Decide whether these lyrics belong to the song in this audio excerpt.",
    'Return "match" when the excerpt and the lyrics clearly fit the same song, language and verses; "mismatch" when they are clearly another song, wrong language or wrong lyrics; "unsure" when the excerpt does not contain enough words to tell.',
    'Never guess "mismatch" only because the excerpt omits later verses.',
    "",
    `Title: ${input.song.title}`,
    `Artist: ${input.song.artist ?? "(unknown)"}`,
    `Duration: ${Math.round(input.song.durationSeconds)} seconds`,
    `Language: ${input.language ?? "(unknown)"}`,
    "Lyrics:",
    input.lyrics,
  ].join("\n");
}

export function createLyricsChecker(options: LyricsCheckerOptions): LyricsChecker {
  const model = options.model ?? OPENROUTER_MODEL;
  const maxLyricsChars = options.maxLyricsChars ?? DEFAULT_MAX_LYRICS_CHARS;
  return {
    model,
    async check(input) {
      const duration = Math.max(0, input.song.durationSeconds);
      const seconds = Math.min(WINDOW_SECONDS, duration);
      const start = duration <= WINDOW_SECONDS ? 0 : Math.min(duration - WINDOW_SECONDS, duration * 0.3);
      const clipAudio = await options.cutter({ path: input.audioPath }, start, seconds, input.signal);
      const truncated = input.lyrics.length > maxLyricsChars;
      const lyrics = truncated ? `${input.lyrics.slice(0, maxLyricsChars)}\n[truncated]` : input.lyrics;
      let answer;
      try {
        answer = await openRouterChat({
          apiKey: options.apiKey,
          model,
          ...(options.url === undefined ? {} : { url: options.url }),
          fetch: options.fetch ?? input.fetch,
          signal: input.signal,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: promptFor({ ...input, lyrics }) },
                { type: "input_audio", input_audio: { data: Buffer.from(clipAudio.bytes).toString("base64"), format: audioFormat(clipAudio.format) } },
              ],
            },
          ],
          responseFormat: { type: "json_schema", json_schema: { name: "lyrics_check", strict: true, schema: ANSWER_SCHEMA } },
          maxTokens: 200,
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        if (error instanceof OpenRouterError) throw new LyricsCheckError(error.message);
        throw new LyricsCheckError(error instanceof Error ? error.message : String(error));
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(answer.content);
      } catch {
        throw new LyricsCheckError("the model's answer was not JSON");
      }
      const object = record(parsed);
      const verdict = stringField(object, ["verdict"]);
      const reason = stringField(object, ["reason"]);
      if (verdict !== "match" && verdict !== "mismatch" && verdict !== "unsure") {
        throw new LyricsCheckError("the model gave no valid verdict");
      }
      if (reason === null || reason.trim() === "") throw new LyricsCheckError("the model gave no reason");
      return {
        verdict,
        reason: reason.trim().slice(0, 240),
        model,
        costUsd: answer.costUsd,
      };
    },
  };
}
