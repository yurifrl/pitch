/**
 * The song list (mock s1): add a song, the meter and Ajustes tiles, and every
 * song on the phone. A song opens the singing screen; its "revisar" tag, on a
 * song with syllables to check, opens the note editor.
 */

import { useFocusEffect, useRouter } from "expo-router";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { AddEntry } from "../add/jobs";
import { progressOf, statusLine } from "../add/steps";
import { EDIT_ROUTE } from "../editor";
import { formatBytes, formatDuration, lastSungLabel, songCount } from "../format";
import { useLibrary, useServices, useSettings } from "../services";
import { METER_ROUTE, SING_ROUTE } from "../sing";
import type { LibrarySong } from "../storage/library";
import { GearIcon, PlusIcon, PulseIcon, Spinner } from "../ui/icons";
import { Card, ConfirmSheet, Eyebrow, IconButton, ProgressBar, Screen, Tag, text } from "../ui/kit";
import { color, font, space } from "../ui/theme";
import { Thumb } from "../ui/thumb";

export default function Library() {
  const router = useRouter();
  const { library } = useServices();
  const { songs: all, refresh, jobs } = useLibrary();
  // Back from singing or the editor a best score, the last sung date or the syllables to check may have changed.
  useFocusEffect(refresh);
  const { settings } = useSettings();
  // A song being cancelled is on its way out: its folder stays only until the server lets go.
  const songs = all === null ? null : all.filter((song) => !(song.kind === "pending" && song.abandon === true));
  const [deleting, setDeleting] = useState<LibrarySong | null>(null);

  const missing = settings !== null && (settings.secret === null || settings.elevenLabsKey === null);
  const host = settings === null ? "" : settings.serverUrl.replace(/^https?:\/\//, "");

  const open = (song: LibrarySong) => {
    if (song.kind === "ready") router.push({ pathname: SING_ROUTE, params: { id: song.id } });
    else router.push({ pathname: "/add", params: { job: jobs.byId(song.id)?.key ?? song.id } });
  };

  const remove = async () => {
    if (deleting === null) return;
    const song = deleting;
    setDeleting(null);
    // A pending song is deleted on the server too, running or not; a ready one is only on the phone.
    if (song.kind === "pending") jobs.cancelId(song.id, song.title);
    else await library.remove(song.id).catch(() => {});
    refresh();
  };

  return (
    <Screen>
      <View style={styles.top}>
        <View style={styles.wordmark}>
          <Text style={styles.wordmarkText}>pitch</Text>
          <View style={styles.dot} />
        </View>
        <IconButton size={40} label="Ajustes" onPress={() => router.push("/settings")}>
          <GearIcon size={18} />
        </IconButton>
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => router.push("/add")}
        style={({ pressed }) => [styles.add, pressed && { opacity: 0.85 }]}
      >
        <View style={styles.plus}>
          <PlusIcon size={20} color={color.cur} weight={2.64} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.addTitle}>Adicionar música</Text>
          <Text style={styles.addSub}>link do YouTube ou arquivo do aparelho, mais a letra</Text>
        </View>
      </Pressable>

      <View style={styles.tiles}>
        <Pressable style={{ flex: 1 }} accessibilityRole="button" onPress={() => router.push(METER_ROUTE)}>
          <Card style={styles.tile}>
            <View style={styles.tileRow}>
              <Text style={styles.tileTitle}>Afinador</Text>
              <PulseIcon color={color.voice} />
            </View>
            <Text style={text.sub}>cante qualquer nota, sem música</Text>
          </Card>
        </Pressable>
        <Pressable style={{ flex: 1 }} accessibilityRole="button" onPress={() => router.push("/settings")}>
          <Card style={styles.tile}>
            <View style={styles.tileRow}>
              <Text style={styles.tileTitle}>Ajustes</Text>
              <GearIcon color={missing ? color.near : color.ok} />
            </View>
            <Text style={[text.sub, missing && { color: color.near }]} numberOfLines={2}>
              {missing ? "falta a senha ou a chave" : host}
            </Text>
          </Card>
        </Pressable>
      </View>

      <View style={styles.section}>
        <Eyebrow>Suas músicas</Eyebrow>
        <Text style={styles.count}>{songCount(songs?.length ?? 0)}</Text>
      </View>

      <View style={styles.list}>
        {songs === null ? null : songs.length === 0 ? (
          <Card style={styles.empty}>
            <Text style={text.title}>Nenhuma música ainda</Text>
            <Text style={[text.body, { marginTop: 4 }]}>
              Cole um link do YouTube ou escolha um arquivo, cole a letra, e o servidor prepara o karaokê.
            </Text>
          </Card>
        ) : (
          songs.map((song, index) => (
            <SongRow
              key={song.id}
              song={song}
              running={song.kind === "pending" ? jobs.byId(song.id) : undefined}
              last={index === songs.length - 1}
              onPress={() => open(song)}
              onEdit={() => router.push({ pathname: EDIT_ROUTE, params: { id: song.id } })}
              onLongPress={() => setDeleting(song)}
            />
          ))
        )}
      </View>
      {songs !== null && songs.length > 0 ? <Text style={styles.hint}>Segure uma música para apagar.</Text> : null}

      <ConfirmSheet
        visible={deleting !== null}
        title={deleting?.kind === "pending" ? "Cancelar esta música?" : `Apagar “${deleting?.title ?? ""}”?`}
        detail={
          deleting?.kind === "pending"
            ? "O servidor para de preparar a música e nada fica no aparelho."
            : `Libera ${formatBytes(deleting?.bytes ?? 0)}. A melhor nota vai junto. Para cantar de novo, adicione a música outra vez.`
        }
        confirm={deleting?.kind === "pending" ? "Cancelar música" : "Apagar música"}
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(null)}
      />
    </Screen>
  );
}

