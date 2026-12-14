import { describe, expect, test } from "bun:test";
import { ApiError, PROBE_ID, checkServerUrl, createPitchApi, isPlainHttp, normalizeServerUrl } from "../src/api/client";
import { ERROR_CODES } from "../src/shared/contract";
import { DownloadError, memoryFs } from "../src/storage/fs";
import { BASE, JOB, KEY, SECRET, fakeServer } from "./fakes";

describe("normalizeServerUrl", () => {
  test("keeps an http(s) address and drops the trailing slash", () => {
    expect(normalizeServerUrl(" https://pitch-api.syscd.space/ ")).toBe("https://pitch-api.syscd.space");
    expect(normalizeServerUrl("http://192.168.0.10:3000")).toBe("http://192.168.0.10:3000");
  });

  test("refuses what is not an address", () => {
    for (const raw of ["", "pitch-api.syscd.space", "ftp://x", "https://x?y=1", "javascript:alert(1)"]) {
      expect(normalizeServerUrl(raw)).toBeNull();
    }
  });

  test("takes plain http only for a host on the local network", () => {
    for (const raw of ["http://localhost:8080", "http://127.0.0.1", "http://10.0.0.2:3000", "http://172.20.1.1", "http://pitch.local", "http://[::1]:8080"]) {
      expect(checkServerUrl(raw)).toEqual({ url: raw });
      expect(isPlainHttp(raw)).toBe(true);
    }
    for (const raw of ["http://pitch.example.com", "http://8.8.8.8", "http://172.32.0.1", "http://192.169.0.1"]) {
      expect(checkServerUrl(raw)).toEqual({ problem: "insecure" });
    }
    expect(isPlainHttp("https://pitch.example.com")).toBe(false);
  });

  test("refuses an address that carries a user and a password", () => {
    expect(checkServerUrl("https://me:pass@pitch.example.com")).toEqual({ problem: "credentials" });
    expect(checkServerUrl("https://me@pitch.example.com")).toEqual({ problem: "credentials" });
    expect(normalizeServerUrl("https://me:pass@pitch.example.com")).toBeNull();
  });
});

