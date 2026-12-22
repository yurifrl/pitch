/**
 * The songs being added right now, outside any screen.
 *
 * The add-song screen starts one and watches it; the song list watches all of
 * them. Closing the screen leaves the song running. `sync` reconciles the runs
 * with the folders on the phone: it picks up a song the app was closed during,
 * tries a paused one again, finishes a cancel that could not reach the
 * server, and goes on waiting for a saved song's piano version. The composition root calls it at start, whenever the app returns to
 * the foreground, and after the settings are saved.
 */

import type { NewSongRequest } from "../api/client";
import type { Library, PendingDraft } from "../storage/library";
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
  readonly draft?: PendingDraft;
}

export interface AddJobs {
  /** Starts a song; returns the key to watch it by. */
  start(song: NewSong): string;
  /**
   * Gives every song still being added on the phone a run: a pending folder
   * with none (the app was closed, or the settings could not be read), a paused
   * one, and one marked to be abandoned. Runs already going are left alone.
   * Never rejects.
   */
  sync(): Promise<void>;
  get(key: string): AddEntry | undefined;
  /** The entry for the server job `id`, if any. */
  byId(id: string): AddEntry | undefined;
  /**
   * Cancels a song: stops its run, which deletes it on both sides; or, when
   * nothing is running (paused), deletes it on both
   * sides itself. A finished song is not touched.
   */
  cancel(key: string): void;
  /** The same for a pending song in the list, by its job id, whether or not it has an entry yet. */
  cancelId(id: string, title: string): void;
  subscribe(listener: () => void): () => void;
  /** Goes up on every change, for `useSyncExternalStore`. */
  version(): number;
  /**
   * How many runs have ended, whatever their end, or saved a song and gone on
   * waiting for its piano: a change means the folders may have changed.
   */
  finishedCount(): number;
}

/**
 * Everything a run needs, read fresh for each run so a changed setting applies
 * to the next one. Rejects when the settings cannot be read.
 */
export type DepsFor = () => Promise<AddDeps>;

/** How a key's next run starts; once the server gave an id, a resume of it. */
type StartFor = () => AddStart;

export function createAddJobs(library: Library, depsFor: DepsFor, clock: () => number = Date.now): AddJobs {
  const entries = new Map<string, AddEntry>();
  const controllers = new Map<string, AbortController>();
  const starts = new Map<string, StartFor>();
  const listeners = new Set<() => void>();
  let counter = 0;
  let version = 0;
  let ended = 0;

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
      // A song saved while its piano is still coming is in the library already.
      if (phase.kind === "done" && entry.phase.kind !== "done") ended += 1;
    }
    entries.set(key, { ...entry, ...change, seen });
    notify();
  }

  function byId(id: string): AddEntry | undefined {
    return [...entries.values()].find((entry) => entry.id === id);
  }

  function run(key: string, startFor: StartFor): void {
    if (controllers.has(key)) return;
    const controller = new AbortController();
    controllers.set(key, controller);
    starts.set(key, startFor);
    void (async () => {
      try {
        const ready = await depsFor().catch(() => null);
        const entry = entries.get(key);
        // A saved song waiting for its piano stays done; the next sync asks again.
        if (ready === null && entry?.phase.kind === "done") return;
        if (ready === null) {
          // Kept as it is; saving the settings runs `sync`, which tries again.
          const job = entry !== undefined && "job" in entry.phase ? entry.phase.job : null;
          update(key, { phase: { kind: "paused", failure: "settings_unreadable", job } });
          return;
        }
        const start = startFor();
        if (controller.signal.aborted && start.kind === "new") {
          // Cancelled before anything was sent: nothing to undo anywhere.
          update(key, { phase: { kind: "cancelled" } });
          return;
        }
        await addSong(
          ready,
          start,
          controller.signal,
          (phase) => update(key, { phase }),
          (id) => {
            if (start.kind === "new") {
              const draft = start.draft;
              starts.set(key, () => ({ kind: "resume", id, ...(draft === undefined ? {} : { draft }) }));
            }
            update(key, { id });
          },
        );
      } catch {
        // `addSong` ends every run with a phase; nothing here may escape.
      } finally {
        controllers.delete(key);
        ended += 1;
        notify();
      }
    })();
  }

  /** Gives a saved song whose piano is still coming a run that waits for it, unless one already does. */
  function awaitPiano(id: string, title: string): void {
    const key = byId(id)?.key ?? id;
    if (controllers.has(key)) return;
    if (!entries.has(key)) {
      entries.set(key, { key, id, title, phase: { kind: "done", id, title, pianoComing: true }, seen: {} });
      notify();
    }
    run(key, () => ({ kind: "piano", id, title }));
  }

  function abandon(key: string, id: string): void {
    update(key, { phase: { kind: "cancelled" } });
    run(key, () => ({ kind: "abandon", id }));
  }

  const jobs: AddJobs = {
    start(song) {
      counter += 1;
      const key = `new-${counter}`;
      entries.set(key, { key, id: null, title: song.title, phase: { kind: "sending" }, seen: { queued: clock() } });
      run(key, () => ({ kind: "new", request: song.request, title: song.title, ...(song.draft === undefined ? {} : { draft: song.draft }) }));
      notify();
      return key;
    },

    async sync() {
      try {
        for (const [key, entry] of entries) {
          const next = starts.get(key);
          if (entry.phase.kind === "paused" && next !== undefined) run(key, next);
        }
        for (const song of await library.list()) {
          if (song.kind === "ready") {
            if (song.pianoComing === true) awaitPiano(song.id, song.title);
            continue;
          }
          const entry = byId(song.id);
          const key = entry?.key ?? song.id;
          if (controllers.has(key)) continue;
          if (entry === undefined) {
            const phase: AddPhase =
              song.abandon === true
                ? { kind: "cancelled" }
                : song.failed === true && song.draft !== undefined
                  ? { kind: "failed", failure: "internal", job: null, draft: song.draft }
                  : { kind: "sending" };
            entries.set(key, { key, id: song.id, title: song.title, phase, seen: {} });
            notify();
          }
          if (song.abandon === true) abandon(key, song.id);
          else if (song.failed !== true && (entry === undefined || entry.phase.kind === "paused")) {
            const draft = song.draft;
            run(key, () => ({ kind: "resume", id: song.id, ...(draft === undefined ? {} : { draft }) }));
          }
        }
      } catch {
        // The list could not be read; the next sync tries again.
      }
    },

    get(key) {
      return entries.get(key);
    },

    byId,

    cancel(key) {
      const entry = entries.get(key);
      // A saved song is not touched, even while its piano is still coming.
      if (entry?.phase.kind === "done") return;
      const live = controllers.get(key);
      if (live !== undefined) return live.abort();
      if (entry === undefined) return;
      if (entry.id === null) {
        // Never sent: there is nothing on the server or the phone to delete.
        ended += 1;
        update(key, { phase: { kind: "cancelled" } });
        return;
      }
      abandon(key, entry.id);
    },

    cancelId(id, title) {
      const entry = byId(id);
      if (entry !== undefined) return jobs.cancel(entry.key);
      entries.set(id, { key: id, id, title, phase: { kind: "cancelled" }, seen: {} });
      abandon(id, id);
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
      return ended;
    },
  };
  return jobs;
}
