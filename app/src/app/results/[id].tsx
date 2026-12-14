/**
 * After a song (mock s5): the score in its ring, how much was green, amber and
 * red, and the phrases missed, each with its words in the colours they were
 * sung in and a button that opens the singing screen looping that phrase.
 *
 * The run comes from the singing screen in memory. In the web preview with no
 * run yet, the demo singer's run of the song is shown, so the screen can be
 * looked at without singing it first.
 */

import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { isDemo } from "../../demo";
import { formatDuration } from "../../format";
import { SING_ROUTE, useServices, type SongChart, type SongMeta } from "../../sing";
import { singThrough } from "../../sing/demo-song";
import { lastRun, offLabel, resultsOf, type MissedPhrase, type RunResult } from "../../sing/results";
import { SongScoring, type Colour } from "../../sing/scoring";
import { CloseIcon, LoopIcon } from "../../ui/icons";
import { Button, Card, Eyebrow, IconButton, Screen } from "../../ui/kit";
import { color, font, space } from "../../ui/theme";

const COLOUR: Record<Colour, string> = { green: color.ok, amber: color.near, red: color.off };

export default function Results() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { library, ready } = useServices();
  const [song, setSong] = useState<{ meta: SongMeta; chart: SongChart } | null>(null);

  useEffect(() => {
    let live = true;
    void ready
      .then(() => Promise.all([library.meta(id), library.chart(id)]))
      .then(([meta, chart]) => live && setSong({ meta, chart }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, library, ready]);

  const run = useMemo((): RunResult | null => {
    const kept = lastRun(id);
    if (kept !== undefined) return kept;
    if (song === null || !isDemo()) return null;
    const scoring = new SongScoring(song.chart);
    singThrough(song.chart, (t, midi) => scoring.feed(t, midi));
    return resultsOf(song.chart, scoring.final(), 1);
  }, [id, song]);

  const library_ = () => router.replace("/");
  const sing = (phrase?: number) =>
    router.replace({ pathname: SING_ROUTE, params: phrase === undefined ? { id } : { id, phrase: String(phrase) } });

  return (
    <Screen
      footer={
        <View style={styles.cta}>
          <Button title="Biblioteca" onPress={library_} style={{ flex: 1 }} />
          <Pressable
            onPress={() => sing()}
            accessibilityRole="button"
            style={({ pressed }) => [styles.again, pressed && { opacity: 0.8 }]}
          >
            <LoopIcon size={16} weight={3} color={color.onCur} />
            <Text style={styles.againText}>Cantar de novo</Text>
          </Pressable>
        </View>
      }
    >
      <View style={styles.header}>
        <IconButton label="Fechar" onPress={library_}>
          <CloseIcon size={14} weight={3.09} />
        </IconButton>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>
            {song?.meta.title ?? ""}
          </Text>
          <Text style={styles.subtitle}>{run === null ? "" : `fim da música · ${run.rate}×`}</Text>
        </View>
      </View>

      {run === null ? (
        <Card style={styles.empty}>
          <Text style={styles.emptyText}>Nenhum resultado ainda. Cante a música até o fim para ver a pontuação.</Text>
        </Card>
      ) : (
        <>
          <Card style={styles.scoreCard}>
            <Ring run={run} />
            <View style={{ flex: 1 }}>
              <Text style={styles.best}>
                Seu melhor: <Text style={{ color: color.ink, fontWeight: "700" }}>{song?.meta.bestScore ?? run.score}</Text>
              </Text>
              <Share label="Afinado" value={run.shares.green} tone={color.ok} />
              <Share label="Quase" value={run.shares.amber} tone={color.near} />
              <Share label="Fora" value={run.shares.red} tone={color.off} last />
            </View>
          </Card>

          <View style={styles.section}>
            <Eyebrow>Frases para treinar</Eyebrow>
            <Text style={styles.count}>
              {run.missed.length} de {run.phrases}
            </Text>
          </View>
          {run.missed.length === 0 ? (
            <Text style={styles.note}>Nenhuma frase ficou abaixo de metade afinada.</Text>
          ) : (
            <>
              {run.missed.map((phrase) => (
                <Missed key={phrase.index} phrase={phrase} onLoop={() => sing(phrase.index)} />
              ))}
              <Text style={styles.note}>Toque em ↻ para repetir a frase em loop até acertar.</Text>
            </>
          )}
        </>
      )}
    </Screen>
  );
}

/** The score in a ring of its three colours, as the mock draws it. */
function Ring({ run }: { run: RunResult }) {
  const r = 56;
  const around = 2 * Math.PI * r;
  const gap = 3;
  let at = 0;
  const arcs = (["green", "amber", "red"] as const).flatMap((key) => {
    const length = (around * run.shares[key]) / 100;
    const from = at;
    at += length;
    return length > gap ? [{ key, from, length: length - gap }] : [];
  });
  return (
    <View style={styles.ring}>
      <Svg width={132} height={132} viewBox="0 0 132 132">
        <Circle cx={66} cy={66} r={r} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth={12} />
        {arcs.map((arc) => (
          <Circle
            key={arc.key}
            cx={66}
            cy={66}
            r={r}
            fill="none"
            stroke={COLOUR[arc.key]}
            strokeWidth={12}
            strokeDasharray={`${arc.length} ${around}`}
            strokeDashoffset={-arc.from}
            transform="rotate(-90 66 66)"
          />
        ))}
      </Svg>
      <View style={styles.ringCentre}>
        <Text style={styles.ringScore}>{run.score}</Text>
        <Text style={styles.ringLabel}>PONTOS</Text>
      </View>
    </View>
  );
}

function Share({ label, value, tone, last = false }: { label: string; value: number; tone: string; last?: boolean }) {
  return (
    <View style={{ marginBottom: last ? 0 : 9 }}>
      <View style={styles.shareRow}>
        <Text style={[styles.shareLabel, { color: tone }]}>{label}</Text>
        <Text style={[styles.shareValue, { color: tone }]}>{value}%</Text>
      </View>
      <View style={styles.shareBar}>
        <View style={[styles.shareFill, { width: `${value}%`, backgroundColor: tone }]} />
      </View>
    </View>
  );
}

function Missed({ phrase, onLoop }: { phrase: MissedPhrase; onLoop: () => void }) {
  return (
    <Card style={styles.phrase}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.words} numberOfLines={1}>
          {phrase.words.map((word, w) => (
            <Text key={w}>
              {w > 0 ? " " : ""}
              {word.map((part, p) => (
                <Text key={p} style={{ color: part.colour === null ? color.ink : COLOUR[part.colour] }}>
                  {part.text}
                </Text>
              ))}
            </Text>
          ))}
        </Text>
        <Text style={styles.phraseMeta}>
          {formatDuration(Math.floor(phrase.start))} · {offLabel(phrase.off)}
        </Text>
      </View>
      <Pressable
        onPress={onLoop}
        accessibilityRole="button"
        accessibilityLabel="Repetir esta frase em loop"
        hitSlop={6}
        style={({ pressed }) => [styles.loop, pressed && { opacity: 0.7 }]}
      >
        <LoopIcon size={18} color={color.voice} weight={2.4} />
      </Pressable>
    </Card>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", marginHorizontal: space.edge, marginTop: 8, gap: 12 },
  headerText: { flex: 1, alignItems: "center", marginRight: 48 },
  title: { fontFamily: font.ui, fontWeight: "600", fontSize: 16, lineHeight: 19, color: color.ink },
  subtitle: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, lineHeight: 16, color: color.ink2 },
  scoreCard: { marginHorizontal: space.edge, marginTop: 18, height: 176, flexDirection: "row", alignItems: "center", gap: 18, paddingHorizontal: 18 },
  ring: { width: 132, height: 132 },
  ringCentre: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  ringScore: { fontFamily: font.ui, fontWeight: "700", fontSize: 44, lineHeight: 48, letterSpacing: -0.9, color: color.ink },
  ringLabel: { fontFamily: font.ui, fontWeight: "600", fontSize: 9.5, letterSpacing: 1.3, color: color.ink3, marginTop: 2 },
  best: { fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, color: color.ink2, marginBottom: 10 },
  shareRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 4 },
  shareLabel: { fontFamily: font.ui, fontWeight: "600", fontSize: 13 },
  shareValue: { fontFamily: font.mono, fontWeight: "600", fontSize: 13 },
  shareBar: { height: 5, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.07)", overflow: "hidden" },
  shareFill: { height: "100%", borderRadius: 3 },
  section: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", marginHorizontal: 20, marginTop: 20, marginBottom: 10 },
  count: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, color: color.ink3 },
  phrase: { marginHorizontal: space.edge, marginBottom: 10, height: 74, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 12 },
  words: { fontFamily: font.ui, fontWeight: "600", fontSize: 18, lineHeight: 23 },
  phraseMeta: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, lineHeight: 19, color: color.ink2 },
  loop: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "rgba(92,200,255,0.5)",
    backgroundColor: "rgba(92,200,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  note: { fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, lineHeight: 19, color: color.ink3, marginHorizontal: 20, marginTop: 8 },
  empty: { marginHorizontal: space.edge, marginTop: 18, padding: 18 },
  emptyText: { fontFamily: font.ui, fontWeight: "500", fontSize: 13.5, lineHeight: 19, color: color.ink2 },
  cta: { flexDirection: "row", gap: 10 },
  again: {
    flex: 1.6,
    height: 52,
    borderRadius: 16,
    backgroundColor: color.cur,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  againText: { fontFamily: font.ui, fontWeight: "600", fontSize: 16, color: color.onCur },
});
