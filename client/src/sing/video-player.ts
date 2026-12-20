/**
 * The song's video as the singing screen's player: expo-video on the phone,
 * playing the song's own sound (or its piano version), slowed with the pitch
 * kept. Where there is no video to play (the web preview) a silent player
 * keeps the same time instead.
 */

import { useVideoPlayer, type VideoPlayer } from "expo-video";
import { useMemo } from "react";

import { silentPlayer, videoPlayer, type SongPlayer, type SourcePlayer } from "./player";

/** Seconds on a monotonic clock, the one the singing screen's frames use. */
export function wallSeconds(): number {
  return (globalThis.performance?.now() ?? Date.now()) / 1000;
}

/**
 * The player for a song: its video when `uri` is given, a silent one of
 * `duration` seconds otherwise. `video` is the expo-video player for the view.
 * `uri` is the file the song opens with; another is swapped in through the
 * player's `use`, which only a video player has, so the one expo-video player
 * stays for the whole song.
 */
export function useSongPlayer(uri: string | null, duration: number): { player: SongPlayer | SourcePlayer; video: VideoPlayer | null } {
  const video = useVideoPlayer(uri, (created) => {
    created.preservesPitch = true;
    created.loop = false;
    created.timeUpdateEventInterval = 0;
  });
  return useMemo(
    () => (uri === null ? { player: silentPlayer(duration, wallSeconds), video: null } : { player: videoPlayer(video, uri), video }),
    [uri, duration, video],
  );
}
