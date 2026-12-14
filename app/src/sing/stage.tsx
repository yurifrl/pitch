/**
 * The singing screen's stage (mock s3), drawn with react-native-svg.
 *
 * The look is the chart preview's (`scripts/preview-page.ts`), which matches
 * the owner's mock: note rows with a gutter of names, the phrase's words at the
 * height of their notes, held notes stretched, melismas stepped, a dashed "now"
 * line and the voice as a glowing line. Every position comes from
 * `chart/layout.ts`; this file only draws it. What the preview could not show,
 * a singer, is here: a sung syllable wears the colour it was sung in.
 */

import { memo } from "react";
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";

import { MARKER_FONT, MARKER_GAP, STAGE, timeToX, type Screen, type ScreenSyllable } from "../shared/chart";
import { color, font } from "../ui/theme";
import { activeSyllable as activeOf, type PhraseView } from "./display";
import type { Colour } from "./scoring";

const INK_UP = "rgba(239,232,218,0.58)";
const INK_DONE = "rgba(239,232,218,0.9)";
const OUTLINE = "rgba(11,13,16,0.8)";
const COLOUR: Record<Colour, string> = { green: color.ok, amber: color.near, red: color.off };

type Point = [number, number];

/** A smooth path through the points, as the preview draws the voice. */
export function smooth(points: readonly Point[]): string {
  let d = `M${points[0]![0]},${points[0]![1]}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6},${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]},${p2[1]}`;
  }
  return d;
}

/**
 * The steps of a melisma in the room past its text: level on each note's row,
 * then a short curve to the next, kept inside the room so the line never runs
 * back over the word. Each step: from x, from y, to x, to y, the step's x.
 */
function steps(screen: Screen, syllable: ScreenSyllable, lx0: number, lx1: number): Array<[number, number, number, number, number]> {
  const k = syllable.notes.length - 1;
  const r = Math.min(14, (lx1 - lx0) / (2 * k + 1));
  const out: Array<[number, number, number, number, number]> = [];
  for (let i = 1; i <= k; i += 1) {
    const lo = lx0 + r + (i - 1) * 2 * r;
    const hi = Math.max(lo, lx1 - r - (k - i) * 2 * r);
    const at = Math.min(Math.max(timeToX(screen, syllable.notes[i]!.start), lo), hi);
    out.push([at - r, syllable.notes[i - 1]!.y, at + (r * 10) / 14, syllable.notes[i]!.y, at]);
  }
  return out;
}

function melismaPath(screen: Screen, syllable: ScreenSyllable, lx0: number, lx1: number): string {
  const r = Math.min(14, (lx1 - lx0) / (2 * (syllable.notes.length - 1) + 1));
  let d = `M${lx0},${syllable.notes[0]!.y}`;
  for (const p of steps(screen, syllable, lx0, lx1)) {
    d += ` L${p[0]},${p[1]} C${p[4]},${p[1]} ${p[4] - (r * 4) / 14},${p[3]} ${p[2]},${p[3]}`;
  }
  return `${d} L${lx1},${syllable.notes.at(-1)!.y}`;
}

/** Where a syllable's line runs: past its text and its "?", to the end of its box. */
function lineOf(syllable: ScreenSyllable): { lx0: number; lx1: number; kind: "melisma" | "stretch" } | null {
  const reach = syllable.box.x + syllable.box.width;
  const fromText = syllable.box.x + syllable.textWidth + (syllable.unsure ? syllable.marker : 0) + 4;
  if (syllable.notes.length > 1 && reach - fromText > 12) return { lx0: fromText, lx1: reach - 2, kind: "melisma" };
  if (syllable.connector > 0 && reach - fromText > 8) return { lx0: fromText, lx1: reach, kind: "stretch" };
  return null;
}

/** The rows, the target row and the gutter: what stays put while a phrase is on show. */
const Rows = memo(function Rows({ view }: { view: PhraseView }) {
  const stage = view.layout.stage;
  const W = stage.width;
  const target = view.target === null ? null : stage.rows.find((row) => row.midi === view.target);
  return (
    <G>
      {stage.rows.map((row) => (
        <G key={row.midi}>
          {row.sharp ? <Rect x={stage.gutter} y={row.y - stage.rowHeight / 2} width={W - stage.gutter} height={stage.rowHeight} fill="rgba(0,0,0,0.18)" /> : null}
          <Line x1={stage.gutter} x2={W} y1={row.y} y2={row.y} stroke={row.sharp ? "rgba(237,230,216,0.03)" : "rgba(237,230,216,0.06)"} />
        </G>
      ))}
      {target ? <Rect x={stage.gutter} y={target.y - stage.rowHeight / 2} width={W - stage.gutter} height={stage.rowHeight} fill="rgba(92,200,255,0.07)" /> : null}
    </G>
  );
});

