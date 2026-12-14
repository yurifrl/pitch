/**
 * The three things Ajustes keeps: where the server is, its password, and the
 * person's ElevenLabs key.
 *
 * The two secrets live in the phone's secure storage (`secure-store.ts`) and
 * nowhere else; the address is not a secret but is kept the same way, so the
 * app has one small store instead of two. Nothing here logs a value, and the
 * screen only ever shows `mask(secret)`.
 */

import { checkServerUrl, type ServerUrlProblem } from "../api/client";

/** The owner's own server; anyone building pitch points the app at theirs in Ajustes. */
export const DEFAULT_SERVER_URL = "https://pitch-api.syscd.space";

/** Small strings kept out of plain files. Same shape as syscd-app's, so the two stay alike. */
export interface SecretStore {
  getSecret(key: string): Promise<string | null>;
  /** An empty string deletes. */
  setSecret(key: string, value: string): Promise<void>;
  removeSecret(key: string): Promise<void>;
}

/** In memory: the tests' store and the web preview's, which has no secure storage. */
export class MemorySecretStore implements SecretStore {
  private readonly map = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.map.set(key, value);
  }

  async getSecret(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }

  async setSecret(key: string, value: string): Promise<void> {
    if (value === "") return this.removeSecret(key);
    this.map.set(key, value);
  }

  async removeSecret(key: string): Promise<void> {
    this.map.delete(key);
  }
}

export const SETTING_KEYS = {
  serverUrl: "pitch.serverUrl",
  secret: "pitch.serverSecret",
  elevenLabsKey: "pitch.elevenLabsKey",
} as const;

export interface Settings {
  readonly serverUrl: string;
  readonly secret: string | null;
  readonly elevenLabsKey: string | null;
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

export function createSettings(store: SecretStore, defaultServerUrl: string = DEFAULT_SERVER_URL): SettingsStore {
  return {
    async load() {
      const [serverUrl, secret, elevenLabsKey] = await Promise.all([
        store.getSecret(SETTING_KEYS.serverUrl),
        store.getSecret(SETTING_KEYS.secret),
        store.getSecret(SETTING_KEYS.elevenLabsKey),
      ]);
      return {
        serverUrl: serverUrl ?? defaultServerUrl,
        secret: secret === "" ? null : secret,
        elevenLabsKey: elevenLabsKey === "" ? null : elevenLabsKey,
      };
    },

    async save(name, value) {
      const trimmed = value.trim();
      if (name === "serverUrl") {
        if (trimmed === "") return store.removeSecret(SETTING_KEYS.serverUrl);
        const checked = checkServerUrl(trimmed);
        if ("problem" in checked) throw new SettingsError(checked.problem, `the address is refused: `);
        return store.setSecret(SETTING_KEYS.serverUrl, checked.url);
      }
      return store.setSecret(SETTING_KEYS[name], trimmed);
    },
  };
}

/** Below this many characters a secret shows no character at all: four would be too much of it. */
const MASK_SHOWS_END_FROM = 24;

/**
 * A secret as the screen shows it: dots, then at most its last four
 * characters, and those only when it is long enough that four give little away.
 */
export function mask(secret: string | null): string {
  if (secret === null || secret === "") return "";
  if (secret.length < MASK_SHOWS_END_FROM) return "•".repeat(8);
  return `${"•".repeat(8)}${secret.slice(-4)}`;
}
