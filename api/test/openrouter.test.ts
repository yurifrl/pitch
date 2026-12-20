import { describe, expect, test } from "bun:test";
import { TimingError } from "../src/timing/errors";
import { timeLyrics } from "../src/timing/lyrics";
import { WINDOW_SECONDS, openRouterTimer, readWindowRows, windowPrompt, type AudioCutter } from "../src/timing/openrouter";
import type { FetchLike } from "../src/timing/types";

const KEY = "sk-or-not-to-be-logged";

/** A cutter that records what it was asked for and returns a few bytes. */
function cutter(): { cut: AudioCutter; asked: Array<[number, number]> } {
  const asked: Array<[number, number]> = [];
  return { asked, cut: async (_audio, from, seconds) => (asked.push([from, seconds]), { bytes: new Uint8Array([1, 2, 3]), format: "mp3" }) };
}

/** An OpenRouter that answers each call with the next list of rows. */
function router(answers: Array<Array<[number, number]>>): { fetch: FetchLike; calls: Array<{ url: string; auth: string | null; body: any }> } {
  const calls: Array<{ url: string; auth: string | null; body: any }> = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
      const rows = answers[calls.length - 1] ?? [];
      const content = JSON.stringify({ words: rows.map(([start, end], i) => ({ i, start, end })) });
      return Response.json({ choices: [{ message: { content } }], usage: { cost: 0.05 } });
    },
  };
}

const input = (fetch: FetchLike, lyrics: string, durationSeconds: number) => ({
  audio: { path: "/songs/j1/audio.m4a" },
  lyrics,
  language: "en",
  durationSeconds,
  fetch,
});

describe("readWindowRows", () => {
  test("reads rows 0, 1, 2 in order", () => {
    expect(readWindowRows('{"words":[{"i":0,"start":1,"end":2},{"i":1,"start":2,"end":3.5}]}', 5, 60)).toEqual([
      { start: 1, end: 2 },
      { start: 2, end: 3.5 },
    ]);
    expect(readWindowRows('{"words":[]}', 5, 60)).toEqual([]);
  });

  test("refuses an answer that could put a word on its neighbour's time", () => {
    const refuse = (content: string) => expect(() => readWindowRows(content, 2, 60)).toThrow(TimingError);
    refuse("not json");
    refuse('{"lines":[]}');
    refuse('{"words":[{"i":1,"start":1,"end":2}]}'); // skipped word 0
    refuse('{"words":[{"i":0,"start":3,"end":2}]}'); // ends before it starts
    refuse('{"words":[{"i":0,"start":5,"end":6},{"i":1,"start":4,"end":7}]}'); // goes back
    refuse('{"words":[{"i":0,"start":58,"end":75}]}'); // past the clip
    refuse('{"words":[{"i":0,"start":1,"end":2},{"i":1,"start":2,"end":3},{"i":2,"start":3,"end":4}]}'); // more than offered
  });
});

describe("openRouterTimer", () => {
  test("hears the song a window at a time, each starting where the last word ended", async () => {
    const { cut, asked } = cutter();
    const far = router([
      [
        [10, 11],
        [11, 12.5],
      ],
      [
        [3, 4],
        [4, 6],
      ],
    ]);
    const result = await openRouterTimer({ apiKey: KEY, cut }).time(input(far.fetch, "one two\nthree four", 100));

    expect(result.service).toBe("openrouter");
    expect(result.words).toEqual([
      { text: "one", start: 10, end: 11 },
      { text: "two", start: 11, end: 12.5 },
      { text: "three", start: 15.3, end: 16.3 },
      { text: "four", start: 16.3, end: 18.3 },
    ]);
    // The second window starts just before the end of "two", and is offered only what is left.
    expect(asked).toEqual([
      [0, WINDOW_SECONDS],
      [12.3, WINDOW_SECONDS],
    ]);
    expect(far.calls[1]!.body.messages[0].content[0].text).toContain("0 three\n1 four");
    expect(far.calls[1]!.body.messages[0].content[0].text).not.toContain("0 one");
    expect(result.costUsd).toBeCloseTo(0.1, 6);
  });

  test("the key goes to OpenRouter as a bearer token, with the audio as base64 mp3", async () => {
    const { cut } = cutter();
    const far = router([[[1, 2]]]);
    await openRouterTimer({ apiKey: KEY, cut, model: "some/model" }).time(input(far.fetch, "la", 30));
    const call = far.calls[0]!;
    expect(call.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(call.auth).toBe(`Bearer ${KEY}`);
    expect(call.body.model).toBe("some/model");
    expect(call.body.messages[0].content[1]).toEqual({ type: "input_audio", input_audio: { data: "AQID", format: "mp3" } });
    expect(JSON.stringify(call.body)).not.toContain(KEY);
  });

  test("a window with no singing moves on, and words the song ends without stay untimed", async () => {
    const { cut, asked } = cutter();
    const far = router([[], [[2, 3]], []]);
    const result = await openRouterTimer({ apiKey: KEY, cut }).time(input(far.fetch, "one two", 130));
    expect(asked[1]).toEqual([WINDOW_SECONDS - 5, WINDOW_SECONDS]);
    expect(result.words).toEqual([{ text: "one", start: 57, end: 58 }]);

    // The untimed word is spread into what is left and marked as not trusted.
    const timed = timeLyrics(result, "one two", { language: "en", durationSeconds: 130 });
    const syllables = timed.phrases.flatMap((phrase) => phrase.syllables);
    expect(syllables.map((syllable) => syllable.confidence)).toEqual([1, 0]);
  });

  test("a refusal, a failure inside a 200 and a song with no word heard are all TimingErrors from openrouter", async () => {
    const { cut } = cutter();
    const failing = (fetch: FetchLike) => openRouterTimer({ apiKey: KEY, cut }).time(input(fetch, "la", 30)).catch((error: unknown) => error);

    const refused = (await failing(async () => new Response('{"error":{"message":"No auth"}}', { status: 401, statusText: "Unauthorized" }))) as TimingError;
    expect(refused).toBeInstanceOf(TimingError);
    expect(refused.source).toBe("openrouter");
    expect(refused.status).toBe(401);
    expect(refused.message).not.toContain(KEY);

    const inside = (await failing(async () => Response.json({ error: { message: "provider overloaded", code: 529 } }))) as TimingError;
    expect(inside.message).toContain("provider overloaded");

    const silent = (await failing(router([[]]).fetch)) as TimingError;
    expect(silent.message).toContain("heard none of the lyrics");
  });
});

describe("windowPrompt", () => {
  test("numbers the words from 0 and names the language", () => {
    const prompt = windowPrompt(["Olá", "mundo"], 42, "pt");
    expect(prompt).toContain("42.0 second clip");
    expect(prompt).toContain('"pt"');
    expect(prompt.endsWith("0 Olá\n1 mundo")).toBe(true);
  });
});
