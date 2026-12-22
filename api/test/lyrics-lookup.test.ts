import { describe, expect, test } from "bun:test";
import type { LyricsCandidate, SongIdentity } from "@shared/contract";
import { getPool } from "../src/core/db";
import { createJobs, type JobDeps, type Jobs } from "../src/jobs";
import { buildInfoArgs, JS_RUNTIME, parseVideoInfo } from "../src/media";
import { memoryLyricsAttempts, pgLyricsAttempts, type LyricsAttempts } from "../src/lyrics/attempts";
import { createLyricsChecker, LyricsCheckError, type LyricsChecker } from "../src/lyrics/check";
import { fallbackIdentity, identifySong } from "../src/lyrics/identify";
import { LyricsRateLimitError, searchLrclib, type LyricsQuery } from "../src/lyrics/lrclib";
import { lookupSong } from "../src/lyrics/lookup";
import { searchMusixmatch } from "../src/lyrics/musixmatch";
import type { SongPatch, SongRow, SongStore } from "../src/songs";
import type { FetchLike } from "../src/timing/types";
import { DB_READY } from "./song-db";
import { LIMITS, SONG_URL, fixturePitch, laTiming, memoryMuxer, memoryStore, songId, timerThat } from "./song-fakes";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function openRouterAnswer(content: unknown, cost = 0.0002): Response {
  return jsonResponse({
    choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }],
    usage: { cost },
  });
}

const video = {
  title: "Artist - Song (Official Video)",
  uploader: "Artist Channel",
  duration: 200,
  description: "Description ".repeat(200),
};

const query: LyricsQuery = { title: "Song", artist: "Artist", album: "Album", durationSeconds: 200 };

const lrclibCandidate: LyricsCandidate = {
  id: "lrclib:1",
  source: "lrclib",
  title: "Song",
  artist: "Artist",
  album: "Album",
  durationSeconds: 200,
  lyrics: "linha um\nlinha dois",
};

