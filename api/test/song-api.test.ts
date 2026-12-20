import { describe, expect, test } from "bun:test";
import type { Hono } from "hono";
import { createApp, parseRange } from "../src/app";
import { DEFAULT_MAX_UPLOAD_BYTES, JOB_ID_HEADER, uploadMegabytes } from "@shared/contract";
import { STORE_FILES, type FileStore, type JobDeps } from "../src/jobs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { elevenLabsTimer } from "../src/timing/elevenlabs";
import { KEY, LIMITS, SONG_URL, chartOf, harness, laAlignment, laTiming, songId, timerThat, type Harness } from "./song-fakes";
import { DB_READY } from "./song-db";

function jobId(body: unknown): string {
  if (typeof body === "object" && body !== null && "id" in body && typeof body.id === "string") return body.id;
  throw new Error(`the create answer carried no id: ${JSON.stringify(body)}`);
}

/** The `error.code` a refusal answers with, checked rather than assumed. */
function errorCode(body: unknown): string {
  if (typeof body === "object" && body !== null && "error" in body) {
    const error = body.error;
    if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") return error.code;
  }
  throw new Error(`the answer carried no error code: ${JSON.stringify(body)}`);
}

interface AppUnderTest {
  readonly app: Hono;
  readonly fake: Harness;
  /** A request to the app, without leaving the process. */
  send(path: string, init?: RequestInit): Promise<Response>;
  /** A JSON create, as the phone sends a link. */
  create(body: unknown): Promise<Response>;
}

async function appUnderTest(overrides: Partial<JobDeps> = {}, corsOrigins: readonly string[] = []): Promise<AppUnderTest> {
  const fake = await harness(overrides);
  const app = createApp({
    jobs: fake.jobs,
    store: fake.store,
    maxUploadBytes: fake.deps.limits.maxUploadBytes,
    corsOrigins,
    // The sink the pipeline writes to as well: a leak in either shows up below.
    log: fake.deps.log,
  });
  return {
    app,
    fake,
    send: async (path, init = {}) => app.request(path, init),
    create: async (body) =>
      app.request("/songs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
  };
}

/** The song, created through the app the way the phone creates it. */
async function queued(under: AppUnderTest): Promise<string> {
  const response = await under.create({ youtubeUrl: SONG_URL, lyrics: "la\nla", title: "La" });
  expect(response.status).toBe(202);
  const id = jobId(await response.json());
  await under.fake.jobs.idle();
  return id;
}

describe.skipIf(!DB_READY)("access", () => {
  test("asks no credential: the network the service sits on is the gate", async () => {
    const under = await appUnderTest();
    const id = await queued(under);
    for (const path of ["/health", `/songs/${id}`, `/songs/${id}/chart`]) {
      expect((await under.app.request(path)).status).toBe(200);
    }
    expect((await under.app.request("/health")).headers.get("www-authenticate")).toBeNull();
  });

  test("answers the probe, so the kubelet can read it", async () => {
    const { app } = await appUnderTest();
    const response = await app.request("/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", timing: ["elevenlabs"], piano: true });
  });

  test("says whether it has a piano service, in a shape the app's health check still accepts", async () => {
    const off = await appUnderTest({ piano: undefined });
    const body = (await (await off.app.request("/health")).json()) as Record<string, unknown>;
    expect(body).toEqual({ status: "ok", timing: ["elevenlabs"], piano: false });
    // What client/src/api/client.ts checks: `status` is "ok" and `timing` lists services.
    expect(body["status"]).toBe("ok");
    expect(Array.isArray(body["timing"])).toBe(true);
  });

  test("lists the timing services it has a key for, and refuses a song that asks for another", async () => {
    const plain = await appUnderTest();
    const refused = await plain.send("/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: SONG_URL, lyrics: "la\nla", timing: "openrouter" }),
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("bad_request");

    const unknown = await plain.send("/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: SONG_URL, lyrics: "la\nla", timing: "someone-else" }),
    });
    expect(unknown.status).toBe(400);

    const both = await appUnderTest({
      timers: { elevenlabs: timerThat(() => Promise.resolve(laTiming())), openrouter: { ...timerThat(() => Promise.resolve(laTiming())), name: "openrouter" } },
    });
    expect(await (await both.app.request("/health")).json()).toEqual({ status: "ok", timing: ["elevenlabs", "openrouter"], piano: true });
    const taken = await both.send("/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: SONG_URL, lyrics: "la\nla", timing: "openrouter" }),
    });
    expect(taken.status).toBe(202);
  });
});

