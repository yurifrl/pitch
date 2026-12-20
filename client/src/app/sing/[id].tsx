/**
 * The singing screen (mock s3): the song's video small in the corner, playing
 * its own sound; the stage with the phrase being sung; the lyric line; and the
 * controls. One clock: the video's position moves the "now" line, picks the
 * phrase and places every microphone reading on the song.
 *
 * Params: `id`, the song; `phrase`, a phrase to loop from the start (the
 * results screen's loop buttons); `t`, seconds to start at.
 *
 * A song with a piano version shows a piano chip beside "Editar frase": on,
 * that file plays instead of the song's own, swapped under the same player
 * mid-song (`videoPlayer` in `sing/player.ts`). The choice is a setting, so it
 * carries to the next song and the next launch.
 *
 * The microphone is the app's (`mic/`, through `services.tsx`); the headphone
 * check reads where the sound goes from the delay setup's audio route, and the
 * delay measured for those headphones is the latency every reading is placed
 * back by.
 */

import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { VideoView } from "expo-video";
import { useCallback, useEffect, useMemo, useRef, useState, type ElementRef, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type GestureResponderEvent, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, Path, RadialGradient, Rect, Stop } from "react-native-svg";

import type { AudioRoute } from "../../delay/rig";
import type { SavedDelay } from "../../delay/store";
import { EDIT_ROUTE } from "../../editor";
import { formatDuration } from "../../format";
import { micFailureSentence, MicError, type MicFailure } from "../../mic/pitch-source";
import { DELAY_ROUTE, RESULTS_ROUTE, useSavedDelay, useServices, type SongChart, type SongMeta } from "../../sing";
import { OCTAVE_SHIFTS, drawnMidi, formatCents, formatShift, frameOf, hintFor, lineText, noteAt, noteName, noteParts, songStrip, tileAt, tileOnShow, type PhraseView, type Tile } from "../../sing/display";
import { resultsOf, saveRun } from "../../sing/results";
import { StageScroll } from "../../sing/scroll";
import { LOOP_LEAD_SECONDS, LOOP_TAIL_SECONDS, SingSession, type Frame } from "../../sing/session";
import { Stage, STAGE_SIZE } from "../../sing/stage";
import { useSongPlayer, wallSeconds } from "../../sing/video-player";
import { pitchPolylines, type Screen } from "@shared/chart/layout";
import { BackIcon, EyeIcon, EyeOffIcon, HeadphonesIcon, LoopIcon, OctaveIcon, PauseIcon, PianoIcon, PlayIcon } from "../../ui/icons";
import { Button, Card, IconButton, text } from "../../ui/kit";
import { measureText } from "../../ui/measure";
import { color, font, space } from "../../ui/theme";

const SPEEDS = [1, 0.75] as const;
/** A finger that moved this far is dragging, not pressing. */
const DRAG_PX = 8;
/** A wheel's scroll is over once it has been still this long. */
const WHEEL_QUIET_MS = 160;
/** Pixels in a wheel "line" (`deltaMode` 1, as Firefox reports a mouse wheel). */
const WHEEL_LINE_PX = 16;

export default function Sing() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; phrase?: string; t?: string }>();
  const { library, settings, ready } = useServices();
  const [song, setSong] = useState<{ chart: SongChart; meta: SongMeta; piano: string | null; pianoChosen: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  // Read on every visit: back from the editor the chart may have changed, and
  // back from the delay setup the delay. Each read starts the singing afresh.
  const [visit, setVisit] = useState(0);
  // Where to pick the song up after the editor; the headphone check is not asked twice.
  const resumeAt = useRef<number | null>(null);
  const [checked, setChecked] = useState(false);
  const pass = useCallback(() => setChecked(true), []);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void ready
        .then(() =>
          Promise.all([
            library.chart(params.id),
            library.meta(params.id),
            // Neither is worth not singing over: without them, the song's own sound.
            library.pianoUri(params.id).catch(() => null),
            settings.load().then((loaded) => loaded.piano, () => false),
          ]),
        )
        .then(([chart, meta, piano, pianoChosen]) => {
          if (!live) return;
          setSong({ chart, meta, piano, pianoChosen });
          setVisit((n) => n + 1);
        })
        .catch(() => live && setFailed(true));
      return () => {
        live = false;
      };
    }, [params.id, library, settings, ready]),
  );

  const back = useCallback(() => (router.canGoBack() ? router.back() : router.replace("/")), [router]);

  if (song === null || song.chart.phrases.length === 0) {
    return (
      <View style={[styles.screen, styles.centre]}>
        <Text style={text.body}>{failed ? "Não consegui abrir esta música." : song === null ? "" : "Esta música ainda não tem frases para cantar."}</Text>
        {failed || song !== null ? <Button title="Voltar" onPress={back} style={{ marginTop: 16, width: 200 }} /> : null}
      </View>
    );
  }
  const phrase = params.phrase === undefined ? null : Number(params.phrase);
  const startAt = resumeAt.current ?? (params.t === undefined ? null : Number(params.t));
  return (
    <Singer
      key={`${params.id}:${params.phrase ?? ""}:${params.t ?? ""}:${visit}`}
      id={params.id}
      chart={song.chart}
      meta={song.meta}
      piano={song.piano}
      pianoChosen={song.pianoChosen}
      loopPhrase={phrase !== null && Number.isInteger(phrase) && song.chart.phrases[phrase] ? phrase : null}
      startAt={startAt !== null && Number.isFinite(startAt) ? startAt : null}
      checked={checked}
      onChecked={pass}
      onEdit={(t) => {
        resumeAt.current = t;
        router.push({ pathname: EDIT_ROUTE, params: { id: params.id } });
      }}
      onBack={back}
    />
  );
}

