/**
 * Atraso do fone: the one-time headphone delay setup. It plays eight clicks,
 * hears them through the microphone, and keeps the median delay when the
 * clicks agree to within 20 ms; otherwise it says why and asks to measure
 * again. The delay is kept for the headphones on now and taken off every
 * pitch reading while singing.
 */

import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { clickTrain, DELAY_CLICKS, MAX_SPREAD_MS } from "../../../shared/src/audio/delay";
import { refusalSentence, useDelaySetup, useSavedDelay, type DelaySetup } from "../delay/use-delay";
import { BackIcon, BluetoothIcon, HeadphonesIcon, ResetIcon, Spinner } from "../ui/icons";
import { Button, Card, Eyebrow, Header, Screen, Tag, text } from "../ui/kit";
import { color, font, space } from "../ui/theme";

/** When each click plays, seconds after "Medir": the rigs wait about this long before the first. */
const CLICK_TIMES = clickTrain(8000).onsets.map((onset) => onset + 0.35);

export default function DelayScreen() {
  const router = useRouter();
  const { route, saved, reload } = useSavedDelay();
  const { setup, measure } = useDelaySetup(reload);
  const back = () => (router.canGoBack() ? router.back() : router.replace("/settings"));

  const measuring = setup.step === "measuring";
  const footer = (
    <View style={{ gap: 10 }}>
      {setup.step === "done" ? (
        <>
          <Button title="Pronto" kind="primary" onPress={back} />
          <Button title="Medir de novo" onPress={measure} />
        </>
      ) : (
        <Button title={measuring ? "Ouvindo os cliques…" : setup.step === "ready" ? "Medir" : "Medir de novo"} kind="primary" onPress={measure} disabled={measuring} />
      )}
    </View>
  );

  return (
    <Screen footer={footer}>
      <Header title="Atraso do fone" label="Voltar" onPress={back} icon={<BackIcon size={14} weight={3.09} />} />

      <View style={styles.group}>
        <Eyebrow style={styles.gl}>Fones de ouvido</Eyebrow>
        <Card>
          <View style={styles.it}>
            <View style={styles.ico}>{route?.bluetooth ? <BluetoothIcon size={16} weight={2.7} color={color.voice} /> : <HeadphonesIcon size={16} weight={2.4} color={color.voice} />}</View>
            <View style={styles.t}>
              <Text style={styles.itTitle}>{route?.name ?? "…"}</Text>
              <Text style={text.sub}>{saved === null ? "ainda não medido" : `último atraso: ${saved.ms} ms`}</Text>
            </View>
            {saved !== null ? <Tag tone="ok">medido</Tag> : <Tag tone="near">sem medida</Tag>}
          </View>
        </Card>
      </View>

      <Card style={styles.stagecard}>
        <Clicks setup={setup} />
        <Result setup={setup} />
      </Card>

      <Text style={styles.foot}>
        Ponha os fones no volume em que vai cantar e fique em silêncio. O pitch toca {DELAY_CLICKS} cliques e escuta pelo microfone quanto tempo cada um leva para voltar. Leva uns 10 segundos.
      </Text>
    </Screen>
  );
}

/** Eight dots: lit as each click plays, then green for each heard, grey for one missed. */
function Clicks({ setup }: { setup: DelaySetup }) {
  const played = usePlayed(setup);
  const clicks = setup.step === "done" || setup.step === "refused" ? setup.result.clicks : null;
  return (
    <View style={styles.dots} accessibilityLabel={`${played} de ${DELAY_CLICKS} cliques tocados`}>
      {Array.from({ length: DELAY_CLICKS }, (_, index) => {
        const heard = clicks?.[index];
        const fill = clicks !== null ? (heard == null ? color.panel3 : setup.step === "done" ? color.ok : color.near) : index < played ? color.voice : color.panel3;
        return <View key={index} style={[styles.dot, { backgroundColor: fill }, clicks === null && index < played && styles.dotLit]} />;
      })}
    </View>
  );
}

