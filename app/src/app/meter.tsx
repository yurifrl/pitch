/**
 * Afinador (mock s6): sing any note and see which it is, with no song. The big
 * note and how far off it is, a ±50 cent bar, the last six seconds of voice on
 * the note rows, and the lowest and highest notes sung while the screen is open.
 */

import { useRouter } from "expo-router";
import { useReducer, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { centsOff } from "../../../audio/detector";
import { colourFor, GREEN_CENTS } from "../../../audio/score";
import { midiToHz } from "../../../chart/pitch";
import { createMeterSession, type SessionRange } from "../meter/session";
import { noteLabel, stageTop } from "../meter/stage";
import { formatCents, StageView, stageHeight, TONE } from "../meter/stage-view";
import { micFailureSentence } from "../mic/pitch-source";
import { useMicPitch } from "../mic/use-mic-pitch";
import { BackIcon, PauseIcon, PlayIcon, ResetIcon } from "../ui/icons";
import { Button, Card, Header, Screen, text } from "../ui/kit";
import { color, font, space } from "../ui/theme";

export default function Meter() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const [session] = useState(createMeterSession);
  const mic = useMicPitch(session.push);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const top = useRef<number | null>(null);

  const current = session.current();
  const trail = session.trail();
  top.current = stageTop(top.current, current?.midi ?? null, trail);
  const listening = mic.status === "listening" || mic.status === "starting";

  return (
    <Screen>
      <Header title="Afinador" label="Voltar" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} icon={<BackIcon size={14} weight={3.09} />} />

      <BigNote midi={current?.midi ?? null} paused={mic.status === "paused"} />
      <CentsBar cents={current?.midi == null ? null : centsOff(current.midi)} />

      <View style={styles.stage}>
        {mic.status === "failed" ? (
          <Card style={styles.failed}>
            <Text style={[text.title, { fontSize: 16 }]}>O microfone não abriu</Text>
            <Text style={text.body}>{micFailureSentence(mic.failure ?? "failed")}</Text>
            <Button title="Tentar de novo" onPress={mic.resume} style={{ marginTop: 12 }} />
          </Card>
        ) : (
          <StageView width={Math.min(width, 520)} top={top.current} trail={trail} now={session.now()} current={current} range={session.range()} />
        )}
      </View>

      <RangeCard range={session.range()} />

      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            session.reset();
            redraw();
          }}
          style={({ pressed }) => [styles.pill, pressed && { opacity: 0.7 }]}
        >
          <ResetIcon size={15} weight={2.88} />
          <Text style={styles.pillText}>Zerar sessão</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={listening ? "Pausar" : "Continuar"}
          onPress={listening ? mic.pause : mic.resume}
          style={({ pressed }) => [styles.play, pressed && { opacity: 0.8 }]}
        >
          {listening ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
        </Pressable>
      </View>
    </Screen>
  );
}

/** "A₃": the note, its octave smaller beside it, and how far off it is. */
function BigNote({ midi, paused }: { midi: number | null; paused: boolean }) {
  if (midi === null) {
    return (
      <View style={styles.big}>
        <Text style={[styles.note, { color: color.ink3 }]}>–</Text>
        <View style={styles.row}>
          <Text style={styles.status}>{paused ? "pausado" : "cante uma nota"}</Text>
        </View>
      </View>
    );
  }
  const { name, octave } = noteLabel(midi);
  const cents = centsOff(midi);
  const tone = colourFor(cents);
  const word = paused ? "pausado" : tone === "green" ? "afinado" : cents > 0 ? "um pouco alto" : "um pouco baixo";
  return (
    <View style={styles.big} accessibilityLabel={`${name}${octave}, ${formatCents(cents)}, ${word}`}>
      <Text style={styles.note}>
        {name}
        <Text style={styles.octave}>{octave}</Text>
      </Text>
      <View style={styles.row}>
        <Text style={[styles.chip, { color: TONE[tone], backgroundColor: tone === "green" ? color.okSoft : color.nearSoft }]}>{formatCents(cents)}</Text>
        <Text style={styles.status}>{word}</Text>
        <Text style={styles.hz}>{`${midiToHz(midi).toFixed(1).replace(".", ",")} Hz`}</Text>
      </View>
    </View>
  );
}

