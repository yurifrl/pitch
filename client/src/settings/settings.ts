/**
 * What the app keeps between launches as settings: the server's address, which
 * Ajustes edits, and whether songs play as their piano version, which the
 * singing screen's switch sets. The app holds no credential — the server spends
 * its own ElevenLabs key and is reachable only on a private network — so these
 * are plain values in a plain store.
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
  piano: "pitch.piano",
} as const;

export interface Settings {
  readonly serverUrl: string;
  /** Sing to a song's piano version where it has one; off until the switch is turned on. */
  readonly piano: boolean;
}

export type SettingName = keyof typeof SETTING_KEYS;

export interface SettingsStore {
  load(): Promise<Settings>;
  /** Saves one value; an empty address clears it (it falls back to the default). */
  save<Name extends SettingName>(name: Name, value: Settings[Name]): Promise<void>;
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
      const piano = await store.get(SETTING_KEYS.piano);
      return { serverUrl: serverUrl === null || serverUrl === "" ? defaultServerUrl : serverUrl, piano: piano === "on" };
    },

    async save(name, value) {
      if (name === "piano") return value === true ? store.set(SETTING_KEYS.piano, "on") : store.remove(SETTING_KEYS.piano);
      const trimmed = String(value).trim();
      if (trimmed === "") return store.remove(SETTING_KEYS[name]);
      const checked = checkServerUrl(trimmed);
      if ("problem" in checked) throw new SettingsError(checked.problem, `the address is refused: ${checked.problem}`);
      return store.set(SETTING_KEYS[name], checked.url);
    },
  };
}
