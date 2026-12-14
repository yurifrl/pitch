/**
 * Every way adding a song can fail, as a sentence in plain Portuguese.
 *
 * Typed as a full record over the server's closed set of codes, so a code the
 * server adds to `contract.ts` does not compile here until it has a sentence.
 */

import type { ApiFailure } from "./client";

/** The server's codes, the client's two, and the phone's own three. */
export type AppFailure = ApiFailure | "storage" | "missing_settings" | "app_outdated";

const SENTENCES: Record<AppFailure, string> = {
  youtube_blocked:
    "O YouTube bloqueou o download desta música no servidor. Tente de novo mais tarde, ou use um arquivo do aparelho.",
  youtube_unavailable:
    "Esse vídeo não está disponível: confira o link. Vídeos privados, removidos, ao vivo, de outra região ou com restrição de idade não funcionam.",
  too_long: "A música passa do tamanho que o servidor aceita. Tente uma versão mais curta.",
  unsupported_media: "O servidor não conseguiu ler esse arquivo. Escolha um arquivo de áudio ou vídeo com som.",
  elevenlabs_key_refused: "A ElevenLabs recusou a sua chave. Confira a chave em Ajustes.",
  elevenlabs_failed: "A ElevenLabs não conseguiu alinhar a letra agora. Tente de novo em alguns minutos.",
  pitch_failed: "O servidor não conseguiu encontrar as notas desta música. Tente de novo mais tarde.",
  internal: "O servidor teve um problema e não terminou a música. Tente de novo.",
  bad_request: "O servidor recusou o pedido. Confira o link ou o arquivo, e se a letra foi colada.",
  unauthorized: "A senha do servidor está errada ou faltando. Confira em Ajustes.",
  not_found: "O servidor não tem mais essa música. Ela pode ter expirado, ou o servidor reiniciou. Adicione de novo.",
  busy: "O servidor está ocupado com outras músicas. Tente de novo em alguns minutos.",
  network: "Não deu para falar com o servidor. Confira a internet e o endereço em Ajustes.",
  bad_answer: "O servidor respondeu algo que o app não entende. Confira o endereço em Ajustes.",
  storage: "Não deu para guardar a música no aparelho. Confira se há espaço livre.",
  missing_settings: "Falta a senha do servidor ou a chave da ElevenLabs. Preencha em Ajustes.",
  app_outdated: "A música ficou pronta num formato que esta versão do app não lê. Atualize o app: ela continua guardada no servidor.",
};

export function failureSentence(failure: AppFailure): string {
  return SENTENCES[failure];
}

/** Failures the person fixes in Ajustes, so the screen offers the way there. */
export function isSettingsFailure(failure: AppFailure): boolean {
  return (
    failure === "unauthorized" ||
    failure === "elevenlabs_key_refused" ||
    failure === "missing_settings" ||
    failure === "network" ||
    failure === "bad_answer"
  );
}
