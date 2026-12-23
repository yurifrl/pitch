import { describe, expect, test } from "bun:test";
import {
  ERROR_CODES,
  JOB_ID_LENGTH,
  JOB_STATUSES,
  PIANO_STATES,
  isErrorCode,
  isJobId,
  isPianoState,
  isYouTubeVideoId,
  jobProgress,
  newJobId,
  stepAtProgress,
  youtubeVideoId,
  youtubeWatchUrl,
  youtubeWatchUrlFromId,
} from "../src/contract";

describe("the phone's contract", () => {
  test("knows each error code once", () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(isErrorCode("too_long")).toBe(true);
    for (const code of ["lyrics_mismatch", "lyrics_check_failed", "lyrics_check_limit", "lyrics_unavailable"]) {
      expect(isErrorCode(code)).toBe(true);
    }
    expect(isErrorCode("teapot")).toBe(false);
    expect(isErrorCode(42)).toBe(false);
  });

  test("makes a song id of eleven URL-safe characters, a new one every time", () => {
    const ids = new Set(Array.from({ length: 200 }, newJobId));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toHaveLength(JOB_ID_LENGTH);
      expect(isJobId(id)).toBe(true);
    }
    // All 64 characters come up: a mask that dropped some would still pass the
    // shape check while quietly narrowing the id to guess at.
    expect(new Set([...ids].join("")).size).toBe(64);
  });

  test("takes an id of its own shape and nothing else, the UUIDs it replaced included", () => {
    expect(isJobId("mInePr0p0sd")).toBe(true);
    expect(isJobId("3f2504e0-4f89-11d3-9a0c-0305e82c3301")).toBe(false);
    expect(isJobId("too-short")).toBe(false);
    expect(isJobId("twelve-chars")).toBe(false);
    expect(isJobId("has a space")).toBe(false);
    expect(isJobId("dots.and/sl")).toBe(false);
    expect(isJobId(undefined)).toBe(false);
  });

  test("says a piano is coming, ready or not coming, and nothing else", () => {
    expect(PIANO_STATES).toEqual(["coming", "ready", "none"]);
    for (const state of PIANO_STATES) expect(isPianoState(state)).toBe(true);
    // A state a newer server adds is not one this app acts on: it reads as absent.
    expect(isPianoState("queued")).toBe(false);
    expect(isPianoState(undefined)).toBe(false);
  });

  test("ends a job in done or failed, after the four working steps", () => {
    // Closed for good: installed apps reject a status outside this list.
    expect(JOB_STATUSES).toEqual(["queued", "fetching", "timing", "pitch", "building", "done", "failed"]);
  });

  test("measures progress in fifths, and reads a progress back as the step it stands for", () => {
    expect(jobProgress("queued")).toBe(0);
    expect(jobProgress("pitch")).toBeCloseTo(0.6);
    expect(jobProgress("done")).toBe(1);
    for (const step of ["queued", "fetching", "timing", "pitch", "building", "done"] as const) {
      expect(stepAtProgress(jobProgress(step))).toBe(step);
    }
    expect(stepAtProgress(-1)).toBe("queued");
    expect(stepAtProgress(7)).toBe("done");
  });

  test("extracts the eleven-character video id from the same watch hosts", () => {
    expect(youtubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeVideoId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeVideoId("https://music.youtube.com/watch?v=dQw4w9WgXcQ&t=12")).toBe("dQw4w9WgXcQ");
    expect(youtubeVideoId("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youtubeVideoId("https://www.youtube.com/watch?v=short")).toBeNull();
    expect(youtubeWatchUrl("https://youtu.be/dQw4w9WgXcQ")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(isYouTubeVideoId("dQw4w9WgXcQ")).toBe(true);
    expect(isYouTubeVideoId("short")).toBe(false);
    expect(youtubeWatchUrlFromId("dQw4w9WgXcQ")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(youtubeWatchUrlFromId("../etc")).toBeNull();
  });
});