describe("media metadata helpers", () => {
  test("buildInfoArgs asks yt-dlp for metadata only, with the js runtime and no output template", () => {
    const args = buildInfoArgs("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "android");
    expect(args).toContain("--skip-download");
    expect(args).toContain("--dump-single-json");
    expect(args).toContain("--no-playlist");
    expect(args).toContain("--js-runtimes");
    expect(args[args.indexOf("--js-runtimes") + 1]).toBe(JS_RUNTIME);
    expect(args).not.toContain("-o");
    expect(args).toContain("--extractor-args");
    expect(args.at(-1)).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });

  test("parseVideoInfo keeps title, uploader, duration and description", () => {
    expect(
      parseVideoInfo({
        title: "Song",
        uploader: "Channel",
        duration: 123.5,
        description: "hello",
      }),
    ).toEqual({ title: "Song", uploader: "Channel", duration: 123.5, description: "hello" });
    expect(parseVideoInfo({ title: "Song", duration: "42" })).toEqual({
      title: "Song",
      uploader: null,
      duration: 42,
      description: "",
    });
  });

  test("parseVideoInfo refuses a missing title or duration as youtube_unavailable", () => {
    for (const bad of [{ duration: 12 }, { title: "Song" }, { title: "Song", duration: 0 }, null, []]) {
      expect(() => parseVideoInfo(bad)).toThrow(expect.objectContaining({ code: "youtube_unavailable" }));
    }
  });
});

describe("openrouter lyrics agents", () => {
  test("identifySong sends a strict JSON schema and maps the answer", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({
        url,
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        auth: new Headers(init?.headers).get("authorization"),
      });
      return openRouterAnswer({ title: "Song", artist: "Artist", album: "Album", confidence: "high" }, 0.0001);
    };
    const song = await identifySong(video, { fetch, apiKey: "sk-or-test", model: "cheap/model", signal: new AbortController().signal });
    expect(song).toEqual({ title: "Song", artist: "Artist", album: "Album", durationSeconds: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(calls[0]!.auth).toBe("Bearer sk-or-test");
    expect(calls[0]!.body["model"]).toBe("cheap/model");
    expect(calls[0]!.body["response_format"]).toMatchObject({
      type: "json_schema",
      json_schema: { name: "song_identity", strict: true },
    });
    const prompt = JSON.stringify(calls[0]!.body["messages"]);
    expect(prompt).toContain("Artist - Song (Official Video)");
    expect(prompt).toContain("Description (first 800 characters)");
    expect(prompt.length).toBeLessThan(4000);
  });

  test("identifySong falls back deterministically without a key or when the model fails", async () => {
    expect(fallbackIdentity(video)).toEqual({
      title: "Song (Official Video)",
      artist: "Artist",
      album: null,
      durationSeconds: 200,
    });
    expect(fallbackIdentity({ ...video, title: "Only Video", uploader: "Channel" })).toEqual({
      title: "Only Video",
      artist: "Channel",
      album: null,
      durationSeconds: 200,
    });

    const noKey = await identifySong(video, {
      fetch: () => Promise.reject(new Error("must not be called")),
    });
    expect(noKey).toEqual({ title: "Song (Official Video)", artist: "Artist", album: null, durationSeconds: 200 });

    const broken: FetchLike = async () => new Response("nope", { status: 500 });
    const fallback = await identifySong(video, { fetch: broken, apiKey: "sk-or-test", log: () => {} });
    expect(fallback).toEqual({ title: "Song (Official Video)", artist: "Artist", album: null, durationSeconds: 200 });
  });

  test("createLyricsChecker cuts a 45 second window, sends audio and parses the verdict", async () => {
    const cuts: Array<{ from: number; seconds: number }> = [];
    const bodies: Array<Record<string, unknown>> = [];
    const fetch: FetchLike = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return openRouterAnswer({ verdict: "match", reason: "same verses" }, 0.003);
    };
    const checker = createLyricsChecker({
      apiKey: "sk-or-test",
      model: "cheap/model",
      maxLyricsChars: 12,
      cutter: async (_audio, from, seconds) => {
        cuts.push({ from, seconds });
        return { bytes: new Uint8Array([1, 2, 3]), format: "mpeg" };
      },
    });
    const result = await checker.check({
      audioPath: "/tmp/song.m4a",
      song: { title: "Song", artist: "Artist", durationSeconds: 200 },
      lyrics: "these lyrics are definitely longer than twelve",
      language: "en",
      signal: new AbortController().signal,
      fetch,
      log: () => {},
    });
    expect(cuts).toEqual([{ from: 60, seconds: 45 }]);
    expect(result).toEqual({ verdict: "match", reason: "same verses", model: "cheap/model", costUsd: 0.003 });
    const body = bodies[0]!;
    expect(body["model"]).toBe("cheap/model");
    expect(JSON.stringify(body)).toContain('"input_audio"');
    expect(JSON.stringify(body)).toContain('"format":"mp3"');
    const prompt = JSON.stringify(body["messages"]);
    expect(prompt).toContain("Title: Song");
    expect(prompt).toContain("Artist: Artist");
    expect(prompt).toContain("Language: en");
    expect(prompt).toContain("[truncated]");
    expect(prompt).not.toContain("definitely longer");
  });

  test("a check call for a short song starts at zero and an invalid verdict is a provider error", async () => {
    const cuts: Array<{ from: number; seconds: number }> = [];
    const checker = createLyricsChecker({
      apiKey: "sk-or-test",
      cutter: async (_audio, from, seconds) => {
        cuts.push({ from, seconds });
        return { bytes: new Uint8Array([1]), format: "mpeg" };
      },
      fetch: async () => openRouterAnswer({ verdict: "maybe", reason: "?" }),
    });
    await expect(
      checker.check({
        audioPath: "/tmp/song.m4a",
        song: { title: "Song", durationSeconds: 30 },
        lyrics: "lyrics",
        signal: new AbortController().signal,
        fetch: () => Promise.reject(new Error("the option fetch wins")),
        log: () => {},
      }),
    ).rejects.toBeInstanceOf(LyricsCheckError);
    expect(cuts).toEqual([{ from: 0, seconds: 30 }]);
  });
});

