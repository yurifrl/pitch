/**
 * The song's video as the singing screen's player: expo-video on the phone,
 * playing the song's own sound, slowed with the pitch kept. Where there is no
 * video to play (the web preview) a silent player keeps the same time instead.
 */

import { useVideoPlayer, type VideoPlayer } from "expo-video";
import { useMemo } from "react";

import { silentPlayer, type SongPlayer } from "./player";

/** Seconds on a monotonic clock, the one the singing screen's frames use. */
export function wallSeconds(): number {
  return (globalThis.performance?.now() ?? Date.now()) / 1000;
}

function fromVideo(video: VideoPlayer): SongPlayer {
  return {
    get position() {
      return video.currentTime;
    },
    get playing() {
      return video.playing;
    },
    get rate() {
      return video.playbackRate;
    },
    get duration() {
      return Number.isFinite(video.duration) ? video.duration : 0;
    },
    play: () => video.play(),
    pause: () => video.pause(),
    seek: (seconds) => {
      video.currentTime = Math.max(0, seconds);
    },
    setRate: (rate) => {
      video.preservesPitch = true;
      video.playbackRate = rate;
    },
  };
}

/**
 * The player for a song: its video when `uri` is given, a silent one of
 * `duration` seconds otherwise. `video` is the expo-video player for the view.
 */
export function useSongPlayer(uri: string | null, duration: number): { player: SongPlayer; video: VideoPlayer | null } {
  const video = useVideoPlayer(uri, (created) => {
    created.preservesPitch = true;
    created.loop = false;
    created.timeUpdateEventInterval = 0;
  });
  return useMemo(
    () => (uri === null ? { player: silentPlayer(duration, wallSeconds), video: null } : { player: fromVideo(video), video }),
    [uri, duration, video],
  );
}
