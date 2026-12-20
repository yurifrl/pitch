/**
 * Lyric timing by a model that listens: the song's audio and the lyrics go to
 * a chat model through OpenRouter, and it answers with a start and an end for
 * every word.
 *
 * Documentation, read 2026-12-15:
 *  - audio input: https://openrouter.ai/docs/guides/overview/multimodal/audio
 *  - models that take audio: https://openrouter.ai/api/v1/models?input_modalities=audio
 *
 * Settled by the docs: `POST /api/v1/chat/completions`, `Authorization: Bearer`,
 * an `input_audio` content part holding base64 `data` and a `format`, and
 * `usage.cost` in the answer, in dollars. The default model is OpenAI's
 * `openai/gpt-6.3-astra`, the first of theirs on OpenRouter to take audio; on
 * 2026-12-15 none of theirs takes video there, and the picture carries nothing
 * a lyric's timing needs.
 *
 * The song is heard a window at a time, each window starting where the last
 * word of the one before ended, and the model is handed the words still to
 * come, numbered from the next one. That order is what keeps a repeated chorus
 * in its place: asked for the whole song at once, the model put whole lines a
 * verse away. Measured on one real song (280 words, five windows, 70 s, $0.28):
 * a median 0.09 s from the forced alignment's word starts, and where the two
 * disagreed by seconds it was on the outro's repeated lines, which the forced
 * alignment had squeezed onto one instant.
 *
 * What it is not: a pitch reader. The notes it named for a minute of the same
 * song matched the measured pitch line on 21 words of 76, so it is asked for
 * times only and the notes stay with the pitch service.
 *
 * A window's answer must be rows 0, 1, 2... with times inside the window that
 * only go forward. Anything else is refused: `timeLyrics` pairs by position,
 * and a shifted answer would put every later word on its neighbour's time.
 * Words the song ends without are left untimed, which `timeLyrics` marks as
 * not trusted rather than guessing.
 */

import { TimingError } from "./errors";
import { arrayField, numberField, record, stringField } from "./json";
import { lyricWords } from "./lyrics";
import type { AudioInput, LyricTimer, TimedWord, TimerInput, TimingResult } from "./types";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
export const OPENROUTER_MODEL = "openai/gpt-6.3-astra";

/** How much of the song the model hears at a time, in seconds. */
export const WINDOW_SECONDS = 60;
/** How many of the words still to come a window is handed: more than a minute of any song holds. */
export const WINDOW_WORDS = 160;
/** A window with no word in it moves on by its length less this, so a word across the seam is heard whole. */
const SEAM_SECONDS = 5;
/** The next window starts this long before the last word's end; and never less than this far on. */
const BACK_SECONDS = 0.2;
const MIN_ADVANCE_SECONDS = 5;
/** A time may run this far past the window's end before it is a wrong answer. */
const END_SLACK_SECONDS = 0.5;

const ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["words"],
  properties: {
    words: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["i", "start", "end"],
        properties: { i: { type: "integer" }, start: { type: "number" }, end: { type: "number" } },
      },
    },
  },
} as const;

/** A stretch of the song as its own small audio file: what one window sends. */
export type AudioCutter = (audio: AudioInput, fromSeconds: number, seconds: number, signal?: AbortSignal) => Promise<{ bytes: Uint8Array; format: string }>;

/** What the model is told about one window. The words are numbered so a skipped one shows. */
export function windowPrompt(words: readonly string[], seconds: number, language: string | undefined): string {
  return [
    `This is a ${seconds.toFixed(1)} second clip from a song${language === undefined ? "" : `, sung in the language "${language}"`}.`,
    "The lyrics continue below, numbered in the order they are sung; word 0 is the next word to be sung (it may come after an instrumental passage, or the clip may hold no singing at all).",
    "Listen to the lead voice. For each numbered word that is sung completely inside this clip, give the time in seconds from the start of the clip at which the voice starts it and the time it stops.",
    "Rules: start at word 0 and go in order without skipping; stop at the first word that is not sung completely inside the clip, and leave it and every later word out; times only go forward; a held word lasts until the voice leaves it.",
    "Do not add, merge or correct words. If the clip holds none of these words, answer with an empty list.",
    'Answer with JSON only: {"words":[{"i":0,"start":0.00,"end":0.00}, ...]}.',
    "",
    ...words.map((word, index) => `${index} ${word}`),
  ].join("\n");
}