function Singer({
  id,
  chart,
  meta,
  piano,
  pianoChosen,
  loopPhrase,
  startAt,
  checked,
  onChecked,
  onEdit,
  onBack,
}: {
  id: string;
  chart: SongChart;
  meta: SongMeta;
  /** The song's piano version, or null when it has none. */
  piano: string | null;
  /** The piano switch was left on. */
  pianoChosen: boolean;
  loopPhrase: number | null;
  startAt: number | null;
  /** The singer has passed the headphone check. */
  checked: boolean;
  onChecked: () => void;
  /** Opens the editor; `t` is where to pick the song up after it. */
  onEdit: (t: number) => void;
  onBack: () => void;
}) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { library, settings, singing } = useServices();
  const [pianoOn, setPianoOn] = useState(pianoChosen && piano !== null);
  // The file the song opens with; a switch later swaps the file, never the player.
  const [opened] = useState(() => (pianoOn && piano !== null ? piano : library.videoUri(id)));
  const { player, video } = useSongPlayer(singing.playsVideo ? opened : null, chart.source.duration);
  const swappable = "use" in player ? player : null;
  // A swap under way stops before expo-video lets the player go with the screen.
  useEffect(() => () => swappable?.dispose(), [swappable]);

  // The headphones on now and the delay measured for them.
  const { route, saved } = useSavedDelay();
  const latencyMs = saved?.ms ?? 0;

  const sessionRef = useRef<SingSession | null>(null);
  const source = useMemo(() => singing.pitchSource({ chart, songTime: () => sessionRef.current?.now ?? 0 }), [singing, chart]);
  const session = useMemo(() => new SingSession(chart, player, { latencyMs }), [chart, player, latencyMs]);
  sessionRef.current = session;
  const scroll = useMemo(() => new StageScroll(session), [session]);

  const [micFailure, setMicFailure] = useState<MicFailure | null>(null);
  const [shift, setShift] = useState(meta.octaveShift);
  const [hidden, setHidden] = useState(false);
  const [frame, setFrame] = useState<Frame>(() => session.frame(wallSeconds()));
  const finishing = useRef(false);

  // The headphone check passes by itself where the phone says the sound goes to headphones.
  useEffect(() => {
    if (route?.output === "headphones") onChecked();
  }, [route, onChecked]);

  // Singing starts once the check passes: the place to start, the loop, the microphone, the song.
  useEffect(() => {
    if (!checked) return;
    const wall = wallSeconds();
    if (loopPhrase !== null) session.loop(loopPhrase, wall);
    else if (startAt !== null) session.seek(startAt, wall);
    setMicFailure(null);
    source
      .start((reading) => session.hear(reading, wallSeconds()))
      .catch((caught: unknown) => setMicFailure(caught instanceof MicError ? caught.failure : "failed"));
    session.play();
    return () => {
      source.stop();
      session.pause();
    };
  }, [checked, session, source, loopPhrase, startAt]);

  // One frame per screen refresh, all from the video's clock, until the results take over
  // (after `final()` every syllable counts as over, and the stage would paint them red).
  useEffect(() => {
    let handle = 0;
    const tick = () => {
      if (finishing.current) return;
      setFrame(session.frame(wallSeconds()));
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [session]);

  // The song is over: the results, and the score kept if it is the best. With no
  // microphone nothing was heard, so there is no score to show or keep. A run
  // that skipped phrases (it began on a loop, or jumped ahead) is shown but not
  // kept: its skipped phrases would count as missed.
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  useEffect(() => {
    if (!frame.ended || finishing.current || micFailure !== null) return;
    finishing.current = true;
    source.stop();
    session.pause();
    const run = resultsOf(chart, session.final(), frame.rate);
    saveRun(id, run);
    const kept = frame.whole ? library.recordScore(id, run.score, new Date()).catch(() => false) : Promise.resolve(false);
    void kept.then(() => {
      if (mounted.current) router.replace({ pathname: RESULTS_ROUTE, params: { id } });
    });
  }, [frame.ended, frame.whole, frame.rate, chart, id, library, router, session, source, micFailure]);

  // The song as one strip; the stage moves it under a fixed line.
  const tiles = useMemo(() => songStrip(chart, shift, measureText()), [chart, shift]);
  const onShow = tileOnShow(tiles, frame.t);
  const view = tiles[onShow]!.view;
  const screenIndex = tiles[onShow]!.screen;
  const screen = tiles[onShow]!.shown;

  const colourOf = (phrase: number, syllable: number) => session.scoring.syllable(phrase, syllable).colour;
  const colours = chart.phrases[view.index]!.syllables.map((_, s) => colourOf(view.index, s));
  // The voice is drawn on the tile being sung, which in a silence is still the last one.
  const sung = tileAt(tiles, frame.t);
  const sungView = tiles[sung]!.view;
  const readings = session.voice(sungView.phrase);
  const voice = pitchPolylines(
    tiles[sung]!.shown,
    readings.map((reading) => frameOf(reading.t, reading.midi === null ? null : drawnMidi(sungView, reading.t, reading.midi))),
    { gapSeconds: 0.12 },
  );
  const latest = readings.at(-1);
  const voiceMidi = latest !== undefined && latest.midi !== null && frame.t - session.latencySeconds - latest.t < 0.15 ? drawnMidi(view, latest.t, latest.midi) : null;

  const note = noteAt(screen, frame.t);
  const judgement = frame.judgement;
  const duration = player.duration > 0 ? player.duration : chart.source.duration;
  const stageWidth = Math.min(width, 520);

  const changeShift = () => {
    const next = OCTAVE_SHIFTS[(OCTAVE_SHIFTS.indexOf(shift as -1 | 0 | 1) + 1) % OCTAVE_SHIFTS.length]!;
    setShift(next);
    void library.setOctaveShift(id, next).catch(() => {});
  };
  // The last switch wins: a swap that failed is undone only if nothing was switched since.
  const pianoTurn = useRef(0);
  const togglePiano = () => {
    if (piano === null || swappable === null) return;
    const next = !pianoOn;
    pianoTurn.current += 1;
    const mine = pianoTurn.current;
    setPianoOn(next);
    void settings.save("piano", next).catch(() => {});
    void swappable
      .use(next ? piano : library.videoUri(id))
      .catch(() => false)
      .then((ok) => {
        if (!ok && mine === pianoTurn.current && mounted.current) setPianoOn(!next);
      });
  };
  const seekTo = (share: number) => session.seek(share * duration, wallSeconds());
  const repeatOf = (from: number, to: number) => session.repeat({ from: from * duration, to: to * duration }, wallSeconds());
  const repeating = frame.loop !== null || frame.section !== null;
  // Off: stop whatever goes round. On: the phrase on show, until a stretch is drawn on the bar.
  const toggleRepeat = () => {
    const wall = wallSeconds();
    if (frame.loop !== null) return session.loop(null, wall);
    if (frame.section !== null) return session.repeat(null, wall);
    const phrase = chart.phrases[frame.phrase]!;
    session.repeat({ from: Math.max(0, phrase.start - LOOP_LEAD_SECONDS), to: phrase.end + LOOP_TAIL_SECONDS }, wall);
  };
  const playing = frame.playing;
  const editPhrase = () => {
    session.pause();
    onEdit(Math.max(0, chart.phrases[frame.phrase]!.start - LOOP_LEAD_SECONDS));
  };

  return (
    <View style={[styles.screen, { paddingTop: Platform.OS === "web" ? 50 : insets.top }]}>
      <View style={styles.top}>
        <IconButton label="Voltar" onPress={onBack}>
          <BackIcon size={14} weight={3.09} />
        </IconButton>
        <View style={styles.title}>
          <Text style={styles.titleText} numberOfLines={1}>
            {meta.title}
          </Text>
          <Text style={styles.clock}>
            {formatDuration(Math.floor(frame.t))} / {formatDuration(duration)}
          </Text>
          <View style={styles.chips}>
            <Pressable onPress={editPhrase} accessibilityRole="button" hitSlop={8} style={({ pressed }) => [styles.edit, pressed && { opacity: 0.7 }]}>
              <Text style={styles.editText}>Editar frase</Text>
            </Pressable>
            {/* Beside the other chip rather than in the bottom row, which has no room left on a 375-point phone. */}
            {piano !== null && swappable !== null ? (
              <Pressable
                onPress={togglePiano}
                accessibilityRole="switch"
                accessibilityLabel="Versão de piano"
                aria-checked={pianoOn}
                hitSlop={8}
                style={({ pressed }) => [styles.edit, pianoOn && styles.pillOn, pressed && { opacity: 0.7 }]}
              >
                <PianoIcon size={12} weight={2.4} color={pianoOn ? color.voice : color.ink} />
                <Text style={[styles.editText, pianoOn && { color: color.voice }]}>Piano</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
        {hidden ? null : (
          <View style={styles.pip}>
            {video !== null ? <VideoView player={video} style={StyleSheet.absoluteFill} nativeControls={false} contentFit="cover" /> : <PipArt />}
            <Pressable style={styles.pipHide} onPress={() => setHidden(true)} accessibilityRole="button" accessibilityLabel="Esconder o vídeo" hitSlop={8}>
              <EyeOffIcon size={11} color="#fff" weight={3.2} />
            </Pressable>
            <Text style={styles.pipTime}>{formatDuration(Math.floor(frame.t))}</Text>
            <View style={styles.pipBar}>
              <View style={[styles.pipFill, { width: `${Math.min(100, (frame.t / duration) * 100)}%` }]} />
            </View>
          </View>
        )}
      </View>

      <View style={styles.readout}>
        <Text style={styles.note}>
          {note === null ? "—" : noteParts(note).letter}
          {note === null ? null : <Text style={styles.noteOctave}>{noteParts(note).octave}</Text>}
        </Text>
        {judgement !== null ? (
          <View style={[styles.chip, { backgroundColor: chipBg[judgement.colour] }]}>
            <Text style={[styles.chipText, { color: chipFg[judgement.colour] }]}>{formatCents(judgement.cents)}</Text>
          </View>
        ) : null}
        <Text style={styles.hint}>
          alvo <Text style={{ color: color.ink, fontWeight: "600" }}>{view.target === null ? "—" : noteName(view.target)}</Text>
          {judgement !== null ? `\n${hintFor(judgement)}` : micFailure !== null ? "\nsem microfone" : ""}
        </Text>
        <View style={styles.score}>
          <Text style={styles.scoreValue}>{frame.score === null ? "—" : Math.round(frame.score)}</Text>
          <Text style={styles.scoreLabel}>PONTOS</Text>
        </View>
      </View>

      <ScrollingStage
        scroll={scroll}
        tiles={tiles}
        duration={duration}
        scale={STAGE_SIZE.width / stageWidth}
        style={[styles.stage, { width: stageWidth, height: (STAGE_SIZE.height * stageWidth) / STAGE_SIZE.width }]}
      >
        <Stage tiles={tiles} onShow={onShow} t={frame.t} colourOf={colourOf} sung={sung} voice={voice} voiceMidi={voiceMidi} width={stageWidth} />
      </ScrollingStage>

      <Lyrics view={view} screenIndex={screenIndex} screen={screen} t={frame.t} colours={colours} next={nextLine(chart, view, screenIndex)} width={width} />

      <View style={styles.progress}>
        <Text style={styles.progressTime}>{formatDuration(Math.floor(frame.t))}</Text>
        <ProgressTrack
          share={frame.t / duration}
          section={frame.section === null ? null : [frame.section.from / duration, frame.section.to / duration]}
          selecting={frame.section !== null}
          onSeek={seekTo}
          onSection={repeatOf}
        />
        <Text style={styles.progressTime}>{formatDuration(duration)}</Text>
      </View>

      {frame.section !== null ? <Text style={styles.repeatHint}>Repetindo o trecho azul · arraste na barra para escolher outro</Text> : null}

      <View style={styles.controls}>
        <Pill on={repeating} round label={repeating ? "Parar de repetir" : "Repetir um trecho"} onPress={toggleRepeat}>
          <LoopIcon size={16} weight={2.7} color={repeating ? color.voice : color.ink} />
        </Pill>
        <Pill label="Velocidade" onPress={() => session.setRate(frame.rate === 1 ? SPEEDS[1] : SPEEDS[0], wallSeconds())}>
          <Text style={styles.pillText}>{frame.rate}×</Text>
          <Text style={styles.pillSmall}>VEL</Text>
        </Pill>
        <Pressable
          style={({ pressed }) => [styles.play, pressed && { opacity: 0.8 }]}
          onPress={() => (playing ? session.pause() : session.play())}
          accessibilityRole="button"
          accessibilityLabel={playing ? "Pausar" : "Tocar"}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </Pressable>
        <Pill label="Oitava" onPress={changeShift} on={shift !== 0}>
          <OctaveIcon size={14} weight={3.09} />
          <Text style={styles.pillText}>{formatShift(shift)}</Text>
          <Text style={styles.pillSmall}>OITAVA</Text>
        </Pill>
        <Pill round on={hidden} label={hidden ? "Mostrar o vídeo" : "Esconder o vídeo"} onPress={() => setHidden((value) => !value)}>
          {hidden ? <EyeIcon size={17} weight={2.54} color={color.voice} /> : <EyeOffIcon size={17} weight={2.54} />}
        </Pill>
      </View>

      {micFailure === null ? null : <Text style={styles.micFailure}>{micFailureSentence(micFailure)}</Text>}

      {checked ? null : <HeadphoneCheck route={route} saved={saved} onGo={onChecked} onMeasure={() => router.push(DELAY_ROUTE)} onBack={onBack} />}
    </View>
  );
}

/** The words after this screen: the phrase's second screen, or the next line. */
function nextLine(chart: SongChart, view: PhraseView, screenIndex: number): string {
  const more = view.words[screenIndex + 1];
  if (more !== undefined) return more.map((word) => word[0]).join(" ");
  const next = chart.phrases[view.index + 1];
  return next === undefined ? "" : lineText(next);
}

/** The lyric line: sung words in their colours, the word being sung in a pill, the rest quiet. */
function Lyrics({
  view,
  screenIndex,
  screen,
  t,
  colours,
  next,
  width,
}: {
  view: PhraseView;
  screenIndex: number;
  screen: Screen;
  t: number;
  colours: ReadonlyArray<"green" | "amber" | "red" | null>;
  next: string;
  width: number;
}) {
  const words = view.words[screenIndex] ?? [];
  const line = words.map((word) => word[0]).join(" ");
  const room = width - 44 - 12;
  const size = Math.max(13, Math.min(19, (19 * room) / Math.max(1, measureText()(line, 19) * 0.92)));
  return (
    <View style={styles.lyrics}>
      <View style={styles.lyricLine}>
        {words.map(([word, from, to], w) => {
          const syllables = screen.syllables.slice(from, to + 1);
          const current = syllables.some((syllable) => t >= syllable.start && t < syllable.end);
          return (
            <View key={w} style={[styles.word, current && styles.wordNow]}>
              <Text style={[styles.lyricText, { fontSize: size }, current && { color: color.onCur }]}>
                {current
                  ? word
                  : syllables.map((syllable) => {
                      const sung = t >= syllable.end;
                      const colour = colours[syllable.index] ?? null;
                      const fg = !sung ? color.ink2 : colour === null ? (syllable.unsure ? color.near : color.ink) : chipFg[colour];
                      return (
                        <Text key={syllable.index} style={{ color: fg }}>
                          {syllable.text}
                        </Text>
                      );
                    })}
              </Text>
            </View>
          );
        })}
      </View>
      <Text style={styles.nextLine} numberOfLines={1}>
        {next}
      </Text>
    </View>
  );
}

/**
 * The song's bar. A press or a drag moves the song; while a stretch repeats
 * (`selecting`), a drag draws a new stretch instead, from where the finger
 * went down to where it came up, and a press moves the nearer end of it.
 *
 * The finger's place comes from the page and the bar's own measured left edge:
 * `locationX` is measured from whichever child was under the finger, which in
 * a browser is the fill or the knob as often as the bar.
 */
function ProgressTrack({
  share,
  section,
  selecting,
  onSeek,
  onSection,
}: {
  share: number;
  section: readonly [number, number] | null;
  selecting: boolean;
  onSeek: (share: number) => void;
  onSection: (from: number, to: number) => void;
}) {
  const bar = useRef<ElementRef<typeof View>>(null);
  const box = useRef({ left: 0, width: 1 });
  const down = useRef(0);
  const [drawn, setDrawn] = useState<readonly [number, number] | null>(null);

  const measure = () => {
    const rect = bar.current?.getBoundingClientRect();
    if (rect !== undefined) box.current = { left: rect.left, width: Math.max(1, rect.width) };
  };
  const shareOf = (event: GestureResponderEvent) => Math.min(1, Math.max(0, (event.nativeEvent.pageX - box.current.left) / box.current.width));

  const grant = (event: GestureResponderEvent) => {
    measure();
    const at = shareOf(event);
    down.current = at;
    if (selecting) setDrawn([at, at]);
    else onSeek(at);
  };
  const move = (event: GestureResponderEvent) => {
    const at = shareOf(event);
    if (selecting) setDrawn([Math.min(down.current, at), Math.max(down.current, at)]);
    else onSeek(at);
  };
  const release = (event: GestureResponderEvent) => {
    if (!selecting) return;
    const at = shareOf(event);
    setDrawn(null);
    const dragged = Math.abs(at - down.current) * box.current.width > DRAG_PX;
    if (dragged) return onSection(Math.min(down.current, at), Math.max(down.current, at));
    // A press: the nearer end of the stretch goes there.
    if (section === null) return;
    if (Math.abs(at - section[0]) <= Math.abs(at - section[1])) onSection(at, section[1]);
    else onSection(section[0], at);
  };

  const pct = (value: number) => `${Math.min(100, Math.max(0, value * 100))}%` as const;
  const shown = drawn ?? section;
  return (
    <View
      ref={bar}
      style={styles.track}
      onLayout={measure}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={grant}
      onResponderMove={move}
      onResponderRelease={release}
      onResponderTerminate={() => setDrawn(null)}
      accessibilityRole="adjustable"
      accessibilityLabel="Posição na música"
    >
      <View style={styles.trackLine} pointerEvents="none">
        <View style={[styles.trackFill, { width: pct(share) }]} />
      </View>
      {shown !== null ? (
        <View pointerEvents="none" style={[styles.trackSection, { left: pct(shown[0]), width: pct(shown[1] - shown[0]) }]}>
          <View style={styles.trackEnd} />
          <View style={styles.trackEnd} />
        </View>
      ) : null}
      <View pointerEvents="none" style={[styles.knob, { left: pct(share) }]} />
    </View>
  );
}

/**
 * The stage, scrolled sideways to move the song (`sing/scroll.ts`): a finger,
 * or the mouse, dragged across it once it has gone further sideways than up or
 * down (so a press is still a press), and on the web a sideways wheel or
 * trackpad, or shift and the wheel. The words follow the finger at the stage's
 * own scale; the song goes there at once, through the seek the bar uses.
 *
 * The drag is the bar's responder, measured from where the finger went down
 * (seen on its way down, without taking the press). The wheel is the page's
 * own event, as the web has no responder for it; it ends once it is still.
 * No fling: the stage stops where the finger lets go.
 */
function ScrollingStage({
  scroll,
  tiles,
  duration,
  scale,
  style,
  children,
}: {
  scroll: StageScroll;
  tiles: readonly Tile[];
  duration: number;
  /** Strip pixels per drawn pixel. */
  scale: number;
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const box = useRef<ElementRef<typeof View>>(null);
  const down = useRef({ x: 0, y: 0 });
  const latest = useRef({ tiles, duration, scale });
  latest.current = { tiles, duration, scale };

  const press = (event: GestureResponderEvent) => {
    down.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
    return false;
  };
  const sideways = (event: GestureResponderEvent) => {
    const dx = Math.abs(event.nativeEvent.pageX - down.current.x);
    return dx > DRAG_PX && dx > Math.abs(event.nativeEvent.pageY - down.current.y);
  };
  const drag = (event: GestureResponderEvent) => scroll.to((down.current.x - event.nativeEvent.pageX) * latest.current.scale, wallSeconds());

  useEffect(() => {
    const node = box.current as unknown as HTMLElement | null;
    if (Platform.OS !== "web" || typeof node?.addEventListener !== "function") return;
    let turned = 0;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const wheel = (event: WheelEvent) => {
      const delta = event.deltaX !== 0 ? event.deltaX : event.shiftKey ? event.deltaY : 0;
      if (delta === 0) return;
      // Sideways only: the browser would otherwise take it for "back".
      event.preventDefault();
      if (!scroll.active) {
        turned = 0;
        scroll.begin(latest.current.tiles, latest.current.duration);
      }
      turned += delta * (event.deltaMode === 1 ? WHEEL_LINE_PX : 1) * latest.current.scale;
      scroll.to(turned, wallSeconds());
      clearTimeout(quiet);
      quiet = setTimeout(() => scroll.end(), WHEEL_QUIET_MS);
    };
    node.addEventListener("wheel", wheel, { passive: false });
    // Never `end()` here: on the way out a song set going again would play on behind the next screen.
    return () => {
      node.removeEventListener("wheel", wheel);
      clearTimeout(quiet);
    };
  }, [scroll]);

  return (
    <View
      ref={box}
      style={style}
      onStartShouldSetResponderCapture={press}
      onMoveShouldSetResponder={sideways}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        scroll.begin(latest.current.tiles, latest.current.duration);
        drag(event);
      }}
      onResponderMove={drag}
      onResponderRelease={() => scroll.end()}
      onResponderTerminate={() => scroll.end()}
    >
      {children}
    </View>
  );
}

function Pill({ children, onPress, label, on = false, round = false }: { children: ReactNode; onPress: () => void; label: string; on?: boolean; round?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      hitSlop={4}
      style={({ pressed }) => [styles.pill, round && styles.pillRound, on && styles.pillOn, pressed && { opacity: 0.7 }]}
    >
      {children}
    </Pressable>
  );
}

/** The video's corner when there is no video to show: the mock's art. */
function PipArt() {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 390 220" preserveAspectRatio="xMidYMid slice" style={StyleSheet.absoluteFill}>
      <Defs>
        <RadialGradient id="pg1" cx="70%" cy="34%" r="60%">
          <Stop offset="0" stopColor="#F59253" />
          <Stop offset="0.35" stopColor="#A8462C" stopOpacity={0.6} />
          <Stop offset="1" stopColor="#120F0E" stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id="pg2" cx="12%" cy="80%" r="60%">
          <Stop offset="0" stopColor="#1E7F8E" stopOpacity={0.9} />
          <Stop offset="1" stopColor="#0B1A20" stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect width="390" height="220" fill="#141012" />
      <Rect width="390" height="220" fill="url(#pg2)" />
      <Rect width="390" height="220" fill="url(#pg1)" />
      <Path d="M0 176 C 80 162 150 184 230 170 S 340 162 390 172 L390 220 L0 220 Z" fill="#090809" opacity={0.8} />
    </Svg>
  );
}

/**
 * Before singing: headphones. Without them the microphone hears the song and
 * scores it instead of the singer. Where the phone says the sound goes to
 * headphones (the delay setup's audio route), the check passes by itself;
 * otherwise the singer says so. It also says whether these headphones' delay
 * was measured, and opens the setup when it was not.
 */
function HeadphoneCheck({
  route,
  saved,
  onGo,
  onMeasure,
  onBack,
}: {
  route: AudioRoute | null;
  saved: SavedDelay | null;
  onGo: () => void;
  onMeasure: () => void;
  onBack: () => void;
}) {
  const status =
    route?.output === "speaker"
      ? { tone: color.off, line: "O som está saindo pelo alto-falante." }
      : route?.output === "unknown"
        ? { tone: color.ink2, line: "Não consigo ver para onde o som vai." }
        : { tone: color.ink2, line: "" };
  const delay = saved === null ? "O atraso destes fones ainda não foi medido." : `Atraso dos fones: ${saved.ms} ms.`;
  return (
    <View style={styles.scrim}>
      <Card style={styles.check}>
        <View style={styles.checkIcon}>
          <HeadphonesIcon size={26} color={color.voice} weight={2.2} />
        </View>
        <Text style={styles.checkTitle}>Use fones de ouvido</Text>
        <Text style={styles.checkBody}>Sem fones, o microfone ouve a música e a nota sai errada. Com fones Bluetooth o microfone do fone é usado.</Text>
        {status.line === "" ? null : <Text style={[styles.checkStatus, { color: status.tone }]}>{status.line}</Text>}
        <Text style={styles.checkStatus}>{delay}</Text>
        <Button title="Estou de fones — cantar" kind="primary" onPress={onGo} />
        <Button title={saved === null ? "Medir o atraso" : "Medir de novo"} onPress={onMeasure} style={{ marginTop: 10 }} />
        <Button title="Voltar" onPress={onBack} style={{ marginTop: 10 }} />
      </Card>
    </View>
  );
}

const chipFg = { green: color.ok, amber: color.near, red: color.off } as const;
const chipBg = { green: "rgba(61,220,151,0.13)", amber: "rgba(255,194,71,0.14)", red: "rgba(255,93,93,0.13)" } as const;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  centre: { alignItems: "center", justifyContent: "center", padding: space.edge },
  top: { height: 92, flexDirection: "row", alignItems: "flex-start", paddingHorizontal: space.edge, paddingTop: 12, gap: 12 },
  title: { flex: 1, minWidth: 0 },
  titleText: { fontFamily: font.ui, fontWeight: "600", fontSize: 15, lineHeight: 18, color: color.ink },
  clock: { fontFamily: font.ui, fontWeight: "500", fontSize: 11.5, letterSpacing: 0.5, color: color.ink2, marginTop: 2 },
  chips: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 },
  edit: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 10, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.panel2 },
  editText: { fontFamily: font.ui, fontWeight: "600", fontSize: 11.5, color: color.ink },
  micFailure: { fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, color: color.off, textAlign: "center", marginTop: 8, marginHorizontal: space.edge },
  pip: {
    width: 136,
    height: 77,
    marginTop: -4,
    borderRadius: 12,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
    backgroundColor: "#141012",
  },
  pipHide: { position: "absolute", right: 6, top: 6, width: 22, height: 22, borderRadius: 7, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center" },
  pipTime: { position: "absolute", left: 8, bottom: 12, fontFamily: font.mono, fontWeight: "600", fontSize: 9.5, color: "rgba(255,255,255,0.85)" },
  pipBar: { position: "absolute", left: 8, right: 8, bottom: 7, height: 2.5, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.25)" },
  pipFill: { height: "100%", borderRadius: 2, backgroundColor: color.cur },
  readout: { height: 50, marginTop: 4, marginHorizontal: 18, flexDirection: "row", alignItems: "center", gap: 10 },
  note: { fontFamily: font.ui, fontWeight: "700", fontSize: 38, lineHeight: 42, color: color.ink, minWidth: 52 },
  noteOctave: { fontSize: 19, color: color.ink2 },
  chip: { paddingHorizontal: 7, paddingVertical: 5, borderRadius: 7 },
  chipText: { fontFamily: font.mono, fontWeight: "600", fontSize: 13 },
  hint: { fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, lineHeight: 16, color: color.ink2 },
  score: { marginLeft: "auto", alignItems: "flex-end" },
  scoreValue: { fontFamily: font.ui, fontWeight: "700", fontSize: 24, color: color.ink },
  scoreLabel: { fontFamily: font.ui, fontWeight: "600", fontSize: 9.5, letterSpacing: 1.3, color: color.ink3, marginTop: 2 },
  stage: { marginTop: 8, alignSelf: "center", borderTopWidth: 1, borderBottomWidth: 1, borderColor: color.hair },
  lyrics: { marginTop: 14, paddingHorizontal: 22, alignItems: "center" },
  lyricLine: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 5, height: 28 },
  word: { paddingHorizontal: 1, borderRadius: 6 },
  wordNow: { backgroundColor: color.cur, paddingHorizontal: 5, shadowColor: color.voice, shadowOpacity: 0.45, shadowRadius: 10, shadowOffset: { width: 0, height: 0 } },
  lyricText: { fontFamily: font.ui, fontWeight: "600", fontSize: 19, color: color.ink2 },
  nextLine: { fontFamily: font.ui, fontWeight: "500", fontSize: 14, color: color.ink3, marginTop: 6 },
  progress: { marginTop: 10, marginHorizontal: 20, height: 26, flexDirection: "row", alignItems: "center", gap: 10 },
  progressTime: { fontFamily: font.ui, fontWeight: "600", fontSize: 10, letterSpacing: 1, color: color.ink3 },
  track: { flex: 1, height: 26, justifyContent: "center" },
  trackLine: { height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.12)", overflow: "hidden" },
  trackFill: { height: "100%", backgroundColor: "rgba(92,200,255,0.7)" },
  trackSection: { position: "absolute", top: 4, height: 18, borderRadius: 3, backgroundColor: "rgba(92,200,255,0.3)", flexDirection: "row", justifyContent: "space-between" },
  trackEnd: { width: 3, height: 18, borderRadius: 1.5, backgroundColor: color.voice },
  repeatHint: { color: color.voice, fontSize: 12, textAlign: "center", marginTop: 2, marginBottom: 4 },
  knob: { position: "absolute", top: 4, width: 18, height: 18, marginLeft: -9, borderRadius: 9, backgroundColor: color.cur },
  controls: { marginTop: 12, height: 64, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18 },
  pill: {
    height: 38,
    paddingHorizontal: 11,
    borderRadius: 19,
    backgroundColor: color.panel2,
    borderWidth: 1,
    borderColor: color.hair2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  pillRound: { width: 40, height: 40, paddingHorizontal: 0, borderRadius: 20 },
  pillOn: { borderColor: "rgba(92,200,255,0.5)", backgroundColor: "rgba(92,200,255,0.12)" },
  pillText: { fontFamily: font.ui, fontWeight: "600", fontSize: 13.5, color: color.ink },
  pillSmall: { fontFamily: font.ui, fontWeight: "600", fontSize: 9.5, letterSpacing: 1.1, color: color.ink3 },
  play: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: color.cur,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.5,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(5,6,7,0.78)", justifyContent: "center", paddingHorizontal: space.edge },
  check: { padding: 20 },
  checkIcon: { width: 52, height: 52, borderRadius: 26, backgroundColor: color.voiceSoft, alignItems: "center", justifyContent: "center", marginBottom: 14 },
  checkTitle: { fontFamily: font.ui, fontWeight: "700", fontSize: 18, color: color.ink, marginBottom: 6 },
  checkBody: { fontFamily: font.ui, fontWeight: "500", fontSize: 13.5, lineHeight: 19, color: color.ink2, marginBottom: 10 },
  checkStatus: { fontFamily: font.ui, fontWeight: "600", fontSize: 13, color: color.ink2, marginBottom: 14 },
});
