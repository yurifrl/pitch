/**
 * The "Testar" button: is the server there, and does it take the password?
 *
 * Two calls: `GET /health`, which needs nothing, then a request for a job that
 * cannot exist, which needs the password and answers `not_found` when it is
 * right. The ElevenLabs key is not sent: the server only ever spends it on a
 * song, and a check that cost the person money would be a bad check.
 */

import { ApiError, type PitchApi } from "../api/client";
import { failureSentence, type AppFailure } from "../api/failures";

export type CheckResult =
  | { readonly kind: "ok" }
  | { readonly kind: "no_secret" }
  | { readonly kind: "failed"; readonly step: "health" | "secret"; readonly failure: AppFailure };

export async function checkServer(api: PitchApi, hasSecret: boolean): Promise<CheckResult> {
  try {
    await api.health();
  } catch (error) {
    return { kind: "failed", step: "health", failure: error instanceof ApiError ? error.code : "network" };
  }
  if (!hasSecret) return { kind: "no_secret" };
  try {
    await api.checkSecret();
  } catch (error) {
    return { kind: "failed", step: "secret", failure: error instanceof ApiError ? error.code : "network" };
  }
  return { kind: "ok" };
}

/** What the row under the secrets says after a test. */
export function checkTitle(result: CheckResult): { title: string; detail: string; good: boolean } {
  switch (result.kind) {
    case "ok":
      return { title: "Servidor funcionando", detail: "a senha foi aceita", good: true };
    case "no_secret":
      return { title: "Servidor no ar", detail: "falta a senha do servidor", good: false };
    case "failed":
      return {
        title: result.step === "health" ? "Servidor fora do ar" : "Senha recusada",
        detail: failureSentence(result.failure),
        good: false,
      };
  }
}
