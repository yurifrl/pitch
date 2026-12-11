/**
 * Step 0 of the pitch plan, as a library.
 *
 * `scripts/service-test.ts` is the command; everything it uses is exported here
 * so the app can import the same pieces later without reaching into scripts.
 */

export { buildSongChart } from "./chart/build";
export type { BuildChartInput, BuildOptions } from "./chart/build";
export { hzToMidi, median, midiToNoteName, midiToHz, noteNameToMidi } from "./chart/pitch";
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
export { JobFailedError, JobTimeoutError, MUSIC_AI_BASE_URL, MusicAiClient, MusicAiError } from "./providers/musicai";
export type { FetchLike, Job, JobErrorInfo, JobStatus, PollLimits, UploadUrls } from "./providers/musicai";
export { UnrecognizedOutputError, parseAlignmentOutput, parsePitchOutput } from "./providers/normalize";
export {
  describeError,
  first,
  parseFlags,
  parseParams,
  renderFolder,
  required,
  runSurvey,
  UsageError,
} from "./scripts/cli";
export type { RenderOptions, SurveyOptions, SurveyResult } from "./scripts/cli";
export { PUBLISHED_RATES, estimateCost, parseRate } from "./scripts/cost";
export type { Rate } from "./scripts/cost";
export { LOW_CONFIDENCE, renderReport } from "./scripts/report";
export type { ReportInput, StageTiming } from "./scripts/report";
