/**
 * Music.ai HTTP client.
 *
 * Every request shape here is quoted from the published documentation:
 * https://music.ai/docs/api/reference/ , https://music.ai/docs/api/file-upload/ ,
 * https://music.ai/docs/api/authentication/ .
 * Anything the docs do not state is reported by README.md, not invented here.
 */

import { record } from "./json";

export const MUSIC_AI_BASE_URL = "https://api.music.ai/v1";

/** Just the part of `fetch` this client uses; tests pass a stub. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** `GET /v1/upload` returns exactly these two temporary URLs. */
export interface UploadUrls {
  uploadUrl: string;
  downloadUrl: string;
}

/** The four documented job states; SUCCEEDED and FAILED are terminal. */
const STATUSES = ["QUEUED", "STARTED", "SUCCEEDED", "FAILED"] as const;
export type JobStatus = (typeof STATUSES)[number];

export interface JobErrorInfo {
  code: string;
  title: string;
  message: string;
}

export interface Job {
  id: string;
  status: JobStatus;
  /** Output name to file URL; keys depend on the workflow. Null until SUCCEEDED. */
  result: Record<string, string> | null;
  error: JobErrorInfo | null;
  name: string | null;
  workflow: string | null;
  /** Raw response, kept so callers can print exactly what the service said. */
  raw: unknown;
}

export interface CreateJobInput {
  name: string;
  /** Workflow slug; `GET /workflow` lists the ones this key can use. */
  workflow: string;
  /** Must match the workflow's input schema. */
  params: Record<string, unknown>;
  metadata?: Record<string, string | number | boolean>;
}

export interface PollLimits {
  /** Wait between status reads. Docs poll every 10s; 5s keeps a test short. */
  intervalMs?: number;
  timeoutMs?: number;
}

/** An HTTP request the service refused. `body` is the response verbatim. */
export class MusicAiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "MusicAiError";
  }
}

/** A job reached FAILED; `job.error` carries the documented code/title/message. */
export class JobFailedError extends Error {
  constructor(readonly job: Job) {
    super(`Job ${job.id} failed: ${job.error?.code ?? "unknown"} — ${job.error?.message ?? "no message"}`);
    this.name = "JobFailedError";
  }
}

/** Polling gave up before the job reached a terminal state. */
export class JobTimeoutError extends Error {
  constructor(
    readonly jobId: string,
    readonly last: JobStatus,
    readonly waitedMs: number,
  ) {
    super(`Job ${jobId} still ${last} after ${Math.round(waitedMs / 1000)}s`);
    this.name = "JobTimeoutError";
  }
}

const isJobStatus = (value: unknown): value is JobStatus =>
  typeof value === "string" && STATUSES.some((known) => known === value);

