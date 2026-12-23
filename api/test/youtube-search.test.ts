import { describe, expect, test } from "bun:test";
import { createApp, type AppDeps } from "../src/app";
import type { Jobs, NewSong } from "../src/jobs";
import { memoryStore } from "./song-fakes";
import {
  parseIsoDuration,
  searchYouTube,
  YouTubeSearchError,
  type YouTubeSearchOptions,
} from "../src/youtube/search";
import type { YouTubeSearchResult } from "@shared/contract";

const KEY = "test-youtube-key-not-to-be-printed";

function fakeJobs(): Jobs {
  return {
    timings: ["elevenlabs"],
    piano: false,
    async create(_id: string, _song: NewSong) {},
    async get() {
      return null;
    },
    async chart() {
      return null;
    },
    async stat() {
      return null;
    },
    async read() {
      return null;
    },
    async remove() {
      return false;
    },
    async idle() {},
    async prune() {},
    async recover() {
      return { interrupted: 0, strays: 0, lost: 0, pianosResumed: 0, pianosDropped: 0 };
    },
  };
}

function appWith(overrides: Partial<AppDeps> = {}) {
  const logs: string[] = [];
  const deps: AppDeps = {
    jobs: fakeJobs(),
    store: memoryStore(),
    maxUploadBytes: 1024 * 1024,
    log: (line) => {
      logs.push(line);
    },
    ...overrides,
  };
  return { app: createApp(deps), logs };
}

function searchBody() {
  return {
    items: [
      {
        id: { videoId: "dQw4w9WgXcQ" },
        snippet: {
          title: "  Domingo lento  ",
          channelTitle: "Aurora",
          thumbnails: { medium: { url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg" } },
        },
      },
      {
        id: { videoId: "dQw4w9WgXcQ" },
        snippet: { title: "Duplicate", channelTitle: "Aurora" },
      },
      {
        id: { videoId: "short" },
        snippet: { title: "Bad id", channelTitle: "Aurora" },
      },
      {
        id: { videoId: "oHg5SJYRHA0" },
        snippet: { title: "Outro vídeo", channelTitle: "Canal" },
      },
    ],
  };
}

function videosBody() {
  return {
    items: [
      { id: "dQw4w9WgXcQ", contentDetails: { duration: "PT4M13S" } },
      { id: "oHg5SJYRHA0", contentDetails: { duration: "PT1H2M3S" } },
    ],
  };
}

describe("parseIsoDuration", () => {
  test("reads YouTube's ISO 8601 lengths and treats unknown lengths as null", () => {
    expect(parseIsoDuration("PT4M13S")).toBe(253);
    expect(parseIsoDuration("PT1H2M3S")).toBe(3723);
    expect(parseIsoDuration("P1DT2H")).toBe(93_600);
    expect(parseIsoDuration("PT0S")).toBeNull();
    expect(parseIsoDuration("live")).toBeNull();
  });
});

describe("searchYouTube", () => {
  test("searches, fills durations from videos.list and drops bad or duplicate entries", async () => {
    const seen: string[] = [];
    const options: YouTubeSearchOptions = {
      apiKey: KEY,
      fetch: async (input) => {
        seen.push(input);
        return Response.json(input.includes("/videos?") ? videosBody() : searchBody());
      },
    };
    const results = await searchYouTube("  domingo lento  ", options);
    expect(results).toEqual<YouTubeSearchResult[]>([
      {
        videoId: "dQw4w9WgXcQ",
        title: "Domingo lento",
        channel: "Aurora",
        durationSeconds: 253,
        thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
      },
      {
        videoId: "oHg5SJYRHA0",
        title: "Outro vídeo",
        channel: "Canal",
        durationSeconds: 3723,
        thumbnailUrl: null,
      },
    ]);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toContain("q=domingo+lento");
    expect(seen[0]).toContain("type=video");
    expect(seen[0]).toContain(`key=${KEY}`);
    expect(seen[1]).toContain("id=dQw4w9WgXcQ%2CoHg5SJYRHA0");
  });

  test("keeps results with unknown durations when videos.list fails", async () => {
    let call = 0;
    const results = await searchYouTube("domingo", {
      apiKey: KEY,
      fetch: async () => {
        call += 1;
        return call === 1 ? Response.json(searchBody()) : new Response("nope", { status: 500 });
      },
    });
    expect(results.map((result) => result.durationSeconds)).toEqual([null, null]);
  });

  test("refuses empty and oversized queries before fetching", async () => {
    let fetched = 0;
    const fetch = async () => {
      fetched += 1;
      return Response.json({});
    };
    await expect(searchYouTube("   ", { apiKey: KEY, fetch })).rejects.toBeInstanceOf(YouTubeSearchError);
    await expect(searchYouTube("x".repeat(201), { apiKey: KEY, fetch })).rejects.toBeInstanceOf(YouTubeSearchError);
    expect(fetched).toBe(0);
  });

  test("surfaces HTTP failures without leaking the key", async () => {
    const failed = searchYouTube("domingo", {
      apiKey: KEY,
      fetch: async () => new Response("denied", { status: 403 }),
    });
    await expect(failed).rejects.toMatchObject({ name: "YouTubeSearchError", status: 403 });
    await failed.catch((error: unknown) => {
      expect(String(error)).not.toContain(KEY);
    });
  });

  test("turns an internal timeout into a typed search error", async () => {
    const fetch = (_input: string, init?: RequestInit) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      return promise;
    };
    await expect(searchYouTube("domingo", { apiKey: KEY, fetch, timeoutMs: 5 })).rejects.toMatchObject({
      name: "YouTubeSearchError",
      message: "YouTube search timed out",
    });
  });
});

describe("GET /youtube/search", () => {
  test("is advertised by health only when configured", async () => {
    const off = appWith();
    expect(await (await off.app.request("/health")).json()).not.toHaveProperty("youtubeSearch");

    const on = appWith({ youtubeSearch: async () => [] });
    expect(await (await on.app.request("/health")).json()).toMatchObject({ youtubeSearch: true });
  });

  test("returns the results, validates the query and maps upstream failures", async () => {
    const { app, logs } = appWith({
      youtubeSearch: async (query) => {
        if (query === "boom") throw new YouTubeSearchError("upstream said no", 500);
        return [{ videoId: "dQw4w9WgXcQ", title: query, channel: "Aurora", durationSeconds: 200, thumbnailUrl: null }];
      },
    });
    const ok = await app.request("/youtube/search?q=domingo");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      results: [{ videoId: "dQw4w9WgXcQ", title: "domingo", channel: "Aurora", durationSeconds: 200, thumbnailUrl: null }],
    });

    const empty = await app.request("/youtube/search?q=%20%20");
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ error: { code: "bad_request" } });

    const failed = await app.request("/youtube/search?q=boom");
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({
      error: { code: "youtube_unavailable", message: "YouTube search is unavailable right now" },
    });
    expect(logs.some((line) => line.includes("upstream said no"))).toBe(true);
  });

  test("refuses with 503 when the server has no YouTube key", async () => {
    const { app } = appWith();
    const answer = await app.request("/youtube/search?q=domingo");
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({ error: { code: "youtube_unavailable" } });
  });
});
