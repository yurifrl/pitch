/**
 * The shared package's chart half, as the client uses it: the song's shape,
 * the note maths, the stage's geometry and the editor's operations.
 * Re-exported from one place, so the relative path out of `client/` is written
 * once.
 */
export type { ChartNote, ChartPhrase, ChartSyllable, PitchFrame, SongChart } from "../../../shared/src/chart/types";
export { centsOff, foldToOctaveOf, midiToHz, midiToNoteName, noteParts } from "../../../shared/src/chart/pitch";
export { estimateTextWidth } from "../../../shared/src/chart/measure";
export {
  STAGE,
  MARKER_FONT,
  MARKER_GAP,
  isUnsure,
  layoutPhrase,
  lineWords,
  phraseMarks,
  pitchPolylines,
  rowY,
  screenWords,
  songRows,
  syllableLine,
  timeToX,
  type SyllableLine,
  type MeasureText,
  type PhraseLayout,
  type Screen,
  type ScreenSyllable,
  type Stage,
} from "../../../shared/src/chart/layout";
export {
  assertValidChart,
  canEdit,
  canUndo,
  chartProblems,
  needsLook,
  nextUnsure,
  noteLabel,
  record,
  startHistory,
  undo,
  unsureCount,
  type EditOp,
  type History,
  type SyllableAt,
} from "../../../shared/src/chart/edit";
