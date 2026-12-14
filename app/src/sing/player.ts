/**
 * What the singing screen needs from the thing that plays the song: where it
 * is, whether it plays, and the four things the controls do to it. The phone
 * plays the song's video (`video-player.ts`); tests and the web preview, which
 * have no video, use a player that only keeps time.
 */

export interface SongPlayer {
  /** Seconds into the song, as the player last reported it. */
  readonly position: number;
  readonly playing: boolean;
  /** 1, or 0.75 when slowed; the pitch stays where it is. */
  readonly rate: number;
  /** Seconds; 0 until the player knows. */
  readonly duration: number;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setRate(rate: number): void;
}

/**
 * A player with no sound that keeps time on `now` (seconds). Its position moves
 * on every read, as a perfect player would; `step` makes it report in steps
 * instead, as a real one does, for testing the clock.
 */
export function silentPlayer(duration: number, now: () => number, step = 0): SongPlayer {
  let base = 0;
  let since = now();
  let playing = false;
  let rate = 1;
  const position = () => {
    const exact = Math.min(duration, base + (playing ? (now() - since) * rate : 0));
    return step > 0 ? Math.floor(exact / step) * step : exact;
  };
  const rebase = () => {
    base = Math.min(duration, base + (playing ? (now() - since) * rate : 0));
    since = now();
  };
  return {
    get position() {
      return position();
    },
    get playing() {
      if (playing && base + (now() - since) * rate >= duration) {
        base = duration;
        playing = false;
      }
      return playing;
    },
    get rate() {
      return rate;
    },
    duration,
    play() {
      rebase();
      playing = true;
    },
    pause() {
      rebase();
      playing = false;
    },
    seek(seconds) {
      base = Math.max(0, Math.min(duration, seconds));
      since = now();
    },
    setRate(next) {
      rebase();
      rate = next;
    },
  };
}
