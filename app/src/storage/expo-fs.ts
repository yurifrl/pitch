/**
 * The phone's `SongFs`: one folder per song under `Documents/songs`, through
 * expo-file-system's `Directory` and `File` (SDK 58). Documents, not the cache,
 * because the OS may empty a cache and a song is a song until I delete it.
 */

import { Directory, File, Paths } from "expo-file-system";

import { failureForStatus } from "../api/client";
import { DownloadError, type SongFs } from "./fs";

/** A file being written; moved over its real name only once it is whole. */
const TEMP_SUFFIX = ".tmp";

/**
 * Room a download must find free before it starts. A song's video is about
 * 20 MB; the margin keeps the phone itself from being filled to the last byte.
 */
export const DOWNLOAD_HEADROOM_BYTES = 64 * 1024 * 1024;

/**
 * The HTTP status in a native download error, or null when no answer came.
 * iOS says "response has status 404", Android "response has status: 404", and
 * the download task "server returned HTTP 404".
 */
export function downloadStatus(message: string): number | null {
  const match = /(?:status:?|HTTP)\s*(\d{3})\b/i.exec(message);
  return match === null ? null : Number(match[1]);
}

/** A native error that says the disk is full: iOS's out-of-space, Android's ENOSPC. */
function diskFull(message: string): boolean {
  return /ENOSPC|no space left|out of space|disk (is )?full|not enough (free )?space/i.test(message);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function expoFs(rootName = "songs"): SongFs {
  const root = new Directory(Paths.document, rootName);

  function folder(name: string, create = false): Directory {
    const dir = new Directory(root, name);
    if (create && !dir.exists) dir.create({ intermediates: true, idempotent: true });
    return dir;
  }

  /**
   * A write that died between removing the old file and moving the new one in
   * leaves only the whole new text under the temporary name: finish its move.
   */
  async function settle(dir: Directory, file: string): Promise<File> {
    const target = new File(dir, file);
    if (!target.exists) {
      const temp = new File(dir, `${file}${TEMP_SUFFIX}`);
      if (temp.exists) await temp.move(target, { overwrite: true });
    }
    return new File(dir, file);
  }

  return {
    async folders() {
      if (!root.exists) return [];
      return root.list().flatMap((node) => (node instanceof Directory ? [node.name] : []));
    },

    async files(name) {
      const dir = folder(name);
      if (!dir.exists) return [];
      // A temporary file is either a finished write to complete or a half one to drop.
      for (const node of dir.list()) {
        if (!(node instanceof File) || !node.name.endsWith(TEMP_SUFFIX)) continue;
        const real = node.name.slice(0, -TEMP_SUFFIX.length);
        if (new File(dir, real).exists) node.delete();
        else await settle(dir, real);
      }
      return dir.list().flatMap((node) => (node instanceof File ? [{ name: node.name, size: node.size ?? 0 }] : []));
    },

    async read(name, file) {
      const dir = folder(name);
      if (!dir.exists) return null;
      const target = await settle(dir, file);
      return target.exists ? target.text() : null;
    },

    async write(name, file, text) {
      const dir = folder(name, true);
      // Whole under a temporary name first, then moved over the old one: a
      // reader finds the old text or the new, and `settle` finishes a move the
      // app died in the middle of.
      const temp = new File(dir, `${file}${TEMP_SUFFIX}`);
      if (!temp.exists) temp.create();
      await temp.write(text);
      await temp.move(new File(dir, file), { overwrite: true });
    },

    /**
     * No redirect guard can be set here: the native downloader takes no
     * `redirect` option and reports no final URL, and it follows a redirect with
     * the headers, the server password included. That is safe only because the
     * song server never redirects: `server/api/app.ts` answers every route
     * itself, with no `redirect()` anywhere, and `test/song-api.test.ts` checks
     * that no path the phone fetches answers 3xx. The URL is the one the API
     * client built on the server's own address, never one taken from a body.
     *
     * The native error carries a status and never the body, so the server's
     * `error.code` cannot be read here: the status alone names the failure.
     */
    async download(name, file, url, headers, signal) {
      if (Paths.availableDiskSpace < DOWNLOAD_HEADROOM_BYTES) {
        throw new DownloadError("storage", null, "the phone has no room for the song");
      }
      const target = new File(folder(name, true), file);
      try {
        await File.downloadFileAsync(url, target, {
          headers: { ...headers },
          idempotent: true,
          ...(signal === undefined ? {} : { signal }),
        });
      } catch (error) {
        const message = messageOf(error);
        if (diskFull(message)) throw new DownloadError("storage", null, "the phone ran out of room for the song");
        const status = downloadStatus(message);
        throw new DownloadError(failureForStatus(status), status, status === null ? "the download never arrived" : `the download answered ${status}`);
      }
    },

    async remove(name, file) {
      if (file === undefined) {
        const dir = folder(name);
        if (dir.exists) dir.delete();
        return;
      }
      for (const target of [new File(folder(name), file), new File(folder(name), `${file}${TEMP_SUFFIX}`)]) {
        if (target.exists) target.delete();
      }
    },

    uri(name, file) {
      return new File(folder(name), file).uri;
    },
  };
}
