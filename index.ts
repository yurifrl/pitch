/**
 * Step 0 of the pitch plan, as a library.
 *
 * `scripts/timing-test.ts` is the command; everything it uses is exported here
 * so the server can import the same pieces later without reaching into scripts.
 */

export { buildSongChart } from "./chart/build";
export type { BuildChartInput, BuildOptions } from "./chart/build";
export { CLICK_SAMPLE_RATE, clickSamples } from "./chart/clicks";
export { GUIDE_SAMPLE_RATE, guideSamples } from "./chart/guide";
export { hzToMidi, median, midiToHz, midiToNoteName, noteNameToMidi } from "./chart/pitch";
export type {
  AlignedUnit,
  ChartNote,
  ChartPhrase,
  ChartProviderInfo,
  ChartSource,
  ChartSyllable,
  PitchFrame,
  SongChart,
} from "./chart/types";
export {
  MAX_PIECE_BYTES,
  OPENROUTER_URL,
  DEFAULT_MODEL,
  openRouterTimer,
  openRouterTiming,
  readOpenRouterResponse,
  savedOpenRouter,
} from "./timing/openrouter";
export type { OpenRouterOptions, PieceAudio, PieceCutter, PieceResponse, SavedOpenRouter } from "./timing/openrouter";
export {
  ELEVENLABS_URL,
  alignmentOf,
  elevenLabsTimer,
  elevenLabsTiming,
  readElevenLabsResponse,
  savedElevenLabs,
} from "./timing/elevenlabs";
export type { ElevenLabsAlignment, SavedElevenLabs } from "./timing/elevenlabs";
export { OVERLAP_SECONDS, PIECE_SECONDS, mergeChunkWords, planChunks } from "./timing/chunks";
export type { Chunk, ChunkWords } from "./timing/chunks";
export { TimingError } from "./timing/errors";
export { LOW_CONFIDENCE, lyricWords, timeLyrics } from "./timing/lyrics";
export type { LyricWord, TimeLyricsOptions } from "./timing/lyrics";
export { matchWords } from "./timing/match";
export type { WordMatch } from "./timing/match";
export { ELEVENLABS_USD_PER_HOUR, WORD_MODEL_PRICES, elevenLabsCost, openRouterCost } from "./timing/prices";
export type { CostEstimate } from "./timing/prices";
export { charactersByWord, shapeWord, splitSyllables, syllableSpans } from "./timing/syllables";
export type { SyllableSpan, WordShape } from "./timing/syllables";
export { audioName, flattenPhrases, readAudio } from "./timing/types";
export type {
  AudioInput,
  FetchLike,
  TimedCharacter,
  LyricTimer,
  TimedLyrics,
  TimedPhrase,
  TimedSyllable,
  TimedWord,
  TimerInput,
  TimingResult,
} from "./timing/types";
export { SERVICES, describeError, first, parseFlags, parseRunOptions, required, runSurvey } from "./scripts/cli";
export type {
  RunOptions,
  ServiceName,
  SurveyOptions,
  SurveyResult,
} from "./scripts/cli";
export { renderReport } from "./scripts/report";
export type { ReportInput, StageTiming } from "./scripts/report";
export { UsageError } from "./scripts/errors";
export { encodeWav, writeWav } from "./scripts/wav";
