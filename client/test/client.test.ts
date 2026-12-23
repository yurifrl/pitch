import { describe, expect, test } from "bun:test";
import { ApiError, PROBE_ID, checkServerUrl, createPitchApi, isPlainHttp, normalizeServerUrl } from "../src/api/client";
import { ERROR_CODES } from "@shared/contract";
import { DownloadError, memoryFs } from "../src/storage/fs";
import { BASE, JOB, fakeServer } from "./fakes";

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
  test("asks /health with no credential", async () => {
    const server = fakeServer();
    await createPitchApi({ baseUrl: BASE }, server.fetch).health();
    expect(server.seen[0]!.url).toBe(`${BASE}/health`);
    expect(server.seen[0]!.headers).toEqual({});
  });

  test("reports whether the server can search YouTube, defaulting to false on older servers", async () => {
    const yes = createPitchApi({ baseUrl: BASE }, async () =>
      Response.json({ status: "ok", timing: ["elevenlabs"], youtubeSearch: true }),
    );
    expect(await yes.health()).toEqual({ timing: ["elevenlabs"], youtubeSearch: true });
    const old = createPitchApi({ baseUrl: BASE }, async () => Response.json({ status: "ok" }));
    expect(await old.health()).toMatchObject({ youtubeSearch: false });
  });

  test("proves the address is a pitch server with a job that cannot exist", async () => {
    const server = fakeServer();
    await createPitchApi({ baseUrl: BASE }, server.fetch).probe();
    expect(server.seen[0]!.url).toBe(`${BASE}/songs/${PROBE_ID}`);
    expect(server.seen[0]!.headers).toEqual({});
    // Another service answers the same path without the song server's own code.
    const other = createPitchApi({ baseUrl: BASE }, async () => new Response("Not Found", { status: 404 })).probe();
    await expect(other).rejects.toMatchObject({ code: "bad_answer", status: 404 });
  });

  test("sends a link as JSON, and never an ElevenLabs key", async () => {
    const server = fakeServer();
    const api = createPitchApi({ baseUrl: BASE }, server.fetch);
    const id = await api.createSong(
      { source: { kind: "youtube", url: "https://youtu.be/dQw4w9WgXcQ" }, lyrics: "a\nb", language: "pt", title: "  " },
    );
    expect(id).toBe(JOB);
    const create = server.seen[0]!;
    expect(create.method).toBe("POST");
    expect(JSON.parse(String(create.body))).toEqual({ youtubeUrl: "https://youtu.be/dQw4w9WgXcQ", lyrics: "a\nb", language: "pt" });

    await api.job(id);
    await api.cancel(id);
    for (const call of server.seen) expect(Object.keys(call.headers).map((name) => name.toLowerCase())).not.toContain("xi-api-key");
  });

  test("uploads a file as multipart, without setting the boundary itself", async () => {
    const server = fakeServer();
    const api = createPitchApi({ baseUrl: BASE }, server.fetch);
    const part = new Blob([new Uint8Array(10)], { type: "audio/mpeg" });
    await api.createSong(
      { source: { kind: "file", file: { name: "song.mp3", size: 10, part } }, lyrics: "la", language: "en", title: "Mine" },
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
      const api = createPitchApi({ baseUrl: BASE }, async () =>
        Response.json({ error: { code, message: "m" } }, { status: 400 }),
      );
      await expect(api.job("x")).rejects.toMatchObject({ code });
    }
  });

  test("names a refusal without a code, and a server that cannot be reached", async () => {
    const html = createPitchApi({ baseUrl: BASE }, async () => new Response("<html>", { status: 502 }));
    await expect(html.job("x")).rejects.toMatchObject({ code: "bad_answer", status: 502 });
    const offline = createPitchApi({ baseUrl: BASE }, async () => {
      throw new TypeError("fetch failed");
    });
    const error = (await offline.job("x").catch((caught: unknown) => caught)) as ApiError;
    expect(error.code).toBe("network");
    expect(error.status).toBeNull();
  });

  test("keeps only the kind of a network failure, never the platform's words", async () => {
    const DETAIL = "connect ECONNREFUSED 10.0.0.7:8090 private-detail";
    const leaky = async () => {
      throw new TypeError(DETAIL);
    };
    const api = createPitchApi({ baseUrl: BASE }, leaky);
    const errors = await Promise.all([
      api.health().catch((e: unknown) => e),
      api.probe().catch((e: unknown) => e),
      api.createSong({ source: { kind: "youtube", url: "u" }, lyrics: "l", language: "pt" }).catch((e: unknown) => e),
      api.job("x").catch((e: unknown) => e),
    ]);
    for (const error of errors) {
      const text = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ""}`;
      expect(text).not.toContain(DETAIL);
    }
  });

  test("treats cancelling a job the server forgot as done", async () => {
    const server = fakeServer();
    await createPitchApi({ baseUrl: BASE }, server.fetch).cancel("gone");
    expect(server.seen[0]!.method).toBe("DELETE");
  });

  test("gives a download the server's path on its own address", () => {
    const api = createPitchApi({ baseUrl: `${BASE}/` }, fakeServer().fetch);
    expect(api.fileUrl(`/songs/${JOB}/video`)).toBe(`${BASE}/songs/${JOB}/video`);
    expect(() => api.fileUrl("https://elsewhere.example/x")).toThrow(ApiError);
  });

  test("reads a piano state it knows, and one it does not as none said at all", async () => {
    const answer = (piano: unknown) => async () => Response.json({ id: JOB, status: "done", progress: 1, piano });
    expect((await createPitchApi({ baseUrl: BASE }, answer("coming")).job(JOB)).piano).toBe("coming");
    const unknown = await createPitchApi({ baseUrl: BASE }, answer("humming")).job(JOB);
    expect(unknown.status).toBe("done");
    expect(unknown).not.toHaveProperty("piano");
  });

  test("refuses a job state of an unknown shape", async () => {
    const api = createPitchApi({ baseUrl: BASE }, async () => Response.json({ id: "x", status: "dancing", progress: 0 }));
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
    const api = createPitchApi({ baseUrl: BASE }, async (input, init) => {
      seen.push(init ?? {});
      return fakeServer().fetch(input, init);
    });
    await api.health();
    await api.probe();
    await api.createSong({ source: { kind: "youtube", url: "https://youtu.be/dQw4w9WgXcQ" }, lyrics: "l", language: "pt" }).catch(() => {});
    await api.job(JOB).catch(() => {});
    await api.cancel(JOB);
    expect(seen.length).toBe(5);
    for (const init of seen) expect(init.redirect).toBe("error");
  });

  test("refuses an answer that was redirected, or came from another origin", async () => {
    const view = { id: JOB, status: "queued", progress: 0, title: null, duration: null };
    const followed = createPitchApi({ baseUrl: BASE }, async () => answered(view, `${BASE}/songs/${JOB}`, true));
    await expect(followed.job(JOB)).rejects.toMatchObject({ code: "bad_answer" });
    const elsewhere = createPitchApi({ baseUrl: BASE }, async () => answered(view, `https://evil.example/songs/${JOB}`, false));
    await expect(elsewhere.job(JOB)).rejects.toMatchObject({ code: "bad_answer" });
    const home = createPitchApi({ baseUrl: BASE }, async () => answered(view, `${BASE}/songs/${JOB}`, false));
    expect((await home.job(JOB)).id).toBe(JOB);
  });

  test("guards the web preview's downloads the same way", async () => {
    const fs = memoryFs(async () => answered({}, "https://evil.example/video", true));
    await expect(fs.download(JOB, "video.mp4", `${BASE}/songs/${JOB}/video`)).rejects.toBeInstanceOf(DownloadError);
    expect(await fs.files(JOB)).toEqual([]);
  });
});

