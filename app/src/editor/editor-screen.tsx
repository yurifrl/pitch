/**
 * The note editor (mock s4, plan "Wrong notes", build step 7): one phrase on
 * the stage, the unsure syllables marked and one tap away with "próxima
 * incerta", and a sheet for the selected syllable: note down and up, start and
 * end in 10 ms steps, split, join with the next, sung or spoken, listen, undo
 * and "Pronto".
 *
 * Every change goes to the draft as it is made (`session.ts`); "Pronto" makes
 * it the song's chart. The original singer's pitch line is not drawn: the
 * server sends the phone only the video and the chart, so there is no line on
 * the phone to show, and the mock's switch for it is left out.
 */

import { useRouter } from "expo-router";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, useWindowDimensions, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { canEdit, needsLook, nextUnsure, noteLabel, unsureCount, type EditOp, type SyllableAt } from "../../../chart/edit";
import { layoutPhrase, type PhraseLayout } from "../../../chart/layout";
import { isDemo } from "../demo";
import { useServices } from "../services";
import type { SongChart } from "../shared/chart";
import { BackIcon, ChevronIcon } from "../ui/icons";
import { IconButton, Tag, text } from "../ui/kit";
import { color, font, space } from "../ui/theme";
import { seedEditorDemo } from "./demo";
import { ChevronDownIcon, ChevronLeftIcon, ChevronUpIcon, JoinIcon, SpeakerIcon, SplitIcon, UndoIcon } from "./icons";
import { HiddenVideo, useListen, type Listen } from "./listen";
import { measureText } from "./measure";
import { openSession, type EditorSession } from "./session";
import { EditorStage } from "./stage";
import { songTime } from "./time";

/** The mock's stage: 11 rows of 28 and the padding, between the legend and the sheet. */
const STAGE_HEIGHT = 318;
/** What the header and the legend take above the stage, under the status bar. */
const ABOVE_STAGE = 82;
/** The sheet's room at its tallest (a syllable of two notes selected). */
const SHEET_HEIGHT = 384;

type Load = { state: "loading" } | { state: "failed"; message: string } | { state: "open"; session: EditorSession; title: string };

export function EditorScreen({ id }: { id: string }) {
  const { library, ready } = useServices();
  const [load, setLoad] = useState<Load>({ state: "loading" });

  useEffect(() => {
    let live = true;
    void (async () => {
      await ready;
      if (isDemo()) await seedEditorDemo(library, id);
      const [session, meta] = await Promise.all([openSession(library, id), library.meta(id)]);
      if (live) setLoad({ state: "open", session, title: meta.title });
    })().catch((caught: unknown) => {
      if (live) setLoad({ state: "failed", message: caught instanceof Error ? caught.message : String(caught) });
    });
    return () => {
      live = false;
    };
  }, [id, library, ready]);

  if (load.state !== "open") return <Shell message={load.state === "loading" ? "Abrindo a música…" : `Não deu para abrir a música: ${load.message}`} />;
  return <Editor session={load.session} title={load.title} videoUri={library.videoUri(id)} />;
}

function Shell({ message }: { message: string }) {
  const router = useRouter();
  const top = useTop();
  return (
    <View style={[styles.screen, { paddingTop: top }]}>
      <View style={styles.header}>
        <IconButton label="Voltar" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}>
          <BackIcon size={14} weight={3.09} />
        </IconButton>
        <Text style={styles.title}>Editar frase</Text>
      </View>
      <Text style={[text.body, { marginHorizontal: space.edge }]}>{message}</Text>
    </View>
  );
}

function useTop(): number {
  const insets = useSafeAreaInsets();
  return Platform.OS === "web" ? 50 : insets.top;
}

/** Where the editor is: a phrase, and which of its one or two screens. */
interface Page {
  phrase: number;
  screen: number;
}

function screenOf(layout: PhraseLayout, syllable: number): number {
  return Math.max(0, layout.screens.findIndex((screen) => screen.syllables.some((each) => each.index === syllable)));
}

