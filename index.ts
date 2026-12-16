/**
 * The domain of the pitch plan, as a library: the chart, the timing, and the
 * pitch client. Nothing here knows about a command line — the scripts are the
 * command layer and import these modules directly, so this surface stays what a
 * server can depend on.
 */

export { buildSongChart } from "./chart/build";
export type { BuildChartInput } from "./chart/build";
export { CLICK_SAMPLE_RATE, clickSamples } from "./chart/clicks";
export { GUIDE_SAMPLE_RATE, guideSamples } from "./chart/guide";
export { DEFAULT_SECONDS, excerptWindow, sliceChart, sliceFrames } from "./chart/excerpt";
export type { ExcerptOptions, ExcerptWindow } from "./chart/excerpt";
export { axisOf, isUnsure, layoutPhrase, pitchPolylines } from "./chart/layout";
// The layout's own types are the screen's business and move with it; this
// surface carries the chart and the timing documents, which are stable.
export { hzToMidi, median, midiToHz, midiToNoteName } from "./chart/pitch";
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
export { shapeWord, splitSyllables, syllableSpans } from "./timing/syllables";
export type { SyllableSpan, WordShape } from "./timing/syllables";
export { audioName, flattenPhrases, readAudio, readTimedLyrics } from "./timing/types";
export { AUDIO_FIELD, ServiceError } from "./service/client";
export type { ServiceClientOptions } from "./service/client";
export { SECRET_HEADER, framesOf, pitchClient, PitchError, readAnswer, readHealth } from "./pitch/client";
export type { PitchAnswer, PitchClient, PitchClientOptions, PitchHealth } from "./pitch/client";
export { PianoError, pianoClient, readPiano, readPianoHealth } from "./piano/client";
export type { PianoClient, PianoClientOptions, PianoHealth } from "./piano/client";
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
