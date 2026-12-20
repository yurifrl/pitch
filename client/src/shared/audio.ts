/**
 * The shared package's audio half, as the client uses it: the microphone
 * chain, the live scorer, the delay rig's maths and the synth behind the demo
 * voice. Re-exported from one place, so the relative path out of `client/` is
 * written once.
 *
 * The test signals (`shared/src/audio/signals.ts`) are not here on purpose: a
 * screen importing this file would pull them into the bundle. The tests that
 * want them reach for that file directly.
 */
export { MicFrames } from "../../../shared/src/audio/capture";
export { PitchDetector, frameSizeFor } from "../../../shared/src/audio/detector";
export { PitchSmoother } from "../../../shared/src/audio/smoother";
export {
  GREEN_CENTS,
  SingingScorer,
  colourFor,
  type Colour,
  type Judgement,
  type PhraseResult,
} from "../../../shared/src/audio/score";
export {
  DELAY_CLICKS,
  MAX_SPREAD_MS,
  clickTrain,
  findDelay,
  type ClickTrain,
  type DelayResult,
} from "../../../shared/src/audio/delay";
export { contour, mix, voiceStream, whiteNoise } from "../../../shared/src/audio/synth";
