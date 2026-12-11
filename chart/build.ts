import { hzToMidi, median } from "./pitch";
import type {
  AlignedUnit,
  ChartNote,
  ChartPhrase,
  ChartProviderInfo,
  ChartSource,
  ChartSyllable,
  PitchFrame,
  SongChart,
} from "./types";

/** Tuning for turning a pitch track into notes. Defaults suit 30-100 Hz trackers. */
export interface BuildOptions {
  /** A second note must last at least this long (seconds). */
  minSplitSeconds?: number;
  /** ...and sit at least this many semitones from the first. */
  minSplitSemitones?: number;
  /** A frame counts as on-note when within this many semitones of the median. */
  onNoteSemitones?: number;
}

const DEFAULTS: Required<BuildOptions> = {
  minSplitSeconds: 0.08,
  minSplitSemitones: 1,
  onNoteSemitones: 0.5,
};

export interface BuildChartInput {
  source: ChartSource;
  language: string;
  provider: ChartProviderInfo;
  /** Aligned units in singing order. A change of `line` begins a new phrase. */
  syllables: readonly AlignedUnit[];
  /** Pitch frames covering the audio, in any order; sorted here. */
  frames: readonly PitchFrame[];
}

interface Segment {
  midi: number;
  /** Fractional median, kept for octave folding and confidence. */
  center: number;
  start: number;
  end: number;
}

interface BuiltSyllable {
  unit: AlignedUnit;
  segments: Segment[];
  center: number | null;
  confidence: number;
}

/** Share of `midis` within `tolerance` semitones of `center`. */
function purity(midis: readonly number[], center: number, tolerance: number): number {
  if (midis.length === 0) return 0;
  let hits = 0;
  for (const midi of midis) {
    if (Math.abs(midi - center) <= tolerance) hits++;
  }
  return hits / midis.length;
}

/**
 * Pick one note or two for a syllable's voiced frames.
 * A split is accepted only when both halves are long enough, each internally
 * steady, and separated by at least `minSplitSemitones`.
 */
function segment(
  voiced: readonly { time: number; midi: number }[],
  window: { start: number; end: number },
  step: number,
  options: Required<BuildOptions>,
): Segment[] {
  const single = (): Segment[] => {
    if (voiced.length === 0) return [];
    const center = median(voiced.map((v) => v.midi));
    return [{ midi: Math.round(center), center, start: window.start, end: window.end }];
  };

  const minFrames = Math.max(2, Math.ceil(options.minSplitSeconds / step));
  if (voiced.length < minFrames * 2) return single();

  let best: { at: number; score: number } | null = null;
  for (let at = minFrames; at <= voiced.length - minFrames; at++) {
    const left = voiced.slice(0, at);
    const right = voiced.slice(at);
    const leftSpan = left[left.length - 1]!.time - left[0]!.time;
    const rightSpan = right[right.length - 1]!.time - right[0]!.time;
    if (leftSpan < options.minSplitSeconds || rightSpan < options.minSplitSeconds) continue;

    const leftCenter = median(left.map((v) => v.midi));
    const rightCenter = median(right.map((v) => v.midi));
    const gap = Math.abs(rightCenter - leftCenter);
    if (gap < options.minSplitSemitones) continue;

    const steady = Math.min(
      purity(left.map((v) => v.midi), leftCenter, options.onNoteSemitones),
      purity(right.map((v) => v.midi), rightCenter, options.onNoteSemitones),
    );
    if (steady < 0.6) continue;

    const score = gap * steady;
    if (!best || score > best.score) best = { at, score };
  }

  if (!best) return single();

  const boundary = (voiced[best.at - 1]!.time + voiced[best.at]!.time) / 2;
  const left = voiced.slice(0, best.at);
  const right = voiced.slice(best.at);
  const leftCenter = median(left.map((v) => v.midi));
  const rightCenter = median(right.map((v) => v.midi));
  return [
    { midi: Math.round(leftCenter), center: leftCenter, start: window.start, end: boundary },
    { midi: Math.round(rightCenter), center: rightCenter, start: boundary, end: window.end },
  ];
}

