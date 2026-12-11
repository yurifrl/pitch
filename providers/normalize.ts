/**
 * Turn Music.ai module outputs into the shapes the chart builder wants.
 *
 * Music.ai documents every module output as `Type string` — "a URL to an output
 * file" — and publishes no schema for the file's contents
 * (https://music.ai/docs/modules/lyrics-and-speech-alignment/ ,
 *  https://music.ai/docs/modules/vocal-pitch-tracker/).
 * So the parsers here are shape-tolerant: they accept the column names the
 * modules' own Input tables use (time, frequency, note) as well as the obvious
 * variants, for both JSON and CSV. Whatever they cannot recognise raises
 * `UnrecognizedOutputError` carrying the first 400 characters, so the owner can
 * see the real file and extend this module.
 */

import { midiToHz, noteNameToMidi } from "../chart/pitch";
import type { AlignedUnit, PitchFrame } from "../chart/types";
import { arrayField, numberField, record, stringField } from "./json";

/** How deep a published-output wrapper may nest before the search gives up. */
const DEPTH = 4;
/** The module output did not look like alignment data; `preview` is verbatim. */
export class UnrecognizedOutputError extends Error {
  constructor(message: string, readonly preview: string) {
    super(`${message}. First 400 bytes: ${preview}`);
    this.name = "UnrecognizedOutputError";
  }
}

const UNIT_TEXT = ["syllable", "syllables", "word", "text", "lyric", "token", "value", "label"];
const UNIT_START = ["start", "startTime", "start_time", "start_sec", "begin", "offset", "from"];
const UNIT_END = ["end", "endTime", "end_time", "end_sec", "finish", "to"];
const UNIT_LINE = ["line", "lineIndex", "line_index", "verse", "phrase"];
const UNIT_CONF = ["confidence", "score", "probability", "prob", "conf"];

const FRAME_TIME = ["time", "timestamp", "t", "start", "startTime", "start_time"];
const FRAME_HZ = ["frequency", "freq", "hz", "pitch", "pitchHz", "pitch_hz", "f0"];
const FRAME_CONF = ["confidence", "prob", "probability", "score", "voiced", "conf"];

const preview = (raw: string) => raw.slice(0, 400);

/** Split a CSV line; quoted cells are kept together. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (const character of line) {
    if (character === '"') quoted = !quoted;
    else if (character === "," && !quoted) {
      cells.push(current.trim());
      current = "";
    } else current += character;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Rows of a CSV whose header names one column from each list; null otherwise.
 * Columns are keyed by position, plus `extra` for the optional last column —
 * a tracker may or may not print a confidence beside each value.
 */
function csvRows(
  raw: string,
  columns: readonly (readonly string[])[],
  optional: readonly string[] = [],
): Record<string, string>[] | null {
  const lines = raw.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length < 2) return null;
  const normalized = (cell: string) => cell.toLowerCase().replace(/[^a-z0-9]/g, "");
  const header = splitCsvLine(lines[0]!).map(normalized);
  const column = (names: readonly string[]) => header.findIndex((cell) => names.some((name) => cell === normalized(name)));
  const indexes = columns.map(column);
  if (indexes.some((index) => index < 0)) return null;
  const extra = optional.length === 0 ? -1 : column(optional);
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const row = Object.fromEntries(indexes.map((index, at) => [String(at), cells[index] ?? ""]));
    if (extra >= 0) row["extra"] = cells[extra] ?? "";
    return row;
  });
}

/** Units the provider states directly, without line numbers. */
function unitsFromValue(value: unknown): AlignedUnit[] | null {
  const entries = Array.isArray(value) ? value : null;
  if (!entries) return null;
  const units: AlignedUnit[] = [];
  for (const entry of entries) {
    const body = record(entry);
    if (!body) continue;
    const start = numberField(body, UNIT_START);
    const end = numberField(body, UNIT_END);
    const nested = arrayField(body, ["syllables", "tokens", "parts"]);
    if (nested) {
      const children = unitsFromValue(nested);
      if (children && children.length > 0) {
        units.push(...children);
        continue;
      }
    }
    const text = stringField(body, UNIT_TEXT) ?? "";
    if (start === null || end === null || text === "") continue;
    const line = numberField(body, UNIT_LINE);
    const confidence = numberField(body, UNIT_CONF);
    units.push({
      text,
      start,
      end,
      line: line === null ? 0 : Math.trunc(line),
      ...(confidence === null ? {} : { confidence: Math.min(1, Math.max(0, confidence)) }),
    });
  }
  return units.length > 0 ? units : null;
}

/**
 * Find the unit array anywhere in a response whose wrapper names are
 * unpublished: any object reachable in `depth` steps that holds an array the
 * unit reader can use. Unknown wrappers cost nothing; guessing keys would.
 */
function locateUnits(value: unknown, depth = DEPTH): AlignedUnit[] | null {
  const direct = unitsFromValue(value);
  if (direct) return direct;
  if (depth === 0) return null;
  const body = record(value);
  if (!body) return null;
  for (const field of Object.values(body)) {
    const found = locateUnits(field, depth - 1);
    if (found) return found;
  }
  return null;
}

/**
 * Number a line per unit from the lyric text the caller sent: walk the lyrics'
 * non-space characters in order, so a provider that splits words into syllables
 * still maps onto the original lines.
 */
