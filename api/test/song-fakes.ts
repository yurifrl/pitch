/**
 * The fakes both server tests share.
 *
 * Every port is a plain function, so a run needs no process, no socket and no
 * folder on disk: the fetcher answers at once, the "timer" hands back the
 * fixture's words, the pitch client replays the fixture's answer, the piano
 * client answers a few bytes of "piano", the muxer files those bytes as the
 * piano video, and the store
 * keeps a job's files in a map.
 *
 * The song's state is the one thing that is not faked: there is no in-memory
 * `SongStore`, so a run here writes the rows a real run writes. That is why
 * `harness()` is the piece that needs a database.
 */

import { basename, resolve } from "node:path";
import type { SongChart } from "@shared/chart/types";
import type { PianoClient } from "../src/clients/piano";
import { readAnswer, type PitchClient } from "../src/clients/pitch";
import {
  STORE_FILES,
  createJobs,
  type ByteRange,
  type FileStore,
  type JobDeps,
  type Jobs,
  type Limits,
  type PianoMuxer,
  type ResultName,
  type SongFetcher,
  type StoreFile,
} from "../src/jobs";
import type { SongStore } from "../src/songs";
import { DEFAULT_MAX_UPLOAD_BYTES, JOB_ID_LENGTH, isJobId } from "@shared/contract";
import type { LyricTimer, TimingResult } from "../src/timing/types";
import { freshSongs } from "./song-db";

export const ROOT = resolve(import.meta.dir, "..");

export const PITCH_FIXTURE = `${ROOT}/fixtures/pitch/pitch.raw.json`;

/** The server's own ElevenLabs key; nothing but the call to ElevenLabs may ever see it. */
export const KEY = "sk-live-6a1d-not-to-be-logged";

export const SONG_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

export const LIMITS: Limits = {
  maxSeconds: 600,
  maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
  maxQueued: 3,
  ttlMs: 24 * 60 * 60 * 1000,
  fetchBudgetMs: 15 * 60_000,
  timingBudgetMs: 3 * 60_000,
  pitchBudgetMs: 10 * 60_000,
  pianoBudgetMs: 10 * 60_000,
  pianoRetryMs: 5,
  lyricsCheckBudgetMs: 45_000,
};

/**
 * A song id a test can read, in the one shape the contract and the table take:
 * eleven URL-safe characters. The name is padded rather than hashed so a
 * failing assertion still says which song it was about.
 */
export function songId(name: string): string {
  return name.padEnd(JOB_ID_LENGTH, "-").slice(0, JOB_ID_LENGTH);
}

/**
 * The fixture's own words: "la" twice, 440 Hz at 0.2 s and 523 Hz at 1.0 s, so a
 * correct run has to place them on MIDI 69 and 72.
 */
export function laTiming(): TimingResult {
  return {
    service: "elevenlabs",
    model: "forced-alignment",
    language: "pt",
    words: [
      { text: "la", start: 0.2, end: 0.6 },
      { text: "la", start: 1, end: 1.4 },
    ],
    costUsd: 0.0001,
    costNote: "fixture",
    raw: {},
  };
}

/**
 * The same words as ElevenLabs' forced alignment answers them for "la\nla": a
 * row per character, the line break included.
 */
export function laAlignment(): unknown {
  return {
    characters: [
      { text: "l", start: 0.2, end: 0.4 },
      { text: "a", start: 0.4, end: 0.6 },
      { text: "\n", start: 0.6, end: 1 },
      { text: "l", start: 1, end: 1.2 },
      { text: "a", start: 1.2, end: 1.4 },
    ],
    words: [
      { text: "la", start: 0.2, end: 0.6, loss: 0 },
      { text: "\n", start: 0.6, end: 1, loss: 0 },
      { text: "la", start: 1, end: 1.4, loss: 0 },
    ],
    loss: 0,
  };
}

export function timerThat(answer: () => Promise<TimingResult>): LyricTimer {
  return { name: "elevenlabs", model: "forced-alignment", time: () => answer() };
}

/** What the fake service answers for a piano cover: not an MP3, just bytes to follow. */
export const PIANO_COVER = new TextEncoder().encode("piano cover");