/**
 * Shift a syllable by an octave when both of its neighbours sit an octave away
 * on the same side. A lone neighbour cannot tell a tracker error from a real
 * octave leap, so folding needs the agreement of two.
 */
function foldOctave(segments: Segment[], references: readonly number[]): Segment[] {
  if (segments.length === 0 || references.length !== 2) return segments;
  const center = median(segments.map((s) => s.center));
  const [previous, next] = references as [number, number];
  const direction = Math.sign(previous - center);
  const octaveAway = references.every((ref) => Math.abs(Math.abs(ref - center) - 12) <= 2);
  if (!octaveAway || Math.sign(next - center) !== direction) return segments;

  const shift = direction * 12;
  return segments.map((s) => ({ ...s, center: s.center + shift, midi: s.midi + shift }));
}

/** The first pitched syllable before or after `from`, its center. */
function neighbourCenter(items: readonly BuiltSyllable[], from: number, direction: 1 | -1): number | null {
  for (let j = from + direction; j >= 0 && j < items.length; j += direction) {
    const center = items[j]!.center;
    if (center !== null) return center;
  }
  return null;
}

/** Turn aligned syllables plus a pitch track into a SongChart v1. */
export function buildSongChart(input: BuildChartInput, options: BuildOptions = {}): SongChart {
  const opts = { ...DEFAULTS, ...options };
  const frames = [...input.frames].sort((a, b) => a.time - b.time);

  let step = 0.01;
  if (frames.length > 1) {
    const gaps: number[] = [];
    for (let i = 1; i < frames.length; i++) gaps.push(frames[i]!.time - frames[i - 1]!.time);
    step = median(gaps) || 0.01;
  }

  const built: BuiltSyllable[] = input.syllables.map((unit) => {
    const window = { start: unit.start, end: unit.end };
    const inWindow = frames.filter((f) => f.time >= unit.start && f.time < unit.end);
    const voiced = inWindow
      .map((frame) => ({ time: frame.time, midi: hzToMidi(frame.hz) }))
      .filter((v): v is { time: number; midi: number } => v.midi !== null);

    const segments = segment(voiced, window, step, opts);
    const midis = voiced.map((v) => v.midi);
    const coverage = inWindow.length === 0 ? 0 : midis.length / inWindow.length;
    const onNote = midis.length === 0
      ? 0
      : midis.filter((midi) => segments.some((s) => Math.abs(midi - s.center) <= opts.onNoteSemitones))
        .length / midis.length;

    return {
      unit,
      segments,
      center: midis.length === 0 ? null : median(midis),
      confidence: Math.round(coverage * onNote * (unit.confidence ?? 1) * 100) / 100,
    };
  });

  // Octave folding, in order, so a corrected syllable guides the next one.
  for (let i = 0; i < built.length; i++) {
    const item = built[i]!;
    if (item.center === null) continue;
    const references = [neighbourCenter(built, i, -1), neighbourCenter(built, i, 1)].filter(
      (center): center is number => center !== null,
    );
    const folded = foldOctave(item.segments, references);
    if (folded === item.segments) continue;
    item.segments = folded;
    item.center = median(folded.map((s) => s.center));
  }

  const phrases: ChartPhrase[] = [];
  let phraseLine: number | null = null;
  for (const item of built) {
    const notes: ChartNote[] = [];
    for (const s of item.segments) {
      const previous = notes[notes.length - 1];
      if (previous && previous.midi === s.midi) previous.end = s.end;
      else notes.push({ midi: s.midi, start: s.start, end: s.end });
    }

    const syllable: ChartSyllable = {
      text: item.unit.text,
      start: item.unit.start,
      end: item.unit.end,
      notes,
      confidence: item.confidence,
      kind: "sung",
      edited: false,
    };

    const current = phrases[phrases.length - 1];
    if (current && phraseLine === item.unit.line) {
      current.syllables.push(syllable);
      current.end = syllable.end;
    } else {
      phrases.push({ start: syllable.start, end: syllable.end, line: item.unit.line, syllables: [syllable] });
      phraseLine = item.unit.line;
    }
  }

  return {
    version: 1,
    source: input.source,
    language: input.language,
    provider: input.provider,
    phrases,
  };
}
