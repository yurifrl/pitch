/**
 * What the singing screen needs from the thing that plays the song: where it
 * is, whether it plays, and the four things the controls do to it. The phone
 * plays the song's video (`videoPlayer` over expo-video, `video-player.ts`);
 * tests and the web preview, which have no video, use a player that only keeps
 * time.
 */

import { JUMP_SECONDS } from "./clock";

export interface SongPlayer {
  /** Seconds into the song, as the player last reported it. */
  readonly position: number;
  readonly playing: boolean;
  /** 1, or 0.75 when slowed; the pitch stays where it is. */
  readonly rate: number;
  /**
   * True while the position is held still for a reason of the player's own (a
   * file being swapped in): `playing` then says what the singer asked for, and
   * the song's clock waits, as for a pause. Absent is never held.
   */
  readonly holding?: boolean;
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

/** A player whose sound can be swapped for another file of the same song, mid-song. */
export interface SourcePlayer extends SongPlayer {
  /**
   * Plays `uri` instead, from where the song is, as it was (playing or paused,
   * at its speed). Resolves true once it plays there, or false when it could
   * not be opened (or another swap took over): the file before goes on
   * instead, from the same place. Never rejects.
   */
  use(uri: string): Promise<boolean>;
  /** Stops any swap under way, before the video player is released; the player is not used again. */
  dispose(): void;
}

/** The part of expo-video's `VideoPlayer` the song needs; tests give a fake. */
export interface VideoPort {
  currentTime: number;
  readonly playing: boolean;
  playbackRate: number;
  preservesPitch: boolean;
  /** Seconds; NaN or 0 while a file is opening. */
  readonly duration: number;
  readonly status: "idle" | "loading" | "readyToPlay" | "error";
  play(): void;
  pause(): void;
  replaceAsync(source: string): Promise<void>;
}

/** How often a swap looks at the new file while it opens and seeks. */
export const SWAP_POLL_MS = 30;
/** A swap that has not landed by then gives up waiting and lets the player report as it is. */
export const SWAP_GIVE_UP_MS = 8000;
/**
 * How far a file set going must move before it counts as playing: more than a
 * seek's landing on the nearest frame (a browser reports the place asked for
 * until the file loads, then the frame it found), less than anyone hears.
 */
export const SWAP_MOVED_SECONDS = 0.1;
/** A seek not landed after this long is asked again (a seek asked while the file opened may be dropped). */
const SWAP_ASK_AGAIN_MS = 600;

/** What a swap holds the song at: where it was and what the controls asked of it since. */
interface Held {
  position: number;
  playing: boolean;
  rate: number;
  duration: number;
}

/** Thrown inside a swap that has stopped mattering: another took over, or the screen went. */
class Superseded extends Error {}

/**
 * The song's video as a `SourcePlayer`, the one expo-video player kept for the
 * whole song so the view, the speed and the clock stay with it.
 *
 * A swap (`use`) changes only the file under it. From the moment it starts
 * until the new file plays at the song's place, the player is `holding`: it
 * reports the position it had and its speed, so the clock stops there rather
 * than running on through a silence it would later jump back from, and the
 * session never sees the new file's first frames at 0. The controls go on
 * working meanwhile, `playing` saying what they asked for: a play, a pause, a
 * seek or a speed change is kept and applied once the new file is there. Only
 * then is the player itself reported again, already at the held position.
 *
 * One file is asked for at a time: a swap waits for the one before it to have
 * opened (or failed) before asking for its own, so files never arrive out of
 * order, and the last swap asked for is the one that plays.
 *
 * `wait` is the pause between looks at the opening file; tests make it instant.
 */
export function videoPlayer(video: VideoPort, firstUri: string, wait: (ms: number) => Promise<void> = sleep): SourcePlayer {
  let held: Held | null = null;
  let source = firstUri;
  let turn = 0;
  let disposed = false;
  /** The last file asked for, settled once it opened or failed. */
  let replacing: Promise<void> = Promise.resolve();

  const durationOf = () => (Number.isFinite(video.duration) ? video.duration : 0);
  const applyRate = (rate: number) => {
    video.preservesPitch = true;
    video.playbackRate = rate;
  };
  /** Throws once swap `mine` no longer matters, before the video is touched again. */
  const still = (mine: number) => {
    if (disposed || mine !== turn) throw new Superseded();
  };

  /**
   * Opens `uri`, seeks it to the held place and, for a playing song, starts it
   * there: done once it has moved on from where it landed, so the clock that
   * follows sees it running from where it was held, never a file that says
   * "playing" while it is still loading. False when it fails, or never opens.
   */
  async function land(uri: string, hold: Held, mine: number): Promise<boolean> {
    await replacing;
    still(mine);
    const asking = video.replaceAsync(uri);
    replacing = asking.catch(() => {});
    try {
      await asking;
    } catch {
      return false;
    }
    still(mine);
    // The web player starts a new file playing by itself: the song stays held.
    video.pause();
    let asked: number | null = null;
    let askedAt = 0;
    let opened = false;
    // Where the file stood when it was set going: it plays once it has moved on from there.
    let started: number | null = null;
    for (let waited = 0; waited < SWAP_GIVE_UP_MS; waited += SWAP_POLL_MS) {
      still(mine);
      if (video.status === "error") return false;
      opened = video.status === "readyToPlay" && durationOf() > 0;
      const near = Math.abs(video.currentTime - hold.position) <= JUMP_SECONDS;
      if (asked !== hold.position || (opened && !near && waited - askedAt >= SWAP_ASK_AGAIN_MS)) {
        // Asked once on opening and again after any seek made meanwhile; the file may take a moment to honour it.
        if (started !== null) video.pause();
        started = null;
        asked = hold.position;
        askedAt = waited;
        video.currentTime = hold.position;
      } else if (opened && near) {
        applyRate(hold.rate);
        if (!hold.playing) return true;
        if (started !== null && video.currentTime - started > SWAP_MOVED_SECONDS) return true;
        if (started === null) {
          started = video.currentTime;
          video.play();
        }
      }
      await wait(SWAP_POLL_MS);
    }
    // Waited long enough: a file that opened plays from wherever it got to; one that never opened failed.
    return opened;
  }

  return {
    get position() {
      return held?.position ?? video.currentTime;
    },
    get playing() {
      return held?.playing ?? video.playing;
    },
    get holding() {
      return held !== null;
    },
    get rate() {
      return held?.rate ?? video.playbackRate;
    },
    get duration() {
      return held?.duration ?? durationOf();
    },
    play() {
      if (held !== null) held.playing = true;
      else video.play();
    },
    pause() {
      if (held !== null) held.playing = false;
      else video.pause();
    },
    seek(seconds) {
      const at = Math.max(0, seconds);
      if (held !== null) held.position = at;
      else video.currentTime = at;
    },
    setRate(rate) {
      if (held !== null) held.rate = rate;
      else applyRate(rate);
    },
    async use(uri) {
      if (disposed) return false;
      turn += 1;
      const mine = turn;
      try {
        // A swap over a swap keeps holding where the first one held.
        const hold: Held = held ?? { position: video.currentTime, playing: video.playing, rate: video.playbackRate, duration: durationOf() };
        held = hold;
        video.pause();
        const ok = await land(uri, hold, mine);
        if (ok) source = uri;
        // The file did not open: the one before plays on from the same place.
        else await land(source, hold, mine);
        still(mine);
        // Whatever the landing left (it may have given up waiting), the song goes on as it was asked to.
        applyRate(hold.rate);
        held = null;
        if (hold.playing && !video.playing) video.play();
        if (!hold.playing && video.playing) video.pause();
        return ok;
      } catch {
        // Taken over by a later swap, which finishes the hold; or the screen went, and the video with it.
        return false;
      }
    },
    dispose() {
      disposed = true;
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
