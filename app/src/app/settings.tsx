/**
 * Ajustes (mock s7): the server's address and password, the ElevenLabs key,
 * a test, the headphones and their delay, and the space the songs take. Secrets are shown masked and typed
 * into a hidden field; they are read from secure storage and never logged.
 *
 * The mock's "Oitava padrão" row is gone (the plan dropped it: the octave is
 * per song).
 */

import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import { isPlainHttp, type ServerUrlProblem } from "../api/client";
import { failureSentence } from "../api/failures";
import { useSavedDelay } from "../delay/use-delay";
import { formatBytes, songCount } from "../format";
import { useServices, useSettings } from "../services";
import { DELAY_ROUTE } from "../sing";
import { checkServer, checkTitle, type CheckResult } from "../settings/check";
import { DEFAULT_SERVER_URL, mask, SettingsError, type SettingName } from "../settings/settings";
import type { Usage } from "../storage/library";
import { AlertIcon, BackIcon, BluetoothIcon, CheckIcon, ClockIcon, DiskIcon, HeadphonesIcon, KeyIcon, LockIcon, ResetIcon, ServerIcon, SparkIcon, Spinner } from "../ui/icons";
import { Button, Card, Eyebrow, Header, Screen, SmallButton, Tag, text } from "../ui/kit";
import { color, font, space } from "../ui/theme";

export default function SettingsScreen() {
  const router = useRouter();
  const services = useServices();
  const { settings, reload } = useSettings();
  const [editing, setEditing] = useState<SettingName | null>(null);
  const [check, setCheck] = useState<CheckResult | "running" | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);

  useEffect(() => {
    void services.ready.then(() => services.library.usage()).then(setUsage, () => setUsage({ bytes: 0, songs: 0 }));
  }, [services]);

  const test = async () => {
    if (settings === null) return;
    setCheck("running");
    setCheck(await checkServer(services.apiFor(settings), settings.secret !== null));
  };

  const saved = () => {
    setEditing(null);
    setCheck(null);
    reload();
  };

  const status = check === null || check === "running" ? null : checkTitle(check);
  const host = settings?.serverUrl.replace(/^https?:\/\//, "") ?? "";

  return (
    <Screen>
      <Header title="Ajustes" label="Voltar" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} icon={<BackIcon size={14} weight={3.09} />} />

      <View style={styles.group}>
        <Eyebrow style={styles.gl}>Servidor</Eyebrow>
        <Card>
          {editing === "serverUrl" ? (
            <Editor name="serverUrl" label="Endereço do servidor" initial={settings?.serverUrl ?? ""} onDone={saved} />
          ) : (
            <Item icon={<ServerIcon size={16} weight={2.7} color={color.voice} />} title="Endereço" detail={host} mono>
              <SmallButton title="Trocar" onPress={() => setEditing("serverUrl")} />
            </Item>
          )}
          {editing === "secret" ? (
            <Editor name="secret" label="Senha do servidor" secret onDone={saved} />
          ) : (
            <Item icon={<LockIcon size={16} weight={2.7} />} title="Senha do servidor" detail={settings?.secret ? mask(settings.secret) : "não preenchida"} mono={!!settings?.secret} warn={settings !== null && settings.secret === null}>
              <SmallButton title={settings?.secret ? "Trocar" : "Colar"} onPress={() => setEditing("secret")} />
            </Item>
          )}
          <Item
            last
            icon={
              check === "running" ? (
                <Spinner size={18} />
              ) : status?.good ? (
                <CheckIcon size={16} weight={3.3} color={color.ok} />
              ) : status !== null ? (
                <AlertIcon size={16} weight={2.7} color={color.off} />
              ) : (
                <CheckIcon size={16} weight={3.3} color={color.ink3} />
              )
            }
            iconBg={status?.good ? color.okSoft : status !== null ? color.offSoft : undefined}
            title={check === "running" ? "Testando…" : (status?.title ?? "Ainda não testado")}
            titleColor={status === null ? undefined : status.good ? color.ok : color.off}
            detail={status?.detail ?? "confere o endereço e a senha"}
          >
            <SmallButton title="Testar" onPress={() => void test()} disabled={check === "running" || settings === null} />
          </Item>
        </Card>
        {settings !== null && isPlainHttp(settings.serverUrl) ? (
          <View style={styles.warn} accessibilityRole="alert">
            <AlertIcon size={16} weight={2.7} color={color.near} />
            <Text style={styles.warnText}>Sem https: a senha e a chave passam sem proteção. Use só em uma rede em que você confia.</Text>
          </View>
        ) : null}
        <Text style={styles.foot}>O servidor baixa a música, alinha a letra e encontra as notas. Depois o aparelho guarda tudo.</Text>
      </View>

      <View style={styles.group}>
        <Eyebrow style={styles.gl}>Serviço de letra</Eyebrow>
        <Card>
          <Item icon={<SparkIcon size={16} weight={2.7} color={color.voice} />} title="Serviço" detail="alinha a letra com o canto">
            <Text style={styles.value}>ElevenLabs</Text>
          </Item>
          {editing === "elevenLabsKey" ? (
            <Editor name="elevenLabsKey" label="Chave da ElevenLabs" secret onDone={saved} />
          ) : (
            <Item
              last
              icon={<KeyIcon size={16} weight={2.7} />}
              title="Chave da API"
              detail={settings?.elevenLabsKey ? mask(settings.elevenLabsKey) : "não preenchida"}
              mono={!!settings?.elevenLabsKey}
              warn={settings !== null && settings.elevenLabsKey === null}
            >
              <SmallButton title={settings?.elevenLabsKey ? "Trocar" : "Colar"} onPress={() => setEditing("elevenLabsKey")} />
            </Item>
          )}
        </Card>
        <Text style={styles.foot}>
          Cada música custa alguns centavos na sua chave. Ela vai junto com cada música; o servidor a usa só para alinhar a letra e não a guarda.
        </Text>
      </View>

      <Headphones onMeasure={() => router.push(DELAY_ROUTE)} />

      <View style={styles.group}>
        <Eyebrow style={styles.gl}>Armazenamento</Eyebrow>
        <Card>
          <Item last icon={<DiskIcon size={16} weight={2.7} />} title="Espaço usado" detail={usage === null ? "…" : `${songCount(usage.songs)} no aparelho`} tall>
            <Text style={styles.big}>
              {usage === null ? "–" : formatBytes(usage.bytes).split(" ")[0]}
              <Text style={styles.bigUnit}>{usage === null ? "" : ` ${formatBytes(usage.bytes).split(" ")[1] ?? ""}`}</Text>
            </Text>
          </Item>
        </Card>
        <Text style={styles.foot}>Para liberar espaço, segure uma música na lista e apague.</Text>
      </View>
    </Screen>
  );
}

