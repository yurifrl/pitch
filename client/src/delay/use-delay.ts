/**
 * The headphones on now and the delay kept for them, for Ajustes and the delay
 * setup; and the setup itself as a small state machine the screen draws.
 */

import { useCallback, useEffect, useState } from "react";

import type { DelayResult } from "../../../shared/src/audio/delay";
import { MicError, micFailureSentence } from "../mic/pitch-source";
import { useServices } from "../services";
import { measureDelay, type AudioRoute } from "./rig";
import type { SavedDelay } from "./store";

export function useSavedDelay(): { route: AudioRoute | null; saved: SavedDelay | null; reload: () => void } {
  const { clickRig, delays, ready } = useServices();
  const [route, setRoute] = useState<AudioRoute | null>(null);
  const [saved, setSaved] = useState<SavedDelay | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    void ready
      .then(() => clickRig.route())
      .then(async (current) => {
        const kept = await delays.get(current.id);
        if (!live) return;
        setRoute(current);
        setSaved(kept);
      })
      // No route to name: the rows say so with "…" rather than crash.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [clickRig, delays, ready, tick]);
  return { route, saved, reload: useCallback(() => setTick((n) => n + 1), []) };
}

export type DelaySetup =
  | { step: "ready" }
  | { step: "measuring"; startedAt: number }
  | { step: "done"; result: DelayResult & { ok: true } }
  | { step: "refused"; result: DelayResult & { ok: false } }
  | { step: "failed"; sentence: string };

/** Runs the setup; a delay found is kept for the headphones on now. */
export function useDelaySetup(onSaved: () => void): { setup: DelaySetup; measure: () => void } {
  const { clickRig, delays } = useServices();
  const [setup, setSetup] = useState<DelaySetup>({ step: "ready" });
  const measure = useCallback(() => {
    setSetup({ step: "measuring", startedAt: Date.now() });
    void (async () => {
      try {
        const route = await clickRig.route();
        const result = await measureDelay(clickRig);
        if (!result.ok) return setSetup({ step: "refused", result });
        await delays.save(route, Math.round(result.delayMs), new Date());
        setSetup({ step: "done", result });
        onSaved();
      } catch (caught) {
        setSetup({ step: "failed", sentence: micFailureSentence(caught instanceof MicError ? caught.failure : "failed") });
      }
    })();
  }, [clickRig, delays, onSaved]);
  return { setup, measure };
}

/** Why the clicks were not taken, in a sentence. */
export function refusalSentence(result: DelayResult & { ok: false }): string {
  if (result.reason === "missing") return "O microfone não ouviu os cliques. Aumente o volume e confira se os fones estão conectados.";
  return `Os cliques voltaram em tempos diferentes (variação de ${Math.round(result.spreadMs ?? 0)} ms). Fique em silêncio e meça de novo.`;
}
