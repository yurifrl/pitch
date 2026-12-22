import { describe, expect, test } from "bun:test";
import { createApp, type AppDeps } from "../src/app";
import { memoryLyricsAttempts } from "../src/lyrics/attempts";
import { SongError, type Jobs, type NewSong } from "../src/jobs";
import type { LookupResult } from "@shared/contract";
import { memoryStore } from "./song-fakes";

const URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

const RESULT: LookupResult = {
  youtubeUrl: URL,
  video: { title: "Song", uploader: "Channel", durationSeconds: 200 },
  song: { title: "Song", artist: "Artist", album: null, durationSeconds: 200 },
  candidates: [],
  remainingChecks: 2,
};

function fakeJobs(seen: NewSong[]): Jobs {
  return {
    timings: ["elevenlabs"],
    piano: false,
    async create(_id, song) {
      seen.push(song);
    },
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
  const seen: NewSong[] = [];
  const deps: AppDeps = {
    jobs: fakeJobs(seen),
    store: memoryStore(),
    maxUploadBytes: 1024 * 1024,
    log: () => {},
    ...overrides,
  };
  return { app: createApp(deps), seen };
}

describe("POST /songs/lookup", () => {
  test("validates the link and returns the lookup result", async () => {
    const calls: Array<{ url: string; aborted: boolean }> = [];
    const { app } = appWith({
      lookup: async (url, { signal }) => {
        calls.push({ url, aborted: signal.aborted });
        return RESULT;
      },
    });
    const bad = await app.request("/songs/lookup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: "https://example.com/watch?v=dQw4w9WgXcQ" }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "bad_request" } });

    const ok = await app.request("/songs/lookup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: URL }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual(RESULT);
    expect(calls).toEqual([{ url: URL, aborted: false }]);
  });

  test("maps a lookup video failure to its SongError code", async () => {
    const { app } = appWith({
      lookup: async () => {
        throw new SongError("youtube_blocked", "bot check");
      },
    });
    const answer = await app.request("/songs/lookup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: URL }),
    });
    expect(answer.status).toBe(400);
    expect(await answer.json()).toMatchObject({ error: { code: "youtube_blocked", message: "bot check" } });
  });
});

describe("POST /songs lyrics fields and limit precheck", () => {
  test("passes artist and override through JSON, and rejects after three attempts unless overridden", async () => {
    const attempts = memoryLyricsAttempts();
    const videoId = "dQw4w9WgXcQ";
    for (let i = 0; i < 3; i += 1) await attempts.consume(videoId, 3);

    const checked = appWith({
      lyricsCheck: { enabled: true, maxAttempts: 3 },
      lyricsAttempts: attempts,
    });
    const refused = await checked.app.request("/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: URL, lyrics: "l", artist: "Artist", title: "Song" }),
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: { code: "lyrics_check_limit", message: "no check attempts left; send anyway or edit the lyrics", remainingChecks: 0 },
    });
    expect(checked.seen).toEqual([]);

    const allowed = await checked.app.request("/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        youtubeUrl: URL,
        lyrics: "l",
        artist: "Artist",
        title: "Song",
        lyricsCheckOverride: true,
      }),
    });
    expect(allowed.status).toBe(202);
    expect(checked.seen).toEqual([
      {
        youtubeUrl: URL,
        lyrics: "l",
        title: "Song",
        artist: "Artist",
        lyricsCheckOverride: true,
      },
    ]);
  });

  test("changed lyrics are still rejected after exhaustion unless overridden", async () => {
    const attempts = memoryLyricsAttempts();
    const videoId = "dQw4w9WgXcQ";
    for (let i = 0; i < 3; i += 1) await attempts.consume(videoId, 3);
    const { app, seen } = appWith({
      lyricsCheck: { enabled: true, maxAttempts: 3 },
      lyricsAttempts: attempts,
    });
    const refused = await app.request("/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: URL, lyrics: "letra totalmente diferente" }),
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      error: { code: "lyrics_check_limit", remainingChecks: 0 },
    });
    expect(seen).toEqual([]);
  });

  test("accepts an override before the limit and leaves the attempts alone", async () => {
    const attempts = memoryLyricsAttempts();
    const { app, seen } = appWith({
      lyricsCheck: { enabled: true, maxAttempts: 3 },
      lyricsAttempts: attempts,
    });
    const accepted = await app.request("/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: URL, lyrics: "l", lyricsCheckOverride: true }),
    });
    expect(accepted.status).toBe(202);
    expect(seen).toEqual([{ youtubeUrl: URL, lyrics: "l", lyricsCheckOverride: true }]);
    expect(await attempts.state("dQw4w9WgXcQ")).toEqual({ used: 0 });
  });

  test("reads artist and override from a multipart form, and uploads ignore the override", async () => {
    const { app, seen } = appWith({
      lyricsCheck: { enabled: true, maxAttempts: 0 },
      lyricsAttempts: memoryLyricsAttempts(),
    });
    const form = new FormData();
    form.set("file", new File([new Uint8Array(3)], "song.mp3", { type: "audio/mpeg" }));
    form.set("lyrics", "l");
    form.set("artist", "Artist");
    form.set("title", "Song");
    form.set("lyricsCheckOverride", "true");
    const answer = await app.request("/songs", { method: "POST", body: form });
    expect(answer.status).toBe(202);
    expect(seen).toEqual([{ lyrics: "l", title: "Song", artist: "Artist" }]);
  });
});
