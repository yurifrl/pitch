import { describe, expect, test } from "bun:test";
import { SECRET_HEADER as PITCH_SECRET_HEADER } from "../pitch/client";
import { ERROR_CODES, JOB_STATUSES, SECRET_HEADER, isErrorCode, jobProgress, stepAtProgress } from "../server/api/contract";

describe("the phone's contract", () => {
  test("gates the song server with the header the pitch service already reads", () => {
    expect(SECRET_HEADER).toBe(PITCH_SECRET_HEADER);
  });

  test("knows each error code once", () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(isErrorCode("too_long")).toBe(true);
    expect(isErrorCode("teapot")).toBe(false);
    expect(isErrorCode(42)).toBe(false);
  });

  test("ends a job in done or failed, after the four working steps", () => {
    expect(JOB_STATUSES.slice(1, 5)).toEqual(["fetching", "timing", "pitch", "building"]);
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
});
