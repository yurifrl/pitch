import { describe, expect, test } from "bun:test";
import {
  JobFailedError,
  JobTimeoutError,
  MusicAiClient,
  MusicAiError,
  type FetchLike,
} from "../providers/musicai";

interface Call {
  url: string;
  init: RequestInit | undefined;
}

/** Records every request and answers from a script keyed by `METHOD path`. */
function fakeFetch(script: Record<string, () => Response>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const method = init?.method ?? "GET";
    const key = `${method} ${new URL(url, "https://host.invalid").pathname}`;
    const answer = script[key];
    if (!answer) throw new Error(`unscripted request: ${key}`);
    return answer();
  };
  return { fetch, calls };
}

const json = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const headersOf = (call: Call | undefined): Headers => new Headers(call?.init?.headers);

describe("MusicAiClient", () => {
  test("uploads with the documented three-step flow", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /v1/upload": json({
        uploadUrl: "https://storage.example/put-me",
        downloadUrl: "https://storage.example/read-me",
      }),
      "PUT /put-me": () => new Response(null, { status: 200 }),
    });
    const client = new MusicAiClient({ apiKey: "key-123", fetch });

    const url = await client.uploadFile(new Uint8Array([1, 2, 3]), "audio/mpeg");

    expect(url).toBe("https://storage.example/read-me");
    expect(calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`)).toEqual([
      "GET https://api.music.ai/v1/upload",
      "PUT https://storage.example/put-me",
    ]);
    // The API key goes to the API only; the signed storage URL authenticates itself.
    expect(headersOf(calls[0]).get("Authorization")).toBe("key-123");
    expect(headersOf(calls[0]).get("Content-Type")).toBeNull();
    expect(headersOf(calls[1]).get("Authorization")).toBeNull();
    expect(headersOf(calls[1]).get("Content-Type")).toBe("audio/mpeg");
  });

  test("creates a job with the workflow slug and params", async () => {
    const { fetch, calls } = fakeFetch({ "POST /v1/job": json({ id: "job-1" }) });
    const client = new MusicAiClient({ apiKey: "key-123", fetch });

    const id = await client.createJob({
      name: "song",
      workflow: "my-workflow",
      params: { inputUrl: "https://storage.example/read-me" },
    });

    expect(id).toBe("job-1");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      name: "song",
      workflow: "my-workflow",
      params: { inputUrl: "https://storage.example/read-me" },
    });
    expect(headersOf(calls[0]).get("Authorization")).toBe("key-123");
    expect(headersOf(calls[0]).get("Content-Type")).toBe("application/json");
  });

  test("polls the status endpoint and reads the full job once", async () => {
    const statuses = ["QUEUED", "STARTED", "SUCCEEDED"];
    const { fetch, calls } = fakeFetch({
      "GET /v1/job/job-1/status": () =>
        new Response(JSON.stringify({ id: "job-1", status: statuses.shift() }), { status: 200 }),
      "GET /v1/job/job-1": json({
        id: "job-1",
        status: "SUCCEEDED",
        name: "song",
        workflow: "my-workflow",
        result: { notes: "https://storage.example/notes.json" },
      }),
    });
    const client = new MusicAiClient({
      apiKey: "key-123",
      fetch,
      sleep: async () => {},
    });

    const job = await client.waitForJob("job-1", { intervalMs: 1 });

    expect(job.status).toBe("SUCCEEDED");
    expect(job.result).toEqual({ notes: "https://storage.example/notes.json" });
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.music.ai/v1/job/job-1/status",
      "https://api.music.ai/v1/job/job-1/status",
      "https://api.music.ai/v1/job/job-1/status",
      "https://api.music.ai/v1/job/job-1",
    ]);
  });

  test("a FAILED job throws with the documented error fields", async () => {
    const { fetch } = fakeFetch({
      "GET /v1/job/job-2/status": json({ id: "job-2", status: "FAILED" }),
      "GET /v1/job/job-2": json({
        id: "job-2",
        status: "FAILED",
        error: { code: "INVALID_AUDIO", title: "Unreadable audio", message: "decode failed" },
      }),
    });
    const client = new MusicAiClient({ apiKey: "key-123", fetch, sleep: async () => {} });

    const failure = client.waitForJob("job-2");
    await expect(failure).rejects.toBeInstanceOf(JobFailedError);
    await expect(failure).rejects.toMatchObject({
      job: { error: { code: "INVALID_AUDIO", message: "decode failed" } },
    });
  });

  test("a job that never leaves STARTED times out instead of hanging", async () => {
    const { fetch } = fakeFetch({
      "GET /v1/job/job-3/status": json({ id: "job-3", status: "STARTED" }),
    });
    const client = new MusicAiClient({ apiKey: "key-123", fetch, sleep: async () => {} });

    await expect(client.waitForJob("job-3", { intervalMs: 1000, timeoutMs: 2000 })).rejects.toBeInstanceOf(
      JobTimeoutError,
    );
  });

  test("a refused request keeps the service's own words", async () => {
    const { fetch } = fakeFetch({
      "GET /v1/upload": json({ error: "invalid api key" }, 401),
    });
    const client = new MusicAiClient({ apiKey: "wrong", fetch });

    await expect(client.uploadFile(new Uint8Array([1]), "audio/mpeg")).rejects.toMatchObject({
      status: 401,
      body: JSON.stringify({ error: "invalid api key" }),
    });
  });

  test("reads workflow slugs from either published response shape", async () => {
    const arrayShape = fakeFetch({
      "GET /v1/workflow": json([{ slug: "stems", name: "Stem separation" }, { slug: "no-name" }]),
    });
    const wrappedShape = fakeFetch({
      "GET /v1/workflow": json({ workflows: [{ slug: "karaoke", name: "Karaoke" }] }),
    });

    expect(
      await new MusicAiClient({ apiKey: "k", fetch: arrayShape.fetch }).listWorkflows(),
    ).toEqual([
      { slug: "stems", name: "Stem separation" },
      { slug: "no-name", name: "no-name" },
    ]);
    expect(
      await new MusicAiClient({ apiKey: "k", fetch: wrappedShape.fetch }).listWorkflows(),
    ).toEqual([{ slug: "karaoke", name: "Karaoke" }]);
  });

  test("an undocumented status is an error, not a guess", async () => {
    const { fetch } = fakeFetch({
      "GET /v1/job/job-4/status": json({ id: "job-4", status: "PENDING" }),
    });
    const client = new MusicAiClient({ apiKey: "k", fetch });

    await expect(client.jobStatus("job-4")).rejects.toBeInstanceOf(MusicAiError);
  });
});