function Editor({ session, title, videoUri }: { session: EditorSession; title: string; videoUri: string }) {
  const router = useRouter();
  const top = useTop();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const history = useSyncExternalStore(session.subscribe, session.history, session.history);
  useSyncExternalStore(session.subscribe, session.error, session.error);
  const chart = history.present;
  const listen = useListen(videoUri);

  const width = Math.min(window.width, 480);
  const stageHeight = Math.max(220, Math.min(STAGE_HEIGHT, window.height - top - ABOVE_STAGE - SHEET_HEIGHT));
  const layoutOf = (phrase: number) => layoutPhrase(chart.phrases[phrase]!, measureText(), { width, height: stageHeight });

  // Opening points at the first syllable the app is unsure of, as the plan asks.
  const [selected, setSelected] = useState<SyllableAt | null>(() => nextUnsure(chart, null));
  const [page, setPage] = useState<Page>(() => {
    if (selected === null) return { phrase: 0, screen: 0 };
    return { phrase: selected.phrase, screen: screenOf(layoutOf(selected.phrase), selected.syllable) };
  });
  const [noteIndex, setNoteIndex] = useState(0);
  const [saving, setSaving] = useState<"idle" | "saving" | string>("idle");

  const phraseIndex = Math.min(page.phrase, chart.phrases.length - 1);
  const phrase = chart.phrases[phraseIndex]!;
  const layout = useMemo(() => layoutPhrase(phrase, measureText(), { width, height: stageHeight }), [phrase, width, stageHeight]);
  const screenIndex = Math.min(page.screen, layout.screens.length - 1);
  const screen = layout.screens[screenIndex]!;

  const syllable = selected === null ? undefined : chart.phrases[selected.phrase]?.syllables[selected.syllable];
  const at = syllable === undefined ? null : selected;
  const note = syllable === undefined ? 0 : Math.min(noteIndex, Math.max(0, syllable.notes.length - 1));
  const totalUnsure = useMemo(() => chart.phrases.reduce((sum, each) => sum + unsureCount(each), 0), [chart]);

  const go = (to: Page) => {
    setPage(to);
    listen.stop();
  };
  const step = (by: 1 | -1) => {
    if (by === 1) {
      if (screenIndex + 1 < layout.screens.length) go({ phrase: phraseIndex, screen: screenIndex + 1 });
      else if (phraseIndex + 1 < chart.phrases.length) go({ phrase: phraseIndex + 1, screen: 0 });
    } else if (screenIndex > 0) go({ phrase: phraseIndex, screen: screenIndex - 1 });
    else if (phraseIndex > 0) go({ phrase: phraseIndex - 1, screen: layoutOf(phraseIndex - 1).screens.length - 1 });
  };
  const select = (target: SyllableAt) => {
    setSelected(target);
    setNoteIndex(0);
    if (target.phrase !== phraseIndex) go({ phrase: target.phrase, screen: screenOf(layoutOf(target.phrase), target.syllable) });
    else go({ phrase: target.phrase, screen: screenOf(layout, target.syllable) });
  };
  const nextLook = () => {
    const found = nextUnsure(chart, at);
    if (found !== null) select(found);
  };

  const edit = (op: EditOp) => session.apply(op);
  // Nothing edits while "Pronto" saves: the session refuses it, and the buttons say so.
  const can = (op: EditOp) => saving !== "saving" && canEdit(chart, op);

  const finish = async () => {
    setSaving("saving");
    listen.stop();
    try {
      await session.finish();
      if (router.canGoBack()) router.back();
      else router.replace("/");
    } catch (caught) {
      setSaving(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const unsureHere = unsureCount(phrase);
  const draftFailed = session.error();

  return (
    <View style={[styles.screen, { paddingTop: top }]}>
      <HiddenVideo listen={listen} />
      <View style={styles.header}>
        <IconButton label="Voltar" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}>
          <BackIcon size={14} weight={3.09} />
        </IconButton>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} accessibilityRole="header">
            Editar frase
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {`${title} · frase ${phraseIndex + 1} de ${chart.phrases.length}`}
            {layout.screens.length > 1 ? ` · parte ${screenIndex + 1}/${layout.screens.length}` : ""}
            {session.resumed ? " · rascunho" : ""}
          </Text>
        </View>
        <View style={styles.nav}>
          <IconButton label="Frase anterior" onPress={() => step(-1)}>
            <ChevronLeftIcon size={14} weight={3.09} />
          </IconButton>
          <IconButton label="Próxima frase" onPress={() => step(1)}>
            <ChevronIcon size={14} weight={3.09} />
          </IconButton>
        </View>
      </View>

      <View style={styles.legend}>
        {draftFailed !== null ? (
          <Text style={[styles.legendText, { color: color.off }]} numberOfLines={1}>
            O rascunho não foi guardado: {draftFailed.message}
          </Text>
        ) : unsureHere > 0 ? (
          <>
            <View style={styles.q}>
              <Text style={styles.qText}>?</Text>
            </View>
            <Text style={styles.legendText}>{unsureHere === 1 ? "app em dúvida em 1 sílaba" : `app em dúvida em ${unsureHere} sílabas`}</Text>
          </>
        ) : (
          <Text style={styles.legendText}>nenhuma dúvida nesta frase</Text>
        )}
        <View style={{ flex: 1 }} />
        {totalUnsure > 0 ? (
          <Pressable accessibilityRole="button" onPress={nextLook} hitSlop={8} style={({ pressed }) => [styles.nextLook, pressed && { opacity: 0.7 }]}>
            <Text style={styles.nextLookText}>próxima incerta</Text>
            <ChevronIcon size={11} color={color.near} weight={3.2} />
          </Pressable>
        ) : (
          <Text style={[styles.legendText, { color: color.ink3 }]}>toque numa sílaba</Text>
        )}
      </View>

      <EditorStage
        screen={screen}
        phrase={phrase}
        selected={at !== null && at.phrase === phraseIndex ? at.syllable : null}
        onSelect={(index) => select({ phrase: phraseIndex, syllable: index })}
      />

      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, Platform.OS === "web" ? 22 : 12) }]}>
        <View style={styles.grab} />
        {at === null || syllable === undefined ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Toque numa sílaba</Text>
            <Text style={text.body}>
              Para mudar a nota ou o tempo dela. {totalUnsure > 0 ? `O app está em dúvida em ${totalUnsure} ${totalUnsure === 1 ? "sílaba" : "sílabas"} da música.` : "Nenhuma dúvida sobrou na música."}
            </Text>
          </View>
        ) : (
          <>
            <View style={styles.sheetHead}>
              <Text style={styles.syl} numberOfLines={1}>{`“${syllable.text}”`}</Text>
              {needsLook(syllable) ? <Tag tone="near">em dúvida</Tag> : syllable.edited ? <Tag tone="ok">corrigida</Tag> : null}
              <View style={{ flex: 1 }} />
              <Pill
                label="Falada"
                on={syllable.kind === "spoken"}
                accessibilityLabel="Sílaba falada, não cantada"
                onPress={() => edit({ type: "kind", at, kind: syllable.kind === "spoken" ? "sung" : "spoken" })}
              />
              <ListenButton listen={listen} start={syllable.start} end={syllable.end} />
            </View>

            <View style={styles.grid}>
              <View style={styles.row}>
              <Text style={styles.lab}>Nota</Text>
              <Stepper
                big
                less={{ label: "Nota abaixo", icon: <ChevronDownIcon size={20} weight={2.64} />, op: { type: "transpose", at, note, by: -1 } }}
                more={{ label: "Nota acima", icon: <ChevronUpIcon size={20} weight={2.64} />, op: { type: "transpose", at, note, by: 1 } }}
                can={can}
                edit={edit}
              >
                <Text style={styles.valueBig}>{syllable.notes[note] === undefined ? "—" : noteLabel(syllable.notes[note]!.midi)}</Text>
                {syllable.notes.length > 1 ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Trocar a nota" onPress={() => setNoteIndex((note + 1) % syllable.notes.length)} hitSlop={6}>
                    <Text style={styles.valueSmall}>{`${note + 1} de ${syllable.notes.length}`}</Text>
                  </Pressable>
                ) : syllable.notes.length === 0 ? (
                  <Text style={styles.valueSmall}>sem nota</Text>
                ) : null}
              </Stepper>
              </View>
              <View style={styles.row}>
              <Text style={styles.lab}>Início</Text>
              <Stepper
                less={{ label: "Início mais cedo", icon: <ChevronLeftIcon size={18} />, op: { type: "nudge", at, edge: "start", steps: -1 } }}
                more={{ label: "Início mais tarde", icon: <ChevronIcon size={18} />, op: { type: "nudge", at, edge: "start", steps: 1 } }}
                can={can}
                edit={edit}
              >
                <Text style={styles.value}>{songTime(syllable.start)}</Text>
              </Stepper>
              </View>
              <View style={styles.row}>
              <Text style={styles.lab}>Fim</Text>
              <Stepper
                less={{ label: "Fim mais cedo", icon: <ChevronLeftIcon size={18} />, op: { type: "nudge", at, edge: "end", steps: -1 } }}
                more={{ label: "Fim mais tarde", icon: <ChevronIcon size={18} />, op: { type: "nudge", at, edge: "end", steps: 1 } }}
                can={can}
                edit={edit}
              >
                <Text style={styles.value}>{songTime(syllable.end)}</Text>
              </Stepper>
              </View>
            </View>

            <View style={styles.acts}>
              {syllable.notes.length > 1 && note < syllable.notes.length - 1 ? (
                <Action title="Unir notas" icon={<JoinIcon size={16} weight={2.7} />} op={{ type: "mergeNotes", at, note }} can={can} edit={edit} />
              ) : (
                <Action title="Dividir em 2 notas" icon={<SplitIcon size={16} weight={2.7} />} op={{ type: "split", at, note }} can={can} edit={edit} />
              )}
              <Action title="Juntar com a próxima" icon={<JoinIcon size={16} weight={2.7} />} op={{ type: "join", at }} can={can} edit={edit} />
            </View>
          </>
        )}

        {typeof saving === "string" && saving !== "idle" && saving !== "saving" ? (
          <Text style={[styles.legendText, { color: color.off, marginTop: 8 }]}>Não deu para salvar: {saving}</Text>
        ) : null}
        <View style={styles.foot}>
          <Pressable
            accessibilityRole="button"
            disabled={!session.canUndo() || saving === "saving"}
            onPress={() => session.undo()}
            style={({ pressed }) => [styles.btn, styles.undo, !session.canUndo() && styles.disabled, pressed && styles.pressed]}
          >
            <UndoIcon size={16} weight={2.7} />
            <Text style={styles.btnText}>Desfazer</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={saving === "saving"}
            onPress={() => void finish()}
            style={({ pressed }) => [styles.btn, styles.done, pressed && styles.pressed]}
          >
            <Text style={[styles.btnText, { color: color.onCur }]}>{saving === "saving" ? "Salvando…" : "Pronto"}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