describe("the API client", () => {
  test("asks /health without the secret", async () => {
    const server = fakeServer();
    await createPitchApi({ baseUrl: BASE, secret: SECRET }, server.fetch).health();
    expect(server.seen[0]!.url).toBe(`${BASE}/health`);
    expect(server.seen[0]!.headers["X-Pitch-Secret"]).toBeUndefined();
  });

  test("checks the secret with a job that cannot exist", async () => {
    const server = fakeServer();
    await createPitchApi({ baseUrl: BASE, secret: SECRET }, server.fetch).checkSecret();
    expect(server.seen[0]!.url).toBe(`${BASE}/songs/${PROBE_ID}`);
    const wrong = createPitchApi({ baseUrl: BASE, secret: "nope" }, server.fetch).checkSecret();
    await expect(wrong).rejects.toMatchObject({ code: "unauthorized", status: 401 });
  });

  test("sends a link as JSON, with the key only on the create call", async () => {
    const server = fakeServer();
    const api = createPitchApi({ baseUrl: BASE, secret: SECRET }, server.fetch);
    const id = await api.createSong(
      { source: { kind: "youtube", url: "https://youtu.be/dQw4w9WgXcQ" }, lyrics: "a\nb", language: "pt", title: "  " },
      KEY,
    );
    expect(id).toBe(JOB);
    const create = server.seen[0]!;
    expect(create.method).toBe("POST");
    expect(create.headers["X-ElevenLabs-Key"]).toBe(KEY);
    expect(create.headers["X-Pitch-Secret"]).toBe(SECRET);
    expect(JSON.parse(String(create.body))).toEqual({ youtubeUrl: "https://youtu.be/dQw4w9WgXcQ", lyrics: "a\nb", language: "pt" });

    await api.job(id);
    await api.cancel(id);
    for (const call of server.seen.slice(1)) expect(call.headers["X-ElevenLabs-Key"]).toBeUndefined();
  });

  test("uploads a file as multipart, without setting the boundary itself", async () => {
    const server = fakeServer();
    const api = createPitchApi({ baseUrl: BASE, secret: SECRET }, server.fetch);
    const part = new Blob([new Uint8Array(10)], { type: "audio/mpeg" });
    await api.createSong(
      { source: { kind: "file", file: { name: "song.mp3", size: 10, part } }, lyrics: "la", language: "en", title: "Mine" },
      KEY,
    );
    const create = server.seen[0]!;
    expect(create.headers["content-type"]).toBeUndefined();
    const form = create.body as FormData;
    expect((form.get("file") as File).name).toBe("song.mp3");
    expect(form.get("lyrics")).toBe("la");
    expect(form.get("language")).toBe("en");
    expect(form.get("title")).toBe("Mine");
  });

  test("reads every code the server defines from a refusal", async () => {
    for (const code of ERROR_CODES) {
      const api = createPitchApi({ baseUrl: BASE, secret: SECRET }, async () =>
        Response.json({ error: { code, message: "m" } }, { status: 400 }),
      );
      await expect(api.job("x")).rejects.toMatchObject({ code });
    }
  });

  test("names a refusal without a code, and a server that cannot be reached", async () => {
    const html = createPitchApi({ baseUrl: BASE, secret: SECRET }, async () => new Response("<html>", { status: 502 }));
    await expect(html.job("x")).rejects.toMatchObject({ code: "bad_answer", status: 502 });
    const offline = createPitchApi({ baseUrl: BASE, secret: SECRET }, async () => {
      throw new TypeError(`fetch failed for ${SECRET}`);
    });
    const error = (await offline.job("x").catch((caught: unknown) => caught)) as ApiError;
    expect(error.code).toBe("network");
    expect(error.status).toBeNull();
  });

  test("never puts a secret or the key in an error", async () => {
    const leaky = async () => {
      throw new TypeError(`could not reach with ${SECRET} and ${KEY}`);
    };
    const api = createPitchApi({ baseUrl: BASE, secret: SECRET }, leaky);
    const errors = await Promise.all([
      api.health().catch((e: unknown) => e),
      api.checkSecret().catch((e: unknown) => e),
      api.createSong({ source: { kind: "youtube", url: "u" }, lyrics: "l", language: "pt" }, KEY).catch((e: unknown) => e),
      api.job("x").catch((e: unknown) => e),
    ]);
    for (const error of errors) {
      const text = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ""}`;
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(KEY);
    }
  });

  test("treats cancelling a job the server forgot as done", async () => {
    const server = fakeServer();
    await createPitchApi({ baseUrl: BASE, secret: SECRET }, server.fetch).cancel("gone");
    expect(server.seen[0]!.method).toBe("DELETE");
  });

  test("gives a download the server's path on its own address, with the secret", () => {
    const api = createPitchApi({ baseUrl: `${BASE}/`, secret: SECRET }, fakeServer().fetch);
    expect(api.download(`/songs/${JOB}/video`)).toEqual({ url: `${BASE}/songs/${JOB}/video`, headers: { "X-Pitch-Secret": SECRET } });
    expect(() => api.download("https://elsewhere.example/x")).toThrow(ApiError);
  });

  test("refuses a job state of an unknown shape", async () => {
    const api = createPitchApi({ baseUrl: BASE, secret: SECRET }, async () => Response.json({ id: "x", status: "dancing", progress: 0 }));
    await expect(api.job("x")).rejects.toMatchObject({ code: "bad_answer" });
  });
});

describe("the redirect guard", () => {
  /** A network answer as a runtime that followed a redirect would hand it back. */
  function answered(body: unknown, url: string, redirected: boolean): Response {
    const response = Response.json(body);
    Object.defineProperty(response, "url", { value: url });
    Object.defineProperty(response, "redirected", { value: redirected });
    return response;
  }

  test("asks the runtime to refuse redirects on every request", async () => {
    const seen: RequestInit[] = [];
    const api = createPitchApi({ baseUrl: BASE, secret: SECRET }, async (input, init) => {
      seen.push(init ?? {});
      return fakeServer().fetch(input, init);
    });
    await api.health();
    await api.checkSecret();
    await api.createSong({ source: { kind: "youtube", url: "https://youtu.be/dQw4w9WgXcQ" }, lyrics: "l", language: "pt" }, KEY).catch(() => {});
    await api.job(JOB).catch(() => {});
    await api.cancel(JOB);
    expect(seen.length).toBe(5);
    for (const init of seen) expect(init.redirect).toBe("error");
  });

  test("refuses an answer that was redirected, or came from another origin", async () => {
    const view = { id: JOB, status: "queued", progress: 0, title: null, duration: null };
    const followed = createPitchApi({ baseUrl: BASE, secret: SECRET }, async () => answered(view, `${BASE}/songs/${JOB}`, true));
    await expect(followed.job(JOB)).rejects.toMatchObject({ code: "bad_answer" });
    const elsewhere = createPitchApi({ baseUrl: BASE, secret: SECRET }, async () => answered(view, `https://evil.example/songs/${JOB}`, false));
    await expect(elsewhere.job(JOB)).rejects.toMatchObject({ code: "bad_answer" });
    const home = createPitchApi({ baseUrl: BASE, secret: SECRET }, async () => answered(view, `${BASE}/songs/${JOB}`, false));
    expect((await home.job(JOB)).id).toBe(JOB);
  });

  test("guards the web preview's downloads the same way", async () => {
    const fs = memoryFs(async () => answered({}, "https://evil.example/video", true));
    await expect(fs.download(JOB, "video.mp4", `${BASE}/songs/${JOB}/video`, {})).rejects.toBeInstanceOf(DownloadError);
    expect(await fs.files(JOB)).toEqual([]);
  });
});

describe("the job id", () => {
  test("is taken from the server only as a UUID", async () => {
    for (const id of ["job-1", "../../etc", "", 42, JOB.toUpperCase(), `${JOB}/video`]) {
      const api = createPitchApi({ baseUrl: BASE, secret: SECRET }, async () => Response.json({ id }, { status: 202 }));
      const made = api.createSong({ source: { kind: "youtube", url: "https://youtu.be/dQw4w9WgXcQ" }, lyrics: "l", language: "pt" }, KEY);
      await expect(made).rejects.toMatchObject({ code: "bad_answer" });
    }
  });
});
