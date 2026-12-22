/**
 * Where a song's state lives: one row per song, in Postgres.
 *
 * The queue in `jobs.ts` holds only what is running now. Everything that has
 * to survive the process — the step a song reached, its chart, why it failed —
 * is a row here, so a restart finds every song again instead of dropping them
 * all. The video and its piano version stay on the volume: a chart is small
 * and an mp4 is not.
 *
 * Times cross this edge as milliseconds since the epoch, both ways, so the
 * clock the pipeline was handed stays the only clock in the service.
 */

import type { ErrorCode, JobStatus, PianoState, ProgressStep, TimingService } from "@shared/contract";
import type { Queryable } from "./core/db";

/** A song the server has been asked to make, before anything is known about it. */
export interface NewSongRow {
  readonly id: string;
  /** Absent for an upload, which is already in the job's folder. */
  readonly youtubeUrl?: string;
  readonly language?: string;
  readonly timing?: TimingService;
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
}

/** A song as the database holds it, without its chart. */
export interface SongRow {
  readonly id: string;
  readonly status: JobStatus;
  /** The furthest step reached, so a failure keeps its own progress. */
  readonly reached: ProgressStep;
  readonly title: string | null;
  /** Seconds. */
  readonly duration: number | null;
  /** Where its piano version stands; null until the song is done. */
  readonly piano: PianoState | null;
  readonly error: { readonly code: ErrorCode; readonly message: string; readonly remainingChecks?: number } | null;
  readonly createdAt: number;
  /** When the song stopped, done or failed; null while it still has work. */
  readonly finishedAt: number | null;
}

/** What one step of the pipeline changed. Absent fields are left alone. */
export interface SongPatch {
  readonly status?: JobStatus;
  readonly reached?: ProgressStep;
  readonly title?: string | null;
  readonly duration?: number | null;
  readonly piano?: PianoState | null;
  readonly error?: { readonly code: ErrorCode; readonly message: string; readonly remainingChecks?: number } | null;
  readonly finishedAt?: number | null;
  /** The chart as the pipeline built it, byte for byte. */
  readonly chart?: string;
}

export interface SongStore {
  create(row: NewSongRow): Promise<void>;
  /** The song's row, or null when the database has no such song. */
  get(id: string): Promise<SongRow | null>;
  /** Write the fields a step changed; an absent field is left alone. */
  update(id: string, patch: SongPatch): Promise<void>;
  remove(id: string): Promise<void>;
  /** The exact text the pipeline wrote, for `GET /songs/:id/chart`. */
  chart(id: string): Promise<string | null>;
  /** Every id the database knows, for the boot sweep of the volume. */
  ids(): Promise<string[]>;
  /**
   * Fail every song a dead process left mid-flight. Called once at boot:
   * nothing is running yet, so a song that is neither done nor failed is one
   * nobody is making. Returns their ids, whose files are now nobody's.
   */
  failInterrupted(at: number): Promise<string[]>;
  /**
   * Forget every done song whose folder is not among `folders`. Called once at
   * boot: the volume is the only place a video lives, so a done row without
   * one promises a file nobody can serve. Returns how many went.
   */
  forgetLost(folders: readonly string[]): Promise<number>;
  /**
   * Every done song whose piano is still `coming`. Called once at boot: the
   * process that was making those pianos is gone, so each is resumed or given
   * up on.
   */
  pianosComing(): Promise<string[]>;
  /** Delete every stopped song asked for before `before`. Returns their ids. */
  expire(before: number): Promise<string[]>;
}

/**
 * The columns `SongRow` is read from; the chart is asked for by itself. A row
 * with no piano state was written by the image before it (see migration 0002)
 * and is read from its `piano` boolean the way the migration backfilled.
 */
const COLUMNS = `id, status, reached, title, duration,
  coalesce(piano_state, case when piano then 'ready' when status = 'done' then 'none' end) as piano_state,
  error_code, error_message, remaining_checks, created_at, finished_at`;

/** The column each patch field writes, in the order `update` builds its set list. */
const PATCH_COLUMNS: Record<keyof SongPatch, string> = {
  status: "status",
  reached: "reached",
  title: "title",
  duration: "duration",
  piano: "piano_state",
  error: "error_code",
  finishedAt: "finished_at",
  chart: "chart",
};

interface Row {
  id: string;
  status: JobStatus;
  reached: ProgressStep;
  title: string | null;
  duration: number | null;
  piano_state: PianoState | null;
  error_code: ErrorCode | null;
  error_message: string | null;
  remaining_checks: number | null;
  created_at: Date;
  finished_at: Date | null;
}

