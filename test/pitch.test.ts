import { describe, expect, test } from "bun:test";
import { framesOf, PitchError, pitchClient, readAnswer, readPiano, SECRET_HEADER } from "../pitch/client";
import type { FetchLike } from "../timing/types";

const answer = {
  hop_ms: 10,
  frames: [
    [440, 0.9],
    [0, 0.01],
  ] as Array<[number, number]>,
  duration: 0.02,
  model: "rmvpe",
  device: "cpu",
  seconds_taken: 0.5,
};

interface Seen {
  url: string;
  init: RequestInit | undefined;
}

/** A fetch that records the call and answers with `body` and `status`. */
function stubFetch(body: string | Uint8Array, status = 200, headers: Record<string, string> = {}): { seen: Seen[]; fetch: FetchLike } {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: async (url, init) => {
      seen.push({ url, init });
      return new Response(body, { status, headers });
    },
  };
}

const song = { bytes: new Uint8Array([1, 2, 3, 4]), format: "wav" };

describe("pitchClient", () => {
  test("posts the song as multipart, with the secret in the header", async () => {
    const stub = stubFetch(JSON.stringify(answer));
    const client = pitchClient({ baseUrl: "https://pitch.example", secret: "s3cret", fetch: stub.fetch });

    const measured = await client.pitch(song);

    expect(measured).toEqual(answer);
    const [call] = stub.seen;
    expect(call!.url).toBe("https://pitch.example/pitch");
    expect(call!.init?.method).toBe("POST");
    expect((call!.init?.headers as Record<string, string>)[SECRET_HEADER]).toBe("s3cret");
    const form = call!.init?.body;
    if (!(form instanceof FormData)) throw new Error("the body was not a form");
    const file = form.get("file");
    if (!(file instanceof Blob)) throw new Error("the form carried no file");
    expect(file instanceof File ? file.name : "").toBe("song.wav");
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  test("allows a trailing slash on the base URL", async () => {
    const stub = stubFetch(JSON.stringify(answer));
    const client = pitchClient({ baseUrl: "https://pitch.example/", secret: "s", fetch: stub.fetch });
    await client.pitch(song);
    expect(stub.seen[0]!.url).toBe("https://pitch.example/pitch");
  });

  test("turns a refusal into an error that carries what the service said", async () => {
    const stub = stubFetch(JSON.stringify({ detail: "missing or wrong X-Pitch-Secret" }), 401);
    const client = pitchClient({ baseUrl: "https://pitch.example", secret: "wrong", fetch: stub.fetch });

    const thrown = await client.pitch(song).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(PitchError);
    expect((thrown as PitchError).status).toBe(401);
    expect((thrown as PitchError).message).toContain("missing or wrong X-Pitch-Secret");
  });

  test("reads the device from a health answer", async () => {
    const stub = stubFetch(JSON.stringify({ status: "ok", model_loaded: true, model: "rmvpe", device: "cuda" }));
    const client = pitchClient({ baseUrl: "https://pitch.example", secret: "s", fetch: stub.fetch });

    const health = await client.health();
    expect(health.model_loaded).toBe(true);
    expect(health.device).toBe("cuda");
    expect(stub.seen[0]!.url).toBe("https://pitch.example/health");
    expect((stub.seen[0]!.init?.headers as Record<string, string>)[SECRET_HEADER]).toBe("s");
  });

  test("refuses a health answer that does not say whether the model is loaded", async () => {
    const stub = stubFetch(JSON.stringify({ status: "ok" }));
    const client = pitchClient({ baseUrl: "https://pitch.example", secret: "s", fetch: stub.fetch });
    await expect(client.health()).rejects.toBeInstanceOf(PitchError);
  });
});

describe("pitchClient.piano", () => {
  const mp3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0]);

  test("posts the song the way /pitch does and answers the MP3's bytes", async () => {
    const stub = stubFetch(mp3, 200, { "content-type": "audio/mpeg" });
    const client = pitchClient({ baseUrl: "https://pitch.example/", secret: "s3cret", fetch: stub.fetch });
    const signal = new AbortController().signal;

    expect([...(await client.piano(song, signal))]).toEqual([...mp3]);
    const [call] = stub.seen;
    expect(call!.url).toBe("https://pitch.example/piano");
    expect(call!.init?.method).toBe("POST");
    expect(call!.init?.signal).toBe(signal);
    expect((call!.init?.headers as Record<string, string>)[SECRET_HEADER]).toBe("s3cret");
    const form = call!.init?.body;
    if (!(form instanceof FormData)) throw new Error("the body was not a form");
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("the form carried no file");
    expect(file.name).toBe("song.wav");
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  test("turns a refusal into the same error /pitch raises, carrying what the service said", async () => {
    const stub = stubFetch(JSON.stringify({ detail: "piano model not configured" }), 503, { "content-type": "application/json" });
    const client = pitchClient({ baseUrl: "https://pitch.example", secret: "s", fetch: stub.fetch });

    const thrown = await client.piano(song).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(PitchError);
    expect((thrown as PitchError).status).toBe(503);
    expect((thrown as PitchError).message).toBe('piano: the service refused the song (HTTP 503)\n{"detail":"piano model not configured"}');
  });

  test("refuses a 200 that is not audio, or is empty", () => {
    expect(() => readPiano("text/html; charset=utf-8", new TextEncoder().encode("<html>502</html>"))).toThrow(/not audio/);
    expect(() => readPiano("audio/mpeg", new Uint8Array())).toThrow(/empty/);
    expect([...readPiano(null, mp3)]).toEqual([...mp3]);
  });
});

describe("readAnswer", () => {
  test("refuses an answer with no hop", () => {
    expect(() => readAnswer(JSON.stringify({ frames: [] }))).toThrow(PitchError);
  });

  test("refuses a frame that is not a pair of numbers", () => {
    const body = JSON.stringify({ hop_ms: 10, frames: [[440]] });
    expect(() => readAnswer(body)).toThrow(/frame 0 is not a \[hz, confidence\] pair/);
  });

  test("refuses an HTML page from a proxy", () => {
    expect(() => readAnswer("<html>502 Bad Gateway</html>")).toThrow(PitchError);
  });

  test("fills the duration in from the hop when the answer omits it", () => {
    const parsed = readAnswer(JSON.stringify({ hop_ms: 10, frames: [[440, 1], [0, 0]] }));
    expect(parsed.duration).toBeCloseTo(0.02, 6);
  });
});

describe("framesOf", () => {
  test("turns the pairs into timed frames, unvoiced as null", () => {
    const frames = framesOf(readAnswer(JSON.stringify(answer)));
    expect(frames).toEqual([
      { time: 0, hz: 440 },
      { time: 0.01, hz: null },
    ]);
  });
});
