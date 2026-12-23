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
import { Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import {
  LOOKUP_UNAVAILABLE,
  candidatePosition,
  candidateSourceLabel,
  chosenCandidate,
  failureActions,
  failureDetail,
  formatDuration,
  foundDetails,
  nextCandidate,
  searchFailureText,
} from "../add/lookup-form";
import { pickSongFile, releasePickedFile } from "../add/pick-file";
import { stepsOf, type StepView } from "../add/steps";
import { ApiError, type UploadFile } from "../api/client";
import { failureSentence, isSettingsFailure } from "../api/failures";
import { lyricLines } from "../format";
import { useAddEntry, useServices } from "../services";
import { SING_ROUTE } from "../sing";
import type { PendingDraft } from "../storage/library";
import {
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_TIMING,
  uploadMegabytes,
  youtubeWatchUrl,
  youtubeWatchUrlFromId,
  type LyricsCandidate,
  type SongIdentity,
  type TimingService,
  type YouTubeSearchResult,
} from "@shared/contract";
import { AlertIcon, CheckIcon, ClockIcon, CloseIcon, LinkIcon, MusicIcon, SearchIcon, Spinner } from "../ui/icons";
import { Button, Card, Eyebrow, Header, Screen, SmallButton, text } from "../ui/kit";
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
  const [youtubeInput, setYoutubeInput] = useState<"link" | "search">("link");
  const [youtubeSearchEnabled, setYoutubeSearchEnabled] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<readonly YouTubeSearchResult[]>([]);
  const [searchState, setSearchState] = useState<"idle" | "loading" | "done" | "failed">("idle");
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<UploadFile | null>(null);
  const [lyrics, setLyrics] = useState("");
  const [language, setLanguage] = useState<"pt" | "en">("pt");
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [song, setSong] = useState<SongIdentity | null>(null);
  const [candidates, setCandidates] = useState<readonly LyricsCandidate[]>([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [remainingChecks, setRemainingChecks] = useState<number | null>(null);
  const [lyricsEdited, setLyricsEdited] = useState(false);
  const [lyricsCheckOverride, setLyricsCheckOverride] = useState(false);
  const [lookupState, setLookupState] = useState<"idle" | "loading" | "done" | "failed">("idle");
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupLyricsError, setLookupLyricsError] = useState<string | null>(null);
  const [lookupNonce, setLookupNonce] = useState(0);
  // Who times the lyrics: the server says what it offers, and the choice shows only when there is one.
  const [offered, setOffered] = useState<readonly TimingService[]>([DEFAULT_TIMING]);
  const [timing, setTiming] = useState<TimingService>(DEFAULT_TIMING);
  useEffect(() => {
    let live = true;
    void settings
      .load()
      .then((current) => apiFor(current).health())
      .then((info) => {
        if (!live) return;
        setOffered(info.timing);
        setYoutubeSearchEnabled(info.youtubeSearch);
      })
      .catch(() => {});
    return () => void (live = false);
  }, [settings, apiFor]);
  /** What was sent, for the progress card: the file's name or the link. */
  const [sent, setSent] = useState<string | null>(null);

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  const restoreDraft = (draft: PendingDraft) => {
    setMode(draft.source);
    if (draft.source === "youtube") setYoutubeInput("link");
    setUrl(draft.url);
    setFile(
      draft.file === undefined
        ? null
        : {
            name: draft.file.name,
            size: draft.file.size,
            part: { uri: draft.file.uri, name: draft.file.name, type: draft.file.type },
            release: () => releasePickedFile(draft.file?.uri ?? ""),
          },
    );
    setLyrics(draft.lyrics);
    setLanguage(draft.language);
    setTitle(draft.title);
    setArtist(draft.artist);
    setTiming(draft.timing ?? DEFAULT_TIMING);
    setSong(draft.song);
    setCandidates(draft.candidates);
    setSelectedCandidateId(draft.selectedCandidateId);
    setRemainingChecks(draft.remainingChecks);
    const chosen = draft.candidates.find((candidate) => candidate.id === draft.selectedCandidateId);
    setLyricsEdited(draft.lyrics.trim() !== "" && (chosen === undefined || draft.lyrics !== chosen.lyrics));
    setLyricsCheckOverride(draft.lyricsCheckOverride);
    setSent(null);
  };

  const draftFrom = (override = lyricsCheckOverride): PendingDraft => {
    const picked = file !== null && typeof file.part === "object" && "uri" in file.part ? file.part : null;
    const uri = picked !== null && typeof picked.uri === "string" ? picked.uri : "";
    return {
      source: mode,
      url: mode === "youtube" ? (watch ?? url) : "",
      ...(mode === "file" && file !== null && uri !== ""
        ? {
            file: {
              uri,
              name: file.name,
              type: picked !== null && typeof picked.type === "string" ? picked.type : "application/octet-stream",
              size: file.size,
            },
          }
        : {}),
      lyrics,
      language,
      title: title.trim(),
      artist: artist.trim(),
      ...(offered.includes(timing) && timing !== DEFAULT_TIMING ? { timing } : {}),
      song,
      candidates,
      selectedCandidateId,
      remainingChecks,
      lyricsCheckOverride: override,
    };
  };

  const submitDraft = (draft: PendingDraft) => {
    const source =
      draft.source === "youtube"
        ? { kind: "youtube" as const, url: draft.url }
        : {
            kind: "file" as const,
            file: {
              name: draft.file?.name ?? "song",
              size: draft.file?.size ?? null,
              part: {
                uri: draft.file?.uri ?? "",
                name: draft.file?.name ?? "song",
                type: draft.file?.type ?? "application/octet-stream",
              },
              release: () => releasePickedFile(draft.file?.uri ?? ""),
            },
          };
    const fallback =
      draft.source === "file" ? (draft.file?.name ?? "Música").replace(/\.[^.]+$/, "") : (draft.song?.title ?? "Música do YouTube");
    const name = draft.title.trim() !== "" ? draft.title.trim() : fallback;
    const chosen = draft.timing !== undefined && draft.timing !== DEFAULT_TIMING ? { timing: draft.timing } : {};
    setKey(
      jobs.start({
        request: {
          source,
          lyrics: draft.lyrics,
          language: draft.language,
          ...chosen,
          ...(draft.title.trim() !== "" ? { title: draft.title.trim() } : {}),
          ...(draft.artist.trim() !== "" ? { artist: draft.artist.trim() } : {}),
          lyricsCheckOverride: draft.lyricsCheckOverride,
        },
        title: name,
        draft,
      }),
    );
    setSent(draft.source === "file" ? (draft.file?.name ?? "arquivo") : draft.url.replace("https://www.", ""));
    setFile(null);
  };

  useEffect(() => {
    if (entry?.phase.kind === "cancelled") close();
    // Leaving on cancel is the only reaction; `close` is stable enough for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.phase.kind]);

  // Opening a failed entry from the library restores the prefilled form, not the failure card.
  const checkedInitialEntry = useRef(false);
  useEffect(() => {
    if (entry === undefined || checkedInitialEntry.current) return;
    checkedInitialEntry.current = true;
    if (typeof params.job === "string" && entry.phase.kind === "failed" && entry.phase.draft !== undefined) {
      restoreDraft(entry.phase.draft);
      setKey(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry, params.job]);

  const watch = youtubeWatchUrl(url);
  const tooBig = file !== null && file.size !== null && file.size > DEFAULT_MAX_UPLOAD_BYTES;
  const sourceReady =
    mode === "youtube" ? youtubeInput === "link" && watch !== null : file !== null && !tooBig;
  const canStart = sourceReady && lyrics.trim() !== "";
  const found = song === null ? null : foundDetails(song, chosenCandidate(candidates, selectedCandidateId));

  useEffect(() => {
    if (mode !== "youtube" || youtubeInput !== "link" || watch === null) {
      setLookupState("idle");
      setLookupError(null);
      setLookupLyricsError(null);
      setSong(null);
      setCandidates([]);
      setSelectedCandidateId(null);
      setRemainingChecks(null);
      return;
    }
    let live = true;
    const controller = new AbortController();
    setLookupState("loading");
    setLookupError(null);
    setLookupLyricsError(null);
    const timer = setTimeout(() => {
      void settings
        .load()
        .then((current) => apiFor(current).lookupSong(watch, { signal: controller.signal }))
        .then((result) => {
          if (!live) return;
          setLookupState("done");
          setSong(result.song);
          setCandidates(result.candidates);
          setRemainingChecks(result.remainingChecks);
          if (result.lyricsError !== undefined) setLookupLyricsError(result.lyricsError);
          setSelectedCandidateId((current) =>
            result.candidates.some((candidate) => candidate.id === current) ? current : (result.candidates[0]?.id ?? null),
          );
        })
        .catch((error: unknown) => {
          if (!live || controller.signal.aborted) return;
          setLookupState("failed");
          setLookupError(
            error instanceof ApiError
              ? error.code === "not_found"
                ? LOOKUP_UNAVAILABLE
                : failureSentence(error.code)
              : "Não foi possível buscar a música e a letra.",
          );
        });
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch, mode, youtubeInput, lookupNonce]);

  const runSearch = () => {
    const query = searchQuery.trim();
    if (query === "") return;
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setSearchState("loading");
    setSearchError(null);
    void settings
      .load()
      .then((current) => apiFor(current).searchYouTube(query, { signal: controller.signal }))
      .then((results) => {
        if (controller.signal.aborted) return;
        setSearchResults(results);
        setSearchState("done");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setSearchState("failed");
        setSearchError(searchFailureText(error instanceof ApiError ? error.code : "network"));
      });
  };

  const chooseSearchResult = (result: YouTubeSearchResult) => {
    const link = youtubeWatchUrlFromId(result.videoId);
    if (link === null) return;
    setUrl(link);
    setYoutubeInput("link");
  };

  const start = () => {
    if (!canStart) return;
    submitDraft(draftFrom(false));
  };

  const acceptFound = () => {
    if (song === null) return;
    if (song.title.trim() !== "") setTitle(song.title.trim());
    if (song.artist.trim() !== "") setArtist(song.artist.trim());
    const chosen = chosenCandidate(candidates, selectedCandidateId);
    if (chosen !== undefined) {
      setSelectedCandidateId(chosen.id);
      setLyrics(chosen.lyrics);
      setLyricsEdited(false);
    }
  };

  const useCandidate = (candidate: LyricsCandidate) => {
    setSelectedCandidateId(candidate.id);
    setLyrics(candidate.lyrics);
    setLyricsEdited(false);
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
  useEffect(
    () => () => {
      void unsent.current?.release?.().catch(() => {});
      searchAbort.current?.abort();
    },
    [],
  );

  if (key !== null && entry !== undefined) {
    const phase = entry.phase;
    const steps = stepsOf(phase, entry.seen);
    const failed = phase.kind === "failed" ? phase.failure : null;
    const paused = phase.kind === "paused" ? phase.failure : null;
    const done = phase.kind === "done" ? phase : null;
    const failedDraft = phase.kind === "failed" ? phase.draft : undefined;
    const failedMessage = phase.kind === "failed" ? phase.message : undefined;
    const failedRemaining = phase.kind === "failed" ? phase.remainingChecks : undefined;
    const retryable = phase.kind === "failed" && phase.retryable === true;
    const actions = failed === null ? null : failureActions(failed, { hasDraft: failedDraft !== undefined, retryable });
    const editFailed = () => {
      if (failedDraft !== undefined) restoreDraft(failedDraft);
      setKey(null);
    };
    const resendFailed = (override: boolean) => {
      if (failedDraft === undefined) return;
      if (failedDraft.source === "file" && failedDraft.file === undefined) {
        restoreDraft(failedDraft);
        setKey(null);
        return;
      }
      submitDraft({ ...failedDraft, lyricsCheckOverride: override });
    };
    const switchFailedCandidate = (candidate: LyricsCandidate) => {
      if (failedDraft === undefined) return;
      restoreDraft({
        ...failedDraft,
        lyrics: candidate.lyrics,
        selectedCandidateId: candidate.id,
        lyricsCheckOverride: false,
      });
      setKey(null);
    };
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
              <Button
                title={failedDraft === undefined ? "Voltar" : failed === "lyrics_mismatch" || failed === "lyrics_check_limit" ? "Editar letra" : "Editar e tentar de novo"}
                onPress={failedDraft === undefined ? close : editFailed}
                style={{ width: 150 }}
              />
              {actions?.canSendAnyway ? (
                <Button title="Enviar mesmo assim" kind="primary" style={{ flex: 1 }} onPress={() => resendFailed(true)} />
              ) : actions?.canRetryWithoutOverride ? (
                <Button title="Tentar de novo" kind="primary" style={{ flex: 1 }} onPress={() => resendFailed(false)} />
              ) : failedDraft !== undefined && isSettingsFailure(failed) ? (
                <Button title="Abrir Ajustes" kind="primary" style={{ flex: 1 }} onPress={() => router.push("/settings")} />
              ) : failedDraft !== undefined ? null : isSettingsFailure(failed) ? (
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
            <View style={{ flex: 1 }}>
              <Text style={styles.failureText}>
                {failureDetail(failed, {
                  ...(failedMessage === undefined ? {} : { message: failedMessage }),
                  ...(failedRemaining === undefined ? {} : { remainingChecks: failedRemaining }),
                })}
              </Text>
              {actions?.showCandidates === true && failedDraft !== undefined ? (
                <FailedCandidates
                  candidates={failedDraft.candidates}
                  selectedId={failedDraft.selectedCandidateId}
                  onPick={switchFailedCandidate}
                />
              ) : null}
            </View>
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
        {mode === "youtube" && youtubeSearchEnabled ? (
          <View style={styles.ytTabs} accessibilityRole="tablist">
            <Pressable
              onPress={() => setYoutubeInput("link")}
              accessibilityRole="tab"
              accessibilityState={{ selected: youtubeInput === "link" }}
              style={[styles.ytTab, youtubeInput === "link" && styles.ytTabOn]}
            >
              <LinkIcon size={13} weight={3} color={youtubeInput === "link" ? color.ink : color.ink2} />
              <Text style={[styles.ytTabText, youtubeInput === "link" && styles.ytTabTextOn]}>Link</Text>
            </Pressable>
            <Pressable
              onPress={() => setYoutubeInput("search")}
              accessibilityRole="tab"
              accessibilityState={{ selected: youtubeInput === "search" }}
              style={[styles.ytTab, youtubeInput === "search" && styles.ytTabOn]}
            >
              <SearchIcon size={13} weight={3} color={youtubeInput === "search" ? color.ink : color.ink2} />
              <Text style={[styles.ytTabText, youtubeInput === "search" && styles.ytTabTextOn]}>Buscar</Text>
            </Pressable>
          </View>
        ) : null}
        {mode === "youtube" && youtubeInput === "search" ? (
          <>
            <View style={styles.url}>
              <SearchIcon size={14} weight={3.09} color={color.ink3} />
              <TextInput
                value={searchQuery}
                onChangeText={(value) => {
                  setSearchQuery(value);
                  if (searchError !== null) setSearchError(null);
                }}
                onSubmitEditing={runSearch}
                placeholder="Nome da música ou artista"
                placeholderTextColor={color.ink3}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                style={styles.urlInput}
                accessibilityLabel="Buscar no YouTube"
              />
              <SmallButton
                title={searchState === "loading" ? "Buscando…" : "Buscar"}
                onPress={runSearch}
                disabled={searchQuery.trim() === "" || searchState === "loading"}
              />
            </View>
            {searchState === "loading" ? (
              <View style={styles.searchNote}>
                <Spinner size={16} />
                <Text style={styles.lookupNote}>Buscando no YouTube…</Text>
              </View>
            ) : null}
            {searchState === "failed" && searchError !== null ? (
              <Text style={[styles.note, { color: color.near }]}>{searchError}</Text>
            ) : null}
            {searchState === "done" && searchResults.length === 0 ? (
              <Text style={styles.note}>Nenhum vídeo encontrado. Tente outras palavras.</Text>
            ) : null}
            {searchResults.length > 0 ? (
              <View style={styles.results}>
                {searchResults.map((result) => (
                  <Pressable
                    key={result.videoId}
                    onPress={() => chooseSearchResult(result)}
                    accessibilityRole="button"
                    style={styles.result}
                  >
                    {result.thumbnailUrl !== null ? (
                      <Image source={{ uri: result.thumbnailUrl }} style={styles.resultThumb} />
                    ) : (
                      <View style={[styles.resultThumb, styles.resultThumbFallback]}>
                        <MusicIcon size={18} color={color.ink3} />
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={styles.resultTitle} numberOfLines={2}>
                        {result.title}
                      </Text>
                      <Text style={styles.resultMeta} numberOfLines={1}>
                        {result.channel}
                        {result.durationSeconds !== null ? ` · ${formatDuration(result.durationSeconds)}` : ""}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </>
        ) : mode === "youtube" ? (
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
        {mode === "youtube" && youtubeInput === "link" && url.trim() !== "" && watch === null ? (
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
        <TextInput
          value={artist}
          onChangeText={setArtist}
          placeholder="Artista (opcional)"
          placeholderTextColor={color.ink3}
          style={styles.artistInput}
          maxLength={200}
          accessibilityLabel="Artista"
        />
      </Card>

      {mode === "youtube" && watch !== null && lookupState !== "idle" ? (
        <Card style={styles.lookup}>
          {lookupState === "loading" ? (
            <View style={styles.lookupRow}>
              <Spinner size={22} />
              <Text style={styles.lookupNote}>Procurando música e letras…</Text>
            </View>
          ) : lookupState === "failed" ? (
            <View style={styles.lookupRow}>
              <AlertIcon size={16} color={color.near} />
              <Text style={[styles.lookupNote, { color: color.near }]}>{lookupError ?? "Não foi possível buscar a música e a letra."}</Text>
              <Pressable onPress={() => setLookupNonce((value) => value + 1)} accessibilityRole="button">
                <Text style={styles.lookupRetry}>Tentar de novo</Text>
              </Pressable>
            </View>
          ) : (
            <>
              {song !== null ? (
                <View>
                  <Eyebrow>Música encontrada</Eyebrow>
                  <Text style={styles.lookupTitle} numberOfLines={2}>
                    {song.title}
                  </Text>
                  {found !== null ? (
                    <Text style={styles.lookupMeta} numberOfLines={1}>
                      {found.artist}
                      {found.album !== null ? ` · ${found.album}` : ""}
                      {found.duration !== null ? ` · ${found.duration}` : ""}
                      {` · ${found.source}`}
                    </Text>
                  ) : null}
                  <View style={styles.lookupActions}>
                    <SmallButton title="Aceitar" onPress={acceptFound} />
                    <SmallButton title="Procurar de novo" onPress={() => setLookupNonce((value) => value + 1)} />
                  </View>
                </View>
              ) : null}
              {lookupLyricsError !== null ? (
                <View style={styles.lookupRow}>
                  <AlertIcon size={16} color={color.near} />
                  <Text style={[styles.lookupNote, { color: color.near }]}>Não encontramos a letra automaticamente. Cole a letra abaixo ou tente de novo.</Text>
                  <Pressable onPress={() => setLookupNonce((value) => value + 1)} accessibilityRole="button">
                    <Text style={styles.lookupRetry}>Tentar de novo</Text>
                  </Pressable>
                </View>
              ) : candidates.length === 0 ? (
                <Text style={styles.lookupNote}>Nenhuma letra encontrada — cole a letra abaixo.</Text>
              ) : (
                <FoundCandidates
                  candidates={candidates}
                  selectedId={selectedCandidateId}
                  onUse={useCandidate}
                  onNext={(candidate) => useCandidate(candidate)}
                />
              )}
              {remainingChecks !== null ? <Text style={styles.lookupMeta}>Verificações restantes: {remainingChecks}</Text> : null}
            </>
          )}
        </Card>
      ) : null}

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
          <Eyebrow>{lyricsEdited ? "Letra editada" : "Letra colada"}</Eyebrow>
          <Text style={styles.lyrCount}>{lyricLines(lyrics)} linhas</Text>
        </View>
        <TextInput
          value={lyrics}
          onChangeText={(value) => {
            setLyrics(value);
            const chosen = chosenCandidate(candidates, selectedCandidateId);
            setLyricsEdited(chosen === undefined ? value.trim() !== "" : value !== chosen.lyrics);
          }}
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

function FoundCandidates({
  candidates,
  selectedId,
  onUse,
  onNext,
}: {
  candidates: readonly LyricsCandidate[];
  selectedId: string | null;
  onUse: (candidate: LyricsCandidate) => void;
  onNext: (candidate: LyricsCandidate) => void;
}) {
  const chosen = chosenCandidate(candidates, selectedId);
  const position = candidatePosition(candidates, selectedId);
  const next = nextCandidate(candidates, selectedId);
  if (chosen === undefined || position === null || candidates.length <= 1) return null;
  return (
    <View style={styles.candidate}>
      <Text style={styles.candidateMeta} numberOfLines={1}>
        Letra {position.index} de {position.total} · {candidateSourceLabel(chosen.source)}
      </Text>
      <View style={styles.lookupActions}>
        <SmallButton title="Usar esta letra" onPress={() => onUse(chosen)} />
        {next !== undefined ? (
          <SmallButton title={`Outra letra (${position.index}/${position.total})`} onPress={() => onNext(next)} />
        ) : null}
      </View>
    </View>
  );
}

function FailedCandidates({
  candidates,
  selectedId,
  onPick,
}: {
  candidates: readonly LyricsCandidate[];
  selectedId: string | null;
  onPick: (candidate: LyricsCandidate) => void;
}) {
  const chosen = chosenCandidate(candidates, selectedId);
  const position = candidatePosition(candidates, selectedId);
  const next = nextCandidate(candidates, selectedId);
  if (chosen === undefined || position === null) return null;
  return (
    <View style={[styles.candidate, styles.failedCandidate]}>
      <Text style={styles.candidateTitle} numberOfLines={1}>
        {chosen.title}
      </Text>
      <Text style={styles.candidateMeta} numberOfLines={1}>
        {chosen.artist}
        {chosen.album !== null ? ` · ${chosen.album}` : ""} · {chosen.source === "lrclib" ? "LRCLIB" : "Musixmatch"}
      </Text>
      <View style={styles.lookupActions}>
        <SmallButton title="Usar esta letra" onPress={() => onPick(chosen)} />
        {next !== undefined && candidates.length > 1 ? (
          <SmallButton title={`Outra letra (${position.index}/${position.total})`} onPress={() => onPick(next)} />
        ) : null}
      </View>
    </View>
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
  ytTabs: { flexDirection: "row", gap: 6, marginBottom: 10 },
  ytTab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: color.hair,
    backgroundColor: color.panel2,
  },
  ytTabOn: { borderColor: color.hair2, backgroundColor: color.panel3 },
  ytTabText: { fontFamily: font.ui, fontWeight: "600", fontSize: 12.5, color: color.ink2 },
  ytTabTextOn: { color: color.ink },
  searchNote: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 },
  results: { gap: 6, marginTop: 10 },
  result: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: color.hair,
    backgroundColor: color.panel2,
  },
  resultThumb: { width: 72, height: 54, borderRadius: 8, backgroundColor: color.panel2 },
  resultThumbFallback: { alignItems: "center", justifyContent: "center" },
  resultTitle: { fontFamily: font.ui, fontWeight: "600", fontSize: 13.5, lineHeight: 18, color: color.ink },
  resultMeta: { fontFamily: font.ui, fontWeight: "500", fontSize: 11.5, color: color.ink2, marginTop: 2 },
  url: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: color.hair, minHeight: 30 },
  urlInput: { flex: 1, fontFamily: font.mono, fontSize: 13, color: color.ink2, paddingVertical: 4, outlineWidth: 0 },
  note: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, marginTop: 8 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 10 },
  titleInput: { flex: 1, fontFamily: font.ui, fontWeight: "600", fontSize: 15, color: color.ink, paddingVertical: 6, outlineWidth: 0 },
  artistInput: { fontFamily: font.ui, fontWeight: "500", fontSize: 13.5, color: color.ink2, paddingVertical: 6, marginTop: 2, borderTopWidth: 1, borderTopColor: color.hair, outlineWidth: 0 },
  lookup: { marginHorizontal: space.edge, marginTop: 12, padding: 12, gap: 8 },
  lookupRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  lookupNote: { flex: 1, fontFamily: font.ui, fontWeight: "500", fontSize: 12.5, lineHeight: 17.5, color: color.ink2 },
  lookupRetry: { fontFamily: font.ui, fontWeight: "700", fontSize: 12.5, color: color.cur },
  lookupTitle: { fontFamily: font.ui, fontWeight: "700", fontSize: 15, lineHeight: 19.5, color: color.ink },
  lookupMeta: { fontFamily: font.ui, fontWeight: "500", fontSize: 12, color: color.ink3, marginTop: 2 },
  lookupActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  failedCandidate: { marginTop: 8 },
  candidates: { gap: 6 },
  candidate: { borderRadius: 10, borderWidth: 1, borderColor: color.hair, backgroundColor: color.panel2, paddingVertical: 8, paddingHorizontal: 10 },
  candidateOn: { borderColor: color.cur, backgroundColor: color.panel3 },
  candidateTitle: { fontFamily: font.ui, fontWeight: "600", fontSize: 13.5, color: color.ink },
  candidateMeta: { fontFamily: font.ui, fontWeight: "500", fontSize: 11.5, color: color.ink2, marginTop: 1 },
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
