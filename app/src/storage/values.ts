/**
 * The small values the app keeps between launches: the server's address and
 * the headphone delays. None of them is a secret (the app holds no credential),
 * so they live in plain files: one per value, in their own folder, written
 * through the same atomic `SongFs.write` the songs use.
 */

import type { SongFs } from "./fs";

export interface ValueStore {
  get(key: string): Promise<string | null>;
  /** An empty string deletes. */
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** In memory: the tests' store and the web preview's. */
export class MemoryValues implements ValueStore {
  private readonly map = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.map.set(key, value);
  }

  async get(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    if (value === "") return this.remove(key);
    this.map.set(key, value);
  }

  async remove(key: string): Promise<void> {
    this.map.delete(key);
  }
}

/** A key as a file name: the keys are the app's own (`pitch.serverUrl`), never typed by a person. */
function fileOf(key: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new Error(`not a value key: ${key}`);
  return `${key}.txt`;
}

/** The phone's store: each value a file in `folder` of a `SongFs` rooted outside the songs. */
export function fileValues(fs: SongFs, folder = "values"): ValueStore {
  return {
    async get(key) {
      return fs.read(folder, fileOf(key));
    },
    async set(key, value) {
      if (value === "") return fs.remove(folder, fileOf(key));
      await fs.write(folder, fileOf(key), value);
    },
    async remove(key) {
      await fs.remove(folder, fileOf(key));
    },
  };
}
