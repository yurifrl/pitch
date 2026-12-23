import { describe, expect, test } from "bun:test";
import type { LyricsCandidate, SongIdentity } from "@shared/contract";
import {
  artistLabel,
  candidatePosition,
  chosenCandidate,
  failureActions,
  failureDetail,
  formatDuration,
  foundDetails,
  LOOKUP_UNAVAILABLE,
  nextCandidate,
  searchFailureText,
} from "../src/add/lookup-form";

const candidate = (id: string, source: LyricsCandidate["source"], lyrics: string): LyricsCandidate => ({
  id,
  source,
  title: "Domingo lento",
  artist: "Artista",
  album: null,
  durationSeconds: 200,
  lyrics,
});

const candidates = [candidate("lrclib:1", "lrclib", "letra um"), candidate("musixmatch:2", "musixmatch", "letra dois")];
const song: SongIdentity = {
  title: "Domingo lento",
  artist: "Artista",
  album: "Álbum",
  durationSeconds: 200,
};

describe("the lookup form helpers", () => {
  test("formats the found card from the song and the selected candidate", () => {
    expect(formatDuration(200)).toBe("3:20");
    expect(formatDuration(null)).toBeNull();
    expect(artistLabel("  ")).toBe("artista não encontrado");
    expect(foundDetails(song, candidates[0])).toEqual({
      artist: "Artista",
      album: "Álbum",
      duration: "3:20",
      source: "LRCLIB",
    });
    expect(foundDetails({ ...song, album: null, durationSeconds: null }, candidates[1])).toMatchObject({
      album: null,
      duration: "3:20",
      source: "Musixmatch",
    });
  });

  test("cycles candidates and keeps the chosen one when the list still has it", () => {
    expect(chosenCandidate(candidates, null)?.id).toBe("lrclib:1");
    expect(chosenCandidate(candidates, "gone")?.id).toBe("lrclib:1");
    expect(candidatePosition(candidates, "musixmatch:2")).toEqual({ index: 2, total: 2 });
    expect(nextCandidate(candidates, "lrclib:1")?.id).toBe("musixmatch:2");
    expect(nextCandidate(candidates, "musixmatch:2")?.id).toBe("lrclib:1");
    expect(nextCandidate([], null)).toBeUndefined();
  });

  test("offers send-anyway and candidate switching only where they apply", () => {
    expect(failureActions("lyrics_mismatch", { hasDraft: true, retryable: false })).toEqual({
      canEdit: true,
      canSendAnyway: true,
      canRetryWithoutOverride: false,
      showCandidates: true,
    });
    expect(failureActions("lyrics_check_limit", { hasDraft: true, retryable: false })).toEqual({
      canEdit: true,
      canSendAnyway: true,
      canRetryWithoutOverride: false,
      showCandidates: false,
    });
    expect(failureActions("lyrics_check_failed", { hasDraft: true, retryable: true })).toEqual({
      canEdit: true,
      canSendAnyway: false,
      canRetryWithoutOverride: true,
      showCandidates: false,
    });
    expect(failureActions("internal", { hasDraft: false, retryable: false })).toEqual({
      canEdit: false,
      canSendAnyway: false,
      canRetryWithoutOverride: false,
      showCandidates: false,
    });
  });

  test("shows the model's reason and remaining attempts for a mismatch, and the exact limit message", () => {
    const mismatch = failureDetail("lyrics_mismatch", { message: "outra letra", remainingChecks: 2 });
    expect(mismatch).toContain("outra letra");
    expect(mismatch).toContain("Restam 2 tentativa(s).");
    expect(failureDetail("lyrics_check_limit", { message: "english server text", remainingChecks: 0 })).toBe(
      "Limite de verificações atingido. Edite a letra ou envie mesmo assim.",
    );
    expect(failureDetail("lyrics_check_failed", { message: "provider down" })).toContain("provider down");
  });

  test("explains a missing lookup route and maps YouTube search failures", () => {
    expect(LOOKUP_UNAVAILABLE).toContain("busca automática");
    expect(searchFailureText("not_found")).toBe("A busca no YouTube não está disponível neste servidor.");
    expect(searchFailureText("youtube_unavailable")).toBe("A busca no YouTube não está disponível neste servidor.");
    expect(searchFailureText("bad_request")).toBe("Digite o que você quer buscar no YouTube.");
    expect(searchFailureText("network")).toBe("Sem conexão com o servidor para buscar no YouTube.");
    expect(searchFailureText("internal")).toBe("Não foi possível buscar no YouTube agora. Tente de novo.");
  });
});
