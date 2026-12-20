import { describe, expect, test } from "bun:test";
import { PianoError, pianoClient, readPiano, readPianoHealth, SECRET_HEADER } from "../src/clients/piano";
import { PitchError, SECRET_HEADER as PITCH_SECRET_HEADER } from "../src/clients/pitch";
import { ServiceError } from "../src/clients/service";
import { song, stubFetch, uploaded } from "./service-fakes";

const mp3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0]);

describe("pianoClient", () => {
  test("posts the song as multipart to /piano, with its own secret header, and answers the MP3's bytes", async () => {
    const stub = stubFetch(mp3, 200, { "content-type": "audio/mpeg" });
    const client = pianoClient({ baseUrl: "http://piano:8000/", secret: "s3cret", fetch: stub.fetch });
    const signal = new AbortController().signal;

    expect([...(await client.piano(song, signal))]).toEqual([...mp3]);
    const [call] = stub.seen;
    expect(call!.url).toBe("http://piano:8000/piano");
    expect(call!.init?.method).toBe("POST");
    expect(call!.init?.signal).toBe(signal);
    // A cover can take longer than Bun's five idle minutes; only the signal may end it.
    expect((call!.init as BunFetchRequestInit).timeout).toBe(false);
    const headers = call!.init?.headers as Record<string, string>;
    expect(SECRET_HEADER).toBe("X-Piano-Secret");
    expect(headers[SECRET_HEADER]).toBe("s3cret");
    // The note service's header is not sent: each service reads only its own.
    expect(headers[PITCH_SECRET_HEADER]).toBeUndefined();
    expect(await uploaded(call!)).toEqual({ name: "song.wav", bytes: [1, 2, 3, 4] });
  });

  test("turns a refusal into a PianoError carrying what the service said, never a PitchError", async () => {
    const stub = stubFetch(JSON.stringify({ detail: "the piano is busy with another song" }), 503, { "content-type": "application/json" });
    const client = pianoClient({ baseUrl: "http://piano:8000", secret: "s", fetch: stub.fetch });

    const thrown = await client.piano(song).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(PianoError);
    expect(thrown).toBeInstanceOf(ServiceError);
    // jobs.ts reads a PitchError as `pitch_failed`; a piano failure must never be one.
    expect(thrown).not.toBeInstanceOf(PitchError);
    expect((thrown as PianoError).name).toBe("PianoError");
    expect((thrown as PianoError).status).toBe(503);
    expect((thrown as PianoError).message).toBe('piano: the service refused the song (HTTP 503)\n{"detail":"the piano is busy with another song"}');
  });

  test("refuses a 200 that is not audio, or is empty", () => {
    expect(() => readPiano("text/html; charset=utf-8", new TextEncoder().encode("<html>502</html>"))).toThrow(/not audio/);
    expect(() => readPiano("audio/mpeg", new Uint8Array())).toThrow(PianoError);
    expect([...readPiano(null, mp3)]).toEqual([...mp3]);
  });

  test("reads the documented health answer, with the secret sent", async () => {
    const stub = stubFetch(JSON.stringify({ status: "ok", model: "pop2piano", composer: "composer7", device: "cpu" }));
    const client = pianoClient({ baseUrl: "http://piano:8000", secret: "s", fetch: stub.fetch });

    expect(await client.health()).toEqual({ status: "ok", model: "pop2piano", composer: "composer7", device: "cpu" });
    expect(stub.seen[0]!.url).toBe("http://piano:8000/health");
    expect((stub.seen[0]!.init?.headers as Record<string, string>)[SECRET_HEADER]).toBe("s");
  });

  test("a 503 health is a service that is not ready, carrying why", async () => {
    const stub = stubFetch(JSON.stringify({ status: "unavailable", detail: "the model is still loading" }), 503);
    const client = pianoClient({ baseUrl: "http://piano:8000", secret: "s", fetch: stub.fetch });

    const thrown = await client.health().catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(PianoError);
    expect((thrown as PianoError).status).toBe(503);
    expect((thrown as PianoError).message).toContain("the model is still loading");
  });

  test("refuses a health answer that is not the documented shape", () => {
    expect(() => readPianoHealth("<html>502</html>")).toThrow(PianoError);
    expect(() => readPianoHealth(JSON.stringify({ model: "pop2piano" }))).toThrow(/documented shape/);
  });
});