const Gutter = memo(function Gutter({ view }: { view: PhraseView }) {
  const stage = view.layout.stage;
  const fs = Math.min(11.5, Math.max(7, stage.rowHeight * 0.58));
  const yOf = (midi: number) => stage.rows.find((row) => row.midi === midi)?.y ?? stage.pad;
  return (
    <G>
      <Rect x={0} y={0} width={stage.gutter} height={stage.height} fill="#0F1216" />
      <Line x1={stage.gutter + 0.5} x2={stage.gutter + 0.5} y1={0} y2={stage.height} stroke="rgba(237,230,216,0.10)" />
      {view.band ? (
        <Rect
          x={stage.gutter - 4}
          y={yOf(view.band[1]) - stage.rowHeight / 2 + 3}
          width={3}
          height={(view.band[1] - view.band[0] + 1) * stage.rowHeight - 6}
          rx={1.5}
          fill={color.voice}
          fillOpacity={0.55}
        />
      ) : null}
      {stage.rows.map((row) =>
        row.midi === view.target ? (
          <G key={row.midi}>
            <Rect x={4} y={row.y - Math.min(11, stage.rowHeight / 2 - 3)} width={stage.gutter - 8} height={Math.min(22, stage.rowHeight - 6)} rx={6} fill={color.voice} />
            <SvgText x={stage.gutter / 2} y={row.y + 4} textAnchor="middle" fill={color.onCur} fontFamily={font.mono} fontWeight="700" fontSize={Math.min(fs, 11)}>
              {row.name}
            </SvgText>
          </G>
        ) : (
          <SvgText
            key={row.midi}
            x={stage.gutter / 2}
            y={row.y + 4}
            textAnchor="middle"
            fill={row.sharp ? "#4D4A45" : "#9C958A"}
            fontFamily={font.mono}
            fontWeight={row.sharp ? "500" : "600"}
            fontSize={row.sharp ? fs * 0.83 : fs}
          >
            {row.name}
          </SvgText>
        ),
      )}
    </G>
  );
});

/** How a syllable is painted: before, under the clock, sung in a colour, or the chart's guess. */
type Paint = "up" | "guess" | "now" | "done" | Colour;

function paintOf(syllable: ScreenSyllable, t: number, colour: Colour | null): Paint {
  if (t < syllable.start) return syllable.unsure ? "guess" : "up";
  if (t < syllable.end) return colour ?? "now";
  return colour ?? (syllable.unsure ? "guess" : "done");
}

function fillOf(paint: Paint): string {
  if (paint === "up") return INK_UP;
  if (paint === "done") return INK_DONE;
  if (paint === "guess") return color.near;
  if (paint === "now") return color.cur;
  return COLOUR[paint];
}

/** The screen's words and their lines, painted by how they were sung. Redrawn only when a paint changes. */
const Words = memo(function Words({ view, screen, paints, active }: { view: PhraseView; screen: number; paints: string; active: number }) {
  const shown = view.layout.screens[screen]!;
  const stage = view.layout.stage;
  const list = paints.split(",") as Paint[];
  return (
    <G>
      {shown.syllables.map((syllable, i) => {
        const paint = list[i] ?? "up";
        const fill = fillOf(paint);
        const size = syllable.onStrip ? stage.stripFont : stage.fontSize;
        const line = lineOf(syllable);
        const on = i === active;
        const centre = syllable.notes[0]?.y ?? syllable.box.baseline;
        return (
          <G key={syllable.index}>
            {/* The preview's dark outline (`paint-order: stroke`), drawn as a copy under the word, so the voice line never crosses a letter. */}
            <SvgText
              x={syllable.box.x}
              y={syllable.box.baseline}
              fill={OUTLINE}
              stroke={OUTLINE}
              strokeWidth={3}
              strokeLinejoin="round"
              fontFamily={font.ui}
              fontWeight={on ? "700" : "600"}
              fontSize={size}
              textLength={syllable.textWidth}
              lengthAdjust="spacingAndGlyphs"
            >
              {syllable.text}
            </SvgText>
            <SvgText
              x={syllable.box.x}
              y={syllable.box.baseline}
              fill={fill}
              fontFamily={font.ui}
              fontWeight={on ? "700" : "600"}
              fontSize={size}
              textLength={syllable.textWidth}
              lengthAdjust="spacingAndGlyphs"
            >
              {syllable.text}
            </SvgText>
            {syllable.unsure && syllable.marker > 0 ? (
              <SvgText
                x={syllable.box.x + syllable.textWidth + MARKER_GAP}
                y={syllable.box.baseline}
                fill={color.near}
                fontFamily={font.mono}
                fontWeight="700"
                fontSize={size * MARKER_FONT}
              >
                ?
              </SvgText>
            ) : null}
            {line?.kind === "melisma" ? (
              <G>
                <Path d={melismaPath(shown, syllable, line.lx0, line.lx1)} fill="none" stroke={fill} strokeWidth={on ? 3.5 : 2.2} strokeLinecap="round" strokeLinejoin="round" strokeOpacity={0.8} />
                {steps(shown, syllable, line.lx0, line.lx1).flatMap((p, k) => [
                  <Circle key={`a${k}`} cx={p[0]} cy={p[1]} r={2.6} fill={fill} />,
                  <Circle key={`b${k}`} cx={p[2]} cy={p[3]} r={2.6} fill={fill} />,
                ])}
              </G>
            ) : null}
            {line?.kind === "stretch" ? (
              <Line x1={line.lx0} x2={line.lx1} y1={centre} y2={centre} stroke={on ? INK_UP : fill} strokeWidth={on ? 3.5 : 2.2} strokeLinecap="round" strokeOpacity={0.75} />
            ) : null}
          </G>
        );
      })}
    </G>
  );
});

