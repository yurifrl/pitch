/**
 * What Ajustes keeps about the server: its address. The app holds no
 * credential — the server spends its own ElevenLabs key and is reachable only
 * on a private network — so this is a plain value in a plain store.
 */

import { checkServerUrl, type ServerUrlProblem } from "../api/client";
import type { ValueStore } from "../storage/values";

/** The owner's own server; anyone building pitch points the app at theirs in Ajustes. */
export const DEFAULT_SERVER_URL = "https://pitch-api.syscd.space";

/** The song server `task dev:api` runs on this machine: a development build's default. */
export const DEV_SERVER_URL = "http://localhost:8090";

/**
 * The address the app uses until Ajustes names another: the one the build was
 * given (`EXPO_PUBLIC_PITCH_SERVER`, through `app.config.ts`) when there is one,
 * else the local song server in development and the owner's in production.
 */
export function defaultServerUrl(configured: unknown, dev: boolean): string {
  if (typeof configured === "string" && configured.trim() !== "") return configured.trim();
  return dev ? DEV_SERVER_URL : DEFAULT_SERVER_URL;
}

export const SETTING_KEYS = {
  serverUrl: "pitch.serverUrl",
} as const;

export interface Settings {
  readonly serverUrl: string;
}

export type SettingName = keyof typeof SETTING_KEYS;

export interface SettingsStore {
  load(): Promise<Settings>;
  /** Saves one value; an empty one clears it (the address falls back to the default). */
  save(name: SettingName, value: string): Promise<void>;
}

/** An address Ajustes refuses, and why. */
export class SettingsError extends Error {
  readonly problem: ServerUrlProblem;

  constructor(problem: ServerUrlProblem, message: string) {
    super(message);
    this.name = "SettingsError";
    this.problem = problem;
  }
}

export function createSettings(store: ValueStore, defaultServerUrl: string = DEFAULT_SERVER_URL): SettingsStore {
  return {
    async load() {
      const serverUrl = await store.get(SETTING_KEYS.serverUrl);
      return { serverUrl: serverUrl === null || serverUrl === "" ? defaultServerUrl : serverUrl };
    },

    async save(name, value) {
      const trimmed = value.trim();
      if (trimmed === "") return store.remove(SETTING_KEYS[name]);
      const checked = checkServerUrl(trimmed);
      if ("problem" in checked) throw new SettingsError(checked.problem, `the address is refused: ${checked.problem}`);
      return store.set(SETTING_KEYS[name], checked.url);
    },
  };
}
