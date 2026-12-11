/**
 * What a run costs, before spending it.
 *
 * OpenRouter reports `usage.cost` per request, which is a reading, not an
 * estimate; ElevenLabs returns no money field at all, so its number can only be
 * computed from the published rate. Everything here is that second kind: an
 * estimate from a published price and the length of the audio, and the report
 * says which of the two it is showing.
 *
 * The OpenRouter prices were read on 2026-12-11 from the per-model endpoint list
 * (`https://openrouter.ai/api/v1/models/<model>/endpoints`), where `pricing.prompt`
 * is dollars per second of audio. The cheapest endpoint is the one kept. Two
 * Azure entries (`microsoft/mai-transcribe-2*`, `microsoft/azure-llm-speech`)
 * come back at 0.1 and 0.36, two orders of magnitude above every other row and
 * inconsistent with Azure's own hourly rate, so they are left out rather than
 * shown to the owner as though they were per-second figures.
 *
 * Cross-checks that the unit really is seconds: OpenAI's Whisper is $0.006 per
 * minute, and `openai/whisper-1` here is $0.0001; ElevenLabs Scribe is $0.22 per
 * hour, and `elevenlabs/scribe-v2` here is $0.0000611.
 */

/** ElevenLabs bills forced alignment "at the same rate as Speech to Text". */
export const ELEVENLABS_USD_PER_HOUR = 0.2;

/** One OpenRouter model that returns word timestamps, and what it charges. */
export interface ModelPrice {
  id: string;
  usdPerSecond: number;
  /** The provider whose endpoint that price is. */
  provider: string;
}

/** Cheapest endpoint per word-timestamp model, dearer first is not needed here. */
export const WORD_MODEL_PRICES: readonly ModelPrice[] = [
  { id: "nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b", usdPerSecond: 0.000003325, provider: "Morph" },
  { id: "openai/whisper-large-v3-turbo", usdPerSecond: 0.00000333, provider: "DeepInfra" },
  { id: "qwen/qwen3-asr-0.6b", usdPerSecond: 0.00000333, provider: "DeepInfra" },
  { id: "openai/whisper-large-v3", usdPerSecond: 0.0000075, provider: "DeepInfra" },
  { id: "qwen/qwen3-asr-1.7b", usdPerSecond: 0.0000075, provider: "DeepInfra" },
  { id: "cohere/transcribe-2-nano", usdPerSecond: 0.00000833, provider: "Cohere" },
  { id: "nvidia/nemotron-3.5-transcribe", usdPerSecond: 0.0000166625, provider: "Morph" },
  { id: "moondream/parakeet-ultra", usdPerSecond: 0.0000166667, provider: "PrimeIntellect" },
  { id: "nvidia/parakeet-tdt-0.6b-v3", usdPerSecond: 0.0000166667, provider: "PrimeIntellect" },
  { id: "cohere/transcribe-2", usdPerSecond: 0.000025, provider: "Cohere" },
  { id: "x-ai/grok-stt-2.0", usdPerSecond: 0.0000277777778, provider: "xAI" },
  { id: "mistralai/voxtral-mini-transcribe", usdPerSecond: 0.00005, provider: "Mistral" },
  { id: "mistralai/voxtral-mini-transcribe-3-0", usdPerSecond: 0.0000583333, provider: "Mistral" },
  { id: "elevenlabs/scribe-v2", usdPerSecond: 0.0000611111, provider: "ElevenLabs" },
  { id: "mistralai/voxtral-small-transcribe-3-0", usdPerSecond: 0.0000666667, provider: "Mistral" },
  { id: "assemblyai/universal-3-5-pro", usdPerSecond: 0.0000833333, provider: "AssemblyAI" },
  { id: "assemblyai/universal-3-6-pro", usdPerSecond: 0.0000833333, provider: "AssemblyAI" },
  { id: "openai/whisper-1", usdPerSecond: 0.0001, provider: "OpenAI" },
];

/** A price and the sentence that says where it came from. */
export interface CostEstimate {
  usd: number;
  note: string;
}

/** ElevenLabs: a published hourly rate, so the audio's length alone decides. */
export function elevenLabsCost(durationSeconds: number): CostEstimate {
  return {
    usd: (ELEVENLABS_USD_PER_HOUR / 3600) * durationSeconds,
    note:
      `estimate: $${ELEVENLABS_USD_PER_HOUR.toFixed(2)}/hour of audio x ${durationSeconds.toFixed(1)} s; ` +
      "forced alignment has no price of its own, the docs say it bills at the speech-to-text rate",
  };
}

/**
 * OpenRouter: a price per second for a model in the table, or null for a model
 * it does not know — a made-up number would be worse than none.
 */
export function openRouterCost(durationSeconds: number, model: string): CostEstimate | null {
  const price = WORD_MODEL_PRICES.find((entry) => entry.id === model);
  if (price === undefined) return null;
  return {
    usd: price.usdPerSecond * durationSeconds,
    note: `estimate: ${price.provider}'s $${price.usdPerSecond.toFixed(7)}/second of audio x ${durationSeconds.toFixed(1)} s`,
  };
}