function SongRow({
  song,
  running,
  last,
  onPress,
  onEdit,
  onLongPress,
}: {
  song: LibrarySong;
  running: AddEntry | undefined;
  last: boolean;
  onPress: () => void;
  onEdit: () => void;
  onLongPress: () => void;
}) {
  const now = new Date();

  let sub: string;
  let right: ReactNode;
  /** A control of its own beside the row, not inside it: a button may not hold another. */
  let aside: ReactNode = null;
  if (song.kind === "pending") {
    const kind = running?.phase.kind;
    sub = statusLine(running?.phase ?? null);
    right = kind === "paused" ? <Tag tone="near">pausada</Tag> : kind === "failed" ? <Tag tone="off">parou</Tag> : <Spinner />;
  } else if (song.bestScore === null && song.unsure > 0) {
    sub = `pronta · ${song.unsure} ${song.unsure === 1 ? "sílaba" : "sílabas"} para conferir`;
    aside = (
      <Pressable onPress={onEdit} accessibilityRole="button" accessibilityLabel={`Revisar as notas de ${song.title}`} hitSlop={8} style={styles.aside}>
        <Tag tone="near">revisar</Tag>
      </Pressable>
    );
  } else {
    sub = `${formatDuration(song.duration)} · ${lastSungLabel(song.lastSungAt, now)}`;
    right = (
      <View style={styles.best}>
        <Text style={[styles.bestValue, song.bestScore === null && { color: color.ink3 }]}>{song.bestScore ?? "–"}</Text>
        <Text style={styles.bestLabel}>MELHOR</Text>
      </View>
    );
  }

  return (
    <View style={[styles.rowWrap, last && { borderBottomWidth: 0 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Segure para apagar"
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={450}
        style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
      >
        <Thumb id={song.id} width={76} height={43} />
        <View style={styles.meta}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {song.title}
          </Text>
          <Text style={styles.rowSub} numberOfLines={1}>
            {sub}
          </Text>
          {song.kind === "pending" ? <ProgressBar value={progressOf(running?.phase ?? null)} /> : null}
        </View>
        {right}
      </Pressable>
      {aside}
    </View>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginLeft: 20, marginRight: space.edge, marginTop: 10, height: 40 },
  wordmark: { flexDirection: "row", paddingRight: 12 },
  wordmarkText: { fontFamily: font.ui, fontWeight: "700", fontSize: 30, lineHeight: 34, letterSpacing: -0.9, color: color.ink },
  dot: {
    position: "absolute",
    right: 0,
    top: 4,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.voice,
    shadowColor: color.voice,
    shadowOpacity: 0.8,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 0 },
  },
  add: {
    marginHorizontal: space.edge,
    marginTop: 16,
    height: 76,
    borderRadius: 20,
    backgroundColor: color.cur,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 18,
  },
  plus: { width: 44, height: 44, borderRadius: 22, backgroundColor: color.onCur, alignItems: "center", justifyContent: "center" },
  addTitle: { fontFamily: font.ui, fontWeight: "700", fontSize: 18, lineHeight: 22, color: color.onCur },
  addSub: { fontFamily: font.ui, fontWeight: "500", fontSize: 13, lineHeight: 17, color: color.onCurSoft },
  tiles: { flexDirection: "row", gap: 10, marginHorizontal: space.edge, marginTop: 12 },
  tile: { height: 74, paddingVertical: 12, paddingHorizontal: 14, justifyContent: "space-between" },
  tileRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  tileTitle: { fontFamily: font.ui, fontWeight: "600", fontSize: 15, color: color.ink },
  section: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", marginHorizontal: 20, marginTop: 26 },
  count: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, color: color.ink3 },
  list: { marginHorizontal: space.edge, marginTop: 8 },
  empty: { padding: 16, marginTop: 6 },
  rowWrap: { flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: color.hair },
  row: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 4 },
  aside: { paddingLeft: 8, paddingRight: 4 },
  meta: { flex: 1, minWidth: 0 },
  rowTitle: { fontFamily: font.ui, fontWeight: "600", fontSize: 16, lineHeight: 20, color: color.ink },
  rowSub: { fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, lineHeight: 17.5, color: color.ink2 },
  best: { alignItems: "flex-end", minWidth: 44 },
  bestValue: { fontFamily: font.ui, fontWeight: "700", fontSize: 20, lineHeight: 22, color: color.ink },
  bestLabel: { fontFamily: font.ui, fontWeight: "600", fontSize: 9, letterSpacing: 1.1, color: color.ink3, marginTop: 4 },
  hint: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, color: color.ink3, textAlign: "center", marginTop: 14 },
});