/** One window's rows, checked: `{start,end}` per word from word 0 on, in seconds from the window's start. */
export function readWindowRows(content: string, offered: number, seconds: number): Array<{ start: number; end: number }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new TimingError("openrouter", "the model's answer is not JSON", clip(content));
  }
  const rows = arrayField(record(parsed), ["words"]);
  if (rows === null) throw new TimingError("openrouter", "the model's answer has no words[]", clip(content));
  if (rows.length > offered) {
    throw new TimingError("openrouter", `the model timed ${rows.length} words; it was given ${offered}`, clip(content));
  }
  const limit = seconds + END_SLACK_SECONDS;
  let previous = 0;
  return rows.map((row, index) => {
    const item = record(row);
    const at = numberField(item, ["i"]);
    const start = numberField(item, ["start"]);
    const end = numberField(item, ["end"]);
    if (at !== index || start === null || end === null) {
      throw new TimingError("openrouter", `words[${index}] is not {i:${index},start,end}`, clip(JSON.stringify(row)));
    }
    if (start < 0 || end < start || end > limit || start < previous) {
      throw new TimingError("openrouter", `words[${index}] has a time that cannot be: ${start} to ${end}, after ${previous}, in a clip of ${seconds.toFixed(1)} s`);
    }
    previous = start;
    return { start, end: Math.min(end, seconds) };
  });
}

/** The format name OpenRouter wants. */
function audioFormat(format: string): string {
  const name = format.toLowerCase();
  return name === "mpeg" ? "mp3" : name;
}

export function openRouterTimer(options: { apiKey: string; cut: AudioCutter; model?: string; url?: string }): LyricTimer {
  const url = options.url ?? OPENROUTER_URL;
  const model = options.model ?? OPENROUTER_MODEL;

  /** One window: the model's rows for the words it was offered, and what the call cost. */
  async function hear(input: TimerInput, from: number, seconds: number, offered: readonly string[]): Promise<{ rows: Array<{ start: number; end: number }>; cost: number | null; raw: unknown }> {
    const clipAudio = await options.cut(input.audio, from, seconds, input.signal);
    const body = {
      model,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: windowPrompt(offered, seconds, input.language) },
            { type: "input_audio", input_audio: { data: Buffer.from(clipAudio.bytes).toString("base64"), format: audioFormat(clipAudio.format) } },
          ],
        },
      ],
      response_format: { type: "json_schema", json_schema: { name: "word_times", strict: true, schema: ANSWER_SCHEMA } },
    };
    const response = await input.fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new TimingError("openrouter", `HTTP ${response.status} ${response.statusText}`, clip(text), response.status);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new TimingError("openrouter", "response is not JSON", clip(text));
    }
    const answer = record(raw);
    // A failure inside a 200: the provider refused or broke after OpenRouter accepted the call.
    const failure = record(answer?.["error"]);
    if (failure !== null) {
      throw new TimingError("openrouter", stringField(failure, ["message"]) ?? "the model failed", clip(text), numberField(failure, ["code"]));
    }
    const message = record(record(arrayField(answer, ["choices"])?.[0])?.["message"]);
    const content = stringField(message, ["content"]);
    if (content === null) throw new TimingError("openrouter", "the model gave no answer", clip(text));
    return { rows: readWindowRows(content, offered.length, seconds), cost: numberField(record(answer?.["usage"]), ["cost"]), raw };
  }

  return {
    name: "openrouter",
    model,
    async time(input: TimerInput): Promise<TimingResult> {
      const words = lyricWords(input.lyrics).map((word) => word.text);
      if (words.length === 0) throw new TimingError("openrouter", "the lyrics have no word to time");

      const timed: TimedWord[] = [];
      const raw: unknown[] = [];
      let cost: number | null = 0;
      let from = 0;
      input.log?.(`openrouter: ${model} timing ${words.length} words over ${input.durationSeconds.toFixed(1)}s of audio`);
      while (timed.length < words.length && from < input.durationSeconds - 1) {
        const seconds = Math.min(WINDOW_SECONDS, input.durationSeconds - from);
        const offered = words.slice(timed.length, timed.length + WINDOW_WORDS);
        const heard = await hear(input, from, seconds, offered);
        raw.push(heard.raw);
        cost = cost === null || heard.cost === null ? null : cost + heard.cost;
        input.log?.(`openrouter: ${from.toFixed(1)}s +${seconds.toFixed(0)}s, ${heard.rows.length} words`);
        const last = heard.rows.at(-1);
        if (last === undefined) {
          from += Math.max(MIN_ADVANCE_SECONDS, seconds - SEAM_SECONDS);
          continue;
        }
        for (const row of heard.rows) {
          timed.push({ text: words[timed.length]!, start: from + row.start, end: Math.min(from + row.end, input.durationSeconds) });
        }
        from += Math.max(MIN_ADVANCE_SECONDS, last.end - BACK_SECONDS);
      }
      if (timed.length === 0) throw new TimingError("openrouter", "the model heard none of the lyrics in the song");

      return {
        service: "openrouter",
        model,
        language: input.language ?? null,
        words: timed,
        costUsd: cost,
        costNote: cost === null ? "OpenRouter reported no cost for a call" : `as OpenRouter reported it, over ${raw.length} calls`,
        raw,
      };
    },
  };
}

function clip(body: string): string {
  return body.length > 2000 ? `${body.slice(0, 2000)}…` : body;
}