function toJob(value: unknown): Job {
  const body = record(value);
  if (!body) throw new MusicAiError("Expected a job object", 200, JSON.stringify(value));
  const id = body.id;
  const status = body.status;
  if (typeof id !== "string" || !isJobStatus(status)) {
    throw new MusicAiError(
      "Response is not a job: no string `id` and one of QUEUED/STARTED/SUCCEEDED/FAILED",
      200,
      JSON.stringify(value),
    );
  }
  const resultBody = record(body.result);
  const errorBody = record(body.error);
  const result = Object.fromEntries(
    Object.entries(resultBody ?? {}).filter(([, url]) => typeof url === "string"),
  ) as Record<string, string>;
  return {
    id,
    status,
    result: resultBody === null ? null : result,
    error:
      errorBody === null
        ? null
        : {
            code: String(errorBody.code ?? ""),
            title: String(errorBody.title ?? ""),
            message: String(errorBody.message ?? ""),
          },
    name: typeof body.name === "string" ? body.name : null,
    workflow: typeof body.workflow === "string" ? body.workflow : null,
    raw: value,
  };
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The operations the survey needs. `MusicAiClient` satisfies this, tests too. */
export interface MusicAiApi {
  uploadFile(bytes: Uint8Array, contentType: string): Promise<string>;
  createJob(input: CreateJobInput): Promise<string>;
  waitForJob(id: string, limits?: PollLimits): Promise<Job>;
  fetchBytes(url: string): Promise<Uint8Array>;
}

export class MusicAiClient implements MusicAiApi {
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: {
    apiKey: string;
    fetch: FetchLike;
    baseUrl?: string;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetch;
    this.baseUrl = (options.baseUrl ?? MUSIC_AI_BASE_URL).replace(/\/$/, "");
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** Throws with the raw body: every documented request carries this one header. */
  private async call(path: string, init: RequestInit = {}): Promise<unknown> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", this.apiKey);
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers });
    const text = await response.text();
    if (!response.ok) {
      throw new MusicAiError(
        `Music.ai ${init.method ?? "GET"} ${path} returned HTTP ${response.status}`,
        response.status,
        text,
      );
    }
    if (text.length === 0) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new MusicAiError(
        `Music.ai ${init.method ?? "GET"} ${path} returned non-JSON`,
        response.status,
        text,
      );
    }
  }

  /** `GET /upload` — ask for the signed pair. */
  async requestUpload(): Promise<UploadUrls> {
    const body = record(await this.call("/upload"));
    const uploadUrl = body?.uploadUrl;
    const downloadUrl = body?.downloadUrl;
    if (typeof uploadUrl !== "string" || typeof downloadUrl !== "string") {
      throw new MusicAiError("GET /upload did not return uploadUrl and downloadUrl", 200, JSON.stringify(body));
    }
    return { uploadUrl, downloadUrl };
  }

  /** `PUT <uploadUrl>` with the bytes only: the signed URL carries the permission. */
  async putBytes(uploadUrl: string, contentType: string, bytes: Uint8Array): Promise<void> {
    const response = await this.fetchImpl(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: bytes,
    });
    if (!response.ok) {
      throw new MusicAiError(
        `Uploading to the signed URL returned HTTP ${response.status}`,
        response.status,
        await response.text(),
      );
    }
  }

  /** Upload a local file, returning the `downloadUrl` to use as an input. */
  async uploadFile(bytes: Uint8Array, contentType: string): Promise<string> {
    const urls = await this.requestUpload();
    await this.putBytes(urls.uploadUrl, contentType, bytes);
    return urls.downloadUrl;
  }

  /** `POST /job` — the response is only `{ id }`. */
  async createJob(input: CreateJobInput): Promise<string> {
    const body = {
      name: input.name,
      workflow: input.workflow,
      params: input.params,
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    };
    const response = record(await this.call("/job", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
    const id = response?.id;
    if (typeof id !== "string") {
      throw new MusicAiError(
        `POST /job did not return an id for workflow "${input.workflow}" with params ${JSON.stringify(input.params)}`,
        200,
        JSON.stringify(response),
      );
    }
    return id;
  }

  /** `GET /job/:id` — the full job, results included. */
  async getJob(id: string): Promise<Job> {
    return toJob(await this.call(`/job/${encodeURIComponent(id)}`));
  }

  /** `GET /job/:id/status` — only `{id, status}`; the documented poll endpoint. */
  async jobStatus(id: string): Promise<JobStatus> {
    const body = record(await this.call(`/job/${encodeURIComponent(id)}/status`));
    const status = body?.status;
    if (!isJobStatus(status)) {
      throw new MusicAiError(
        `GET /job/${id}/status did not return one of QUEUED/STARTED/SUCCEEDED/FAILED`,
        200,
        JSON.stringify(body),
      );
    }
    return status;
  }

  /**
   * Poll the status endpoint until SUCCEEDED or FAILED, then read the full job.
   * Docs show ten-second polling and document no timeout; this one is ours.
   */
  async waitForJob(id: string, limits: PollLimits = {}): Promise<Job> {
    const intervalMs = limits.intervalMs ?? 5000;
    const timeoutMs = limits.timeoutMs ?? 15 * 60 * 1000;
    let waited = 0;
    while (true) {
      const status = await this.jobStatus(id);
      if (status === "SUCCEEDED" || status === "FAILED") {
        const job = await this.getJob(id);
        if (job.status === "FAILED") throw new JobFailedError(job);
        return job;
      }
      if (waited >= timeoutMs) throw new JobTimeoutError(id, status, waited);
      await this.sleep(intervalMs);
      waited += intervalMs;
    }
  }

  /** `GET /workflow` — the only way to learn the slugs a key may use. */
  async listWorkflows(): Promise<{ slug: string; name: string }[]> {
    const body = await this.call("/workflow");
    const list = Array.isArray(body) ? body : (record(body)?.workflows ?? []);
    if (!Array.isArray(list)) {
      throw new MusicAiError(
        "GET /workflow returned neither an array nor { workflows: [] }; its schema is undocumented",
        200,
        JSON.stringify(body),
      );
    }
    return list.flatMap((item) => {
      const entry = record(item);
      const slug = entry?.slug;
      if (typeof slug !== "string") return [];
      return [{ slug, name: typeof entry?.name === "string" ? entry.name : slug }];
    });
  }

  /** Result URLs are presigned storage links; no API key is sent to them. */
  async fetchBytes(url: string): Promise<Uint8Array> {
    const response = await this.fetchImpl(url);
    if (!response.ok) {
      throw new MusicAiError(
        `Downloading ${url} returned HTTP ${response.status}`,
        response.status,
        await response.text(),
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  }
}
