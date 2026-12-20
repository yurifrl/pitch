/**
 * One song open in the editor: the undo history, and the files it is kept in.
 *
 * Every change is written to `chart.draft.json` as it is made, so a force-quit
 * loses nothing; "Pronto" makes the draft the song's `chart.json` and deletes
 * it. Opening a song that has a draft picks the work up from there. The undo
 * history lives only in memory: after a resume, undo starts from the draft.
 */

import { canUndo, record, startHistory, undo, type EditOp, type History } from "../../../shared/src/chart/edit";
import type { SongChart } from "../shared/chart";
import type { Library, SongMeta } from "../storage/library";

export interface EditorSession {
  readonly id: string;
  /** The draft was there when the song was opened: earlier work, picked up. */
  readonly resumed: boolean;
  history(): History;
  /** Applies a change; an op that changes nothing is ignored and not written. */
  apply(op: EditOp): void;
  undo(): void;
  canUndo(): boolean;
  /** Something differs from the song's saved chart. */
  dirty(): boolean;
  /** The last draft write that failed, or null. */
  error(): Error | null;
  /** Resolves once every change so far is in the draft. */
  flush(): Promise<void>;
  /** "Pronto": the chart written as the song's, the draft gone. Edits are refused from here on. */
  finish(): Promise<SongMeta | null>;
  /** For `useSyncExternalStore`. */
  subscribe(listener: () => void): () => void;
}

export async function openSession(library: Library, id: string): Promise<EditorSession> {
  const saved = await library.chart(id);
  const draft = await library.draft(id);
  return createSession(library, id, saved, draft);
}

export function createSession(library: Library, id: string, saved: SongChart, draft: SongChart | null): EditorSession {
  let history = startHistory(draft ?? saved);
  let failure: Error | null = null;
  let writing: Promise<void> = Promise.resolve();
  let queued = false;
  /** A draft file may exist: resumed from one, or a change was written. */
  let drafted = draft !== null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  // Writes coalesce: a burst of taps while one write runs costs one more write,
  // of whatever the chart is by the time it starts.
  const persist = () => {
    if (queued) return;
    queued = true;
    drafted = true;
    writing = writing
      .then(async () => {
        queued = false;
        await library.saveDraft(id, history.present);
        if (failure !== null) {
          failure = null;
          notify();
        }
      })
      .catch((caught: unknown) => {
        failure = caught instanceof Error ? caught : new Error(String(caught));
        notify();
      });
  };

  /** Set by "Pronto": an edit after it would race the save and bring the draft back. */
  let closed = false;

  const change = (next: History) => {
    if (closed || next === history) return;
    history = next;
    persist();
    notify();
  };

  return {
    id,
    resumed: draft !== null,
    history: () => history,
    apply: (op) => change(record(history, op)),
    undo: () => change(undo(history)),
    canUndo: () => canUndo(history),
    dirty: () => history.present !== saved,
    error: () => failure,
    flush: () => writing,
    async finish() {
      closed = true;
      try {
        return await save();
      } catch (caught) {
        closed = false;
        throw caught;
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  async function save(): Promise<SongMeta | null> {
    await writing;
    // Undone back to the saved chart still leaves a draft to clear away.
    if (!drafted) return null;
    const meta = await library.saveChart(id, history.present);
    saved = history.present;
    drafted = false;
    notify();
    return meta;
  }
}
