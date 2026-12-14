/**
 * "Ouvir": plays one syllable's span of the song's own video, so a note can be
 * checked against what was sung. The player follows the song's clock (plan:
 * "one player, one clock"); a timer stops it at the span's end.
 *
 * The view is mounted but not shown: the web player only plays through a
 * mounted element, and the editor has no room for the picture.
 */

import { useEvent } from "expo";
import { VideoView, useVideoPlayer, type VideoPlayer } from "expo-video";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";

export interface Listen {
  readonly player: VideoPlayer;
  /** The video loaded; false while it loads and when it cannot be played. */
  readonly ready: boolean;
  /** The span being played, or null. */
  readonly playing: { start: number; end: number } | null;
  play(start: number, end: number): void;
  stop(): void;
}

export function useListen(uri: string): Listen {
  const player = useVideoPlayer(uri, (created) => {
    created.loop = false;
  });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const [playing, setPlaying] = useState<{ start: number; end: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    player.pause();
    setPlaying(null);
  }, [player]);

  const play = useCallback(
    (start: number, end: number) => {
      if (timer.current !== null) clearTimeout(timer.current);
      player.currentTime = start;
      player.play();
      setPlaying({ start, end });
      const ms = Math.max(0, end - start) * 1000 / (player.playbackRate || 1);
      timer.current = setTimeout(() => {
        timer.current = null;
        player.pause();
        setPlaying(null);
      }, ms);
    },
    [player],
  );

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  return { player, ready: status === "readyToPlay", playing, play, stop };
}

/** The player's element, mounted out of sight. */
export function HiddenVideo({ listen }: { listen: Listen }) {
  return <VideoView player={listen.player} nativeControls={false} style={styles.hidden} pointerEvents="none" />;
}

const styles = StyleSheet.create({
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0, left: -10, top: -10 },
});
