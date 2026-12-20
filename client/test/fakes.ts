/** A fake song server and a sample chart, for the app's tests. */

import type { FetchLike } from "../src/api/client";
import type { SongChart } from "../src/shared/chart";
import { jobProgress, type JobView } from "../src/shared/contract";

export const BASE = "https://pitch.example";
/** The job the fake server hands out: a UUID, the only shape the app accepts. */
export const JOB = "4b1c6a52-0d7e-4c8a-9a51-2f7e3c1d9b20";

/** A job id of the right shape, distinct per `n`. */
export function jobId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

export function sampleChart(title = "Domingo lento"): SongChart {
  const syllable = (text: string, start: number, midi: number | null, confidence: number) => ({
    text,
    start,
    end: start + 0.4,
    notes: midi === null ? [] : [{ midi, start, end: start + 0.4 }],
    confidence,
    wordStart: true,
    kind: "sung" as const,
    edited: false,
  });
  return {
    version: 1,
    source: { id: JOB, title, duration: 228 },
    language: "pt",
    provider: { name: "elevenlabs", builtAt: "2026-12-12T10:00:00.000Z" },
    phrases: [
      {
        start: 0,
        end: 2,
        line: 0,
        syllables: [syllable("Do", 0, 60, 0.9), syllable("min", 0.4, 62, 0.4), syllable("go", 0.8, null, 0)],
      },
    ],
  };
}

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export interface FakeServer {
  readonly fetch: FetchLike;
  readonly seen: Seen[];
  /** The answers `GET /songs/:id` gives, in order; the last one repeats. */
  states: JobView[];
  deleted: string[];
  chart: string;
  /** When set, every request fails as if offline. */
  offline: boolean;
  /** What `GET /songs/:id/piano` answers: the file (200), or a refusal. */
  pianoStatus: number;
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = init?.headers;
  if (raw instanceof Headers) raw.forEach((value, key) => (out[key] = value));
  else if (Array.isArray(raw)) for (const [key, value] of raw) out[key!] = value!;
  else if (raw !== undefined) Object.assign(out, raw);
  return out;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function job(status: JobView["status"], extra: Partial<JobView> = {}): JobView {
  return {
    id: JOB,
    status,
    progress: status === "failed" ? 0 : jobProgress(status),
    title: "Domingo lento",
    duration: 228,
    ...(status === "done" ? { files: { video: `/songs/${JOB}/video`, chart: `/songs/${JOB}/chart` } } : {}),
    ...extra,
  };
}

export function fakeServer(): FakeServer {
  const server: FakeServer = {
    seen: [],
    states: [job("queued"), job("fetching"), job("timing"), job("pitch"), job("building"), job("done")],
    deleted: [],
    chart: JSON.stringify(sampleChart()),
    offline: false,
    pianoStatus: 200,
    fetch: async (input, init) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      const headers = headersOf(init);
      server.seen.push({ method, url: input, headers, body: init?.body });
      if (server.offline) throw new TypeError("Network request failed");
      if (url.pathname === "/health") return json(200, { status: "ok" });
      if (method === "POST" && url.pathname === "/songs") return json(202, { id: JOB });
      const match = /^\/songs\/([^/]+)(\/video|\/chart|\/piano)?$/.exec(url.pathname);
      if (match === null || match[1] !== JOB) return json(404, { error: { code: "not_found", message: "no such song" } });
      if (method === "DELETE") {
        server.deleted.push(match[1]);
        return new Response(null, { status: 204 });
      }
      if (match[2] === "/video") return new Response(new Uint8Array(1000), { status: 200 });
      if (match[2] === "/chart") return new Response(server.chart, { status: 200 });
      if (match[2] === "/piano") {
        if (server.pianoStatus !== 200) return json(server.pianoStatus, { error: { code: "not_found", message: "no piano" } });
        return new Response(new Uint8Array(700), { status: 200 });
      }
      const state = server.states.length > 1 ? server.states.shift()! : server.states[0]!;
      return json(200, state);
    },
  };
  return server;
}

/** A sleep that returns at once, so a poll loop runs in a test without waiting. */
export const instantSleep = async () => {};