/** The fixture's pitch answer, as the real service would send it. */
export async function fixturePitch(): Promise<PitchClient> {
  const answer = readAnswer(await Bun.file(PITCH_FIXTURE).text());
  return {
    health: () => Promise.reject(new Error("a run never asks for health")),
    pitch: () => Promise.resolve(answer),
  };
}

/** A piano service that plays `piano` (by default, answers the cover at once). */
export function fakePiano(piano: PianoClient["piano"] = () => Promise.resolve(PIANO_COVER)): PianoClient {
  return {
    health: () => Promise.reject(new Error("a run never asks for health")),
    piano,
  };
}

/** A muxer that files the cover itself as the job's piano video, in the memory store. */
export function memoryMuxer(store: MemoryStore): PianoMuxer {
  return async ({ dir, piano }) => {
    store.files.set(`${basename(dir)}/${STORE_FILES.piano}`, piano);
  };
}

export interface MemoryStore extends FileStore {
  readonly files: Map<string, Uint8Array>;
}

/** A job's folder, in a map: no test writes to the real disk. */
export function memoryStore(): MemoryStore {
  const files = new Map<string, Uint8Array>();
  const keyOf = (id: string, file: StoreFile): string => `${id}/${STORE_FILES[file]}`;
  return {
    files,
    dir: (id) => `/songs/${id}`,
    async put(id, file, body) {
      const bytes =
        typeof body === "string"
          ? new TextEncoder().encode(body)
          : body instanceof Uint8Array
            ? body
            : new Uint8Array(await body.arrayBuffer());
      files.set(keyOf(id, file), bytes);
    },
    async stat(id, file: StoreFile) {
      const bytes = files.get(keyOf(id, file));
      return bytes === undefined ? null : { size: bytes.byteLength };
    },
    async read(id, file: ResultName, range?: ByteRange) {
      const bytes = files.get(keyOf(id, file)) ?? new Uint8Array();
      return range === undefined ? bytes : bytes.slice(range.start, range.end + 1);
    },
    async remove(id) {
      for (const name of [...files.keys()]) {
        if (name.startsWith(`${id}/`)) files.delete(name);
      }
    },
    // Id-shaped names only, as the disk store reads the volume: the boot sweep
    // compares this list against the rows and deletes what it does not find.
    async folders() {
      const names = new Set([...files.keys()].map((name) => name.slice(0, name.indexOf("/"))));
      return [...names].filter((name) => isJobId(name));
    },
  };
}

/** The chart a finished job wrote, decoded; throws when there is none. */
export async function chartOf(songs: SongStore, id: string): Promise<SongChart> {
  const text = await songs.chart(id);
  if (text === null) throw new Error(`job ${id} wrote no chart`);
  return JSON.parse(text) as SongChart;
}

export interface Harness {
  readonly deps: JobDeps;
  readonly jobs: Jobs;
  readonly store: MemoryStore;
  /** The real Postgres store the run writes to, emptied for this test. */
  readonly songs: SongStore;
  readonly logs: string[];
  /** Move the clock, so a job can age without waiting a day. */
  at(milliseconds: number): void;
}

export async function harness(overrides: Partial<JobDeps> = {}): Promise<Harness> {
  const store = memoryStore();
  const logs: string[] = [];
  const pitch = await fixturePitch();
  let clock = 1_000;
  const fetchSong: SongFetcher = async () => ({ audioPath: "audio.m4a", title: "Fixture song", duration: 2 });
  const deps: JobDeps = {
    fetchSong,
    timers: { elevenlabs: timerThat(() => Promise.resolve(laTiming())) },
    pitch,
    piano: fakePiano(),
    muxPiano: memoryMuxer(store),
    store,
    songs: await freshSongs(),
    now: () => clock,
    log: (line) => {
      logs.push(line);
    },
    http: () => Promise.resolve(new Response("{}")),
    limits: LIMITS,
    ...overrides,
  };
  return {
    deps,
    jobs: createJobs(deps),
    store,
    songs: deps.songs,
    logs,
    at: (milliseconds) => {
      clock = milliseconds;
    },
  };
}
