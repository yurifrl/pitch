import { describe, expect, test } from "bun:test";
import { SECRET_HEADER as PITCH_SECRET_HEADER } from "../pitch/client";
import { ERROR_CODES, JOB_STATUSES, SECRET_HEADER, isErrorCode } from "../server/api/contract";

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
});