describe.skipIf(!DB_READY)("CORS", () => {
  const WEB = "http://localhost:8081";
  const STRANGER = "https://elsewhere.example";

  /** Every Access-Control header an answer carries. */
  function corsHeaders(response: Response): Record<string, string> {
    return Object.fromEntries([...response.headers].filter(([name]) => name.toLowerCase().startsWith("access-control-")));
  }

  async function preflight(under: AppUnderTest, path: string, origin: string, method: string, headers: string): Promise<Response> {
    return under.app.request(path, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": method, "access-control-request-headers": headers },
    });
  }

  test("answers the preflight of every call the web build makes, for a listed origin", async () => {
    const under = await appUnderTest({}, [WEB]);
    const id = await queued(under);
    for (const [path, method, headers] of [
      ["/songs", "POST", "content-type"],
      ["/songs", "POST", "x-pitch-job-id"],
      [`/songs/${id}/video`, "GET", "range"],
      [`/songs/${id}/piano`, "GET", "range"],
      [`/songs/${id}`, "DELETE", ""],
    ] as const) {
      const response = await preflight(under, path, WEB, method, headers);
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe(WEB);
      expect(response.headers.get("access-control-allow-methods")?.split(",")).toContain(method);
      const allowed = (response.headers.get("access-control-allow-headers") ?? "").toLowerCase().split(",");
      for (const header of headers.split(",").filter((name) => name !== "")) expect(allowed).toContain(header);
    }
  });

  test("marks the real answers for a listed origin, and lets it read a range", async () => {
    const under = await appUnderTest({}, [WEB]);
    const created = await under.app.request("/songs", {
      method: "POST",
      headers: { origin: WEB, "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: SONG_URL, lyrics: "la\nla" }),
    });
    expect(created.status).toBe(202);
    expect(created.headers.get("access-control-allow-origin")).toBe(WEB);
    const id = jobId(await created.json());
    await under.fake.jobs.idle();
    under.fake.store.files.set(`${id}/${STORE_FILES.video}`, new TextEncoder().encode("0123456789"));

    const form = new FormData();
    form.set("lyrics", "la");
    form.set("file", new File([new Uint8Array(8)], "song.mp3", { type: "audio/mpeg" }));
    const uploaded = await under.app.request("/songs", { method: "POST", headers: { origin: WEB }, body: form });
    expect(uploaded.status).toBe(202);
    expect(uploaded.headers.get("access-control-allow-origin")).toBe(WEB);
    await under.fake.jobs.idle();

    for (const [path, init] of [
      [`/songs/${id}`, {}],
      [`/songs/${id}/chart`, {}],
      [`/songs/${id}/video`, { headers: { range: "bytes=0-1" } }],
      ["/songs/nope", {}],
    ] as const) {
      const answer = await under.app.request(path, { ...init, headers: { origin: WEB, ...("headers" in init ? init.headers : {}) } });
      expect(answer.headers.get("access-control-allow-origin")).toBe(WEB);
      if (path.endsWith("/video")) {
        expect(answer.status).toBe(206);
        expect(answer.headers.get("access-control-expose-headers")?.toLowerCase().split(",")).toContain("content-range");
      }
    }
    const removed = await under.app.request(`/songs/${id}`, { method: "DELETE", headers: { origin: WEB } });
    expect(removed.status).toBe(204);
    expect(removed.headers.get("access-control-allow-origin")).toBe(WEB);
  });

  test("gives another origin, or a server with none listed, no CORS header at all", async () => {
    for (const listed of [[WEB], []]) {
      const under = await appUnderTest({}, listed);
      const id = await queued(under);
      const refused = await preflight(under, "/songs", STRANGER, "POST", "content-type");
      expect(refused.status).toBe(404);
      expect(corsHeaders(refused)).toEqual({});
      for (const path of ["/health", `/songs/${id}`, `/songs/${id}/chart`]) {
        const answer = await under.app.request(path, { headers: { origin: STRANGER } });
        expect(answer.status).toBe(200);
        expect(corsHeaders(answer)).toEqual({});
      }
    }
    // No origin at all, as the phone sends: nothing changes either.
    const under = await appUnderTest({}, [WEB]);
    expect(corsHeaders(await under.send("/health"))).toEqual({});
  });
});

