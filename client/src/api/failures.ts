/**
 * Every way adding a song can fail, as a sentence in plain Portuguese.
 *
 * Typed as a full record over the server's closed set of codes, so a code the
 * server adds to `contract.ts` does not compile here until it has a sentence.
 */

import type { ApiFailure } from "./client";

/** The server's codes, the client's two, and the phone's own three. */
export type AppFailure = ApiFailure | "storage" | "settings_unreadable" | "app_outdated";

const SENTENCES: Record<AppFailure, string> = {
  youtube_blocked:
    "O YouTube bloqueou o download desta música no servidor. Tente de novo mais tarde, ou use um arquivo do aparelho.",
  youtube_unavailable:
    "Esse vídeo não está disponível: confira o link. Vídeos privados, removidos, ao vivo, de outra região ou com restrição de idade não funcionam.",
  too_long: "A música passa do tamanho que o servidor aceita. Tente uma versão mais curta.",
  unsupported_media: "O servidor não conseguiu ler esse arquivo. Escolha um arquivo de áudio ou vídeo com som.",
  elevenlabs_key_refused: "A ElevenLabs recusou a chave do servidor. Quem cuida do servidor precisa trocar a chave.",
  elevenlabs_failed: "A ElevenLabs não conseguiu alinhar a letra agora. Tente de novo em alguns minutos.",
  openrouter_failed: "O modelo da OpenAI não conseguiu alinhar a letra desta música. Tente de novo, ou escolha a ElevenLabs.",
  pitch_failed: "O servidor não conseguiu encontrar as notas desta música. Tente de novo mais tarde.",
  lyrics_mismatch: "O modelo achou que essa letra não é a da música. Escolha outra letra, edite, ou envie mesmo assim.",
  lyrics_check_failed: "Não deu para conferir a letra agora. Tente de novo em alguns instantes.",
  lyrics_check_limit: "Limite de verificações atingido. Edite a letra ou envie mesmo assim.",
  lyrics_unavailable: "Não foi possível buscar a letra agora. Cole a letra manualmente e tente de novo.",
  internal: "O servidor teve um problema e não terminou a música. Tente de novo.",
  bad_request: "O servidor recusou o pedido. Confira o link ou o arquivo, e se a letra foi colada.",
  not_found: "O servidor não tem mais essa música. Ela pode ter expirado, ou o servidor reiniciou. Adicione de novo.",
  busy: "O servidor está ocupado com outras músicas. Tente de novo em alguns minutos.",
  network: "Não deu para falar com o servidor. Confira a internet e o endereço em Ajustes.",
  bad_answer: "O servidor respondeu algo que o app não entende. Confira o endereço em Ajustes.",
  storage: "Não deu para guardar a música no aparelho. Confira se há espaço livre.",
  settings_unreadable: "Não deu para ler os Ajustes do aparelho. Confira o endereço do servidor em Ajustes.",
  app_outdated: "A música ficou pronta num formato que esta versão do app não lê. Atualize o app: ela continua guardada no servidor.",
};

export function failureSentence(failure: AppFailure): string {
  return SENTENCES[failure] ?? SENTENCES.internal;
}

/** Failures the person fixes in Ajustes, so the screen offers the way there. */
export function isSettingsFailure(failure: AppFailure): boolean {
  return (
    failure === "settings_unreadable" ||
    failure === "network" ||
    failure === "bad_answer"
  );
}
