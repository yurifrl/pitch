import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diskStore } from "../src/files";
import { STORE_FILES, type FileStore } from "../src/jobs";
import { songId } from "./song-fakes";

/** Runs `work` against a store on a volume of its own, and takes the volume away after. */
async function onAVolume(work: (store: FileStore, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pitch-store-"));
  try {
    await work(diskStore(dir), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the disk store", () => {
  test("names the job folders it owns, and nothing else the volume holds", async () => {
    await onAVolume(async (store, dir) => {
      const [first, second] = [songId("first"), songId("second")];
      await store.put(first, "video", "abcdefghij");
      await store.put(second, "video", "klmnopqrst");
      // A mounted volume's own contents: not id-shaped, so not this service's.
      await mkdir(join(dir, "lost+found"), { recursive: true });
      await Bun.write(join(dir, "lost+found", "keep"), "x");

      // What the boot sweep compares against the rows: were `lost+found` in
      // this list, a volume with no songs on it would lose its own files.
      expect((await store.folders()).sort()).toEqual([first, second].sort());

      await store.remove(first);
      expect(await store.folders()).toEqual([second]);
      expect((await readdir(dir)).sort()).toEqual(["lost+found", second].sort());
    });
  });

  test("serves a whole file or a slice of one, and says when there is none", async () => {
    await onAVolume(async (store) => {
      const id = songId("sliced");
      await store.put(id, "video", "abcdefghij");

      expect(await store.stat(id, "video")).toEqual({ size: 10 });
      expect(new TextDecoder().decode(await store.read(id, "video"))).toBe("abcdefghij");
      expect(new TextDecoder().decode(await store.read(id, "video", { start: 2, end: 4 }))).toBe("cde");
      // The piano step never ran for this song, so there is nothing to serve.
      expect(await store.stat(id, "piano")).toBeNull();
    });
  });

  test("refuses a name that is not a job id before it builds a path from it", async () => {
    await onAVolume(async (store, dir) => {
      expect(() => store.dir("../../etc")).toThrow("not a job id");
      await expect(store.put("..", "upload", "x")).rejects.toThrow("not a job id");
      expect(store.dir(songId("inside"))).toBe(join(dir, songId("inside")));
      expect(STORE_FILES.upload).toBe("upload.bin");
    });
  });
});
