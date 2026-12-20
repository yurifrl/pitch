import { describe, expect, test } from "bun:test";
import { TimingError } from "../src/timing/errors";
import { ELEVENLABS_URL, elevenLabsTimer, readElevenLabsResponse } from "../src/timing/elevenlabs";
import type { FetchLike } from "../src/timing/types";

/** A forced-alignment body the way the endpoint documents it. */
const elevenLabsBody = {
  characters: [
    { text: "o", start: 1.0, end: 1.1 },
    { text: "i", start: 1.1, end: 1.2 },
  ],
  words: [{ text: "oi", start: 1.0, end: 1.2, loss: 0.1 }],
  loss: 0.1,
};

describe("readElevenLabsResponse", () => {
  test("reads the characters and the words", () => {
    const { alignment } = readElevenLabsResponse(JSON.stringify(elevenLabsBody));
    expect(alignment.characters.map((character) => character.text)).toEqual(["o", "i"]);
    expect(alignment.words).toEqual([{ text: "oi", start: 1, end: 1.2 }]);
  });

  test("refuses a response with no characters, and says what it got", () => {
    const body = JSON.stringify({ words: [] });
    expect(() => readElevenLabsResponse(body)).toThrow(TimingError);
    expect(() => readElevenLabsResponse(body)).toThrow(/no characters/);
  });

  test("refuses a body that is not JSON", () => {
    expect(() => readElevenLabsResponse("<html>nope</html>")).toThrow(/not JSON/);
  });

  test("a row whose text is a number is refused, not turned into a word", () => {
    // A number is not a word anybody sang; reading it as "42" would put a
    // syllable in the chart that the lyrics never had.
    const body = JSON.stringify({
      characters: [{ text: 42, start: 1.0, end: 1.1 }],
      words: [],
    });
    expect(() => readElevenLabsResponse(body)).toThrow(/no text, start or end/);
  });
});

describe("elevenLabsTimer", () => {
  test("uploads the audio and the lyrics as form fields and prices the audio", async () => {
    let seen: { url: string; init: RequestInit | undefined } | null = null;
    const fetchStub: FetchLike = async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify(elevenLabsBody), { status: 200 });
    };
    const timer = elevenLabsTimer({ apiKey: "secret-key" });
    const result = await timer.time({
      audio: { bytes: new Uint8Array([1, 2, 3]), format: "mp3" },
      lyrics: "oi",
      durationSeconds: 120,
      language: "pt",
      fetch: fetchStub,
    });

    expect(seen!.url).toBe(ELEVENLABS_URL);
    expect(seen!.init!.method).toBe("POST");
    const headers = seen!.init!.headers as Record<string, string>;
    expect(headers["xi-api-key"]).toBe("secret-key");
    const form = seen!.init!.body as FormData;
    expect(form.get("text")).toBe("oi");
    expect(form.has("file")).toBe(true);

    expect(result.words).toEqual([{ text: "oi", start: 1, end: 1.2 }]);
    // $0.20 an hour over two minutes.
    expect(result.costUsd).toBeCloseTo(0.2 * (120 / 3600), 6);
    // The response is kept whole, wrapped so `--from` can rebuild from it.
    const raw = result.raw;
    if (typeof raw !== "object" || raw === null || !("response" in raw)) {
      throw new Error("the timer did not keep the service's response");
    }
    expect(raw.response).toEqual(elevenLabsBody);
  });

  test("surfaces the documented 422 detail list", async () => {
    const fetchStub: FetchLike = async () =>
      new Response(
        JSON.stringify({
          detail: [{ loc: ["body", "text"], msg: "field required", type: "value_error" }],
        }),
        { status: 422 },
      );
    const timer = elevenLabsTimer({ apiKey: "secret-key" });
    const error = await timer
      .time({
        audio: { bytes: new Uint8Array([1]), format: "mp3" },
        lyrics: "oi",
        durationSeconds: 1,
        fetch: fetchStub,
      })
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(TimingError);
    expect((error as Error).message).toMatch(/422/);
    expect((error as Error).message).toMatch(/field required/);
    // The key never leaves the process.
    expect((error as Error).message).not.toContain("secret-key");
  });
});
