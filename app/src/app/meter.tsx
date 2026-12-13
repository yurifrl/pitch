/** The pitch meter (mock s6). A placeholder: the live detector and the meter are another team's work. */

import { useRouter } from "expo-router";
import { StyleSheet, Text } from "react-native";

import { BackIcon, PulseIcon } from "../ui/icons";
import { Card, Header, Screen, text } from "../ui/kit";
import { color, space } from "../ui/theme";

export default function Meter() {
  const router = useRouter();
  return (
    <Screen>
      <Header title="Afinador" label="Voltar" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} icon={<BackIcon size={14} weight={3.09} />} />
      <Card style={styles.card}>
        <PulseIcon size={28} color={color.voice} />
        <Text style={[text.title, styles.title]}>O afinador chega em breve</Text>
        <Text style={text.body}>Cante qualquer nota e veja qual é, sem música. Esta tela está sendo construída.</Text>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: space.edge, padding: 18, gap: 6, alignItems: "flex-start" },
  title: { fontSize: 17, marginTop: 6 },
});