/** How many clicks have played while measuring, on the wall clock. */
function usePlayed(setup: DelaySetup): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (setup.step !== "measuring") return;
    const timer = setInterval(() => setNow(Date.now()), 50);
    return () => clearInterval(timer);
  }, [setup.step]);
  if (setup.step !== "measuring") return setup.step === "ready" ? 0 : DELAY_CLICKS;
  const elapsed = (now - setup.startedAt) / 1000;
  return CLICK_TIMES.filter((at) => at <= elapsed).length;
}

function Result({ setup }: { setup: DelaySetup }) {
  switch (setup.step) {
    case "ready":
      return (
        <View style={styles.result}>
          <HeadphonesIcon size={44} weight={1.8} color={color.ink3} />
          <Text style={styles.line}>Toque em Medir com os fones postos.</Text>
        </View>
      );
    case "measuring":
      return (
        <View style={styles.result}>
          <Spinner size={30} />
          <Text style={styles.line}>Ouvindo os cliques…</Text>
        </View>
      );
    case "done": {
      const heard = setup.result.clicks.filter((delay) => delay !== null).length;
      return (
        <View style={styles.result}>
          <Text style={styles.big}>
            {Math.round(setup.result.delayMs)}<Text style={styles.unit}>{"\u2009"}ms</Text>
          </Text>
          <Text style={styles.line}>
            {heard} de {DELAY_CLICKS} cliques ouvidos · variação de {Math.round(setup.result.spreadMs)} ms
          </Text>
          <Text style={[styles.line, { color: color.ok }]}>Guardado e já descontado no canto.</Text>
        </View>
      );
    }
    case "refused":
      return (
        <View style={styles.result}>
          <Text style={[styles.big, { color: color.near, fontSize: 30 }]}>Não deu</Text>
          <Text style={[styles.line, styles.wide]}>{refusalSentence(setup.result)}</Text>
          <Text style={styles.hint}>Os cliques precisam concordar em menos de {MAX_SPREAD_MS} ms.</Text>
        </View>
      );
    case "failed":
      return (
        <View style={styles.result}>
          <ResetIcon size={22} color={color.off} />
          <Text style={[styles.line, styles.wide]}>{setup.sentence}</Text>
        </View>
      );
  }
}

const styles = StyleSheet.create({
  group: { marginHorizontal: space.edge, marginTop: 10, marginBottom: 14 },
  gl: { marginHorizontal: 4, marginBottom: 8 },
  it: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 54, paddingHorizontal: 14, paddingVertical: 10 },
  ico: { width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: color.panel3 },
  t: { flex: 1, minWidth: 0 },
  itTitle: { fontFamily: font.ui, fontWeight: "600", fontSize: 15, lineHeight: 19, color: color.ink },
  stagecard: { marginHorizontal: space.edge, paddingVertical: 28, paddingHorizontal: 18, alignItems: "center", gap: 26 },
  dots: { flexDirection: "row", gap: 14 },
  dot: { width: 16, height: 16, borderRadius: 8 },
  dotLit: { boxShadow: `0 0 10px ${color.voice}` },
  result: { alignItems: "center", gap: 8, minHeight: 120, justifyContent: "center" },
  big: { fontFamily: font.mono, fontWeight: "700", fontSize: 56, lineHeight: 64, color: color.ink },
  unit: { fontSize: 18, fontWeight: "500", color: color.ink2 },
  line: { fontFamily: font.ui, fontWeight: "500", fontSize: 13.5, lineHeight: 19, color: color.ink2, textAlign: "center" },
  wide: { maxWidth: 300 },
  hint: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, color: color.ink3, textAlign: "center" },
  foot: { marginHorizontal: space.edge + 4, marginTop: 14, fontFamily: font.ui, fontWeight: "500", fontSize: 12, lineHeight: 17, color: color.ink3 },
});
