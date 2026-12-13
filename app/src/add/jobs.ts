/**
 * The songs being added right now, outside any screen.
 *
 * The add-song screen starts one and watches it; the song list watches all of
 * them. Closing the screen leaves the song running, and a song the app was
 * closed during is picked up again by `resume` from its folder's `job.json`.
 */

import type { NewSongRequest } from "../api/client";
import { addSong, type AddDeps, type AddPhase, type AddStart } from "./add-song";
import type { SeenAt } from "./steps";

export interface AddEntry {
  /** Stable from the first moment; the server's id arrives later. */
  readonly key: string;
  readonly id: string | null;
  readonly title: string;
  readonly phase: AddPhase;
  readonly seen: SeenAt;
}

export interface NewSong {
  readonly request: NewSongRequest;
  readonly title: string;
}

export interface AddJobs {
  /** Starts a song; returns the key to watch it by. */
  start(song: NewSong): string;
  /** Picks up jobs the app was closed during; ids already running are left alone. */
  resume(jobs: readonly { id: string; title: string }[]): void;
  get(key: string): AddEntry | undefined;
  /** The entry running the server job `id`, if any. */
  byId(id: string): AddEntry | undefined;
  cancel(key: string): void;
  subscribe(listener: () => void): () => void;
  /** Goes up on every change, for `useSyncExternalStore`. */
  version(): number;
  /** How many songs have ended, done or not: a change means the folders changed. */
  finishedCount(): number;
}

/**
 * Everything a run needs, read fresh for each song so a changed setting applies
 * to the next one. Null when the server password or the key is missing.
 */
export type DepsFor = () => Promise<{ deps: AddDeps; elevenLabsKey: string } | null>;

const FINISHED = new Set<AddPhase["kind"]>(["done", "failed", "cancelled"]);

export function createAddJobs(depsFor: DepsFor, clock: () => number = Date.now): AddJobs {
  const entries = new Map<string, AddEntry>();
  const controllers = new Map<string, AbortController>();
  const listeners = new Set<() => void>();
  let counter = 0;
  let version = 0;

  function notify(): void {
    version += 1;
    for (const listener of listeners) listener();
  }

  function update(key: string, change: Partial<AddEntry>): void {
    const entry = entries.get(key);
    if (entry === undefined) return;
    let seen = entry.seen;
    const phase = change.phase;
    if (phase !== undefined) {
      const mark = phase.kind === "processing" ? phase.job.status : phase.kind === "saving" ? "saving" : phase.kind === "done" ? "done" : null;
      if (mark !== null && seen[mark] === undefined) seen = { ...seen, [mark]: clock() };
    }
    entries.set(key, { ...entry, ...change, seen });
    notify();
  }

  function run(key: string, start: (elevenLabsKey: string) => AddStart): void {
    const controller = new AbortController();
    controllers.set(key, controller);
    void (async () => {
      const ready = await depsFor().catch(() => null);
      if (ready === null) {
        update(key, { phase: { kind: "failed", failure: "missing_settings", job: null } });
        return;
      }
      await addSong(
        ready.deps,
        start(ready.elevenLabsKey),
        controller.signal,
        (phase) => update(key, { phase }),
        (id) => update(key, { id }),
      );
      controllers.delete(key);
    })();
  }

  return {
    start(song) {
      counter += 1;
      const key = `new-${counter}`;
      entries.set(key, { key, id: null, title: song.title, phase: { kind: "sending" }, seen: { queued: clock() } });
      run(key, (elevenLabsKey) => ({ kind: "new", request: song.request, elevenLabsKey, title: song.title }));
      notify();
      return key;
    },

    resume(jobs) {
      for (const job of jobs) {
        const running = [...entries.values()].find((entry) => entry.id === job.id);
        if (running !== undefined && !FINISHED.has(running.phase.kind)) continue;
        const key = job.id;
        entries.set(key, { key, id: job.id, title: job.title, phase: { kind: "sending" }, seen: {} });
        run(key, () => ({ kind: "resume", id: job.id }));
      }
      notify();
    },

    get(key) {
      return entries.get(key);
    },

    byId(id) {
      return [...entries.values()].find((entry) => entry.id === id);
    },

    cancel(key) {
      controllers.get(key)?.abort();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    version() {
      return version;
    },

    finishedCount() {
      let count = 0;
      for (const entry of entries.values()) if (FINISHED.has(entry.phase.kind)) count += 1;
      return count;
    },
  };
}
