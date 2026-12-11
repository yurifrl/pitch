/**
 * What a run costs, before spending it.
 *
 * ElevenLabs returns no money field at all, so its number can only be computed
 * from the published rate: an estimate from a price and the length of the
 * audio, and the report says that rather than passing it off as a reading.
 */

/** ElevenLabs bills forced alignment "at the same rate as Speech to Text". */
export const ELEVENLABS_USD_PER_HOUR = 0.2;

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