export interface StageProps {
  view: PhraseView;
  screen: number;
  /** Song seconds. */
  t: number;
  /** The colour each of the phrase's syllables was sung in so far, by phrase syllable index. */
  colours: ReadonlyArray<Colour | null>;
  /** The voice so far, as polylines in stage pixels. */
  voice: Point[][];
  /** The row the voice is on now, in stage pixels; null in silence. */
  voiceY: number | null;
  /** Drawn width; the stage keeps the mock's proportions. */
  width: number;
}

export function Stage({ view, screen, t, colours, voice, voiceY, width }: StageProps) {
  const shown = view.layout.screens[screen]!;
  const stage = view.layout.stage;
  const H = stage.height;
  const active = activeOf(shown, t);
  const paints = shown.syllables.map((syllable) => paintOf(syllable, t, colours[syllable.index] ?? null)).join(",");
  const x = timeToX(shown, t);

  // The dot rides the voice, except under the word being sung: there it steps
  // past the text, on the note's own line, so every letter still reads.
  const sung = active >= 0 ? shown.syllables[active]! : null;
  let dotX = x;
  if (sung !== null && voiceY !== null && x < sung.box.x + sung.textWidth) {
    dotX = sung.box.x + sung.textWidth + (sung.unsure ? sung.marker : 0) + 8;
  }
  const line = sung === null ? null : lineOf(sung);
  const sungColour = sung === null ? null : (colours[sung.index] ?? null);
  const glowHeight = Math.min(44, stage.fontSize * 2);
  const centre = sung?.notes[0]?.y ?? null;

  return (
    <Svg width={width} height={(H * width) / stage.width} viewBox={`0 0 ${stage.width} ${H}`}>
      <Rows view={view} />
      {sung !== null && !sung.onStrip && centre !== null ? (
        <Rect
          x={sung.box.x - 10}
          y={centre - glowHeight / 2}
          width={(line?.lx1 ?? sung.box.x + sung.textWidth) - sung.box.x + 20}
          height={glowHeight}
          rx={glowHeight / 2}
          fill={color.voice}
          fillOpacity={0.12}
        />
      ) : null}
      {voice.map((points, i) =>
        points.length < 2 ? null : (
          <G key={i}>
            <Path d={smooth(points)} fill="none" stroke={color.voice} strokeWidth={8} strokeOpacity={0.14} strokeLinecap="round" />
            <Path d={smooth(points)} fill="none" stroke="#9BE0FF" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
          </G>
        ),
      )}
      <Line x1={x} x2={x} y1={0} y2={H} stroke="rgba(247,241,228,0.5)" strokeWidth={1.2} strokeDasharray="2 4" />
      {voiceY !== null ? (
        <G>
          <Circle cx={dotX} cy={voiceY} r={12} fill={color.voice} fillOpacity={0.25} />
          <Circle cx={dotX} cy={voiceY} r={6} fill="#fff" stroke={color.voice} strokeWidth={2.5} />
        </G>
      ) : null}
      <Words view={view} screen={screen} paints={paints} active={active} />
      {line?.kind === "stretch" && centre !== null ? (
        <Line
          x1={line.lx0}
          x2={Math.min(Math.max(x, line.lx0), line.lx1)}
          y1={centre}
          y2={centre}
          stroke={sungColour === null ? color.voice : COLOUR[sungColour]}
          strokeWidth={3.5}
          strokeLinecap="round"
        />
      ) : null}
      <Path d={`M${x - 5},0 L${x + 5},0 L${x},6 Z`} fill={color.cur} />
      <Gutter view={view} />
      {voiceY !== null ? <Path d={`M${stage.gutter + 1},${voiceY - 5} l6,5 l-6,5 Z`} fill={color.voice} /> : null}
    </Svg>
  );
}

/** The stage's size in the mock, for the screen's own layout. */
export const STAGE_SIZE = { width: STAGE.width, height: STAGE.height } as const;