interface Side {
  label: string;
  icon: ReactNode;
  op: EditOp;
}

/** The mock's ◀ value ▶ row; a side that would change nothing is greyed out. */
function Stepper({ less, more, can, edit, big = false, children }: { less: Side; more: Side; can: (op: EditOp) => boolean; edit: (op: EditOp) => void; big?: boolean; children: ReactNode }) {
  const side = (s: Side) => {
    const enabled = can(s.op);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={s.label}
        accessibilityState={{ disabled: !enabled }}
        disabled={!enabled}
        onPress={() => edit(s.op)}
        style={({ pressed }) => [styles.stepButton, !enabled && styles.disabled, pressed && styles.pressed]}
      >
        {s.icon}
      </Pressable>
    );
  };
  return (
    <View style={[styles.step, big && { height: 48 }]}>
      {side(less)}
      <View style={styles.stepValue}>{children}</View>
      {side(more)}
    </View>
  );
}

function Action({ title, icon, op, can, edit }: { title: string; icon: ReactNode; op: EditOp; can: (op: EditOp) => boolean; edit: (op: EditOp) => void }) {
  const enabled = can(op);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      onPress={() => edit(op)}
      style={({ pressed }) => [styles.btn, styles.act, !enabled && styles.disabled, pressed && styles.pressed]}
    >
      {icon}
      <Text style={[styles.btnText, styles.actText]} numberOfLines={1}>
        {title}
      </Text>
    </Pressable>
  );
}

