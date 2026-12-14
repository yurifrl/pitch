/**
 * The "Testar" button: is the server there, and is it a pitch server?
 *
 * Two calls, neither carrying a credential (the app holds none) and neither
 * costing anything (the server spends its ElevenLabs key only on a song):
 * `GET /health`, then a request for a job that cannot exist, which the song
 * server answers with its own `not_found`.
 */

import { ApiError, type PitchApi } from "../api/client";
import { failureSentence, type AppFailure } from "../api/failures";

export type CheckResult =
  | { readonly kind: "ok" }
  | { readonly kind: "failed"; readonly step: "health" | "probe"; readonly failure: AppFailure };

export async function checkServer(api: PitchApi): Promise<CheckResult> {
  try {
    await api.health();
  } catch (error) {
    return { kind: "failed", step: "health", failure: error instanceof ApiError ? error.code : "network" };
  }
  try {
    await api.probe();
  } catch (error) {
    return { kind: "failed", step: "probe", failure: error instanceof ApiError ? error.code : "network" };
  }
  return { kind: "ok" };
}

/** What the row under the address says after a test. */
export function checkTitle(result: CheckResult): { title: string; detail: string; good: boolean } {
  switch (result.kind) {
    case "ok":
      return { title: "Servidor funcionando", detail: "respondeu como um servidor do pitch", good: true };
    case "failed":
      return {
        title: result.step === "health" ? "Servidor fora do ar" : "Não é um servidor do pitch",
        detail: failureSentence(result.failure),
        good: false,
      };
  }
}
