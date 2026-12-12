import { describe, expect, test } from "bun:test";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { diskStore } from "../server/api/files";

const ROOT = resolve(import.meta.dir, "..");

describe("the disk store", () => {
  test("boot sweeps the job folders it owns and leaves the volume's own files", async () => {
    const dir = resolve(ROOT, "out", `store-test-${process.pid}`);
    const store = diskStore(dir);
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    try {
      await store.put(first, "chart", "{}");
      await store.put(second, "upload", new Uint8Array(4));
      // A mount point's own contents: not id-shaped, so not this service's.
      await mkdir(join(dir, "lost+found"), { recursive: true });
      await Bun.write(join(dir, "lost+found", "keep"), "x");

      expect(await store.clear()).toBe(2);
      expect((await readdir(dir)).sort()).toEqual(["lost+found"]);
      expect(await store.stat(first, "chart")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