function Pill({ label, on, onPress, accessibilityLabel }: { label: string; on: boolean; onPress: () => void; accessibilityLabel: string }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: on }}
      onPress={onPress}
      style={({ pressed }) => [styles.pill, on && styles.pillOn, pressed && styles.pressed]}
    >
      <Text style={[styles.pillText, on && { color: color.voice }]}>{label}</Text>
    </Pressable>
  );
}

function ListenButton({ listen, start, end }: { listen: Listen; start: number; end: number }) {
  const playing = listen.playing !== null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={playing ? "Parar" : "Ouvir o trecho da sílaba"}
      disabled={!listen.ready}
      onPress={() => (playing ? listen.stop() : listen.play(start, end))}
      style={({ pressed }) => [styles.listen, !listen.ready && styles.disabled, pressed && styles.pressed]}
    >
      <SpeakerIcon size={16} color={color.voice} weight={2.7} />
      <Text style={styles.listenText}>{playing ? "Parar" : "Ouvir"}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: space.edge, marginTop: 8, height: 40 },
  title: { fontFamily: font.ui, fontWeight: "600", fontSize: 16, lineHeight: 19, color: color.ink },
  sub: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, lineHeight: 16, color: color.ink2 },
  nav: { flexDirection: "row", gap: 6 },
  legend: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 18, height: 34 },
  legendText: { fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, color: color.ink2 },
  q: { width: 16, height: 16, borderRadius: 8, backgroundColor: color.near, alignItems: "center", justifyContent: "center" },
  qText: { fontFamily: font.ui, fontWeight: "700", fontSize: 11, lineHeight: 16, color: color.bg },
  nextLook: { flexDirection: "row", alignItems: "center", gap: 4, height: 26, paddingHorizontal: 10, borderRadius: 13, backgroundColor: color.nearSoft },
  nextLookText: { fontFamily: font.ui, fontWeight: "600", fontSize: 12.5, color: color.near },
  sheet: {
    flex: 1,
    marginTop: 12,
    backgroundColor: "#15181E",
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderTopWidth: 1,
    borderColor: color.hair2,
    paddingHorizontal: space.edge,
    paddingTop: 10,
    justifyContent: "flex-start",
  },
  grab: { width: 38, height: 5, borderRadius: 3, backgroundColor: "rgba(239,232,218,.22)", alignSelf: "center", marginBottom: 10 },
  empty: { gap: 6, paddingVertical: 12, flex: 1 },
  emptyTitle: { fontFamily: font.ui, fontWeight: "700", fontSize: 18, color: color.ink },
  sheetHead: { flexDirection: "row", alignItems: "center", gap: 8, height: 40 },
  syl: { fontFamily: font.ui, fontWeight: "700", fontSize: 24, color: color.ink, flexShrink: 1 },
  pill: { height: 34, paddingHorizontal: 11, borderRadius: 17, backgroundColor: color.panel2, borderWidth: 1, borderColor: color.hair2, justifyContent: "center" },
  pillOn: { borderColor: "rgba(92,200,255,.5)", backgroundColor: color.voiceSoft },
  pillText: { fontFamily: font.ui, fontWeight: "600", fontSize: 13, color: color.ink2 },
  listen: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: color.voiceSoft,
    borderWidth: 1,
    borderColor: "rgba(92,200,255,.45)",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  listenText: { fontFamily: font.ui, fontWeight: "600", fontSize: 13, color: color.ink },
  grid: { marginTop: 8, gap: 6 },
  row: { flexDirection: "row", alignItems: "center" },
  lab: { width: 62, marginRight: 10, fontFamily: font.ui, fontWeight: "600", fontSize: 10.5, letterSpacing: 1.3, color: color.ink3, textTransform: "uppercase" },
  step: { flexDirection: "row", gap: 8, height: 44, flex: 1 },
  stepButton: { width: 52, borderRadius: 14, backgroundColor: color.panel3, borderWidth: 1, borderColor: color.hair2, alignItems: "center", justifyContent: "center" },
  stepValue: { flex: 1, borderRadius: 14, backgroundColor: color.panel, borderWidth: 1, borderColor: color.hair, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  value: { fontFamily: font.mono, fontWeight: "600", fontSize: 15, color: color.ink },
  valueBig: { fontFamily: font.mono, fontWeight: "700", fontSize: 20, color: color.ink },
  valueSmall: { fontFamily: font.ui, fontWeight: "500", fontSize: 11.5, color: color.ink2 },
  acts: { flexDirection: "row", gap: 8, marginTop: 10 },
  foot: { flexDirection: "row", gap: 8, marginTop: 8 },
  btn: { borderRadius: 14, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.panel2, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  act: { flex: 1, height: 44, paddingHorizontal: 6, gap: 6 },
  actText: { fontSize: 13.5, flexShrink: 1 },
  undo: { flex: 1, height: 46 },
  done: { flex: 1.4, height: 46, backgroundColor: color.cur, borderWidth: 0 },
  btnText: { fontFamily: font.ui, fontWeight: "600", fontSize: 15, color: color.ink },
  disabled: { opacity: 0.35 },
  pressed: { opacity: 0.7 },
});
