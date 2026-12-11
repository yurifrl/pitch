import { describe, expect, test } from "bun:test";
import { TimingError } from "../timing/errors";
import { ELEVENLABS_URL, elevenLabsTimer, readElevenLabsResponse } from "../timing/elevenlabs";
import { DEFAULT_MODEL, OPENROUTER_URL, openRouterTimer } from "../timing/openrouter";
import type { FetchLike } from "../timing/types";

/** A forced-alignment body the way the endpoint documents it. */
const elevenLabsBody = {
  characters: [
    { text: "o", start: 1.0, end: 1.1 },
    { text: "i", start: 1.1, end: 1.2 },
  ],
  words: [{ text: "oi", start: 1.0, end: 1.2, loss: 0.1 }],
  loss: 0.1,
};

/** What `POST /v1/audio/transcriptions` answers, abridged to what is read. */
const openRouterBody = {
  text: "oi tudo bem",
  language: "pt",
  words: [
    { word: "oi", start: 1.0, end: 1.4, confidence: 0.9 },
    { word: "tudo", start: 1.5, end: 1.8 },
    { word: "bem", start: 1.9, end: 2.4 },
  ],
  usage: { seconds: 2.4, cost: 0.00042 },
};

/** Everything the cutter would have produced, without touching ffmpeg. */
const cutter = {
  cut: async () => ({ bytes: new Uint8Array([1, 2, 3]), format: "wav" }),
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

describe("openRouterTimer", () => {
  test("sends one request per piece and sums what it was billed", async () => {
    const urls: string[] = [];
    // Each piece hears only what is in its own window, the way a real service
    // does: local times, shifted onto the song by the fold.
    const wordsByCall = [
      [{ word: "oi", start: 1, end: 1.5 }],
      [{ word: "tudo", start: 30, end: 30.5 }],
      [{ word: "bem", start: 10, end: 10.5 }],
    ];
    const fetchStub: FetchLike = async (url) => {
      const words = wordsByCall[urls.length] ?? [];
      urls.push(url);
      return new Response(
        JSON.stringify({ text: "", language: "pt", words, usage: { cost: 0.00042 } }),
        { status: 200 },
      );
    };
    const timer = openRouterTimer({ apiKey: "secret-key", cutter });

    const result = await timer.time({
      audio: { bytes: new Uint8Array([1, 2, 3]), format: "mp3" },
      lyrics: "oi tudo bem",
      durationSeconds: 150,
      fetch: fetchStub,
    });

    // 150 s in 60 s pieces with a 2 s overlap: three requests.
    expect(urls).toEqual([OPENROUTER_URL, OPENROUTER_URL, OPENROUTER_URL]);
    expect(result.model).toBe(DEFAULT_MODEL);
    expect(result.costUsd).toBeCloseTo(0.00042 * 3, 8);
    expect(result.costNote).toMatch(/usage\.cost/);
    // Each piece is folded onto the song's own timeline, so the times are global.
    expect(result.words).toEqual([
      { text: "oi", start: 1, end: 1.5 },
      { text: "tudo", start: 88, end: 88.5 },
      { text: "bem", start: 126, end: 126.5 },
    ]);
    expect(result.language).toBe("pt");
  });

  test("refuses a response with no word times and names the model", async () => {
    const fetchStub: FetchLike = async () =>
      new Response(JSON.stringify({ text: "oi tudo bem", usage: { cost: 0.001 } }), { status: 200 });
    const timer = openRouterTimer({ apiKey: "secret-key", cutter });
    const error = await timer
      .time({
        audio: { bytes: new Uint8Array([1]), format: "mp3" },
        lyrics: "oi",
        durationSeconds: 10,
        fetch: fetchStub,
      })
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(TimingError);
    expect((error as Error).message).toContain(DEFAULT_MODEL);
    expect((error as Error).message).toMatch(/timestamp_granularities/);
  });

  test("keeps only the words, not the sound events", async () => {
    const fetchStub: FetchLike = async () =>
      new Response(
        JSON.stringify({
          text: "[risos] oi",
          words: [
            { word: "[risos]", start: 0, end: 0.4, type: "audio_event" },
            { word: "oi", start: 0.4, end: 1, type: "word" },
          ],
        }),
        { status: 200 },
      );
    const timer = openRouterTimer({ apiKey: "secret-key", cutter });
    const result = await timer.time({
      audio: { bytes: new Uint8Array([1]), format: "mp3" },
      lyrics: "oi",
      durationSeconds: 10,
      fetch: fetchStub,
    });
    expect(result.words).toEqual([{ text: "oi", start: 0.4, end: 1 }]);
  });

  test("estimates from the price table when the response reports no cost", async () => {
    const fetchStub: FetchLike = async () =>
      new Response(JSON.stringify({ text: "oi", words: [{ word: "oi", start: 0, end: 0.5 }] }), {
        status: 200,
      });
    const timer = openRouterTimer({ apiKey: "secret-key", cutter });
    const result = await timer.time({
      audio: { bytes: new Uint8Array([1]), format: "mp3" },
      lyrics: "oi",
      durationSeconds: 240,
      fetch: fetchStub,
    });
    // $0.0000075 per second of audio for the default model.
    expect(result.costUsd).toBeCloseTo(0.0000075 * 240, 8);
    expect(result.costNote).toMatch(/estimate/);
  });

  test("sends the model, the language and a word-timestamped request", async () => {
    const sent: string[] = [];
    const fetchStub: FetchLike = async (_url, init) => {
      sent.push(String(init!.body));
      return new Response(JSON.stringify(openRouterBody), { status: 200 });
    };
    const timer = openRouterTimer({ apiKey: "secret-key", model: "vendor/model", cutter });
    await timer.time({
      audio: { bytes: new Uint8Array([1]), format: "mp3" },
      lyrics: "oi",
      durationSeconds: 10,
      language: "pt",
      fetch: fetchStub,
    });

    const body = JSON.parse(sent[0]!) as Record<string, unknown>;
    expect(body.model).toBe("vendor/model");
    expect(body.language).toBe("pt");
    expect(body.response_format).toBe("verbose_json");
    expect(body.timestamp_granularities).toEqual(["word"]);
    const audio = body.input_audio;
    if (typeof audio !== "object" || audio === null || !("format" in audio)) {
      throw new Error("the request carried no input_audio");
    }
    expect(audio.format).toBe("wav");
  });
});
