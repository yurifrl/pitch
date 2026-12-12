/**
 * The file store, on the volume the service mounts.
 *
 * One folder per job id, holding what the fetcher wrote and the chart the
 * pipeline built. Ids are checked here as well as at the edge: a folder name
 * that could step outside the data directory is refused before any path is
 * built, so a hostile id cannot read somebody else's song.
 */

import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { STORE_FILES, type ByteRange, type FileStore, type ResultName, type StoreFile } from "./jobs";

/** The ids this service hands out: `crypto.randomUUID()`, nothing else. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function diskStore(root: string): FileStore {
  const base = resolve(root);

  function dir(id: string): string {
    if (!ID.test(id)) throw new Error(`not a job id: ${JSON.stringify(id)}`);
    return join(base, id);
  }

  function pathOf(id: string, file: StoreFile): string {
    return join(dir(id), STORE_FILES[file]);
  }

  return {
    dir,

    async put(id, file, body) {
      await mkdir(dir(id), { recursive: true });
      await Bun.write(pathOf(id, file), body);
    },

    async stat(id, name: ResultName) {
      try {
        const found = await stat(pathOf(id, name));
        return { size: found.size };
      } catch {
        return null;
      }
    },

    async read(id, name: ResultName, range?: ByteRange) {
      const file = Bun.file(pathOf(id, name));
      const slice = range === undefined ? file : file.slice(range.start, range.end + 1);
      return new Uint8Array(await slice.arrayBuffer());
    },

    async remove(id) {
      await rm(dir(id), { recursive: true, force: true });
    },

    // Only id-shaped folders: whatever else lives in the mounted volume is not
    // this service's to delete.
    async clear() {
      const entries = await readdir(base, { withFileTypes: true });
      const folders = entries.filter((entry) => entry.isDirectory() && ID.test(entry.name));
      await Promise.all(folders.map((entry) => rm(join(base, entry.name), { recursive: true, force: true })));
      return folders.length;
    },
  };
}