describe("lyrics sources and lookup", () => {
  test("searchLrclib uses User-Agent, skips instrumental/empty records and strips synced timestamps", async () => {
    const seen: Array<{ url: string; userAgent: string | null }> = [];
    const fetch: FetchLike = async (url, init) => {
      seen.push({ url, userAgent: new Headers(init?.headers).get("user-agent") });
      return jsonResponse([
        { id: 1, trackName: "Song", artistName: "Artist", albumName: "Album", duration: 200, instrumental: true, plainLyrics: "x" },
        { id: 2, trackName: "Song", artistName: "Artist", albumName: "Album", duration: 200, instrumental: false, plainLyrics: "" },
        {
          id: 3,
          trackName: "Song",
          artistName: "Artist",
          albumName: "Album",
          duration: 200,
          instrumental: false,
          plainLyrics: "",
          syncedLyrics: "[00:01.00] linha um\n[00:02.00] linha dois",
        },
      ]);
    };
    const found = await searchLrclib(query, { fetch, userAgent: "pitch/1.0 (+https://example.test)" });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      id: "lrclib:3",
      source: "lrclib",
      title: "Song",
      artist: "Artist",
      album: "Album",
      durationSeconds: 200,
      lyrics: "linha um\nlinha dois",
    });
    expect(seen[0]!.userAgent).toBe("pitch/1.0 (+https://example.test)");
    expect(seen[0]!.url).toContain("https://lrclib.net/api/get?");
    expect(seen[0]!.url).toContain("duration=200");
  });

  test("searchLrclib falls back to search and reports rate limits with Retry-After", async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      if (urls.length === 1) return new Response("{}", { status: 404 });
      return jsonResponse([
        { id: 9, trackName: "Song", artistName: "Artist", albumName: "Album", duration: 200, plainLyrics: "letra" },
      ]);
    };
    const found = await searchLrclib(query, { fetch, userAgent: "pitch/1.0" });
    expect(found.map((item) => item.id)).toEqual(["lrclib:9"]);
    expect(urls[1]).toContain("https://lrclib.net/api/search?");

    const limited = searchLrclib(query, {
      fetch: async () => new Response("busy", { status: 429, headers: { "retry-after": "12" } }),
      userAgent: "pitch/1.0",
    });
    await expect(limited).rejects.toMatchObject({ name: "LyricsRateLimitError", retryAfterMs: 12_000 });
  });

  test("searchMusixmatch maps a matcher body and treats non-200 status as empty", async () => {
    const fetch: FetchLike = async () =>
      jsonResponse({
        message: {
          header: { status_code: 200 },
          body: { lyrics: { lyrics_body: "linha da letra", lyrics_track_id: 77 } },
        },
      });
    const found = await searchMusixmatch(query, { fetch, apiKey: "mx-key" });
    expect(found).toEqual([
      {
        id: "musixmatch:77",
        source: "musixmatch",
        title: "Song",
        artist: "Artist",
        album: "Album",
        durationSeconds: 200,
        lyrics: "linha da letra",
      },
    ]);

    const empty = await searchMusixmatch(query, {
      fetch: async () => jsonResponse({ message: { header: { status_code: 404 }, body: {} } }),
      apiKey: "mx-key",
    });
    expect(empty).toEqual([]);
  });

  test("lookupSong identifies, tries sources in order, ranks exact matches first and exposes remainingChecks", async () => {
    const attempts = memoryLyricsAttempts();
    await attempts.consume("dQw4w9WgXcQ", 3);
    const wrong: LyricsCandidate = {
      id: "lrclib:2",
      source: "lrclib",
      title: "Other",
      artist: "Other",
      album: null,
      durationSeconds: 200,
      lyrics: "outra",
    };
    const result = await lookupSong({
      youtubeUrl: "https://youtu.be/dQw4w9WgXcQ",
      videoInfo: async () => video,
      identify: async (): Promise<SongIdentity> => ({ title: "Song", artist: "Artist", album: "Album", durationSeconds: 200 }),
      sources: [
        {
          name: "lrclib",
          search: async () => [wrong, lrclibCandidate],
        },
        { name: "musixmatch", search: async () => [] },
      ],
      attempts,
      checkConfig: { enabled: true, maxAttempts: 3 },
      log: () => {},
      signal: new AbortController().signal,
    });
    expect(result.youtubeUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(result.video).toEqual({ title: video.title, uploader: video.uploader, durationSeconds: 200 });
    expect(result.song).toEqual({ title: "Song", artist: "Artist", album: "Album", durationSeconds: 200 });
    expect(result.candidates.map((item) => item.id)).toEqual(["lrclib:1", "lrclib:2"]);
    expect(result.remainingChecks).toBe(2);
    expect(result.lyricsError).toBeUndefined();
  });

  test("lookupSong falls back to Musixmatch and reports lyrics_unavailable when every source fails", async () => {
    const fallback = await lookupSong({
      youtubeUrl: SONG_URL,
      videoInfo: async () => video,
      identify: async () => ({ title: "Song", artist: "Artist", album: null, durationSeconds: 200 }),
      sources: [
        { name: "lrclib", search: async () => Promise.reject(new LyricsRateLimitError("busy", 1000)) },
        {
          name: "musixmatch",
          search: async () => [{ ...lrclibCandidate, id: "musixmatch:1", source: "musixmatch" }],
        },
      ],
      checkConfig: { enabled: false, maxAttempts: 3 },
      log: () => {},
      signal: new AbortController().signal,
    });
    expect(fallback.candidates.map((item) => item.source)).toEqual(["musixmatch"]);
    expect(fallback.remainingChecks).toBeNull();
    expect(fallback.lyricsError).toBeUndefined();

    const empty = await lookupSong({
      youtubeUrl: SONG_URL,
      videoInfo: async () => video,
      identify: async () => ({ title: "Song", artist: "Artist", album: null, durationSeconds: 200 }),
      sources: [
        { name: "lrclib", search: async () => [] },
        { name: "musixmatch", search: async () => [] },
      ],
      checkConfig: { enabled: false, maxAttempts: 3 },
      log: () => {},
      signal: new AbortController().signal,
    });
    expect(empty.candidates).toEqual([]);
    expect(empty.lyricsError).toBe("lyrics_unavailable");

    await expect(
      lookupSong({
        youtubeUrl: "https://example.test/watch?v=dQw4w9WgXcQ",
        videoInfo: async () => video,
        identify: async () => fallbackIdentity(video),
        sources: [],
        checkConfig: { enabled: false, maxAttempts: 3 },
        log: () => {},
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/bad_request/);
  });
});

describe("lyrics attempt store (memory)", () => {
  test("consume stops at the limit, refund never goes below zero, prune removes old rows", async () => {
    const attempts = memoryLyricsAttempts();
    expect(await attempts.state("vid")).toEqual({ used: 0 });
    expect(await attempts.consume("vid", 2)).toEqual({ allowed: true, used: 1 });
    expect(await attempts.consume("vid", 2)).toEqual({ allowed: true, used: 2 });
    expect(await attempts.consume("vid", 2)).toEqual({ allowed: false, used: 2 });
    expect(await attempts.state("vid")).toEqual({ used: 2 });
    await attempts.refund("vid");
    await attempts.refund("vid");
    await attempts.refund("vid");
    expect(await attempts.state("vid")).toEqual({ used: 0 });
    expect(await attempts.consume("vid", 0)).toEqual({ allowed: false, used: 0 });
    await attempts.consume("vid", 1);
    await attempts.prune(new Date(Date.now() + 60_000));
    expect(await attempts.state("vid")).toEqual({ used: 0 });
  });
});

/** A tiny in-memory SongStore so the check step runs without a database. */
function memorySongs(): SongStore {
  const rows = new Map<string, SongRow>();
  const charts = new Map<string, string>();
  return {
    async create(row) {
      rows.set(row.id, {
        id: row.id,
        status: "queued",
        reached: "queued",
        title: null,
        duration: null,
        piano: null,
        error: null,
        createdAt: row.createdAt,
        finishedAt: null,
      });
    },
    async get(id) {
      return rows.get(id) ?? null;
    },
    async update(id, patch: SongPatch) {
      const row = rows.get(id);
      if (row === undefined) return;
      const { chart, ...rest } = patch;
      if (chart !== undefined) charts.set(id, chart);
      const defined = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
      rows.set(id, { ...row, ...defined });
    },
    async remove(id) {
      rows.delete(id);
      charts.delete(id);
    },
    async chart(id) {
      return charts.get(id) ?? null;
    },
    async ids() {
      return [...rows.keys()];
    },
    async failInterrupted() {
      return [];
    },
    async forgetLost() {
      return 0;
    },
    async pianosComing() {
      return [];
    },
    async expire() {
      return [];
    },
  };
}

async function checkHarness(options: {
  checker?: LyricsChecker;
  maxAttempts?: number;
  attempts?: LyricsAttempts;
  limits?: JobDeps["limits"];
  timers?: JobDeps["timers"];
}): Promise<{ jobs: Jobs; songs: SongStore; logs: string[]; attempts: LyricsAttempts }> {
  const attempts = options.attempts ?? memoryLyricsAttempts();
  const store = memoryStore();
  const songs = memorySongs();
  const logs: string[] = [];
  const deps: JobDeps = {
    fetchSong: async () => ({ audioPath: "audio.m4a", title: "Fixture song", duration: 2 }),
    timers: options.timers ?? { elevenlabs: timerThat(async () => laTiming()) },
    pitch: await fixturePitch(),
    muxPiano: memoryMuxer(store),
    store,
    songs,
    now: () => 1_000,
    log: (line) => {
      logs.push(line);
    },
    http: () => Promise.resolve(new Response("{}")),
    limits: options.limits ?? LIMITS,
    ...(options.checker === undefined ? {} : { lyricsCheck: options.checker }),
    lyricsAttempts: attempts,
    lyricsCheckMaxAttempts: options.maxAttempts ?? 3,
  };
  return { jobs: createJobs(deps), songs, logs, attempts };
}

const mismatchChecker: LyricsChecker = {
  model: "cheap/model",
  async check() {
    return { verdict: "mismatch", reason: "outra letra", model: "cheap/model", costUsd: 0.0012 };
  },
};

describe("jobs lyrics check step", () => {
  test("a mismatch fails the job, spends one attempt and keeps remainingChecks", async () => {
    const h = await checkHarness({ checker: mismatchChecker });
    const id = songId("check1");
    await h.jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "letra errada", artist: "Artist" });
    await h.jobs.idle();
    const job = await h.jobs.get(id);
    expect(job?.status).toBe("failed");
    expect(job?.error).toEqual({ code: "lyrics_mismatch", message: "outra letra", remainingChecks: 2 });
    expect(await h.attempts.state("dQw4w9WgXcQ")).toEqual({ used: 1 });
    expect(h.logs.some((line) => line.includes("lyrics check mismatch (cheap/model, $0.0012)"))).toBe(true);
  });

  test("a checker provider error refunds the attempt and fails as lyrics_check_failed", async () => {
    const checker: LyricsChecker = {
      model: "cheap/model",
      async check() {
        throw new LyricsCheckError("model timed out");
      },
    };
    const h = await checkHarness({ checker });
    const id = songId("check2");
    await h.jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "letra" });
    await h.jobs.idle();
    const job = await h.jobs.get(id);
    expect(job?.error).toEqual({ code: "lyrics_check_failed", message: "model timed out" });
    expect(await h.attempts.state("dQw4w9WgXcQ")).toEqual({ used: 0 });
  });

  test("a check timeout refunds the attempt and fails as lyrics_check_failed", async () => {
    const checker: LyricsChecker = {
      model: "cheap/model",
      async check() {
        const error = new Error("the check took too long");
        error.name = "AbortError";
        throw error;
      },
    };
    const h = await checkHarness({ checker });
    const id = songId("check2b");
    await h.jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "letra" });
    await h.jobs.idle();
    const job = await h.jobs.get(id);
    expect(job?.error).toEqual({ code: "lyrics_check_failed", message: "the check took too long" });
    expect(await h.attempts.state("dQw4w9WgXcQ")).toEqual({ used: 0 });
  });

  test("no attempts left fails with lyrics_check_limit and never calls the model", async () => {
    const attempts = memoryLyricsAttempts();
    for (let i = 0; i < 3; i += 1) await attempts.consume("dQw4w9WgXcQ", 3);
    let called = false;
    const checker: LyricsChecker = {
      model: "cheap/model",
      async check() {
        called = true;
        return { verdict: "match", reason: "ok", model: "cheap/model", costUsd: null };
      },
    };
    const h = await checkHarness({ checker, attempts, maxAttempts: 3 });
    const id = songId("check3");
    await h.jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "letra" });
    await h.jobs.idle();
    const job = await h.jobs.get(id);
    expect(called).toBe(false);
    expect(job?.error).toEqual({
      code: "lyrics_check_limit",
      message: "no check attempts left; send anyway or edit the lyrics",
      remainingChecks: 0,
    });
  });

  test("a mismatch stops before the paid timing call", async () => {
    let timed = 0;
    const h = await checkHarness({
      checker: mismatchChecker,
      timers: {
        elevenlabs: {
          name: "elevenlabs",
          model: "forced-alignment",
          async time() {
            timed += 1;
            return laTiming();
          },
        },
      },
    });
    const id = songId("checkOrder");
    await h.jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "letra errada" });
    await h.jobs.idle();
    expect(timed).toBe(0);
    expect((await h.jobs.get(id))?.error?.code).toBe("lyrics_mismatch");
  });

  test("uploads and a server with no checker skip the check", async () => {
    let called = false;
    const checker: LyricsChecker = {
      model: "cheap/model",
      async check() {
        called = true;
        return { verdict: "match", reason: "ok", model: "cheap/model", costUsd: null };
      },
    };
    const withChecker = await checkHarness({ checker });
    const upload = songId("checkUpload");
    await withChecker.jobs.create(upload, { lyrics: "la\nla" });
    await withChecker.jobs.idle();
    expect(called).toBe(false);
    expect((await withChecker.jobs.get(upload))?.status).toBe("done");

    const disabled = await checkHarness({});
    const linked = songId("checkDisabled");
    await disabled.jobs.create(linked, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await disabled.jobs.idle();
    expect((await disabled.jobs.get(linked))?.status).toBe("done");
    expect(await disabled.attempts.state("dQw4w9WgXcQ")).toEqual({ used: 0 });
  });

  test("the watchdog includes the check budget when a check never answers", async () => {
    const checker: LyricsChecker = {
      model: "cheap/model",
      async check() {
        return new Promise(() => {});
      },
    };
    const h = await checkHarness({
      checker,
      limits: { ...LIMITS, fetchBudgetMs: 5, timingBudgetMs: 5, pitchBudgetMs: 5, pianoBudgetMs: 5, lyricsCheckBudgetMs: 60 },
    });
    const started = Date.now();
    const id = songId("checkHung");
    await h.jobs.create(id, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await h.jobs.idle();
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect((await h.jobs.get(id))?.error?.code).toBe("internal");
  });

  test("lyricsCheckOverride skips the check and matches continue to a done song", async () => {
    let called = false;
    const checker: LyricsChecker = {
      model: "cheap/model",
      async check() {
        called = true;
        return { verdict: "match", reason: "ok", model: "cheap/model", costUsd: null };
      },
    };
    const h = await checkHarness({ checker });
    const overridden = songId("check4");
    await h.jobs.create(overridden, { youtubeUrl: SONG_URL, lyrics: "la\nla", lyricsCheckOverride: true });
    await h.jobs.idle();
    expect(called).toBe(false);
    expect((await h.jobs.get(overridden))?.status).toBe("done");
    expect(await h.attempts.state("dQw4w9WgXcQ")).toEqual({ used: 0 });

    const matched = songId("check5");
    await h.jobs.create(matched, { youtubeUrl: SONG_URL, lyrics: "la\nla" });
    await h.jobs.idle();
    expect(called).toBe(true);
    expect((await h.jobs.get(matched))?.status).toBe("done");
    expect(await h.attempts.state("dQw4w9WgXcQ")).toEqual({ used: 1 });
  });
});

describe.skipIf(!DB_READY)("lyrics attempt store (Postgres)", () => {
  test("consume stops at maxAttempts, refund floors at zero, prune removes old rows", async () => {
    const pool = getPool();
    await pool.query("truncate lyrics_attempts");
    const attempts = pgLyricsAttempts(pool);
    expect(await attempts.consume("vidpg", 2)).toEqual({ allowed: true, used: 1 });
    expect(await attempts.consume("vidpg", 2)).toEqual({ allowed: true, used: 2 });
    expect(await attempts.consume("vidpg", 2)).toEqual({ allowed: false, used: 2 });
    await attempts.refund("vidpg");
    await attempts.refund("vidpg");
    await attempts.refund("vidpg");
    expect(await attempts.state("vidpg")).toEqual({ used: 0 });
    expect(await attempts.consume("vidpg", 0)).toEqual({ allowed: false, used: 0 });
    await attempts.consume("vidpg", 1);
    await attempts.prune(new Date(Date.now() + 60_000));
    expect(await attempts.state("vidpg")).toEqual({ used: 0 });
  });
});