describe("lyrics lookup and new song fields", () => {
  const lookup = {
    youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    video: { title: "Song (Official Video)", uploader: "Channel", durationSeconds: 200 },
    song: { title: "Song", artist: "Artist", album: null, durationSeconds: 200 },
    candidates: [
      {
        id: "lrclib:1",
        source: "lrclib",
        title: "Song",
        artist: "Artist",
        album: null,
        durationSeconds: 200,
        lyrics: "uma linha\nduas linhas",
      },
    ],
    remainingChecks: 2,
  };

  test("posts the link, validates the answer and keeps remainingChecks on errors", async () => {
    const seen: { url: string; method: string | null; body: unknown }[] = [];
    const api = createPitchApi({ baseUrl: BASE }, async (input, init) => {
      seen.push({ url: input, method: init?.method ?? null, body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
      return Response.json(lookup);
    });
    const found = await api.lookupSong(lookup.youtubeUrl);
    expect(found.song).toEqual(lookup.song);
    expect(seen).toEqual([
      { url: `${BASE}/songs/lookup`, method: "POST", body: { youtubeUrl: lookup.youtubeUrl } },
    ]);

    const refused = createPitchApi({ baseUrl: BASE }, async () =>
      Response.json({ error: { code: "lyrics_check_limit", message: "no tries", remainingChecks: 0 } }, { status: 400 }),
    );
    await expect(refused.lookupSong(lookup.youtubeUrl)).rejects.toMatchObject({
      code: "lyrics_check_limit",
      remainingChecks: 0,
    });
  });

  test("refuses a lookup answer with a candidate of the wrong shape", async () => {
    const bad = { ...lookup, candidates: [{ ...lookup.candidates[0], lyrics: 42 }] };
    const api = createPitchApi({ baseUrl: BASE }, async () => Response.json(bad));
    await expect(api.lookupSong(lookup.youtubeUrl)).rejects.toMatchObject({ code: "bad_answer" });
  });

  test("searches YouTube, encodes the query and validates the answer", async () => {
    const seen: string[] = [];
    const results = [
      { videoId: "dQw4w9WgXcQ", title: "Domingo lento", channel: "Aurora", durationSeconds: 200, thumbnailUrl: null },
    ];
    const api = createPitchApi({ baseUrl: BASE }, async (input) => {
      seen.push(input);
      return Response.json({ results });
    });
    expect(await api.searchYouTube("domingo lento & café")).toEqual(results);
    expect(seen[0]).toBe(`${BASE}/youtube/search?q=${encodeURIComponent("domingo lento & café")}`);

    const bad = createPitchApi({ baseUrl: BASE }, async () =>
      Response.json({ results: [{ ...results[0], videoId: "short" }] }),
    );
    await expect(bad.searchYouTube("domingo")).rejects.toMatchObject({ code: "bad_answer" });

    const refused = createPitchApi({ baseUrl: BASE }, async () =>
      Response.json({ error: { code: "youtube_unavailable", message: "unavailable" } }, { status: 502 }),
    );
    await expect(refused.searchYouTube("domingo")).rejects.toMatchObject({ code: "youtube_unavailable", status: 502 });
  });

  test("sends artist and override in both JSON and multipart requests", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const api = createPitchApi({ baseUrl: BASE }, async (_input, init) => {
      if (init?.body instanceof FormData) {
        bodies.push({
          artist: init.body.get("artist"),
          override: init.body.get("lyricsCheckOverride"),
          title: init.body.get("title"),
        });
      } else {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      }
      return Response.json({ id: JOB }, { status: 202 });
    });
    await api.createSong(
      {
        source: { kind: "youtube", url: lookup.youtubeUrl },
        lyrics: "l",
        language: "pt",
        title: "Song",
        artist: "Artist",
        lyricsCheckOverride: true,
      },
    );
    const file = { name: "song.mp3", size: 3, part: new Blob([new Uint8Array(3)]) };
    await api.createSong({
      source: { kind: "file", file },
      lyrics: "l",
      language: "pt",
      artist: "Artist",
      lyricsCheckOverride: true,
    });
    expect(bodies[0]).toMatchObject({ artist: "Artist", lyricsCheckOverride: true, title: "Song" });
    expect(bodies[1]).toEqual({ artist: "Artist", override: "true", title: null });
  });

  test("sends an explicit false override in both JSON and multipart requests", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const api = createPitchApi({ baseUrl: BASE }, async (_input, init) => {
      if (init?.body instanceof FormData) {
        bodies.push({ override: init.body.get("lyricsCheckOverride") });
      } else {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      }
      return Response.json({ id: JOB }, { status: 202 });
    });
    await api.createSong({
      source: { kind: "youtube", url: lookup.youtubeUrl },
      lyrics: "l",
      language: "pt",
      lyricsCheckOverride: false,
    });
    const file = { name: "song.mp3", size: 3, part: new Blob([new Uint8Array(3)]) };
    await api.createSong({
      source: { kind: "file", file },
      lyrics: "l",
      language: "pt",
      lyricsCheckOverride: false,
    });
    expect(bodies[0]).toMatchObject({ lyricsCheckOverride: false });
    expect(bodies[1]).toEqual({ override: "false" });
  });
});

describe("the job id", () => {
  test("is taken from the server only as an id of the one shape", async () => {
    // A UUID among them: the shape ids had before, refused now like any other malformed one.
    for (const id of ["job-1", "../../etc", "", 42, "4b1c6a52-0d7e-4c8a-9a51-2f7e3c1d9b20", `${JOB}/video`]) {
      const api = createPitchApi({ baseUrl: BASE }, async () => Response.json({ id }, { status: 202 }));
      const made = api.createSong({ source: { kind: "youtube", url: "https://youtu.be/dQw4w9WgXcQ" }, lyrics: "l", language: "pt" });
      await expect(made).rejects.toMatchObject({ code: "bad_answer" });
    }
  });
});
