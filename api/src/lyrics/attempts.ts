/** Per-video check attempts, persisted in Postgres and fake-friendly for tests. */

import type { Queryable } from "../core/db";

export interface AttemptState {
  readonly used: number;
}

export interface LyricsAttempts {
  state(videoId: string): Promise<AttemptState>;
  consume(videoId: string, maxAttempts: number): Promise<{ allowed: boolean; used: number }>;
  refund(videoId: string): Promise<void>;
  prune(olderThan: Date): Promise<void>;
}

export function pgLyricsAttempts(db: Queryable): LyricsAttempts {
  return {
    async state(videoId) {
      const { rows } = await db.query<{ attempts: number }>(
        "select attempts from lyrics_attempts where video_id = $1",
        [videoId],
      );
      return { used: rows[0]?.attempts ?? 0 };
    },

    async consume(videoId, maxAttempts) {
      if (maxAttempts <= 0) {
        const current = await db.query<{ attempts: number }>(
          "select attempts from lyrics_attempts where video_id = $1",
          [videoId],
        );
        return { allowed: false, used: current.rows[0]?.attempts ?? 0 };
      }
      // One statement: insert the first attempt, or increment only while below
      // the limit. The conflict update's WHERE leaves the row untouched when
      // the limit is already reached, so the answer says which happened.
      const { rows } = await db.query<{ attempts: number }>(
        `insert into lyrics_attempts (video_id, attempts, updated_at)
         values ($1, 1, now())
         on conflict (video_id) do update
           set attempts = lyrics_attempts.attempts + 1, updated_at = now()
           where lyrics_attempts.attempts < $2
         returning attempts`,
        [videoId, maxAttempts],
      );
      if (rows[0] !== undefined) return { allowed: true, used: rows[0].attempts };
      const current = await db.query<{ attempts: number }>(
        "select attempts from lyrics_attempts where video_id = $1",
        [videoId],
      );
      return { allowed: false, used: current.rows[0]?.attempts ?? maxAttempts };
    },

    async refund(videoId) {
      await db.query(
        `update lyrics_attempts
            set attempts = greatest(attempts - 1, 0), updated_at = now()
          where video_id = $1`,
        [videoId],
      );
    },

    async prune(olderThan) {
      await db.query("delete from lyrics_attempts where updated_at < $1", [olderThan]);
    },
  };
}

/** The in-memory store tests use: same contract, no database. */
export function memoryLyricsAttempts(): LyricsAttempts {
  const rows = new Map<string, { attempts: number; updatedAt: Date }>();
  return {
    async state(videoId) {
      return { used: rows.get(videoId)?.attempts ?? 0 };
    },
    async consume(videoId, maxAttempts) {
      const row = rows.get(videoId) ?? { attempts: 0, updatedAt: new Date(0) };
      if (row.attempts >= maxAttempts) {
        rows.set(videoId, row);
        return { allowed: false, used: row.attempts };
      }
      row.attempts += 1;
      row.updatedAt = new Date();
      rows.set(videoId, row);
      return { allowed: true, used: row.attempts };
    },
    async refund(videoId) {
      const row = rows.get(videoId);
      if (row === undefined) return;
      row.attempts = Math.max(0, row.attempts - 1);
      row.updatedAt = new Date();
    },
    async prune(olderThan) {
      for (const [id, row] of rows) {
        if (row.updatedAt < olderThan) rows.delete(id);
      }
    },
  };
}
