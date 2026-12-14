/**
 * The composition root: the one place that picks the phone's file system and
 * secure storage, or the web preview's stand-ins, and wires the pure modules
 * to them. Screens reach everything through `useServices()` and the hooks below.
 */

import Constants from "expo-constants";
import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Platform } from "react-native";

import { abortableSleep, newJobId } from "./add/add-song";
import { createAddJobs, type AddEntry, type AddJobs } from "./add/jobs";
import { createPitchApi, type FetchLike, type PitchApi } from "./api/client";
import type { ClickRig } from "./delay/rig";
import { createDelayStore, type DelayStore } from "./delay/store";
import type { PitchSource } from "./mic/pitch-source";
import type { SongChart } from "./shared/chart";
import type { RunResult } from "./sing/results";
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
  /** The singing screen's microphone and video. */
  readonly singing: SingingPorts;
  /**
   * The demo singer's run of a song, for a results screen opened with no run:
   * only the development preview's demo has one.
   */
  readonly demoRun?: (chart: SongChart) => RunResult;
  /** Resolves once the stores are ready to read (the demo seeds them first). */
  readonly ready: Promise<void>;
}

/**
 * What the singing screen gets from the platform. Its microphone is the app's
 * one `PitchSource` (`mic/`); where the sound goes and the headphone delay
 * come from the delay setup (`delay/`, `useSavedDelay`).
 */
export interface SingingPorts {
  /** A microphone for singing `chart`. `songTime` is the screen's clock, which the `?demo` singer follows. */
  pitchSource(context: { chart: Pick<SongChart, "phrases">; songTime: () => number }): PitchSource;
  /** The song's video is a real file that plays; false in the web preview. */
  readonly playsVideo: boolean;
}

interface Ports {
  readonly fs: SongFs;
  readonly secrets: SecretStore;
  readonly fetch: FetchLike;
  /** Fills the stores before anything reads them: only the development preview's demo has one. */
  readonly seed?: () => Promise<void>;
  /** A new microphone, as pitch readings. */
  readonly createMic: () => PitchSource;
  /** Plays and hears the delay setup's clicks. */
  readonly clickRig: ClickRig;
  readonly singing: SingingPorts;
  readonly demoRun?: (chart: SongChart) => RunResult;
}

function platformPorts(): Ports {
  const platformFetch = globalThis.fetch.bind(globalThis) as FetchLike;
  if (Platform.OS === "web") {
    // The web build is the preview the screens are checked in: no file system,
    // no secure storage, and in development, with `?demo`, a fake server and
    // songs to show, a voice singing into the microphone and headphones 180 ms
    // late. The demo is required behind `__DEV__`, so a production bundle drops
    // the branch and never includes the demo modules.
    if (__DEV__) {
      const demo = require("./demo") as typeof import("./demo");
      if (demo.isDemo()) {
        const { createFakeSource, demoSinging } = require("./mic/fake-source") as typeof import("./mic/fake-source");
        const { createFakeRig } = require("./delay/rig") as typeof import("./delay/rig");
        const { DEMO_SINGER, demoRun, singerAt } = require("./sing/demo-song") as typeof import("./sing/demo-song");
        const fetch = demo.demoFetch();
        const fs = memoryFs(fetch);
        const secrets = new MemorySecretStore();
        return {
          fs,
          secrets,
          fetch,
          seed: () => demo.seedDemo(fs, secrets),
          createMic: () => createFakeSource({ midiAt: demoSinging, preroll: 6, realtime: true }),
          clickRig: createFakeRig({ realtime: true }),
          // The singer follows the song's clock and sings into the real detector.
          singing: {
            pitchSource: ({ chart, songTime }) => createFakeSource({ midiAt: () => singerAt(chart, songTime(), DEMO_SINGER), realtime: true }),
            playsVideo: false,
          },
          demoRun,
        };
      }
    }
    const { createWebSource } = require("./mic/web-source") as typeof import("./mic/web-source");
    const { createWebRig } = require("./delay/web-rig") as typeof import("./delay/web-rig");
    return {
      fs: memoryFs(platformFetch),
      secrets: new MemorySecretStore(),
      fetch: platformFetch,
      createMic: createWebSource,
      clickRig: createWebRig(),
      singing: { pitchSource: () => createWebSource(), playsVideo: false },
    };
  }
  // Native modules load only on the phone, so the web bundle never asks for them.
  const { expoFs } = require("./storage/expo-fs") as typeof import("./storage/expo-fs");
  const { createSecureStore } = require("./settings/secure-store") as typeof import("./settings/secure-store");
  const { createNativeSource } = require("./mic/native-source") as typeof import("./mic/native-source");
  const { createNativeRig } = require("./delay/native-rig") as typeof import("./delay/native-rig");
  return {
    fs: expoFs(),
    secrets: createSecureStore(),
    fetch: platformFetch,
    createMic: createNativeSource,
    clickRig: createNativeRig(),
    singing: { pitchSource: () => createNativeSource(), playsVideo: true },
  };
}

export function createServices(): Services {
  const { fs, secrets, fetch, seed, createMic, clickRig, singing, demoRun } = platformPorts();
  const extra = Constants.expoConfig?.extra as { defaultServerUrl?: unknown } | undefined;
  const defaultServerUrl = typeof extra?.defaultServerUrl === "string" && extra.defaultServerUrl.trim() !== "" ? extra.defaultServerUrl : DEFAULT_SERVER_URL;

  const library = createLibrary(fs);
  const stored = createSettings(secrets, defaultServerUrl);
  const apiFor = (current: Settings) => createPitchApi({ baseUrl: current.serverUrl, secret: current.secret ?? "" }, fetch);

  const jobs = createAddJobs(library, async () => {
    const current = await stored.load();
    if (current.secret === null || current.elevenLabsKey === null) return null;
    return {
      deps: { api: apiFor(current), library, now: () => new Date(), sleep: abortableSleep, newId: newJobId },
      elevenLabsKey: current.elevenLabsKey,
    };
  });

  // A saved setting may be what a paused song was waiting for.
  const settings: SettingsStore = {
    load: () => stored.load(),
    async save(name, value) {
      await stored.save(name, value);
      void jobs.sync();
    },
  };

  // Back from the background (iOS may have stopped a download meanwhile): try what paused.
  AppState.addEventListener("change", (state) => {
    if (state === "active") void jobs.sync();
  });

  const ready = (async () => {
    try {
      await seed?.();
    } catch {
      // The preview starts empty rather than not at all.
    }
    // Songs the app was closed while adding are picked up where the server has them.
    await jobs.sync();
  })();

  return { library, settings, jobs, apiFor, ready, delays: createDelayStore(secrets), createMic, clickRig, singing, ...(demoRun === undefined ? {} : { demoRun }) };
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
    void ready
      .then(() => library.list())
      .then(
        (list) => {
          if (live) setSongs(list);
        },
        () => {
          // The songs folder itself could not be read: keep what is shown, or show none.
          if (live) setSongs((shown) => shown ?? []);
        },
      );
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
    void ready
      .then(() => store.load())
      .then((loaded) => {
        if (live) setSettings(loaded);
      })
      // Secure storage that cannot be read leaves the screens as they were, not crashed.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [store, ready, tick]);
  return { settings, reload: useCallback(() => setTick((t) => t + 1), []) };
}
