import { describe, expect, test } from "bun:test";
import { createPitchApi } from "../src/api/client";
import { failureSentence, type AppFailure } from "../src/api/failures";
import { formatBytes, formatDuration, lastSungLabel, lyricLines, songCount } from "../src/format";
import { checkServer, checkTitle } from "../src/settings/check";
import { DEFAULT_SERVER_URL, DEV_SERVER_URL, SETTING_KEYS, createSettings, defaultServerUrl } from "../src/settings/settings";
import { memoryFs } from "../src/storage/fs";
import { MemoryValues, fileValues } from "../src/storage/values";
import { DEFAULT_MAX_UPLOAD_BYTES, ERROR_CODES, uploadMegabytes } from "../src/shared/contract";
import { BASE, fakeServer } from "./fakes";

describe("settings", () => {
  test("default to the owner's server", async () => {
    expect(await createSettings(new MemoryValues()).load()).toEqual({ serverUrl: DEFAULT_SERVER_URL, piano: false });
    expect(await createSettings(new MemoryValues(), "http://localhost:8090").load()).toEqual({ serverUrl: "http://localhost:8090", piano: false });
    expect(DEFAULT_SERVER_URL).toBe("https://pitch-api.syscd.space");
  });

  test("default to the local song server in development, and to the build's own address when it has one", () => {
    expect(defaultServerUrl(undefined, true)).toBe(DEV_SERVER_URL);
    expect(DEV_SERVER_URL).toBe("http://localhost:8090");
    expect(defaultServerUrl(undefined, false)).toBe(DEFAULT_SERVER_URL);
    expect(defaultServerUrl("  ", false)).toBe(DEFAULT_SERVER_URL);
    expect(defaultServerUrl("https://pitch.example.com", true)).toBe("https://pitch.example.com");
    expect(defaultServerUrl("https://pitch.example.com", false)).toBe("https://pitch.example.com");
  });

  test("keep the address cleaned, and fall back to the default when emptied", async () => {
    const store = new MemoryValues();
    const settings = createSettings(store);
    await settings.save("serverUrl", "http://10.0.0.2:3000/");
    expect(await store.get(SETTING_KEYS.serverUrl)).toBe("http://10.0.0.2:3000");
    expect(await settings.load()).toEqual({ serverUrl: "http://10.0.0.2:3000", piano: false });

    await settings.save("serverUrl", "");
    expect(await settings.load()).toEqual({ serverUrl: DEFAULT_SERVER_URL, piano: false });
    await expect(settings.save("serverUrl", "not an address")).rejects.toMatchObject({ problem: "invalid" });
    await expect(settings.save("serverUrl", "http://pitch.example.com")).rejects.toMatchObject({ problem: "insecure" });
    await expect(settings.save("serverUrl", "https://u:p@pitch.example.com")).rejects.toMatchObject({ problem: "credentials" });
  });

  test("keep the piano choice, off until it is turned on, and off again once turned off", async () => {
    const fs = memoryFs();
    const settings = createSettings(fileValues(fs));
    expect((await settings.load()).piano).toBe(false);
    await settings.save("piano", true);
    // Across a restart: a new store over the same files.
    expect(await createSettings(fileValues(fs)).load()).toEqual({ serverUrl: DEFAULT_SERVER_URL, piano: true });
    await settings.save("piano", false);
    expect((await settings.load()).piano).toBe(false);
    expect(await fs.files("values")).toEqual([]);
  });

  test("live in plain files on the phone, one per value, apart from the songs", async () => {
    const fs = memoryFs();
    const values = fileValues(fs);
    const settings = createSettings(values);
    await settings.save("serverUrl", "https://pitch.example.com");
    expect(await fs.folders()).toEqual(["values"]);
    expect(await fs.read("values", "pitch.serverUrl.txt")).toBe("https://pitch.example.com");
    expect(await createSettings(fileValues(fs)).load()).toEqual({ serverUrl: "https://pitch.example.com", piano: false });
    await values.set(SETTING_KEYS.serverUrl, "");
    expect(await fs.files("values")).toEqual([]);
    await expect(values.get("../escape")).rejects.toThrow();
  });
});

describe("the server check", () => {
  test("passes when the server is up and answers as a pitch server, with no credential", async () => {
    const server = fakeServer();
    const api = createPitchApi({ baseUrl: BASE }, server.fetch);
    expect(await checkServer(api)).toEqual({ kind: "ok" });
    expect(checkTitle({ kind: "ok" }).good).toBe(true);
    for (const call of server.seen) expect(call.headers).toEqual({});
  });

  test("tells a down server from one that is not a pitch server", async () => {
    const notPitch = createPitchApi({ baseUrl: BASE }, async (input) =>
      new URL(input).pathname === "/health" ? Response.json({ status: "ok" }) : new Response("nope", { status: 404 }),
    );
    const other = await checkServer(notPitch);
    expect(other).toEqual({ kind: "failed", step: "probe", failure: "bad_answer" });
    expect(checkTitle(other).title).toBe("Não é um servidor do pitch");

    const server = fakeServer();
    server.offline = true;
    const result = await checkServer(createPitchApi({ baseUrl: BASE }, server.fetch));
    expect(result).toEqual({ kind: "failed", step: "health", failure: "network" });
    expect(checkTitle(result).title).toBe("Servidor fora do ar");
  });
});

describe("failure sentences", () => {
  test("say every code the server defines in Portuguese", () => {
    const all: AppFailure[] = [...ERROR_CODES, "network", "bad_answer", "storage", "settings_unreadable", "app_outdated"];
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
