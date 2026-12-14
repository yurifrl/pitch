/**
 * The phone's `SongFs`: one folder per song under `Documents/songs`, through
 * expo-file-system's `Directory` and `File` (SDK 58). Documents, not the cache,
 * because the OS may empty a cache and a song is a song until I delete it.
 */

import { Directory, File, Paths } from "expo-file-system";

import { DownloadError, type SongFs } from "./fs";

/** The native download error says "response has status 404"; anything else never got an answer. */
function downloadStatus(error: unknown): number | null {
  const match = /status (\d{3})/.exec(error instanceof Error ? error.message : String(error));
  return match === null ? null : Number(match[1]);
}

export function expoFs(rootName = "songs"): SongFs {
  const root = new Directory(Paths.document, rootName);

  function folder(name: string, create = false): Directory {
    const dir = new Directory(root, name);
    if (create && !dir.exists) dir.create({ intermediates: true, idempotent: true });
    return dir;
  }

  return {
    async folders() {
      if (!root.exists) return [];
      return root.list().flatMap((node) => (node instanceof Directory ? [node.name] : []));
    },

    async files(name) {
      const dir = folder(name);
      if (!dir.exists) return [];
      return dir.list().flatMap((node) => (node instanceof File ? [{ name: node.name, size: node.size ?? 0 }] : []));
    },

    async read(name, file) {
      const target = new File(folder(name), file);
      return target.exists ? target.text() : null;
    },

    async write(name, file, text) {
      const target = new File(folder(name, true), file);
      if (!target.exists) target.create();
      await target.write(text);
    },

    async replace(name, file, text) {
      const dir = folder(name, true);
      const side = new File(dir, `${file}.part`);
      if (side.exists) side.delete();
      side.create();
      await side.write(text);
      // A move inside one folder is a rename: the old file stays whole until
      // the new one is complete. (expo-file-system removes the old file and
      // renames in two calls, so a crash between them leaves only the side
      // file; the library then reads the song from the editor's draft.)
      await side.move(new File(dir, file), { overwrite: true });
    },

    async download(name, file, url, headers) {
      const target = new File(folder(name, true), file);
      try {
        await File.downloadFileAsync(url, target, { headers: { ...headers }, idempotent: true });
      } catch (error) {
        const status = downloadStatus(error);
        throw new DownloadError(status, status === null ? "the download never arrived" : `the download answered ${status}`);
      }
    },

    async remove(name, file) {
      if (file === undefined) {
        const dir = folder(name);
        if (dir.exists) dir.delete();
        return;
      }
      const target = new File(folder(name), file);
      if (target.exists) target.delete();
    },

    uri(name, file) {
      return new File(folder(name), file).uri;
    },
  };
}
