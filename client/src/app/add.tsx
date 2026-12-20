/**
 * Adding a song (mock s2): a YouTube link or a file, the pasted lyrics, the
 * language and an optional title; then the four steps as the server works,
 * with cancel, and a sentence for whatever stopped it.
 *
 * The run itself lives in `services.jobs`, so "Voltar à biblioteca" leaves it
 * going; opening a song still being made from the list lands back here.
 */

import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { pickSongFile } from "../add/pick-file";
import { stepsOf, type StepView } from "../add/steps";
import type { UploadFile } from "../api/client";
import { failureSentence, isSettingsFailure } from "../api/failures";
import { lyricLines } from "../format";
import { useAddEntry, useServices } from "../services";
import { SING_ROUTE } from "../sing";
import { DEFAULT_MAX_UPLOAD_BYTES, DEFAULT_TIMING, uploadMegabytes, youtubeWatchUrl, type TimingService } from "@shared/contract";
import { AlertIcon, CheckIcon, ClockIcon, CloseIcon, LinkIcon, MusicIcon, Spinner } from "../ui/icons";
import { Button, Card, Eyebrow, Header, Screen, text } from "../ui/kit";
import { color, font, space } from "../ui/theme";
import { Thumb } from "../ui/thumb";

type Mode = "youtube" | "file";

/** How the screen names each timing service. */
const TIMING_NAMES: Record<TimingService, { name: string; note: string }> = {
  elevenlabs: { name: "ElevenLabs", note: "alinhamento padrão" },
  openrouter: { name: "OpenAI", note: "o modelo ouve a música" },
};

