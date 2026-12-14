/**
 * The composition root: the one place that picks the phone's file system and
 * secure storage, or the web preview's stand-ins, and wires the pure modules
 * to them. Screens reach everything through `useServices()` and the hooks below.
 */

import Constants from "expo-constants";
import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Platform } from "react-native";

import { abortableSleep } from "./add/add-song";
import { createAddJobs, type AddEntry, type AddJobs } from "./add/jobs";
import { createPitchApi, type FetchLike, type PitchApi } from "./api/client";
import { createFakeRig, type ClickRig } from "./delay/rig";
import { createDelayStore, type DelayStore } from "./delay/store";
import { demoFetch, isDemo, seedDemo } from "./demo";
import { createFakeSource, demoSinging } from "./mic/fake-source";
import type { PitchSource } from "./mic/pitch-source";
import { MemorySecretStore, DEFAULT_SERVER_URL, createSettings, type SecretStore, type Settings, type SettingsStore } from "./settings/settings";
import { memoryFs, type SongFs } from "./storage/fs";
import { createLibrary, type Library, type LibrarySong } from "./storage/library";

export interface Services {
  readonly library: Library;
  readonly settings: SettingsStore;
  readonly jobs: AddJobs;
  /** The headphone delays measured, per pair of headphones. */
  readonly delays: DelayStore;
  /** A new microphone, as pitch readings. One per screen that listens. */
  createMic(): PitchSource;
  /** Plays and hears the delay setup's clicks. */
  readonly clickRig: ClickRig;
  /** A client for the server the settings name. */
  apiFor(settings: Settings): PitchApi;
  /** Resolves once the stores are ready to read (the demo seeds them first). */
  readonly ready: Promise<void>;
}

function platformPorts(): { fs: SongFs; secrets: SecretStore; fetch: FetchLike; demo: boolean; createMic: () => PitchSource; clickRig: ClickRig } {
  if (Platform.OS === "web") {
    // The web build is the preview the screens are checked in: no file system,
    // no secure storage, and with `?demo` a fake server and songs to show, a
    // voice singing into the meter and headphones 180 ms late.
    const demo = isDemo();
    const fetch = demo ? demoFetch() : (globalThis.fetch.bind(globalThis) as FetchLike);
    const base = { fs: memoryFs(fetch), secrets: new MemorySecretStore(), fetch, demo };
    if (demo) {
      return { ...base, createMic: () => createFakeSource({ midiAt: demoSinging, preroll: 6, realtime: true }), clickRig: createFakeRig({ realtime: true }) };
    }
    const { createWebSource } = require("./mic/web-source") as typeof import("./mic/web-source");
    const { createWebRig } = require("./delay/web-rig") as typeof import("./delay/web-rig");
    return { ...base, createMic: createWebSource, clickRig: createWebRig() };
  }
  // Native modules load only on the phone, so the web bundle never asks for them.
  const { expoFs } = require("./storage/expo-fs") as typeof import("./storage/expo-fs");
  const { createSecureStore } = require("./settings/secure-store") as typeof import("./settings/secure-store");
  const { createNativeSource } = require("./mic/native-source") as typeof import("./mic/native-source");
  const { createNativeRig } = require("./delay/native-rig") as typeof import("./delay/native-rig");
  return {
    fs: expoFs(),
    secrets: createSecureStore(),
    fetch: globalThis.fetch.bind(globalThis) as FetchLike,
    demo: false,
    createMic: createNativeSource,
    clickRig: createNativeRig(),
  };
}

export function createServices(): Services {
  const { fs, secrets, fetch, demo, createMic, clickRig } = platformPorts();
  const extra = Constants.expoConfig?.extra as { defaultServerUrl?: unknown } | undefined;
  const defaultServerUrl = typeof extra?.defaultServerUrl === "string" ? extra.defaultServerUrl : DEFAULT_SERVER_URL;

  const library = createLibrary(fs);
  const settings = createSettings(secrets, defaultServerUrl);
  const apiFor = (current: Settings) => createPitchApi({ baseUrl: current.serverUrl, secret: current.secret ?? "" }, fetch);

  const jobs = createAddJobs(async () => {
    const current = await settings.load();
    if (current.secret === null || current.elevenLabsKey === null) return null;
    return {
      deps: { api: apiFor(current), library, now: () => new Date(), sleep: abortableSleep },
      elevenLabsKey: current.elevenLabsKey,
    };
  });

  const ready = (async () => {
    if (demo) await seedDemo(fs, secrets);
    // A song the app was closed while adding is picked up where the server has it.
    const pending = (await library.list()).flatMap((song) => (song.kind === "pending" ? [{ id: song.id, title: song.title }] : []));
    if (pending.length > 0) jobs.resume(pending);
  })();

  return { library, settings, jobs, apiFor, ready, delays: createDelayStore(secrets), createMic, clickRig };
}

const ServicesContext = createContext<Services | null>(null);

export function ServicesProvider({ services, children }: { services: Services; children: ReactNode }) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (services === null) throw new Error("useServices outside ServicesProvider");
  return services;
}

/**
 * The songs on the phone, re-read whenever a song being added ends. `version`
 * changes on every step, so a list row showing a running song re-renders.
 */
export function useLibrary(): { songs: LibrarySong[] | null; refresh: () => void; jobs: AddJobs; version: number } {
  const { library, jobs, ready } = useServices();
  const [songs, setSongs] = useState<LibrarySong[] | null>(null);
  const [tick, setTick] = useState(0);
  const version = useSyncExternalStore(jobs.subscribe, jobs.version, jobs.version);
  const finished = useSyncExternalStore(jobs.subscribe, jobs.finishedCount, jobs.finishedCount);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let live = true;
    void ready.then(() => library.list()).then((list) => {
      if (live) setSongs(list);
    });
    return () => {
      live = false;
    };
  }, [library, ready, tick, finished]);

  return { songs, refresh, jobs, version };
}

/** One song being added, by the key `jobs.start` gave. */
export function useAddEntry(key: string | null): AddEntry | undefined {
  const { jobs } = useServices();
  return useSyncExternalStore(
    jobs.subscribe,
    () => (key === null ? undefined : jobs.get(key)),
    () => (key === null ? undefined : jobs.get(key)),
  );
}

/** The saved settings, and a way to read them again after a change. */
export function useSettings(): { settings: Settings | null; reload: () => void } {
  const { settings: store, ready } = useServices();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    void ready.then(() => store.load()).then((loaded) => {
      if (live) setSettings(loaded);
    });
    return () => {
      live = false;
    };
  }, [store, ready, tick]);
  return { settings, reload: useCallback(() => setTick((t) => t + 1), []) };
}
