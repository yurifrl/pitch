/**
 * The one port the song library needs from a file system: folders of named
 * files under a single root. The phone implements it with expo-file-system
 * (`expo-fs.ts`); tests and the web preview use the in-memory one below.
 */

import type { FetchLike } from "../api/client";

/** A download that did not arrive: `status` is the HTTP answer, null when none came. */
export class DownloadError extends Error {
  readonly status: number | null;

  constructor(status: number | null, message: string) {
    super(message);
    this.name = "DownloadError";
    this.status = status;
  }
}

export interface FileEntry {
  readonly name: string;
  readonly size: number;
}

export interface SongFs {
  /** The folders under the root. */
  folders(): Promise<string[]>;
  /** The files in one folder; empty when it does not exist. */
  files(folder: string): Promise<FileEntry[]>;
  /** A file's text, or null when it does not exist. */
  read(folder: string, name: string): Promise<string | null>;
  /** Writes a whole file, creating the folder. */
  write(folder: string, name: string, text: string): Promise<void>;
  /**
   * Writes a whole file so a reader finds the old text or the new one, never
   * half of either: the text goes to a side file first and is moved over the
   * old one. For files that are rewritten in place, like an edited chart.
   */
  replace(folder: string, name: string, text: string): Promise<void>;
  /** Fetches a URL into a file, creating the folder; rejects with `DownloadError` on any status but 2xx. */
  download(folder: string, name: string, url: string, headers: Readonly<Record<string, string>>): Promise<void>;
  /** Deletes one file, or the whole folder when `name` is absent. Missing is not an error. */
  remove(folder: string, name?: string): Promise<void>;
  /** Something a player can open: a `file://` URI on the phone. */
  uri(folder: string, name: string): string;
}

/** A file system held in memory: the tests' fake and the web preview's storage. */
export function memoryFs(fetch?: FetchLike): SongFs & { readonly data: Map<string, Map<string, string | Uint8Array>> } {
  const data = new Map<string, Map<string, string | Uint8Array>>();
  const folder = (name: string) => {
    let entry = data.get(name);
    if (entry === undefined) {
      entry = new Map();
      data.set(name, entry);
    }
    return entry;
  };
  const sizeOf = (value: string | Uint8Array) =>
    typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.byteLength;

  return {
    data,
    async folders() {
      return [...data.keys()];
    },
    async files(name) {
      const entry = data.get(name);
      if (entry === undefined) return [];
      return [...entry.entries()].map(([file, value]) => ({ name: file, size: sizeOf(value) }));
    },
    async read(name, file) {
      const value = data.get(name)?.get(file);
      if (value === undefined) return null;
      return typeof value === "string" ? value : new TextDecoder().decode(value);
    },
    async write(name, file, text) {
      folder(name).set(file, text);
    },
    async replace(name, file, text) {
      folder(name).set(file, text);
    },
    async download(name, file, url, headers) {
      if (fetch === undefined) throw new Error("this file system cannot download");
      let response: Response;
      try {
        response = await fetch(url, { headers: { ...headers } });
      } catch {
        throw new DownloadError(null, "the download never arrived");
      }
      if (!response.ok) throw new DownloadError(response.status, `the download answered ${response.status}`);
      folder(name).set(file, new Uint8Array(await response.arrayBuffer()));
    },
    async remove(name, file) {
      if (file === undefined) data.delete(name);
      else data.get(name)?.delete(file);
    },
    uri(name, file) {
      return `memory://songs/${name}/${file}`;
    },
  };
}