export default function AddSong() {
  const router = useRouter();
  const params = useLocalSearchParams<{ job?: string }>();
  const { jobs, settings, apiFor } = useServices();

  const [key, setKey] = useState<string | null>(typeof params.job === "string" ? params.job : null);
  const entry = useAddEntry(key);

  const [mode, setMode] = useState<Mode>("youtube");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<UploadFile | null>(null);
  const [lyrics, setLyrics] = useState("");
  const [language, setLanguage] = useState<"pt" | "en">("pt");
  const [title, setTitle] = useState("");
  // Who times the lyrics: the server says what it offers, and the choice shows only when there is one.
  const [offered, setOffered] = useState<readonly TimingService[]>([DEFAULT_TIMING]);
  const [timing, setTiming] = useState<TimingService>(DEFAULT_TIMING);
  useEffect(() => {
    let live = true;
    void settings
      .load()
      .then((current) => apiFor(current).health())
      .then((info) => live && setOffered(info.timing))
      .catch(() => {});
    return () => void (live = false);
  }, [settings, apiFor]);
  /** What was sent, for the progress card: the file's name or the link. */
  const [sent, setSent] = useState<string | null>(null);

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  useEffect(() => {
    if (entry?.phase.kind === "cancelled") close();
    // Leaving on cancel is the only reaction; `close` is stable enough for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.phase.kind]);

  const watch = youtubeWatchUrl(url);
  const tooBig = file !== null && file.size !== null && file.size > DEFAULT_MAX_UPLOAD_BYTES;
  const sourceReady = mode === "youtube" ? watch !== null : file !== null && !tooBig;
  const canStart = sourceReady && lyrics.trim() !== "";

  const start = () => {
    if (!canStart) return;
    const source = mode === "youtube" ? { kind: "youtube" as const, url: watch ?? url } : { kind: "file" as const, file: file! };
    const fallback = mode === "file" && file !== null ? file.name.replace(/\.[^.]+$/, "") : "Música do YouTube";
    const name = title.trim() !== "" ? title.trim() : fallback;
    const chosen = offered.includes(timing) && timing !== DEFAULT_TIMING ? { timing } : {};
    setKey(jobs.start({ request: { source, lyrics, language, ...chosen, ...(title.trim() !== "" ? { title: title.trim() } : {}) }, title: name }));
    // The run owns the picked file now and deletes its cache copy once sent; a new try picks again.
    setSent(mode === "file" && file !== null ? file.name : watch !== null ? watch.replace("https://www.", "") : null);
    setFile(null);
  };

  const pick = async () => {
    const picked = await pickSongFile();
    if (picked === null) return;
    void file?.release?.().catch(() => {});
    setFile(picked);
  };

  // A picked file never sent is not kept in the cache when the screen closes.
  const unsent = useRef<UploadFile | null>(null);
  unsent.current = file;
  useEffect(() => () => void unsent.current?.release?.().catch(() => {}), []);

  if (key !== null && entry !== undefined) {
    const phase = entry.phase;
    const steps = stepsOf(phase, entry.seen);
    const failed = phase.kind === "failed" ? phase.failure : null;
    const paused = phase.kind === "paused" ? phase.failure : null;
    const done = phase.kind === "done" ? phase : null;
    const shownTitle = phase.kind === "processing" || phase.kind === "saving" ? (phase.job.title ?? entry.title) : entry.title;
    return (
      <Screen
        footer={
          done !== null ? (
            <View style={styles.footerRow}>
              <Button title="Voltar" onPress={close} style={{ width: 120 }} />
              <Button title="Cantar agora" kind="primary" style={{ flex: 1 }} onPress={() => router.replace({ pathname: SING_ROUTE, params: { id: done.id } })} />
            </View>
          ) : failed !== null ? (
            <View style={styles.footerRow}>
              <Button title="Voltar" onPress={close} style={{ width: 120 }} />
              {isSettingsFailure(failed) ? (
                <Button title="Abrir Ajustes" kind="primary" style={{ flex: 1 }} onPress={() => router.push("/settings")} />
              ) : (
                <Button title="Tentar de novo" kind="primary" style={{ flex: 1 }} onPress={() => setKey(null)} />
              )}
            </View>
          ) : paused !== null ? (
            <View style={styles.footerRow}>
              <Button title="Cancelar" kind="danger" onPress={() => jobs.cancel(entry.key)} style={{ width: 120 }} />
              {isSettingsFailure(paused) && paused !== "network" ? (
                <Button title="Abrir Ajustes" kind="primary" style={{ flex: 1 }} onPress={() => router.push("/settings")} />
              ) : (
                <Button title="Tentar agora" kind="primary" style={{ flex: 1 }} onPress={() => void jobs.sync()} />
              )}
            </View>
          ) : (
            <View style={styles.footerRow}>
              <Button title="Cancelar" kind="danger" onPress={() => jobs.cancel(entry.key)} style={{ width: 120 }} />
              <Button title="Voltar à biblioteca" style={{ flex: 1 }} onPress={close} />
            </View>
          )
        }
      >
        <Header title="Nova música" label="Fechar" onPress={close} icon={<CloseIcon size={14} weight={3.09} />} />

        <Card style={styles.src}>
          <View style={styles.vid}>
            <Thumb id={entry.id ?? entry.key} width={96} height={54} />
            <View style={{ flex: 1 }}>
              <Text style={styles.vidTitle} numberOfLines={2}>
                {shownTitle}
              </Text>
              <Text style={text.sub} numberOfLines={1}>
                {sent ?? "sendo preparada no servidor"}
              </Text>
            </View>
          </View>
        </Card>

        {lyrics.trim() !== "" ? (
          <Card style={styles.lyricsShort}>
            <View style={styles.lyrHead}>
              <Eyebrow>Letra colada</Eyebrow>
              <Text style={styles.lyrCount}>{lyricLines(lyrics)} linhas</Text>
            </View>
            <Text style={styles.lyrText} numberOfLines={3}>
              {lyrics.trim()}
            </Text>
          </Card>
        ) : null}

        {failed !== null ? (
          <View style={styles.failure} accessibilityRole="alert">
            <AlertIcon size={18} color={color.off} />
            <Text style={styles.failureText}>{failureSentence(failed)}</Text>
          </View>
        ) : null}

        {paused !== null ? (
          <View style={[styles.failure, styles.pausedBox]} accessibilityRole="alert">
            <AlertIcon size={18} color={color.near} />
            <Text style={styles.failureText}>
              {failureSentence(paused)} A música não se perdeu: ela continua sozinha quando o app voltar a abrir ou os Ajustes forem salvos.
            </Text>
          </View>
        ) : null}

        <Card style={styles.steps}>
          {steps.map((step, index) => (
            <StepRow key={step.status} step={step} index={index} last={index === steps.length - 1} />
          ))}
        </Card>

        {done?.pianoComing === true ? (
          <View style={styles.cost} accessibilityRole="text">
            <ClockIcon size={16} color={color.ink2} weight={2.7} />
            <Text style={styles.costText}>
              A <Text style={styles.costStrong}>versão de piano</Text> ainda está sendo feita no servidor. Pode cantar agora: quando ela chegar, o botão
              Piano aparece na próxima vez que você abrir a música.
            </Text>
          </View>
        ) : null}

        {done === null && failed === null ? (
          <View style={styles.cost}>
            <ClockIcon size={16} color={color.ink2} weight={2.7} />
            <Text style={styles.costText}>
              Leva <Text style={styles.costStrong}>alguns minutos</Text> e custa <Text style={styles.costStrong}>alguns centavos</Text> a quem cuida
              do servidor. Pode sair daqui: a música continua sendo preparada.
            </Text>
          </View>
        ) : null}
      </Screen>
    );
  }

  return (
    <Screen footer={<Button title="Preparar música" kind="primary" disabled={!canStart} onPress={start} />}>
      <Header title="Nova música" label="Fechar" onPress={close} icon={<CloseIcon size={14} weight={3.09} />} />

      <View style={styles.seg} accessibilityRole="tablist">
        <Segment on={mode === "youtube"} onPress={() => setMode("youtube")} icon={<LinkIcon size={15} weight={2.88} color={mode === "youtube" ? color.ink : color.ink2} />}>
          Link do YouTube
        </Segment>
        <Segment on={mode === "file"} onPress={() => setMode("file")} icon={<MusicIcon size={15} weight={2.88} color={mode === "file" ? color.ink : color.ink2} />}>
          Arquivo do aparelho
        </Segment>
      </View>

      <Card style={styles.src}>
        {mode === "youtube" ? (
          <View style={styles.url}>
            <LinkIcon size={14} weight={3.09} color={color.ink3} />
            <TextInput
              value={url}
              onChangeText={setUrl}
              placeholder="youtube.com/watch?v=…"
              placeholderTextColor={color.ink3}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              inputMode="url"
              style={styles.urlInput}
              accessibilityLabel="Link do YouTube"
            />
            {watch !== null ? <CheckIcon size={16} weight={3.3} color={color.ok} /> : null}
          </View>
        ) : (
          <Pressable style={styles.url} onPress={() => void pick()} accessibilityRole="button">
            <MusicIcon size={14} weight={3.09} color={color.ink3} />
            <Text style={[styles.urlInput, file === null && { color: color.ink3 }]} numberOfLines={1}>
              {file === null ? "Escolher um arquivo de áudio ou vídeo" : file.name}
            </Text>
            {file !== null && !tooBig ? <CheckIcon size={16} weight={3.3} color={color.ok} /> : null}
          </Pressable>
        )}
        {mode === "youtube" && url.trim() !== "" && watch === null ? (
          <Text style={[styles.note, { color: color.near }]}>Esse link não parece ser de um vídeo do YouTube.</Text>
        ) : null}
        {tooBig ? (
          <Text style={[styles.note, { color: color.near }]}>
            O arquivo tem {uploadMegabytes(file?.size ?? 0)}; o servidor aceita até {uploadMegabytes(DEFAULT_MAX_UPLOAD_BYTES)}.
          </Text>
        ) : null}
        <View style={styles.titleRow}>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="Título (opcional)"
            placeholderTextColor={color.ink3}
            style={styles.titleInput}
            maxLength={200}
            accessibilityLabel="Título"
          />
          <View style={styles.lang}>
            {(["pt", "en"] as const).map((code) => (
              <Pressable
                key={code}
                onPress={() => setLanguage(code)}
                accessibilityRole="radio"
                accessibilityState={{ checked: language === code }}
                style={[styles.langItem, language === code && styles.langOn]}
              >
                <Text style={[styles.langText, language === code && { color: color.onCur }]}>{code.toUpperCase()}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </Card>

      {offered.length > 1 ? (
        <Card style={styles.timing}>
          <Eyebrow>Quem alinha a letra</Eyebrow>
          <View style={styles.timingRow}>
            {offered.map((service) => (
              <Pressable
                key={service}
                onPress={() => setTiming(service)}
                accessibilityRole="radio"
                accessibilityLabel={TIMING_NAMES[service].name}
                accessibilityState={{ checked: timing === service }}
                style={[styles.timingItem, timing === service && styles.timingOn]}
              >
                <Text style={[styles.timingName, timing === service && { color: color.onCur }]}>{TIMING_NAMES[service].name}</Text>
                <Text style={[styles.timingNote, timing === service && { color: color.onCur }]}>{TIMING_NAMES[service].note}</Text>
              </Pressable>
            ))}
          </View>
        </Card>
      ) : null}

      <Card style={styles.lyr}>
        <View style={styles.lyrHead}>
          <Eyebrow>Letra colada</Eyebrow>
          <Text style={styles.lyrCount}>{lyricLines(lyrics)} linhas</Text>
        </View>
        <TextInput
          value={lyrics}
          onChangeText={setLyrics}
          multiline
          placeholder={"Cole a letra aqui, uma linha por verso.\nO app alinha cada sílaba ao canto."}
          placeholderTextColor={color.ink3}
          style={styles.lyrInput}
          textAlignVertical="top"
          accessibilityLabel="Letra"
        />
      </Card>

      <View style={styles.cost}>
        <ClockIcon size={16} color={color.ink2} weight={2.7} />
        <Text style={styles.costText}>
          O servidor pega a música, alinha a letra com {timing === "openrouter" ? "o modelo da OpenAI" : "a ElevenLabs"} e encontra as notas. Leva{" "}
          <Text style={styles.costStrong}>alguns minutos</Text>.
        </Text>
      </View>
    </Screen>
  );
}

function Segment({ on, onPress, icon, children }: { on: boolean; onPress: () => void; icon: React.ReactNode; children: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected: on }} style={[styles.segItem, on && styles.segOn]}>
      {icon}
      <Text style={[styles.segText, on && { color: color.ink }]}>{children}</Text>
    </Pressable>
  );
}

function StepRow({ step, index, last }: { step: StepView; index: number; last: boolean }) {
  return (
    <View style={[styles.st, last && { borderBottomWidth: 0 }]}>
      <View style={styles.dotBox}>
        {step.state === "done" ? (
          <View style={[styles.dot, { backgroundColor: "rgba(61,220,151,0.15)" }]}>
            <CheckIcon size={14} weight={4.11} color={color.ok} />
          </View>
        ) : step.state === "active" ? (
          <Spinner size={26} />
        ) : step.state === "failed" ? (
          <View style={[styles.dot, { backgroundColor: color.offSoft }]}>
            <CloseIcon size={12} weight={4} color={color.off} />
          </View>
        ) : (
          <View style={[styles.dot, styles.dotWait]}>
            <Text style={styles.dotNumber}>{index + 1}</Text>
          </View>
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.stTitle, step.state === "waiting" && { color: color.ink2 }, step.state === "failed" && { color: color.off }]}>{step.title}</Text>
        <Text style={styles.stDetail}>{step.detail}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  seg: {
    marginHorizontal: space.edge,
    height: 40,
    borderRadius: 12,
    backgroundColor: color.panel,
    borderWidth: 1,
    borderColor: color.hair,
    flexDirection: "row",
    padding: 3,
    gap: 3,
  },
  segItem: { flex: 1, borderRadius: 9, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  segOn: { backgroundColor: color.panel3 },
  segText: { fontFamily: font.ui, fontWeight: "600", fontSize: 13.5, color: color.ink2 },
  src: { marginHorizontal: space.edge, marginTop: 12, padding: 12 },
  url: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: color.hair, minHeight: 30 },
  urlInput: { flex: 1, fontFamily: font.mono, fontSize: 13, color: color.ink2, paddingVertical: 4, outlineWidth: 0 },
  note: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, marginTop: 8 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 10 },
  titleInput: { flex: 1, fontFamily: font.ui, fontWeight: "600", fontSize: 15, color: color.ink, paddingVertical: 6, outlineWidth: 0 },
  timing: { marginHorizontal: space.edge, marginTop: 12, padding: 12, gap: 10 },
  timingRow: { flexDirection: "row", gap: 8 },
  timingItem: { flex: 1, borderRadius: 10, borderWidth: 1, borderColor: color.hair, backgroundColor: color.panel2, paddingVertical: 9, paddingHorizontal: 11, gap: 2 },
  timingOn: { backgroundColor: color.cur, borderColor: color.cur },
  timingName: { fontFamily: font.ui, fontWeight: "700", fontSize: 14, color: color.ink },
  timingNote: { fontFamily: font.ui, fontSize: 11.5, color: color.ink2 },
  lang: { flexDirection: "row", height: 32, borderRadius: 10, backgroundColor: color.panel2, borderWidth: 1, borderColor: color.hair, padding: 2, gap: 2 },
  langItem: { width: 40, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  langOn: { backgroundColor: color.cur },
  langText: { fontFamily: font.mono, fontWeight: "600", fontSize: 12, color: color.ink2 },
  vid: { flexDirection: "row", alignItems: "center", gap: 12 },
  vidTitle: { fontFamily: font.ui, fontWeight: "600", fontSize: 15, lineHeight: 19, color: color.ink },
  lyr: { marginHorizontal: space.edge, marginTop: 12, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 6 },
  lyricsShort: { marginHorizontal: space.edge, marginTop: 12, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 12 },
  lyrHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  lyrCount: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, color: color.ink3 },
  lyrText: { fontFamily: font.ui, fontWeight: "500", fontSize: 14, lineHeight: 21, color: color.ink },
  lyrInput: { fontFamily: font.ui, fontWeight: "500", fontSize: 14, lineHeight: 21, color: color.ink, minHeight: 190, paddingVertical: 0, outlineWidth: 0 },
  steps: { marginHorizontal: space.edge, marginTop: 12, paddingVertical: 2, paddingHorizontal: 14 },
  st: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: color.hair },
  dotBox: { width: 26, height: 26, alignItems: "center", justifyContent: "center" },
  dot: { width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  dotWait: { borderWidth: 1.5, borderColor: color.hair2 },
  dotNumber: { fontFamily: font.mono, fontWeight: "600", fontSize: 12, color: color.ink3 },
  stTitle: { fontFamily: font.ui, fontWeight: "600", fontSize: 15, lineHeight: 19.5, color: color.ink },
  stDetail: { fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, lineHeight: 17.5, color: color.ink2 },
  cost: { flexDirection: "row", gap: 10, alignItems: "flex-start", marginHorizontal: 20, marginTop: 16 },
  costText: { flex: 1, fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, lineHeight: 18, color: color.ink2 },
  costStrong: { color: color.ink, fontWeight: "600" },
  failure: {
    flexDirection: "row",
    gap: 10,
    alignItems: "flex-start",
    marginHorizontal: space.edge,
    marginTop: 12,
    padding: 14,
    borderRadius: space.radius,
    backgroundColor: color.offSoft,
    borderWidth: 1,
    borderColor: "rgba(255,93,93,0.25)",
  },
  failureText: { flex: 1, fontFamily: font.ui, fontWeight: "500", fontSize: 13.5, lineHeight: 19, color: color.ink },
  pausedBox: { backgroundColor: color.nearSoft, borderColor: "rgba(255,190,90,0.25)" },
  footerRow: { flexDirection: "row", gap: 10 },
});
