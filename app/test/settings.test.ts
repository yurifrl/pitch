import { describe, expect, test } from "bun:test";
import { createPitchApi } from "../src/api/client";
import { failureSentence, type AppFailure } from "../src/api/failures";
import { formatBytes, formatDuration, lastSungLabel, lyricLines, songCount } from "../src/format";
import { checkServer, checkTitle } from "../src/settings/check";
import { DEFAULT_SERVER_URL, MemorySecretStore, SETTING_KEYS, createSettings, mask } from "../src/settings/settings";
import { DEFAULT_MAX_UPLOAD_BYTES, ERROR_CODES, uploadMegabytes } from "../src/shared/contract";
import { BASE, KEY, SECRET, fakeServer } from "./fakes";

describe("settings", () => {
  test("default to the owner's server, with no secrets", async () => {
    expect(await createSettings(new MemorySecretStore()).load()).toEqual({
      serverUrl: DEFAULT_SERVER_URL,
      secret: null,
      elevenLabsKey: null,
    });
    expect(DEFAULT_SERVER_URL).toBe("https://pitch-api.syscd.space");
  });

  test("keep both secrets in the secure store, trimmed, and clear them when emptied", async () => {
    const store = new MemorySecretStore();
    const settings = createSettings(store);
    await settings.save("secret", `  ${SECRET} `);
    await settings.save("elevenLabsKey", KEY);
    await settings.save("serverUrl", "http://10.0.0.2:3000/");
    expect(await store.getSecret(SETTING_KEYS.secret)).toBe(SECRET);
    expect(await settings.load()).toEqual({ serverUrl: "http://10.0.0.2:3000", secret: SECRET, elevenLabsKey: KEY });

    await settings.save("secret", "");
    await settings.save("serverUrl", "");
    expect(await settings.load()).toMatchObject({ serverUrl: DEFAULT_SERVER_URL, secret: null });
    await expect(settings.save("serverUrl", "not an address")).rejects.toMatchObject({ problem: "invalid" });
    await expect(settings.save("serverUrl", "http://pitch.example.com")).rejects.toMatchObject({ problem: "insecure" });
    await expect(settings.save("serverUrl", "https://u:p@pitch.example.com")).rejects.toMatchObject({ problem: "credentials" });
  });

  test("show a secret as dots, and only a long one's last four", () => {
    expect(mask(KEY)).toBe("••••••••cdef");
    expect(mask(KEY)).not.toContain(KEY.slice(0, -4));
    // Under 24 characters nothing of it shows: 4 of 16 would be a quarter of the password.
    expect(mask(SECRET)).toBe("••••••••");
    expect(mask("x".repeat(23))).toBe("••••••••");
    expect(mask(`${"x".repeat(20)}abcd`)).toBe("••••••••abcd");
    expect(mask("short")).toBe("••••••••");
    expect(mask(null)).toBe("");
  });
});

describe("the server check", () => {
  test("passes when the server is up and takes the password", async () => {
    const api = createPitchApi({ baseUrl: BASE, secret: SECRET }, fakeServer().fetch);
    expect(await checkServer(api, true)).toEqual({ kind: "ok" });
    expect(checkTitle({ kind: "ok" }).good).toBe(true);
  });

  test("tells a down server from a wrong password, and never sends the key", async () => {
    const server = fakeServer();
    const wrong = createPitchApi({ baseUrl: BASE, secret: "nope" }, server.fetch);
    expect(await checkServer(wrong, true)).toEqual({ kind: "failed", step: "secret", failure: "unauthorized" });
    expect(await checkServer(wrong, false)).toEqual({ kind: "no_secret" });
    for (const call of server.seen) expect(call.headers["X-ElevenLabs-Key"]).toBeUndefined();

    server.offline = true;
    const result = await checkServer(wrong, true);
    expect(result).toEqual({ kind: "failed", step: "health", failure: "network" });
    expect(checkTitle(result).title).toBe("Servidor fora do ar");
  });
});

describe("failure sentences", () => {
  test("say every code the server defines in Portuguese", () => {
    const all: AppFailure[] = [...ERROR_CODES, "network", "bad_answer", "storage", "missing_settings", "app_outdated"];
    const sentences = new Set(all.map(failureSentence));
    expect(sentences.size).toBe(all.length);
    for (const sentence of sentences) {
      expect(sentence.length).toBeGreaterThan(20);
      expect(sentence).toMatch(/[.!]$/);
    }
  });
});

describe("format", () => {
  test("durations, dates and sizes as the screens say them", () => {
    expect(formatDuration(228)).toBe("3:48");
    expect(formatDuration(65.4)).toBe("1:05");
    const now = new Date(2026, 11, 13, 12);
    expect(lastSungLabel(null, now)).toBe("ainda não cantada");
    expect(lastSungLabel(new Date(2026, 11, 13, 1).toISOString(), now)).toBe("cantada hoje");
    expect(lastSungLabel(new Date(2026, 11, 12, 23).toISOString(), now)).toBe("cantada ontem");
    expect(lastSungLabel(new Date(2026, 11, 10).toISOString(), now)).toBe("há 3 dias");
    expect(lastSungLabel(new Date(2026, 10, 2).toISOString(), now)).toBe("em 02/11");
    expect(formatBytes(23_400_000)).toBe("23 MB");
    expect(formatBytes(1_250_000_000)).toBe("1,3 GB");
    expect(songCount(1)).toBe("1 música");
    expect(songCount(5)).toBe("5 músicas");
    expect(lyricLines("a\n\n b \r\nc\n")).toBe(3);
    // The upload cap in the server's own unit: 200 MiB reads "200 MB", never "210 MB".
    expect(uploadMegabytes(DEFAULT_MAX_UPLOAD_BYTES)).toBe("200 MB");
  });
});
