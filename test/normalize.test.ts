import { describe, expect, test } from "bun:test";
import { hzToMidi, midiToHz } from "../chart/pitch";
import {
  UnrecognizedOutputError,
  parseAlignmentOutput,
  parsePitchOutput,
} from "../providers/normalize";

const json = (body: unknown) => JSON.stringify(body);

describe("parseAlignmentOutput", () => {
  test("reads the documented wrapper nesting of a job result file", () => {
    const units = parseAlignmentOutput(
      json({
        result: {
          syllables: [
            { text: "Vo", start: 0.3, end: 0.66, confidence: 0.35 },
            { text: "cê", start: 0.72, end: 1.08, confidence: 0.92 },
          ],
        },
      }),
    );

    expect(units).toEqual([
      { text: "Vo", start: 0.3, end: 0.66, confidence: 0.35, line: 0 },
      { text: "cê", start: 0.72, end: 1.08, confidence: 0.92, line: 0 },
    ]);
  });

  test("numbers lines from the lyrics the caller sent", () => {
    const units = parseAlignmentOutput(
      json({
        syllables: [
          { text: "Vo", start: 0.0, end: 0.3 },
          { text: "cê", start: 0.3, end: 0.7 },
          { text: "oi", start: 1.0, end: 1.4 },
        ],
      }),
      ["Você", "oi"],
    );

    expect(units.map((unit) => unit.line)).toEqual([0, 0, 1]);
  });

  test("reads a CSV with the columns it needs, whatever the file is called", () => {
    const units = parseAlignmentOutput('text,start,end,confidence\n"la",0.00,0.40,0.8\n');

    expect(units).toEqual([{ text: "la", start: 0, end: 0.4, confidence: 0.8, line: 0 }]);
  });

  test("a file with no units anywhere is an error that quotes the file", () => {
    const failure = (): unknown => parseAlignmentOutput('{"tr":[]}');

    expect(failure).toThrow(UnrecognizedOutputError);
    expect(failure).toThrow(/tr/);
  });
});

describe("parsePitchOutput", () => {
  test("keeps a curve, unvoiced frames included", () => {
    const frames = parsePitchOutput(
      json({
        frames: [
          { time: 0.02, frequency: 261.63 },
          { time: 0.04, frequency: null },
        ],
      }),
    );

    expect(frames.length).toBe(2);
    expect(frames[0]?.time).toBe(0.02);
    expect(hzToMidi(frames[0]?.hz)).toBeCloseTo(60, 2);
    expect(frames[1]?.hz).toBeNull();
  });

  test("a note-level tracker becomes one frame per note, at its midpoint", () => {
    const frames = parsePitchOutput(
      json({ notes: [{ start: 1.0, end: 1.5, note: "E4" }] }),
    );

    expect(frames.length).toBe(1);
    expect(frames[0]?.time).toBeCloseTo(1.25, 6);
    expect(frames[0]?.hz).toBeCloseTo(midiToHz(64), 5);
  });

  test("accepts MIDI numbers as the note column", () => {
    const frames = parsePitchOutput(json({ notes: [{ start: 0, end: 0.4, midi: 60 }] }));

    expect(hzToMidi(frames[0]?.hz)).toBeCloseTo(60, 2);
  });

  test("reads a CSV frame track", () => {
    const frames = parsePitchOutput("time,frequency\n0.10,261.63\n0.20,329.63\n");

    expect(frames.length).toBe(2);
    expect(hzToMidi(frames[1]?.hz)).toBeCloseTo(64, 2);
  });

  test("a syllable table is not mistaken for a track of silence", () => {
    const failure = (): unknown =>
      parsePitchOutput(
        json({ syllables: [{ text: "la", start: 0.3, end: 0.66, line: 0, confidence: 0.9 }] }),
      );

    expect(failure).toThrow(UnrecognizedOutputError);
  });

  test("a file with no frames or notes is an error, not an empty track", () => {
    expect(() => parsePitchOutput('{"result":{"slow":0.1}}')).toThrow(UnrecognizedOutputError);
  });
});
