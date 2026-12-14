/**
 * The headphone delays the setup measured, one per pair of headphones (keyed
 * by `AudioRoute.id`), kept in the same small store as the settings. Android
 * does not say which headphones are on, so there it is one value.
 */

import type { SecretStore } from "../settings/settings";
import type { AudioRoute } from "./rig";

const KEY = "pitch.headphoneDelays";

export interface SavedDelay {
  ms: number;
  /** The headphones' name when it was measured. */
  name: string;
  /** ISO time it was measured. */
  measuredAt: string;
}

export interface DelayStore {
  get(routeId: string): Promise<SavedDelay | null>;
  save(route: AudioRoute, ms: number, at: Date): Promise<void>;
}

export function createDelayStore(store: SecretStore): DelayStore {
  const read = async (): Promise<Record<string, SavedDelay>> => {
    const raw = await store.getSecret(KEY);
    if (raw === null) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, SavedDelay>) : {};
    } catch {
      return {};
    }
  };
  return {
    async get(routeId) {
      return (await read())[routeId] ?? null;
    },
    async save(route, ms, at) {
      const all = await read();
      all[route.id] = { ms, name: route.name, measuredAt: at.toISOString() };
      await store.setSecret(KEY, JSON.stringify(all));
    },
  };
}