/** −50¢ to +50¢: green within a third of a semitone, amber beyond. */
function CentsBar({ cents }: { cents: number | null }) {
  const green = GREEN_CENTS / 100;
  const share = cents === null ? null : 0.5 + Math.max(-50, Math.min(50, cents)) / 100;
  const glow = cents === null ? color.ink3 : TONE[colourFor(cents)];
  return (
    <View style={styles.meter}>
      <View style={styles.bar}>
        <View style={{ flex: 0.5 - green / 2, backgroundColor: "rgba(255,194,71,0.6)" }} />
        <View style={{ flex: green, backgroundColor: "rgba(61,220,151,0.75)" }} />
        <View style={{ flex: 0.5 - green / 2, backgroundColor: "rgba(255,194,71,0.6)" }} />
      </View>
      <View style={styles.zero} />
      {share !== null ? <View style={[styles.needle, { left: `${share * 100}%`, boxShadow: `0 0 0 2px ${color.bg}, 0 0 10px ${glow}` }]} /> : null}
      <Text style={[styles.limit, { left: 0 }]}>−50¢</Text>
      <Text style={[styles.limit, { right: 0 }]}>+50¢</Text>
    </View>
  );
}

function RangeCard({ range }: { range: SessionRange | null }) {
  const label = (midi: number | undefined) => {
    if (midi === undefined) return "–";
    const { name, octave } = noteLabel(midi);
    return `${name}${octave}`;
  };
  return (
    <Card style={styles.range}>
      <View>
        <Text style={styles.k}>Mais grave</Text>
        <Text style={styles.v}>{label(range?.low)}</Text>
      </View>
      <View style={styles.sep}>
        <Svg width="100%" height={2}>
          <Defs>
            <LinearGradient id="sep" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0" stopColor={color.voice} stopOpacity={1} />
              <Stop offset="1" stopColor={color.voice} stopOpacity={0.2} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height={2} rx={1} fill="url(#sep)" />
        </Svg>
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <Text style={styles.k}>Mais aguda</Text>
        <Text style={styles.v}>{label(range?.high)}</Text>
      </View>
      <Text style={styles.z}>nesta sessão</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  big: { alignItems: "center" },
  note: { fontFamily: font.ui, fontWeight: "700", fontSize: 84, lineHeight: 92, letterSpacing: -2.5, color: color.ink },
  octave: { fontSize: 38, color: color.ink2, letterSpacing: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 6, minHeight: 23 },
  chip: { fontFamily: font.mono, fontWeight: "600", fontSize: 12, paddingHorizontal: 7, paddingVertical: 5, borderRadius: 7, overflow: "hidden" },
  status: { fontFamily: font.ui, fontWeight: "500", fontSize: 13, color: color.ink2 },
  hz: { fontFamily: font.mono, fontWeight: "500", fontSize: 12, color: color.ink3 },
  meter: { marginHorizontal: 40, marginTop: 22, height: 40 },
  bar: { position: "absolute", left: 0, right: 0, top: 10, height: 6, borderRadius: 3, overflow: "hidden", flexDirection: "row" },
  zero: { position: "absolute", left: "50%", top: 5, width: 1.5, height: 16, marginLeft: -0.75, backgroundColor: "rgba(239,232,218,0.6)" },
  needle: {
    position: "absolute",
    top: 3,
    width: 4,
    height: 20,
    marginLeft: -2,
    borderRadius: 2,
    backgroundColor: "#fff",
  },
  limit: { position: "absolute", top: 24, fontFamily: font.mono, fontWeight: "500", fontSize: 9.5, color: color.ink3 },
  stage: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: color.hair, minHeight: stageHeight() + 2, alignItems: "center" },
  failed: { marginHorizontal: space.edge, marginTop: 40, padding: 18, gap: 6, alignSelf: "stretch" },
  range: { marginHorizontal: space.edge, marginTop: 16, height: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14 },
  k: { fontFamily: font.ui, fontWeight: "600", fontSize: 10, letterSpacing: 1.2, color: color.ink3, textTransform: "uppercase" },
  v: { fontFamily: font.mono, fontWeight: "700", fontSize: 17, color: color.ink },
  sep: { flex: 1, height: 2 },
  z: { fontFamily: font.ui, fontWeight: "600", fontSize: 12.5, color: color.ink2, borderLeftWidth: 1, borderLeftColor: color.hair2, paddingLeft: 12 },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, marginTop: 8, height: 64 },
  pill: {
    height: 38,
    paddingHorizontal: 13,
    borderRadius: 19,
    backgroundColor: color.panel2,
    borderWidth: 1,
    borderColor: color.hair2,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  pillText: { fontFamily: font.ui, fontWeight: "600", fontSize: 13.5, color: color.ink },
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
});
