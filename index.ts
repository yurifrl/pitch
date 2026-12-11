/**
 * Step 0 of the pitch plan, as a library.
 *
 * `scripts/timing-test.ts` is the command; everything it uses is exported here
 * so the server can import the same pieces later without reaching into scripts.
 */

export { buildSongChart } from "./chart/build";
export type { BuildChartInput } from "./chart/build";
export { CLICK_SAMPLE_RATE, clickSamples } from "./chart/clicks";
export { GUIDE_SAMPLE_RATE, guideSamples } from "./chart/guide";
export { DEFAULT_SECONDS, excerptWindow, sliceChart, sliceFrames } from "./chart/excerpt";
export type { ExcerptOptions, ExcerptWindow } from "./chart/excerpt";
export { axisOf, isUnsure, layoutPhrase, pitchPolylines } from "./chart/layout";
export type {
  LayoutBox,
  LayoutNote,
  LayoutOptions,
  LayoutRow,
  LayoutSyllable,
  MeasureText,
  PhraseLayout,
} from "./chart/layout";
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
export { UNSURE_CONFIDENCE } from "./chart/types";
export {
  ELEVENLABS_URL,
  alignmentOf,
  elevenLabsTimer,
  elevenLabsTiming,
  readElevenLabsResponse,
  savedElevenLabs,
} from "./timing/elevenlabs";
export type { ElevenLabsAlignment, SavedElevenLabs } from "./timing/elevenlabs";
export { TimingError } from "./timing/errors";
export { LOW_CONFIDENCE, lyricWords, timeLyrics } from "./timing/lyrics";
export type { LyricWord, TimeLyricsOptions } from "./timing/lyrics";
export { ELEVENLABS_USD_PER_HOUR, elevenLabsCost } from "./timing/prices";
export type { CostEstimate } from "./timing/prices";
export { charactersByWord, shapeWord, splitSyllables, syllableSpans } from "./timing/syllables";
export type { SyllableSpan, WordShape } from "./timing/syllables";
export { audioName, flattenPhrases, readAudio, readTimedLyrics } from "./timing/types";
export { AUDIO_FIELD, SECRET_HEADER, framesOf, pitchClient, PitchError, readAnswer, readHealth } from "./pitch/client";
export type { PitchAnswer, PitchClient, PitchClientOptions, PitchHealth } from "./pitch/client";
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
export { SERVICE, describeError, first, parseFlags, parseRunOptions, required, runSurvey } from "./scripts/cli";
export type { RunOptions, SurveyOptions, SurveyResult } from "./scripts/cli";
export { renderReport } from "./scripts/report";
export type { ReportInput, StageTiming } from "./scripts/report";
export { UsageError } from "./scripts/errors";
export { encodeWav, writeWav } from "./scripts/wav";
export { parsePitchOptions, renderPitchReport, runPitch } from "./scripts/pitch-run";
export type { PitchReportInput, PitchRun, PitchRunOptions, RunPitchOptions } from "./scripts/pitch-run";
export { lineWords, parsePreviewOptions, renderPreviewReport, runPreview } from "./scripts/preview-run";
export type { PreviewAnswer, PreviewOptions, PreviewRun } from "./scripts/preview-run";
export { renderPreview } from "./scripts/preview-page";
export type { PreviewPage, PreviewPhrase } from "./scripts/preview-page";