function toSong(row: Row): SongRow {
  return {
    id: row.id,
    status: row.status,
    reached: row.reached,
    title: row.title,
    duration: row.duration,
    piano: row.piano_state,
    error:
      row.error_code === null || row.error_message === null
        ? null
        : {
            code: row.error_code,
            message: row.error_message,
            ...(row.remaining_checks === null ? {} : { remainingChecks: row.remaining_checks }),
          },
    createdAt: row.created_at.getTime(),
    finishedAt: row.finished_at === null ? null : row.finished_at.getTime(),
  };
}

function stamp(ms: number | null | undefined): Date | null {
  return ms === null || ms === undefined ? null : new Date(ms);
}

export function pgSongs(db: Queryable): SongStore {
  return {
    async create(row) {
      await db.query(
        `insert into songs (id, status, reached, youtube_url, language, timing, created_at)
         values ($1, 'queued', 'queued', $2, $3, $4, $5)`,
        [row.id, row.youtubeUrl ?? null, row.language ?? null, row.timing ?? null, new Date(row.createdAt)],
      );
    },

    async get(id) {
      const { rows } = await db.query<Row>(`select ${COLUMNS} from songs where id = $1`, [id]);
      const row = rows[0];
      return row === undefined ? null : toSong(row);
    },

    /**
     * One statement per patch, built from the fields it carries: a step that
     * only moves the status never rewrites the chart beside it.
     */
    async update(id, patch) {
      const sets: string[] = [];
      const values: unknown[] = [id];
      for (const [field, column] of Object.entries(PATCH_COLUMNS) as Array<[keyof SongPatch, string]>) {
        if (!(field in patch)) continue;
        // The old boolean is kept true exactly when the piano is ready, for the
        // image before this one (migration 0002).
        if (field === "piano") {
          values.push(patch.piano ?? null);
          sets.push(`piano_state = $${values.length}`, `piano = coalesce($${values.length}::text = 'ready', false)`);
          continue;
        }
        if (field === "error") {
          const error = patch.error ?? null;
          values.push(error === null ? null : error.code, error === null ? null : error.message, error?.remainingChecks ?? null);
          sets.push(
            `error_code = $${values.length - 2}`,
            `error_message = $${values.length - 1}`,
            `remaining_checks = $${values.length}`,
          );
          continue;
        }
        values.push(field === "finishedAt" ? stamp(patch.finishedAt) : patch[field]);
        sets.push(`${column} = $${values.length}${field === "chart" ? "::json" : ""}`);
      }
      if (sets.length === 0) return;
      await db.query(`update songs set ${sets.join(", ")} where id = $1`, values);
    },

    async remove(id) {
      await db.query("delete from songs where id = $1", [id]);
    },

    // `json` keeps the exact text it was given, so the cast back to text hands
    // the app the bytes the pipeline built and nothing re-serialized.
    async chart(id) {
      const { rows } = await db.query<{ chart: string | null }>("select chart::text as chart from songs where id = $1", [id]);
      return rows[0]?.chart ?? null;
    },

    async ids() {
      const { rows } = await db.query<{ id: string }>("select id from songs");
      return rows.map((row) => row.id);
    },

    // A song nobody is making can only have been interrupted, so the step it
    // stopped at is kept as `reached` and the row says why in the phone's own
    // vocabulary.
    async failInterrupted(at) {
      const { rows } = await db.query<{ id: string }>(
        `update songs
            set status = 'failed',
                error_code = 'internal',
                error_message = 'the server restarted while this song was being made',
                finished_at = $1
          where status not in ('done', 'failed')
      returning id`,
        [new Date(at)],
      );
      return rows.map((row) => row.id);
    },

    // A done song is the only one that promises a file; anything earlier has
    // no folder yet, or has already lost it to a failure.
    async forgetLost(folders) {
      const { rowCount } = await db.query(
        "delete from songs where status = 'done' and not (id = any($1::text[]))",
        [folders],
      );
      return rowCount ?? 0;
    },

    async pianosComing() {
      const { rows } = await db.query<{ id: string }>("select id from songs where status = 'done' and piano_state = 'coming'");
      return rows.map((row) => row.id);
    },

    async expire(before) {
      const { rows } = await db.query<{ id: string }>(
        "delete from songs where finished_at is not null and created_at < $1 returning id",
        [new Date(before)],
      );
      return rows.map((row) => row.id);
    },
  };
}