function numberLines(units: AlignedUnit[], lyricLines: readonly string[]): AlignedUnit[] {
  const lengths = lyricLines.map((line) => line.replace(/\s/g, "").length);
  if (lengths.every((length) => length === 0)) return units;
  const starts: number[] = [];
  let total = 0;
  for (const length of lengths) {
    starts.push(total);
    total += length;
  }
  const lineAt = (position: number) => {
    for (let index = lengths.length - 1; index >= 0; index -= 1) {
      if (lengths[index]! > 0 && position >= starts[index]!) return index;
    }
    return 0;
  };
  let cursor = 0;
  return units.map((unit) => {
    const length = unit.text.replace(/\s/g, "").length;
    const line = lineAt(Math.min(cursor, Math.max(0, total - 1)));
    cursor += length;
    return { ...unit, line };
  });
}

/** Read the alignment module's output file. `lyricLines` improves line numbering. */
export function parseAlignmentOutput(raw: string, lyricLines: readonly string[] = []): AlignedUnit[] {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (parsed !== null) {
    const units = locateUnits(parsed);
    if (units) return lyricLines.length > 0 ? numberLines(units, lyricLines) : units;
  }

  const rows = csvRows(raw, [UNIT_TEXT, UNIT_START, UNIT_END], UNIT_CONF);
  if (rows) {
    const units: AlignedUnit[] = [];
    for (const row of rows) {
      const text = row["0"] ?? "";
      const start = Number(row["1"]);
      const end = Number(row["2"]);
      if (text === "" || !Number.isFinite(start) || !Number.isFinite(end)) continue;
      const confidence = Number(row["extra"]);
      units.push({
        text,
        start,
        end,
        line: 0,
        ...(row["extra"] && Number.isFinite(confidence)
          ? { confidence: Math.min(1, Math.max(0, confidence)) }
          : {}),
      });
    }
    if (units.length > 0) return lyricLines.length > 0 ? numberLines(units, lyricLines) : units;
  }

  throw new UnrecognizedOutputError(
    "Alignment output is neither JSON units nor CSV with text,start,end columns",
    preview(raw),
  );
}

/**
 * Frame-level tracker output: one `{time, frequency}` row per frame.
 *
 * Both columns must exist on the row, otherwise a syllable table — which also
 * carries a `start` field — would be mistaken for a track of silent frames.
 */
function framesFromRows(rows: readonly unknown[]): PitchFrame[] | null {
  const first = record(rows[0]);
  if (!first) return null;
  const timeKey = FRAME_TIME.find((name) => name in first);
  const hzKey = FRAME_HZ.find((name) => name in first);
  if (timeKey === undefined || hzKey === undefined) return null;
  const frames: PitchFrame[] = [];
  for (const row of rows) {
    const body = record(row);
    if (!body) continue;
    const time = Number(body[timeKey]);
    if (!Number.isFinite(time)) continue;
    const hz = Number(body[hzKey]);
    const confidence = numberField(body, FRAME_CONF);
    frames.push({
      time,
      hz: Number.isFinite(hz) && hz > 0 ? hz : null,
      ...(confidence === null ? {} : { confidence: Math.min(1, Math.max(0, confidence)) }),
    });
  }
  return frames.length > 0 ? frames : null;
}

/**
 * Note-level tracker output: rows of `{start, end, note|midi}`. Each becomes a
 * frame at its midpoint, so the chart keeps the note the tracker asserted but
 * loses nothing it never measured (there is no glide data in this shape).
 */
function framesFromNotes(rows: readonly unknown[]): PitchFrame[] | null {
  const frames: PitchFrame[] = [];
  for (const row of rows) {
    const body = record(row);
    if (!body) continue;
    const start = numberField(body, UNIT_START);
    const end = numberField(body, UNIT_END);
    const note = stringField(body, ["note", "noteName", "note_name", "name"]);
    const midi = numberField(body, ["midi", "midiNote", "midi_note", "pitch", "noteNumber"]);
    const numeric = midi ?? (note === null ? null : noteNameToMidi(note));
    if (start === null || end === null || numeric === null) continue;
    const hz = numeric <= 127 ? midiToHz(numeric) : numeric;
    frames.push({ time: (start + end) / 2, hz });
  }
  return frames.length > 0 ? frames : null;
}

/** Same bounded search as `locateUnits`, reading frames or note rows. */
function locateFrames(value: unknown, depth = DEPTH): PitchFrame[] | null {
  if (depth === 0) return null;
  if (Array.isArray(value)) return framesFromRows(value) ?? framesFromNotes(value);
  const body = record(value);
  if (!body) return null;
  for (const field of Object.values(body)) {
    const found = locateFrames(field, depth - 1);
    if (found) return found;
  }
  return null;
}

/** Read the pitch tracker's output file. */
export function parsePitchOutput(raw: string): PitchFrame[] {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (parsed !== null) {
    const frames = locateFrames(parsed);
    if (frames) return frames;
  }

  const rows = csvRows(raw, [FRAME_TIME, FRAME_HZ], FRAME_CONF);
  if (rows) {
    const frames = framesFromRows(
      rows.map((row) => ({ time: row["0"], frequency: row["1"], confidence: row["extra"] })),
    );
    if (frames) return frames;
  }
  const notes = csvRows(raw, [UNIT_START, UNIT_END, ["note", "midi", "pitch"]]);
  if (notes) {
    const frames = framesFromNotes(
      notes.map((row) => ({ start: row["0"], end: row["1"], note: row["2"] })),
    );
    if (frames) return frames;
  }

  throw new UnrecognizedOutputError(
    "Pitch output has neither {time, frequency} frames nor {start, end, note} notes",
    preview(raw),
  );
}
