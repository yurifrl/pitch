/**
 * The singing screen (mock s3). A placeholder that proves the song is on the
 * phone: the screen itself is another team's work, built on `src/sing`.
 */

import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { formatDuration } from "../../format";
import { useServices, type SongMeta } from "../../sing";
import { BackIcon } from "../../ui/icons";
import { Card, Header, Screen, Tag, text } from "../../ui/kit";
import { space } from "../../ui/theme";
import { Thumb } from "../../ui/thumb";

export default function Sing() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { library, ready } = useServices();
  const [meta, setMeta] = useState<SongMeta | null>(null);
  const [phrases, setPhrases] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    void ready
      .then(() => Promise.all([library.meta(id), library.chart(id)]))
      .then(([loaded, chart]) => {
        if (!live) return;
        setMeta(loaded);
        setPhrases(chart.phrases.length);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, library, ready]);

  return (
    <Screen>
      <Header title={meta?.title ?? "Cantar"} label="Voltar" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} icon={<BackIcon size={14} weight={3.09} />} />
      <Card style={styles.card}>
        <Thumb id={id} width={320} height={180} style={{ alignSelf: "center" }} />
        <View style={styles.row}>
          <Text style={[text.title, { flex: 1 }]}>{meta?.title ?? "…"}</Text>
          <Tag tone="voice">em breve</Tag>
        </View>
        <Text style={text.body}>
          {meta === null ? "" : `${formatDuration(meta.duration)} · ${phrases ?? 0} frases · ${meta.language}`}
        </Text>
        <Text style={text.body}>A tela de canto está sendo construída. A música já está no aparelho, pronta para ela.</Text>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: space.edge, padding: 14, gap: 8 },
  row: { flexDirection: "row", alignItems: "center", marginTop: 6 },
});
