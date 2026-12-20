/**
 * The song's one clock (plan, "Singing": one player, one clock).
 *
 * The video's position is the song's time. A player reports its position in
 * steps, so the clock is read once per animation frame and runs on between two
 * reports at the playback rate, from the last report it got. It never runs
 * backwards while playing unless the song really jumped: a report a little
 * behind what the clock already showed is caught up with, not jumped back to.
 *
 * A seek the screen makes moves the clock at once; the player's reports from
 * before the seek, which can keep coming for a few frames, are ignored until
 * one lands near the new place.
 */

/** A report this far from where the clock expected is a jump, not drift. */
export const JUMP_SECONDS = 0.25;
/**
 * How long reports from before a seek are ignored, at most: a slow seek may
 * take this long to land, and taking its stale report for a jump would undo it.
 */
const SEEK_SETTLE_SECONDS = 3;
/** The clock runs on at most this far past the last report: a stalled player stops it. */
export const MAX_EXTRAPOLATION_SECONDS = 0.5;

export interface PlayerReport {
  /** Seconds of song the player says it is at. */
  position: number;
  playing: boolean;
  /** Playback rate: 1, or 0.75 when slowed. */
  rate: number;
}

export class SongClock {
  private anchorPosition = 0;
  private anchorWall = 0;
  private lastReported: number | null = null;
  private last = 0;
  private rate = 1;
  private seekTo: { position: number; until: number } | null = null;

  /** The song time now. `wall` is a monotonic clock in seconds. */
  read(report: PlayerReport, wall: number): number {
    const fresh = report.position !== this.lastReported;
    this.lastReported = report.position;

    if (!report.playing) {
      const settled = this.seekTo === null || Math.abs(report.position - this.seekTo.position) <= JUMP_SECONDS || wall >= this.seekTo.until;
      if (settled) this.seekTo = null;
      const position = this.seekTo?.position ?? report.position;
      return this.anchor(position, wall, report.rate);
    }

    if (report.rate !== this.rate) this.anchor(this.predict(wall), wall, report.rate);
    const predicted = this.predict(wall);
    if (!fresh) return this.out(predicted);

    const off = Math.abs(report.position - predicted);
    if (this.seekTo !== null) {
      if (off > JUMP_SECONDS && wall < this.seekTo.until) return this.out(predicted);
      this.seekTo = null;
    }
    if (off > JUMP_SECONDS) {
      // The player jumped by itself: the song ended, looped or was scrubbed.
      this.anchor(report.position, wall, report.rate);
      return this.out(report.position, true);
    }
    const shown = Math.max(report.position, this.last);
    this.anchor(report.position, wall, report.rate);
    return this.out(shown);
  }

  /** The screen moved the song: the clock is there from this frame on. */
  seek(position: number, wall: number): void {
    this.seekTo = { position, until: wall + SEEK_SETTLE_SECONDS };
    this.anchorPosition = position;
    this.anchorWall = wall;
    this.last = position;
  }

  /** The last time read, without reading the player. */
  get now(): number {
    return this.last;
  }

  private predict(wall: number): number {
    return this.anchorPosition + Math.min(MAX_EXTRAPOLATION_SECONDS, Math.max(0, wall - this.anchorWall)) * this.rate;
  }

  private anchor(position: number, wall: number, rate: number): number {
    this.anchorPosition = position;
    this.anchorWall = wall;
    this.rate = rate;
    this.last = position;
    return position;
  }

  private out(position: number, jumped = false): number {
    this.last = jumped ? position : Math.max(position, this.last);
    return this.last;
  }
}
