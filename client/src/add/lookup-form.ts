/**
 * Pure helpers behind the add screen's found card and failure card: what the
 * found card shows, how the candidate switch cycles, and which actions a
 * failed check offers. Keeping this out of the screen lets tests pin it.
 */

import type { LyricsCandidate, SongIdentity } from "@shared/contract";
import type { AppFailure } from "../api/failures";
import { failureSentence } from "../api/failures";

export function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function artistLabel(artist: string): string {
  const trimmed = artist.trim();
  return trimmed === "" ? "artista não encontrado" : trimmed;
}

export function candidateSourceLabel(source: LyricsCandidate["source"]): string {
  return source === "lrclib" ? "LRCLIB" : "Musixmatch";
}

export interface FoundDetails {
  readonly artist: string;
  readonly album: string | null;
  readonly duration: string | null;
  readonly source: string;
}

export function foundDetails(song: SongIdentity, candidate: LyricsCandidate | undefined): FoundDetails {
  const album = song.album?.trim() ?? "";
  const duration = formatDuration(song.durationSeconds ?? candidate?.durationSeconds ?? null);
  return {
    artist: artistLabel(song.artist),
    album: album === "" ? null : album,
    duration,
    source: candidate === undefined ? "YouTube" : candidateSourceLabel(candidate.source),
  };
}

export function chosenCandidate(
  candidates: readonly LyricsCandidate[],
  selectedId: string | null,
): LyricsCandidate | undefined {
  if (candidates.length === 0) return undefined;
  if (selectedId !== null) {
    const found = candidates.find((candidate) => candidate.id === selectedId);
    if (found !== undefined) return found;
  }
  return candidates[0];
}

export function candidatePosition(
  candidates: readonly LyricsCandidate[],
  selectedId: string | null,
): { index: number; total: number } | null {
  const chosen = chosenCandidate(candidates, selectedId);
  if (chosen === undefined) return null;
  return { index: candidates.indexOf(chosen) + 1, total: candidates.length };
}

export function nextCandidate(
  candidates: readonly LyricsCandidate[],
  selectedId: string | null,
): LyricsCandidate | undefined {
  if (candidates.length === 0) return undefined;
  const current = chosenCandidate(candidates, selectedId);
  const index = current === undefined ? -1 : candidates.indexOf(current);
  return candidates[(index + 1) % candidates.length];
}

export interface FailureActions {
  readonly canEdit: boolean;
  readonly canSendAnyway: boolean;
  readonly canRetryWithoutOverride: boolean;
  readonly showCandidates: boolean;
}

export function failureActions(
  failure: AppFailure,
  options: { hasDraft: boolean; retryable: boolean },
): FailureActions {
  const isCheckFailure = failure === "lyrics_mismatch" || failure === "lyrics_check_limit";
  return {
    canEdit: options.hasDraft,
    canSendAnyway: options.hasDraft && isCheckFailure,
    canRetryWithoutOverride: options.hasDraft && options.retryable && !isCheckFailure,
    showCandidates: options.hasDraft && failure === "lyrics_mismatch",
  };
}

/** What the add screen says when an older server has no lookup route. */
export const LOOKUP_UNAVAILABLE = "A busca automática não está disponível neste servidor. Preencha título, artista e letra manualmente.";

/** A short sentence for a failed YouTube search, keyed by the failure the API reported. */
export function searchFailureText(failure: AppFailure): string {
  if (failure === "network") return "Sem conexão com o servidor para buscar no YouTube.";
  if (failure === "not_found" || failure === "youtube_unavailable") return "A busca no YouTube não está disponível neste servidor.";
  if (failure === "bad_request") return "Digite o que você quer buscar no YouTube.";
  return "Não foi possível buscar no YouTube agora. Tente de novo.";
}

export function failureDetail(
  failure: AppFailure,
  options: { message?: string; remainingChecks?: number },
): string {
  const base = failureSentence(failure);
  const parts = [base];
  if (failure === "lyrics_mismatch" && options.message !== undefined && options.message.trim() !== "") {
    parts.push(`Motivo: ${options.message.trim()}`);
  }
  if (failure === "lyrics_check_failed" && options.message !== undefined && options.message.trim() !== "") {
    parts.push(`Detalhe: ${options.message.trim()}`);
  }
  if (failure === "lyrics_mismatch" && options.remainingChecks !== undefined) {
    parts.push(`Restam ${options.remainingChecks} tentativa(s).`);
  }
  return parts.join(" ");
}
