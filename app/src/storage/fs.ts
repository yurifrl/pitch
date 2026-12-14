/**
 * The one port the song library needs from a file system: folders of named
 * files under a single root. The phone implements it with expo-file-system
 * (`expo-fs.ts`); tests and the web preview use the in-memory one below.
 */

import { GUARDED_FETCH, failureForStatus, failureOf, leftOrigin, type ApiFailure, type FetchLike } from "../api/client";

/** Why a download did not arrive: what the server said, or a phone too full to take it. */
export type DownloadFailure = ApiFailure | "storage";

/** A download that did not arrive: `status` is the HTTP answer, null when none came. */
export class DownloadError extends Error {
  readonly failure: DownloadFailure;
  readonly status: number | null;

  constructor(failure: DownloadFailure, status: number | null, message: string) {
    super(message);
    this.name = "DownloadError";
    this.failure = failure;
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
  /**
   * Writes a whole file, creating the folder. Atomic: a reader sees the old
   * text or the new one, never part of either, even if the app dies mid-write.
   */
  write(folder: string, name: string, text: string): Promise<void>;
  /**
   * Fetches a URL into a file, creating the folder; rejects with `DownloadError`
   * on any status but 2xx, and stops when `signal` aborts.
   */
  download(folder: string, name: string, url: string, headers: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<void>;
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
    async download(name, file, url, headers, signal) {
      if (fetch === undefined) throw new Error("this file system cannot download");
      let response: Response;
      try {
        response = await fetch(url, { headers: { ...headers }, ...GUARDED_FETCH, ...(signal === undefined ? {} : { signal }) });
      } catch {
        throw new DownloadError("network", null, "the download never arrived");
      }
      if (leftOrigin(response, url)) throw new DownloadError("bad_answer", response.status, "the download was sent somewhere else");
      if (!response.ok) {
        // The server's own word first; only a body without a code falls back to the status.
        const refused = await failureOf(response);
        const failure = refused.code === "bad_answer" ? failureForStatus(response.status) : refused.code;
        throw new DownloadError(failure, response.status, `the download answered ${response.status}`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (signal?.aborted === true) throw new DownloadError("network", null, "the download was stopped");
      folder(name).set(file, bytes);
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
