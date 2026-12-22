/**
 * The one OpenRouter chat-completions transport: bearer key, JSON body, cost
 * from `usage.cost`, and the provider's own failures kept apart from transport
 * failures so callers can decide whether a retry makes sense.
 */

import { numberField, record, stringField } from "../timing/json";
import type { FetchLike } from "../timing/types";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
export const OPENROUTER_MODEL = "openai/gpt-6.3-astra";

export type OpenRouterErrorKind = "http" | "invalid" | "provider" | "network";

export class OpenRouterError extends Error {
  readonly kind: OpenRouterErrorKind;
  readonly status: number | null;
  readonly detail: string | null;

  constructor(kind: OpenRouterErrorKind, message: string, status: number | null = null, detail: string | null = null) {
    super(message);
    this.name = "OpenRouterError";
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
}

export interface OpenRouterChatOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly url?: string;
  readonly messages: readonly unknown[];
  readonly responseFormat?: unknown;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
  readonly fetch: FetchLike;
}

export interface OpenRouterChatResult {
  readonly content: string;
  readonly costUsd: number | null;
  readonly raw: unknown;
}

function clip(body: string): string {
  return body.length > 2000 ? `${body.slice(0, 2000)}…` : body;
}

export async function openRouterChat(options: OpenRouterChatOptions): Promise<OpenRouterChatResult> {
  const url = options.url ?? OPENROUTER_URL;
  const model = options.model ?? OPENROUTER_MODEL;
  const body: Record<string, unknown> = {
    model,
    messages: options.messages,
    ...(options.responseFormat === undefined ? {} : { response_format: options.responseFormat }),
    ...(options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens }),
  };
  let response: Response;
  try {
    response = await options.fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new OpenRouterError("network", error instanceof Error ? error.message : String(error));
  }
  const text = await response.text();
  if (!response.ok) {
    throw new OpenRouterError("http", `HTTP ${response.status} ${response.statusText}`, response.status, clip(text));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new OpenRouterError("invalid", "response is not JSON", null, clip(text));
  }
  const answer = record(raw);
  // A failure inside a 200: the provider refused or broke after OpenRouter accepted the call.
  const failure = record(answer?.["error"]);
  if (failure !== null) {
    throw new OpenRouterError(
      "provider",
      stringField(failure, ["message"]) ?? "the model failed",
      numberField(failure, ["code"]),
      clip(text),
    );
  }
  const message = record(record(Array.isArray(answer?.["choices"]) ? answer["choices"][0] : undefined)?.["message"]);
  const content = stringField(message, ["content"]);
  if (content === null) throw new OpenRouterError("invalid", "the model gave no answer", null, clip(text));
  return { content, costUsd: numberField(record(answer?.["usage"]), ["cost"]), raw };
}
