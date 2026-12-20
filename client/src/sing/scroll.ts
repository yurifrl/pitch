/**
 * Scrolling the stage sideways moves the song (the owner: "if u scroll it goes
 * to that point in the music"). Pure: the screen turns a finger, the mouse or
 * a wheel into strip pixels, and this file turns those into a place in the song.
 *
 * The stage draws the song at `stripX`, so a scroll moves the song to the time
 * whose place on the strip is the scrolled one: the words stay under the
 * finger. Before the first word and after the last the strip stands still, so
 * there a second is GAP_PX_PER_SECOND pixels, as a silence between two phrases
 * is, and the intro and the end can be scrolled through too.
 *
 * While the stage is held the song holds still (a playing song is paused and
 * set going again on release), so the words under a still finger stay put. The
 * song is moved through the session's `seek`, the one the seek bar uses, so a
 * scroll is judged, held through a piano swap and ends the song as a seek does.
 */

import { GAP_PX_PER_SECOND, stripX, type Tile } from "./display";

/** Where `t` is on the stage's scroll axis, in strip pixels. */
export function scrollX(tiles: readonly Tile[], t: number): number {
  const first = tiles[0];
  const last = tiles.at(-1);
  if (first === undefined || last === undefined) return t * GAP_PX_PER_SECOND;
  if (t < first.start) return first.offset + first.firstX - (first.start - t) * GAP_PX_PER_SECOND;
  if (t > last.end) return last.offset + last.lastX + (t - last.end) * GAP_PX_PER_SECOND;
  return stripX(tiles, t);
}

/**
 * The song time at `x` on the scroll axis, inside [0, duration]. Found by
 * halving: the axis only moves forward with time (a strip's place never steps
 * back by more than a letter), and where it jumps the time is the jump's.
 */
export function timeAtScroll(tiles: readonly Tile[], x: number, duration: number): number {
  let lo = 0;
  let hi = Math.max(0, duration);
  if (scrollX(tiles, lo) >= x) return lo;
  if (scrollX(tiles, hi) <= x) return hi;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (scrollX(tiles, mid) < x) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** What a scroll moves: the singing session. */
export interface Scrolled {
  /** Song seconds, as last shown. */
  readonly now: number;
  /** The singer asked for the song to play. */
  readonly playing: boolean;
  seek(t: number, wall: number): void;
  play(): void;
  pause(): void;
}

/** One scroll of the stage, from `begin` to `end`. */
export class StageScroll {
  private held: { x: number; playing: boolean; tiles: readonly Tile[]; duration: number; at: number } | null = null;

  constructor(private readonly song: Scrolled) {}

  /** A scroll is under way. */
  get active(): boolean {
    return this.held !== null;
  }

  /** The stage is taken hold of: the song holds still where it is. A second `begin` before `end` is the same scroll. */
  begin(tiles: readonly Tile[], duration: number): void {
    if (this.held !== null) return;
    const at = this.song.now;
    this.held = { x: scrollX(tiles, at), playing: this.song.playing, tiles, duration, at };
    if (this.held.playing) this.song.pause();
  }

  /**
   * The stage is scrolled `dx` strip pixels from where it was taken hold of;
   * positive goes on in the song (the words move left, as scrolled content
   * does). The song goes there at once; returns where that is.
   */
  to(dx: number, wall: number): number {
    const held = this.held;
    if (held === null) return this.song.now;
    const t = timeAtScroll(held.tiles, held.x + dx, held.duration);
    if (t !== held.at) {
      held.at = t;
      this.song.seek(t, wall);
    }
    return t;
  }

  /** Let go: a song that played plays on from where it was scrolled to. */
  end(): void {
    const held = this.held;
    this.held = null;
    if (held?.playing === true) this.song.play();
  }
}
