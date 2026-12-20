/**
 * ElevenLabs forced alignment: the audio and the exact lyrics in, a time per
 * character out.
 *
 * Documentation, read 2026-12-11:
 *  - capability: https://elevenlabs.io/docs/overview/capabilities/forced-alignment
 *  - endpoint:   https://elevenlabs.io/docs/api-reference/forced-alignment/create
 *  - auth:       https://elevenlabs.io/docs/api-reference/authentication
 *  - price:      https://elevenlabs.io/pricing/api (speech to text only; forced
 *                alignment has no published rate of its own)
 *
 * Settled by the docs: `POST /v1/forced-alignment`, `xi-api-key` header,
 * `multipart/form-data` with exactly two parts (`file` binary, `text` plain
 * string), response `{characters:[{text,start,end}], words:[{text,start,end,
 * loss}], loss}` with times in seconds, and 422 `{detail:[{loc,msg,type}]}` on a
 * bad request.
 *
 * Not settled: the price (hence the estimate), whether a sung line really aligns
 * like speech, and what a text/audio mismatch returns — the last two are
 * answered by the owner's ear over the click track, not by code.
 */

import { TimingError } from "./errors";
import { arrayField, numberField, record, stringField } from "./json";
import { elevenLabsCost } from "./prices";
import {
  audioName,
  readAudio,
  type LyricTimer,
  type TimerInput,
  type TimedCharacter,
  type TimedWord,
  type TimingResult,
} from "./types";

export const ELEVENLABS_URL = "https://api.elevenlabs.io/v1/forced-alignment";

/** The alignment itself, without the call that got it. */
export interface ElevenLabsAlignment {
  words: TimedWord[];
  characters: TimedCharacter[];
}

/** Everything an offline run needs from a live one. */
export interface SavedElevenLabs {
  service: "elevenlabs";
  model: "forced-alignment";
  language: string | null;
  durationSeconds: number;
  response: unknown;
}

/**
 * Read a forced-alignment response.
 *
 * Characters are required: they are the only thing that times a syllable
 * properly, and a response without them means something other than this
 * endpoint answered. The message carries the raw body, because the error is not
 * one the docs describe.
 */
export function readElevenLabsResponse(body: string): { alignment: ElevenLabsAlignment; raw: unknown } {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw new TimingError("elevenlabs", "response is not JSON", clip(body));
  }
  return { alignment: alignmentOf(raw, body), raw };
}

/** The alignment inside an already-parsed response. `body` is only for errors. */
export function alignmentOf(raw: unknown, body: string): ElevenLabsAlignment {
  const object = record(raw);
  if (object === null) throw new TimingError("elevenlabs", "response is not a JSON object", clip(body));

  const characters = (arrayField(object, ["characters"]) ?? []).map((item, index) =>
    timedRow(item, "characters", index, body),
  );
  const words = (arrayField(object, ["words"]) ?? []).map((item, index) => timedRow(item, "words", index, body));
  if (characters.length === 0) {
    throw new TimingError("elevenlabs", "response has no characters; expected characters[] with a time each", clip(body));
  }
  return { words, characters };
}

/** One `{text,start,end}` row of the response; `field` names it in the error. */
function timedRow(value: unknown, field: string, index: number, body: string): TimedCharacter {
  const item = record(value);
  const text = stringField(item, ["text"]);
  const start = numberField(item, ["start"]);
  const end = numberField(item, ["end"]);
  if (text === null || start === null || end === null) {
    throw new TimingError("elevenlabs", `${field}[${index}] has no text, start or end`, clip(body));
  }
  return { text, start, end };
}

/** The saved document for a finished run, which is also what `--from` reads. */
export function savedElevenLabs(
  language: string | null,
  durationSeconds: number,
  response: unknown,
): SavedElevenLabs {
  return { service: "elevenlabs", model: "forced-alignment", language, durationSeconds, response };
}

/** One alignment result, priced from the audio's length. */
export function elevenLabsTiming(
  saved: SavedElevenLabs,
  options: { language: string | null; durationSeconds: number },
): TimingResult {
  const alignment = alignmentOf(saved.response, "");
  const cost = elevenLabsCost(options.durationSeconds);
  return {
    service: "elevenlabs",
    model: "forced-alignment",
    language: saved.language ?? options.language,
    words: alignment.words,
    characters: alignment.characters,
    costUsd: cost.usd,
    costNote: cost.note,
    raw: saved,
  };
}

/** The forced-alignment timer, behind the interface the command uses. */
export function elevenLabsTimer(options: { apiKey: string; url?: string }): LyricTimer {
  const url = options.url ?? ELEVENLABS_URL;
  return {
    name: "elevenlabs",
    model: "forced-alignment",
    async time(input: TimerInput): Promise<TimingResult> {
      const bytes = await readAudio(input.audio);
      const form = new FormData();
      form.set("file", new Blob([bytes]), audioName(input.audio));
      // The docs are explicit: the text is a plain string, never JSON-wrapped.
      form.set("text", input.lyrics);

      input.log?.(`elevenlabs: aligning ${input.durationSeconds.toFixed(1)}s of audio`);
      const response = await input.fetch(url, {
        method: "POST",
        headers: { "xi-api-key": options.apiKey },
        body: form,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      const body = await response.text();
      if (!response.ok) {
        throw new TimingError("elevenlabs", `HTTP ${response.status} ${response.statusText}`, describeBody(body), response.status);
      }
      const { raw } = readElevenLabsResponse(body);
      const saved = savedElevenLabs(input.language ?? null, input.durationSeconds, raw);
      return elevenLabsTiming(saved, {
        language: input.language ?? null,
        durationSeconds: input.durationSeconds,
      });
    },
  };
}

/** A 422 body is `{detail:[{loc,msg,type}]}`; anything else is shown as it came. */
function describeBody(body: string): string {
  try {
    const detail = record(JSON.parse(body))?.["detail"];
    if (Array.isArray(detail)) {
      const lines = detail.map((entry) => {
        const item = record(entry);
        const location = arrayField(item, ["loc"])?.join(".") ?? "";
        return `${location}: ${stringField(item, ["msg"]) ?? JSON.stringify(entry)}`;
      });
      return `${lines.join("\n")}\n${clip(body)}`;
    }
  } catch {
    // Not JSON: the raw body is the message.
  }
  return clip(body);
}

function clip(body: string): string {
  return body.length > 4000 ? `${body.slice(0, 4000)}…` : body;
}