/** Fones de ouvido (mock s7): the headphones on now, the delay kept for them, and a way to measure it. */
function Headphones({ onMeasure }: { onMeasure: () => void }) {
  const { route, saved, reload } = useSavedDelay();
  // Back from the setup, show what it kept.
  useFocusEffect(useCallback(() => reload(), [reload]));
  const measuredOn = saved === null ? null : new Date(saved.measuredAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  return (
    <View style={styles.group}>
      <Eyebrow style={styles.gl}>Fones de ouvido · obrigatórios</Eyebrow>
      <Card>
        <Item
          icon={route?.bluetooth ? <BluetoothIcon size={16} weight={2.7} color={color.voice} /> : <HeadphonesIcon size={16} weight={2.4} color={color.voice} />}
          title={route?.name ?? "…"}
          detail="conectado agora"
        >
          <Tag tone="ok">ok</Tag>
        </Item>
        <Item icon={<ClockIcon size={16} weight={2.7} />} title="Atraso do fone" detail={measuredOn === null ? "ainda não medido para estes fones" : `medido em ${measuredOn} · já descontado`} warn={route !== null && saved === null} tall>
          <Text style={styles.big}>
            {saved === null ? "–" : saved.ms}
            <Text style={styles.bigUnit}> ms</Text>
          </Text>
        </Item>
        <View style={[styles.it, { borderBottomWidth: 0 }]}>
          <Text style={[text.sub, { flex: 1, fontSize: 13 }]}>Leva uns 10 segundos.</Text>
          <SmallButton title={saved === null ? "Medir" : "Medir de novo"} icon={<ResetIcon size={13} weight={3.32} />} onPress={onMeasure} />
        </View>
      </Card>
    </View>
  );
}

function Item({
  icon,
  iconBg,
  title,
  titleColor,
  detail,
  mono = false,
  warn = false,
  last = false,
  tall = false,
  children,
}: {
  icon: ReactNode;
  iconBg?: string | undefined;
  title: string;
  titleColor?: string | undefined;
  detail: string;
  mono?: boolean;
  warn?: boolean;
  last?: boolean;
  tall?: boolean;
  children?: ReactNode;
}) {
  return (
    <View style={[styles.it, last && { borderBottomWidth: 0 }, tall && { minHeight: 70 }]}>
      <View style={[styles.ico, iconBg !== undefined && { backgroundColor: iconBg }]}>{icon}</View>
      <View style={styles.t}>
        <Text style={[styles.itTitle, titleColor !== undefined && { color: titleColor }]}>{title}</Text>
        <Text style={[text.sub, mono && styles.mono, warn && { color: color.near }]} numberOfLines={3}>
          {detail}
        </Text>
      </View>
      {children}
    </View>
  );
}

/** Why an address was refused, as Ajustes says it. */
const ADDRESS_PROBLEMS: Record<ServerUrlProblem, string> = {
  invalid: "Esse endereço não é válido. Use https://…",
  credentials: "Tire o usuário e a senha do endereço: a senha do servidor vai no campo dela.",
  insecure: "Use https://. Só um servidor na sua rede local (como 192.168.… ou localhost) pode usar http://.",
};

/** One setting being typed: a field, Salvar and Cancelar. A secret's field hides what is typed. */
function Editor({ name, label, initial = "", secret = false, onDone }: { name: SettingName; label: string; initial?: string; secret?: boolean; onDone: () => void }) {
  const { settings } = useServices();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    try {
      await settings.save(name, value);
      onDone();
    } catch (caught) {
      setError(caught instanceof SettingsError ? ADDRESS_PROBLEMS[caught.problem] : failureSentence("storage"));
    }
  };

  return (
    <View style={styles.editor}>
      <Text style={styles.itTitle}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={setValue}
        autoFocus
        secureTextEntry={secret}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        keyboardType={name === "serverUrl" ? "url" : "default"}
        placeholder={secret ? "cole aqui" : DEFAULT_SERVER_URL}
        placeholderTextColor={color.ink3}
        style={styles.field}
        accessibilityLabel={label}
        onSubmitEditing={() => void save()}
      />
      {error !== null ? <Text style={[text.sub, { color: color.off, marginTop: 6 }]}>{error}</Text> : null}
      {name === "serverUrl" ? <Text style={[text.sub, { marginTop: 6 }]}>Deixe vazio para voltar ao servidor padrão.</Text> : null}
      <View style={styles.editorRow}>
        <Button title="Cancelar" onPress={onDone} style={styles.editorButton} />
        <Button title="Salvar" kind="primary" onPress={() => void save()} style={styles.editorButton} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { marginHorizontal: space.edge, marginTop: 10, marginBottom: 14 },
  gl: { marginHorizontal: 4, marginBottom: 8 },
  it: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 54, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: color.hair },
  ico: { width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: color.panel3 },
  t: { flex: 1, minWidth: 0 },
  itTitle: { fontFamily: font.ui, fontWeight: "600", fontSize: 15, lineHeight: 19, color: color.ink },
  mono: { fontFamily: font.mono, fontSize: 13, lineHeight: 18 },
  value: { fontFamily: font.ui, fontWeight: "500", fontSize: 14, color: color.ink2 },
  warn: { flexDirection: "row", gap: 8, alignItems: "flex-start", marginHorizontal: 4, marginTop: 8 },
  warnText: { flex: 1, fontFamily: font.ui, fontWeight: "500", fontSize: 12, lineHeight: 17, color: color.near },
  foot: { marginHorizontal: 4, marginTop: 8, fontFamily: font.ui, fontWeight: "500", fontSize: 12, lineHeight: 17, color: color.ink3 },
  big: { fontFamily: font.mono, fontWeight: "700", fontSize: 22, color: color.ink },
  bigUnit: { fontSize: 12, fontWeight: "500", color: color.ink2 },
  editor: { padding: 14, borderBottomWidth: 1, borderBottomColor: color.hair },
  field: {
    marginTop: 8,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: color.hair2,
    backgroundColor: color.panel2,
    paddingHorizontal: 12,
    fontFamily: font.mono,
    fontSize: 13,
    color: color.ink,
    outlineWidth: 0,
  },
  editorRow: { flexDirection: "row", gap: 10, marginTop: 12 },
  editorButton: { flex: 1, height: 40, borderRadius: 12 },
});
