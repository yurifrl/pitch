/**
 * The browser's `SongFs`: folders of named files kept in IndexedDB, so the
 * songs and the settings are still there after a reload.
 *
 * Everything is mirrored in memory once, when the database opens. That is what
 * lets `uri` answer at once, as the port asks: a video is a `Blob`, which the
 * browser keeps on disk and hands to a player as an object URL.
 */

import { GUARDED_FETCH, failureForStatus, failureOf, leftOrigin, type FetchLike } from "../api/client";
import { DownloadError, type SongFs } from "./fs";

type Entry = string | Blob;

const STORE = "files";

function request<T>(asked: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error ?? new Error("the browser's storage failed"));
  });
}

/** Resolves when everything the transaction did is on disk. */
function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("the browser's storage failed"));
    tx.onabort = () => reject(tx.error ?? new Error("the browser's storage gave up"));
  });
}

function isFull(error: unknown): boolean {
  return error instanceof DOMException && error.name === "QuotaExceededError";
}

/** A `SongFs` in the IndexedDB database `name`; one database per root, as the phone has one directory per root. */
export function webFs(name: string, fetch: FetchLike, idb: IDBFactory = globalThis.indexedDB): SongFs {
  const data = new Map<string, Map<string, Entry>>();
  const urls = new Map<string, string>();
  const keyOf = (folder: string, file: string): [string, string] => [folder, file];
  const urlKey = (folder: string, file: string) => `${folder}/${file}`;

  const db: Promise<IDBDatabase> = new Promise((resolve, reject) => {
    const opening = idb.open(name, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error ?? new Error("the browser's storage would not open"));
  });

  const loaded: Promise<IDBDatabase> = db.then(async (open) => {
    const store = open.transaction(STORE, "readonly").objectStore(STORE);
    const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll() as IDBRequest<Entry[]>)]);
    keys.forEach((key, i) => {
      const [folder, file] = key as [string, string];
      remember(folder, file, values[i]!);
    });
    return open;
  });

  function remember(folder: string, file: string, value: Entry): void {
    let entry = data.get(folder);
    if (entry === undefined) {
      entry = new Map();
      data.set(folder, entry);
    }
    entry.set(file, value);
    forget(folder, file);
  }

  /** An object URL points at the file it was made for: drop it when that file changes or goes. */
  function forget(folder: string, file: string): void {
    const url = urls.get(urlKey(folder, file));
    if (url === undefined) return;
    URL.revokeObjectURL(url);
    urls.delete(urlKey(folder, file));
  }

  async function put(folder: string, file: string, value: Entry): Promise<void> {
    const open = await loaded;
    const tx = open.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, keyOf(folder, file));
    await done(tx);
    remember(folder, file, value);
  }

  return {
    async folders() {
      await loaded;
      return [...data.keys()];
    },
    async files(folder) {
      await loaded;
      const entry = data.get(folder);
      if (entry === undefined) return [];
      return [...entry.entries()].map(([file, value]) => ({
        name: file,
        size: typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.size,
      }));
    },
    async read(folder, file) {
      await loaded;
      const value = data.get(folder)?.get(file);
      if (value === undefined) return null;
      return typeof value === "string" ? value : value.text();
    },
    async write(folder, file, text) {
      // One transaction: a reader sees the old text or the new one.
      await put(folder, file, text);
    },
    async download(folder, file, url, signal) {
      let response: Response;
      try {
        response = await fetch(url, { ...GUARDED_FETCH, ...(signal === undefined ? {} : { signal }) });
      } catch {
        throw new DownloadError("network", null, "the download never arrived");
      }
      if (leftOrigin(response, url)) throw new DownloadError("bad_answer", response.status, "the download was sent somewhere else");
      if (!response.ok) {
        const refused = await failureOf(response);
        const failure = refused.code === "bad_answer" ? failureForStatus(response.status) : refused.code;
        throw new DownloadError(failure, response.status, `the download answered ${response.status}`);
      }
      let blob: Blob;
      try {
        blob = await response.blob();
      } catch {
        throw new DownloadError("network", null, "the download stopped half way");
      }
      if (signal?.aborted === true) throw new DownloadError("network", null, "the download was stopped");
      try {
        await put(folder, file, blob);
      } catch (error) {
        if (isFull(error)) throw new DownloadError("storage", null, "the browser has no room for the download");
        throw error;
      }
    },
    async remove(folder, file) {
      const open = await loaded;
      const files = file === undefined ? [...(data.get(folder)?.keys() ?? [])] : [file];
      const tx = open.transaction(STORE, "readwrite");
      for (const each of files) tx.objectStore(STORE).delete(keyOf(folder, each));
      await done(tx);
      for (const each of files) {
        forget(folder, each);
        data.get(folder)?.delete(each);
      }
      if (file === undefined || data.get(folder)?.size === 0) data.delete(folder);
    },
    uri(folder, file) {
      const key = urlKey(folder, file);
      const known = urls.get(key);
      if (known !== undefined) return known;
      const value = data.get(folder)?.get(file);
      if (!(value instanceof Blob)) return `indexeddb://${name}/${key}`;
      const url = URL.createObjectURL(value);
      urls.set(key, url);
      return url;
    },
  };
}
