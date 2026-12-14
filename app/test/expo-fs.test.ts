import { describe, expect, mock, test } from "bun:test";
import { DownloadError, memoryFs, type SongFs } from "../src/storage/fs";
import { fakeExpoFileSystem } from "./fake-expo-fs";
import { BASE, JOB, SECRET } from "./fakes";

const fake = fakeExpoFileSystem();
mock.module("expo-file-system", () => fake.module);
const { DOWNLOAD_HEADROOM_BYTES, downloadStatus, expoFs } = await import("../src/storage/expo-fs");

const url = `${BASE}/songs/${JOB}/video`;
const headers = { "X-Pitch-Secret": SECRET };

/** A fresh phone disk under the fake module, and the port on it. */
function phone(): { fs: SongFs; disk: typeof fake.disk } {
  fake.disk.files.clear();
  fake.disk.dirs.clear();
  fake.disk.dirs.add("doc");
  fake.disk.downloads.length = 0;
  fake.disk.free = 10 * 1024 * 1024 * 1024;
  fake.disk.download = async () => new Uint8Array(10);
  fake.disk.crashNextMove = false;
  fake.disk.crashNextWrite = false;
  return { fs: expoFs(), disk: fake.disk };
}

/** What every `SongFs` must do, run against the phone's and the in-memory one. */
for (const [name, make] of [
  ["the phone's", () => phone().fs],
  ["the in-memory", () => memoryFs(async () => new Response(new Uint8Array(10)))],
] as const) {
  describe(`${name} file system, behind the SongFs port`, () => {
    test("writes, reads, lists, and removes", async () => {
      const fs = make();
      expect(await fs.folders()).toEqual([]);
      expect(await fs.read(JOB, "meta.json")).toBeNull();
      await fs.write(JOB, "meta.json", "{}");
      await fs.write(JOB, "meta.json", '{"a":1}');
      expect(await fs.read(JOB, "meta.json")).toBe('{"a":1}');
      await fs.download(JOB, "video.mp4", url, headers);
      expect(await fs.folders()).toEqual([JOB]);
      expect((await fs.files(JOB)).map((file) => file.name).sort()).toEqual(["meta.json", "video.mp4"]);
      await fs.remove(JOB, "meta.json");
      expect((await fs.files(JOB)).map((file) => file.name)).toEqual(["video.mp4"]);
      await fs.remove(JOB);
      await fs.remove(JOB);
      expect(await fs.files(JOB)).toEqual([]);
    });
  });
}

describe("the phone's file system", () => {
  test("writes through a temporary file, so a write killed midway leaves the old text", async () => {
    const { fs, disk } = phone();
    await fs.write(JOB, "meta.json", "old and whole");
    disk.crashNextWrite = true;
    await expect(fs.write(JOB, "meta.json", "new and longer text")).rejects.toThrow();
    expect(await fs.read(JOB, "meta.json")).toBe("old and whole");
    expect((await fs.files(JOB)).map((file) => file.name)).toEqual(["meta.json"]);
  });

  test("finishes a write killed between removing the old file and moving the new one in", async () => {
    const { fs, disk } = phone();
    await fs.write(JOB, "meta.json", "old");
    disk.crashNextMove = true;
    await expect(fs.write(JOB, "meta.json", "new")).rejects.toThrow();
    expect(disk.files.has(`doc/songs/${JOB}/meta.json`)).toBe(false);
    expect((await fs.files(JOB)).map((file) => file.name)).toEqual(["meta.json"]);
    expect(await fs.read(JOB, "meta.json")).toBe("new");
  });

  test("names a refused download by its status, on iOS and on Android", async () => {
    expect(downloadStatus("response has status 404")).toBe(404);
    expect(downloadStatus("response has status: 404")).toBe(404);
    expect(downloadStatus("server returned HTTP 401")).toBe(401);
    expect(downloadStatus("The Internet connection appears to be offline.")).toBeNull();

    const { fs, disk } = phone();
    for (const [message, failure, status] of [
      ["Unable to download a file: response has status: 404", "not_found", 404],
      ["Unable to download a file: response has status: 401", "unauthorized", 401],
      ["Unable to download a file: response has status 500", "bad_answer", 500],
      ["Unable to resolve host", "network", null],
      ["write failed: ENOSPC (No space left on device)", "storage", null],
    ] as const) {
      disk.download = async () => {
        throw new Error(message);
      };
      const error = (await fs.download(JOB, "video.mp4", url, headers).catch((caught: unknown) => caught)) as DownloadError;
      expect(error).toBeInstanceOf(DownloadError);
      expect(error.failure).toBe(failure);
      expect(error.status).toBe(status);
    }
  });

  test("refuses to start a download on a phone without room for it", async () => {
    const { fs, disk } = phone();
    disk.free = DOWNLOAD_HEADROOM_BYTES - 1;
    const error = (await fs.download(JOB, "video.mp4", url, headers).catch((caught: unknown) => caught)) as DownloadError;
    expect(error.failure).toBe("storage");
    expect(disk.downloads).toEqual([]);
  });

  test("hands the cancel signal and the headers to the native download", async () => {
    const { fs, disk } = phone();
    const controller = new AbortController();
    await fs.download(JOB, "video.mp4", url, headers, controller.signal);
    expect(disk.downloads[0]).toEqual({ url, signal: controller.signal, headers });
    controller.abort();
    await expect(fs.download(JOB, "chart.part", url, headers, controller.signal)).rejects.toBeInstanceOf(DownloadError);
  });
});