describe.skipIf(!DB_READY)("a song through the app", () => {
  test("takes the job id the phone proposes, once, and only in the shape the contract names", async () => {
    const under = await appUnderTest();
    const proposed = songId("proposed");
    const create = (id: string) =>
      under.app.request("/songs", {
        method: "POST",
        headers: { [JOB_ID_HEADER]: id, "content-type": "application/json" },
        body: JSON.stringify({ youtubeUrl: SONG_URL, lyrics: "la" }),
      });
    const first = await create(proposed);
    expect(first.status).toBe(202);
    expect(jobId(await first.json())).toBe(proposed);
    // The phone cancels by that id even if it never saw the answer.
    expect((await under.send(`/songs/${proposed}`, { method: "DELETE" })).status).toBe(204);
    for (const bad of [`${proposed}x`, "../etc", "job-1"]) {
      const refused = await create(bad);
      expect(refused.status).toBe(400);
      expect(errorCode(await refused.json())).toBe("bad_request");
    }
    const again = songId("again");
    expect((await create(again)).status).toBe(202);
    expect((await create(again)).status).toBe(400);
  });

  test("creates, finishes, and serves the chart the pipeline built", async () => {
    const under = await appUnderTest();
    const id = await queued(under);

    const view = await under.send(`/songs/${id}`);
    expect(view.status).toBe(200);
    expect(await view.json()).toEqual({
      id,
      status: "done",
      progress: 1,
      title: "La",
      duration: 2,
      files: { video: `/songs/${id}/video`, chart: `/songs/${id}/chart`, piano: `/songs/${id}/piano` },
    });

    const served = await under.send(`/songs/${id}/chart`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toContain("application/json");

    // What came over the wire is byte for byte what the pipeline wrote, and the
    // chart on its row is the fixture's notes: 440 Hz then 523 Hz.
    const chart = await chartOf(under.fake.songs, id);
    expect(JSON.parse(await served.text())).toEqual(chart);
    expect(chart.phrases.map((phrase) => phrase.syllables.map((cell) => cell.notes.map((note) => note.midi)))).toEqual([
      [[69]],
      [[72]],
    ]);
  });

  test("answers 404 for the chart of a song still being made, and for one it never heard of", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const under = await appUnderTest({
      fetchSong: async () => {
        await gate;
        return { audioPath: "audio.m4a", title: "Held", duration: 2 };
      },
    });

    const created = await under.create({ youtubeUrl: SONG_URL, lyrics: "la\nla" });
    const id = jobId(await created.json());
    // The row exists and the song is being made; the chart column is still
    // empty, and an empty column is not something to serve.
    const early = await under.send(`/songs/${id}/chart`);
    expect(early.status).toBe(404);
    expect(await early.json()).toEqual({ error: { code: "not_found", message: "no chart for that song yet" } });
    expect((await under.send(`/songs/${songId("unheard")}/chart`)).status).toBe(404);

    release();
    await under.fake.jobs.idle();
    expect((await under.send(`/songs/${id}/chart`)).status).toBe(200);
  });

  test("serves the video whole and in ranges", async () => {
    const under = await appUnderTest();
    const id = await queued(under);
    under.fake.store.files.set(`${id}/${STORE_FILES.video}`, new TextEncoder().encode("0123456789"));

    const whole = await under.send(`/songs/${id}/video`);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(await whole.text()).toBe("0123456789");

    const slice = await under.send(`/songs/${id}/video`, { headers: { range: "bytes=2-4" } });
    expect(slice.status).toBe(206);
    expect(slice.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(slice.headers.get("content-length")).toBe("3");
    expect(await slice.text()).toBe("234");
  });

  test("serves the piano version whole and in ranges, exactly as the video", async () => {
    const under = await appUnderTest();
    const id = await queued(under);
    under.fake.store.files.set(`${id}/${STORE_FILES.piano}`, new TextEncoder().encode("abcdefghij"));

    const whole = await under.send(`/songs/${id}/piano`);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("content-length")).toBe("10");
    expect(await whole.text()).toBe("abcdefghij");

    const slice = await under.send(`/songs/${id}/piano`, { headers: { range: "bytes=2-4" } });
    expect(slice.status).toBe(206);
    expect(slice.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(slice.headers.get("content-length")).toBe("3");
    expect(await slice.text()).toBe("cde");

    const suffix = await under.send(`/songs/${id}/piano`, { headers: { range: "bytes=-3" } });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe("hij");

    const outside = await under.send(`/songs/${id}/piano`, { headers: { range: "bytes=10-12" } });
    expect(outside.status).toBe(416);
    expect(outside.headers.get("content-range")).toBe("bytes */10");
  });

  test("answers 404 for the piano of a song that finished without one", async () => {
    const under = await appUnderTest({ muxPiano: () => Promise.reject(new Error("ffmpeg is not there")) });
    const id = await queued(under);

    const view = await (await under.send(`/songs/${id}`)).json();
    expect(view).toMatchObject({ status: "done", files: { video: `/songs/${id}/video`, chart: `/songs/${id}/chart` } });
    expect(JSON.stringify(view)).not.toContain("piano");
    const piano = await under.send(`/songs/${id}/piano`, { headers: { range: "bytes=0-" } });
    expect(piano.status).toBe(404);
    expect(await piano.json()).toEqual({ error: { code: "not_found", message: "no piano for that song" } });
  });

  test("deletes a song, and answers 404 once it is gone", async () => {
    const under = await appUnderTest();
    const id = await queued(under);

    const removed = await under.send(`/songs/${id}`, { method: "DELETE" });
    expect(removed.status).toBe(204);
    expect(under.fake.store.files.size).toBe(0);

    const again = await under.send(`/songs/${id}`);
    expect(again.status).toBe(404);
    expect((await under.send(`/songs/${id}`, { method: "DELETE" })).status).toBe(404);
  });

  test("stops a song that is still running", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const under = await appUnderTest({
      fetchSong: async () => {
        await gate;
        return { audioPath: "audio.m4a", title: "Held", duration: 2 };
      },
    });

    const created = await under.create({ youtubeUrl: SONG_URL, lyrics: "la\nla" });
    const id = jobId(await created.json());
    const removed = await under.send(`/songs/${id}`, { method: "DELETE" });
    expect(removed.status).toBe(204);

    release();
    await under.fake.jobs.idle();
    expect(await under.fake.jobs.get(id)).toBeNull();
  });

  test("no answer and no log line carries the server's key, after a whole run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pitch-key-"));
    try {
      const audioPath = join(dir, "audio.m4a");
      await Bun.write(audioPath, new Uint8Array([1, 2, 3]));
      let keySent: string | null = null;
      const under = await appUnderTest({
        timers: { elevenlabs: elevenLabsTimer({ apiKey: KEY, url: "https://elevenlabs.test/v1/forced-alignment" }) },
        fetchSong: async () => ({ audioPath, title: "Fixture song", duration: 2 }),
        http: async (_url, init) => {
          keySent = new Headers(init?.headers).get("xi-api-key");
          return Response.json(laAlignment());
        },
      });
      const created = await under.create({ youtubeUrl: SONG_URL, lyrics: "la\nla", language: "pt" });
      const id = jobId(await created.clone().json());
      await under.fake.jobs.idle();
      expect(keySent === KEY).toBe(true);

      const answers = [
        created,
        await under.send("/health"),
        await under.send(`/songs/${id}`),
        await under.send(`/songs/${id}/chart`),
        await under.send(`/songs/${id}/video`, { headers: { range: "bytes=0-" } }),
        await under.send("/songs/nope"),
        await under.send("/nowhere"),
      ];
      expect(answers[2]!.status).toBe(200);
      const bodies = await Promise.all(answers.map(async (answer) => `${JSON.stringify([...answer.headers])}${await answer.text()}`));
      expect(bodies.join("\n")).not.toContain(KEY);
      expect(under.fake.logs.join("\n")).not.toContain(KEY);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!DB_READY)("redirects", () => {
  // The phone's native downloader follows a redirect and cannot be told not to,
  // so the server never answers one: a song only ever comes from its own address.
  test("never answers 3xx, on any path the phone fetches or a near miss of one", async () => {
    const under = await appUnderTest();
    const id = await queued(under);
    for (const path of [
      `/songs/${id}`,
      `/songs/${id}/`,
      `/songs/${id}/video`,
      `/songs/${id}/video/`,
      `/songs/${id}/piano`,
      `/songs/${id}/piano/`,
      `/songs/${id}/chart`,
      `/songs/${id}/chart/`,
      `//songs/${id}/video`,
      `/songs/${id.toUpperCase()}/chart`,
      "/health/",
    ]) {
      const response = await under.send(path);
      expect(response.status < 300 || response.status >= 400).toBe(true);
      expect(response.headers.get("location")).toBeNull();
    }
    expect(await Bun.file(new URL("../src/app.ts", import.meta.url)).text()).not.toMatch(/\.redirect\(|status: 30\d|, 30\d\)/);
  });
});

describe.skipIf(!DB_READY)("a request the app can refuse", () => {
  test("refuses a link that is not a YouTube watch link", async () => {
    const under = await appUnderTest();
    const response = await under.create({ youtubeUrl: "https://evil.example/watch?v=dQw4w9WgXcQ", lyrics: "la" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "youtube_unavailable", message: "that is not a YouTube watch link" },
    });
    expect(under.fake.store.files.size).toBe(0);
  });

  test("refuses lyrics too long to be a song's", async () => {
    const under = await appUnderTest();
    const response = await under.create({ youtubeUrl: SONG_URL, lyrics: "la ".repeat(20_000) });
    expect(response.status).toBe(413);
    expect(errorCode(await response.json())).toBe("bad_request");
  });

  test("refuses an upload larger than the limit before reading it", async () => {
    const under = await appUnderTest();
    const form = new FormData();
    form.set("lyrics", "la");
    form.set("file", new File([new Uint8Array(64)], "song.mp3", { type: "audio/mpeg" }));
    const response = await under.app.request("/songs", {
      method: "POST",
      headers: {
        "content-length": String(under.fake.deps.limits.maxUploadBytes + 2_000_000),
      },
      body: form,
    });
    expect(response.status).toBe(413);
    // Said in the unit the phone shows the limit in, from the same contract.
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain(uploadMegabytes(DEFAULT_MAX_UPLOAD_BYTES));
    expect(uploadMegabytes(DEFAULT_MAX_UPLOAD_BYTES)).toBe("200 MB");
    expect(under.fake.store.files.size).toBe(0);
  });

  test("refuses a streamed upload that grows past the limit while it is read", async () => {
    // No content-length, so the declared-size check cannot fire: the file's own
    // size is what turns it away, once it has been read.
    const under = await appUnderTest({ limits: { ...LIMITS, maxUploadBytes: 1024 } });
    const boundary = "boundary-for-an-oversized-song";
    const encoder = new TextEncoder();
    const head = encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="lyrics"\r\n\r\nla\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="song.mp3"\r\n` +
        "Content-Type: audio/mpeg\r\n\r\n",
    );
    const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(head);
        controller.enqueue(new Uint8Array(4096));
        controller.enqueue(tail);
        controller.close();
      },
    });

    const response = await under.app.request("/songs", {
      method: "POST",
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      body,
    });
    expect(response.status).toBe(413);
    expect(errorCode(await response.json())).toBe("bad_request");
    expect(under.fake.store.files.size).toBe(0);
  });

  test("takes one upload at a time, and answers busy to the next", async () => {
    const fake = await harness();
    let entered: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The gate sits where an upload spends its time, writing the file, so the
    // second request really arrives while the first is still in flight.
    const store: FileStore = {
      ...fake.store,
      put: async (id, name, bytes) => {
        entered();
        await held;
        await fake.store.put(id, name, bytes);
      },
    };
    const app = createApp({
      jobs: fake.jobs,
      store,
      maxUploadBytes: fake.deps.limits.maxUploadBytes,
      log: fake.deps.log,
    });
    const post = async (): Promise<Response> => {
      const form = new FormData();
      form.set("lyrics", "la");
      form.set("file", new File([new Uint8Array(8)], "song.mp3", { type: "audio/mpeg" }));
      return await app.request("/songs", {
        method: "POST",
        
        body: form,
      });
    };

    const first = post();
    await reached;
    const second = await post();
    expect(second.status).toBe(429);
    expect(errorCode(await second.json())).toBe("busy");

    release();
    expect((await first).status).toBe(202);
    await fake.jobs.idle();
  });

  test("refuses a body that is not JSON", async () => {
    const under = await appUnderTest();
    const notJson = await under.app.request("/songs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not json at all",
    });
    expect(notJson.status).toBe(400);
    expect(errorCode(await notJson.json())).toBe("bad_request");
  });
});

describe("parseRange", () => {
  test("resolves the shapes a player sends", () => {
    expect(parseRange("bytes=0-", 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=2-4", 10)).toEqual({ start: 2, end: 4 });
    expect(parseRange("bytes=8-99", 10)).toEqual({ start: 8, end: 9 });
    expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
  });

  test("refuses what cannot be answered", () => {
    expect(parseRange("bytes=10-12", 10)).toBeNull();
    expect(parseRange("bytes=4-2", 10)).toBeNull();
    expect(parseRange("bytes=-0", 10)).toBeNull();
    expect(parseRange("items=0-1", 10)).toBeNull();
    expect(parseRange("bytes=0-1", 0)).toBeNull();
  });
});
