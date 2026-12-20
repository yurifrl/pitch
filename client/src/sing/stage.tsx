/**
 * The singing screen's stage (mock s3), drawn with react-native-svg.
 *
 * The look is the chart preview's (`api/scripts/preview-page.ts`): note rows with a
 * gutter of names, the words at the height of their notes, held notes
 * stretched, melismas stepped, a dashed "now" line and the voice as a glowing
 * line. The line stands still and the words move under it, one phrase after
 * the other, so the picture never swaps. Every position comes from
 * `@shared/chart/layout`; this file only draws it. What the preview could not show,
 * a singer, is here: a sung syllable wears the colour it was sung in.
 */

import { memo } from "react";
import Svg, { Circle, ClipPath, Defs, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";

import { MARKER_FONT, MARKER_GAP, STAGE, syllableLine, timeToX, type ScreenSyllable } from "@shared/chart/layout";
import { midiToNoteName } from "@shared/chart/pitch";
import { color, font } from "../ui/theme";
import { activeSyllable as activeOf, stripX, topAt, type PhraseView, type Tile } from "./display";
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

/** The rows in view when the top row stands for `top`: one more above and below, for when the rows slide. */
function rowsAt(stage: StageShape, top: number): Array<{ midi: number; name: string; sharp: boolean; y: number }> {
  const rows = [];
  for (let midi = Math.ceil(top) + 1; midi >= Math.floor(top) - stage.rows.length - 1; midi -= 1) {
    const name = midiToNoteName(midi).replace("#", "♯");
    rows.push({ midi, name, sharp: name.includes("♯"), y: stage.pad + (top - midi) * stage.rowHeight + stage.rowHeight / 2 });
  }
  return rows;
}

type StageShape = PhraseView["layout"]["stage"];

/** The rows and the target row: what stands still while a phrase is sung. */
const Rows = memo(function Rows({ stage, top, target }: { stage: StageShape; top: number; target: number | null }) {
  const W = stage.width;
  const rows = rowsAt(stage, top);
  const aimed = target === null ? null : rows.find((row) => row.midi === target);
  return (
    <G>
      {rows.map((row) => (
        <G key={row.midi}>
          {row.sharp ? <Rect x={stage.gutter} y={row.y - stage.rowHeight / 2} width={W - stage.gutter} height={stage.rowHeight} fill="rgba(0,0,0,0.18)" /> : null}
          <Line x1={stage.gutter} x2={W} y1={row.y} y2={row.y} stroke={row.sharp ? "rgba(237,230,216,0.03)" : "rgba(237,230,216,0.06)"} />
        </G>
      ))}
      {aimed ? <Rect x={stage.gutter} y={aimed.y - stage.rowHeight / 2} width={W - stage.gutter} height={stage.rowHeight} fill="rgba(92,200,255,0.07)" /> : null}
    </G>
  );
});

const Gutter = memo(function Gutter({ stage, top, target, band }: { stage: StageShape; top: number; target: number | null; band: [number, number] | null }) {
  const fs = Math.min(11.5, Math.max(7, stage.rowHeight * 0.58));
  const rows = rowsAt(stage, top);
  const yOf = (midi: number) => stage.pad + (top - midi) * stage.rowHeight + stage.rowHeight / 2;
  return (
    <G>
      <Rect x={0} y={0} width={stage.gutter} height={stage.height} fill="#0F1216" />
      <Line x1={stage.gutter + 0.5} x2={stage.gutter + 0.5} y1={0} y2={stage.height} stroke="rgba(237,230,216,0.10)" />
      {band ? (
        <Rect
          x={stage.gutter - 4}
          y={yOf(band[1]) - stage.rowHeight / 2 + 3}
          width={3}
          height={(band[1] - band[0] + 1) * stage.rowHeight - 6}
          rx={1.5}
          fill={color.voice}
          fillOpacity={0.55}
        />
      ) : null}
      {rows.map((row) =>
        row.midi === target ? (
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
      {/* Under the rows: the strip, and the names that slid past the last row. */}
      <Rect x={0} y={stage.rowsBottom} width={stage.gutter} height={stage.height - stage.rowsBottom} fill="#0F1216" />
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

/**
 * The screen's words and their lines, painted by how they were sung. Redrawn only when a paint changes.
 * `lift` moves the words on rows (never the strip's) while the rows slide to another phrase's range.
 */
const Words = memo(function Words({ view, screen, paints, active, lift }: { view: PhraseView; screen: number; paints: string; active: number; lift: number }) {
  const shown = view.layout.screens[screen]!;
  const stage = view.layout.stage;
  const list = paints.split(",") as Paint[];
  return (
    <G>
      {shown.syllables.map((syllable, i) => {
        const paint = list[i] ?? "up";
        const fill = fillOf(paint);
        const size = syllable.onStrip ? stage.stripFont : stage.fontSize;
        const line = syllableLine(shown, syllable);
        const on = i === active;
        return (
          <G key={syllable.index} transform={syllable.onStrip || lift === 0 ? undefined : `translate(0,${lift})`}>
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
                <Path d={line.path} fill="none" stroke={fill} strokeWidth={on ? 3.5 : 2.2} strokeLinecap="round" strokeLinejoin="round" strokeOpacity={0.8} />
                {line.dots.map(([cx, cy], k) => (
                  <Circle key={k} cx={cx} cy={cy} r={2.6} fill={fill} />
                ))}
              </G>
            ) : null}
            {line?.kind === "stretch" ? (
              <Line x1={line.lx0} x2={line.lx1} y1={line.y} y2={line.y} stroke={on ? INK_UP : fill} strokeWidth={on ? 3.5 : 2.2} strokeLinecap="round" strokeOpacity={0.75} />
            ) : null}
          </G>
        );
      })}
    </G>
  );
});

/** Where the fixed line stands: a little left of the middle, so more of what comes is in view than of what went. */
export function nowX(stage: { width: number; gutter: number }): number {
  return stage.gutter + (stage.width - stage.gutter) * 0.3;
}

export interface StageProps {
  /** The whole song as a strip (`songStrip`). */
  tiles: readonly Tile[];
  /** The tile whose rows the gutter names (`tileOnShow`). */
  onShow: number;
  /** Song seconds. */
  t: number;
  /** The colour a syllable was sung in so far, by phrase and syllable index. */
  colourOf: (phrase: number, syllable: number) => Colour | null;
  /** The tile the voice was drawn on (`tileAt`), and the voice as polylines in that tile's own pixels. */
  sung: number;
  voice: Point[][];
  /** The note the voice is on now, as drawn (octave shift applied); null in silence. */
  voiceMidi: number | null;
  /** Drawn width; the stage keeps the mock's proportions. */
  width: number;
}

/**
 * The stage: the rows stand still, the line stands still, and the song's words
 * move under it from right to left, one phrase after the other.
 */
export function Stage({ tiles, onShow, t, colourOf, sung, voice, voiceMidi, width }: StageProps) {
  const view = tiles[onShow]!.view;
  const stage = view.layout.stage;
  const H = stage.height;
  const x = nowX(stage);
  const place = stripX(tiles, t);
  /** A tile's own pixels to stage pixels. */
  const shiftOf = (tile: Tile) => Math.round((x - place + tile.offset) * 10) / 10;
  // The rows slide between two phrases' ranges; a tile's words rise or sink with them.
  const top = Math.round(topAt(tiles, t) * 100) / 100;
  const liftOf = (tile: Tile) => Math.round((top - tile.view.layout.stage.top) * stage.rowHeight * 10) / 10;
  const voiceY =
    voiceMidi !== null && voiceMidi <= top + 0.5 && voiceMidi >= top - stage.rows.length + 0.5
      ? stage.pad + (top - voiceMidi) * stage.rowHeight + stage.rowHeight / 2
      : null;

  const visible: number[] = [];
  for (let i = Math.max(0, sung - 2); i < Math.min(tiles.length, sung + 4); i += 1) {
    const tile = tiles[i]!;
    const dx = shiftOf(tile);
    if (dx + tile.lastX + 90 > stage.gutter && dx + tile.firstX - 20 < stage.width) visible.push(i);
  }

  const sungTile = tiles[sung]!;
  const shown = sungTile.shown;
  const active = activeOf(shown, t);
  const syllable = active >= 0 ? shown.syllables[active]! : null;
  const line = syllable === null ? null : syllableLine(shown, syllable);
  const sungColour = syllable === null ? null : colourOf(sungTile.view.index, syllable.index);
  const glowHeight = Math.min(44, stage.fontSize * 2);
  const centre = syllable?.notes[0]?.y ?? null;
  const inTile = timeToX(shown, t);

  return (
    <Svg width={width} height={(H * width) / stage.width} viewBox={`0 0 ${stage.width} ${H}`}>
      <Defs>
        <ClipPath id="rows">
          <Rect x={0} y={0} width={stage.width} height={stage.rowsBottom} />
        </ClipPath>
      </Defs>
      <G clipPath="url(#rows)">
        <Rows stage={stage} top={top} target={view.target} />
      </G>
      <G transform={`translate(${shiftOf(sungTile)},${liftOf(sungTile)})`}>
        {syllable !== null && !syllable.onStrip && centre !== null ? (
          <Rect
            x={syllable.box.x - 10}
            y={centre - glowHeight / 2}
            width={(line?.lx1 ?? syllable.box.x + syllable.textWidth) - syllable.box.x + 20}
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
      </G>
      <Line x1={x} x2={x} y1={0} y2={H} stroke="rgba(247,241,228,0.5)" strokeWidth={1.2} strokeDasharray="2 4" />
      {visible.map((i) => {
        const tile = tiles[i]!;
        const paints = tile.shown.syllables.map((each) => paintOf(each, t, colourOf(tile.view.index, each.index))).join(",");
        return (
          <G key={`${tile.view.index}.${tile.screen}`} transform={`translate(${shiftOf(tile)},0)`}>
            <Words view={tile.view} screen={tile.screen} paints={paints} active={i === sung ? active : -1} lift={liftOf(tile)} />
          </G>
        );
      })}
      {line?.kind === "stretch" && centre !== null ? (
        <G transform={`translate(${shiftOf(sungTile)},${liftOf(sungTile)})`}>
          <Line
            x1={line.lx0}
            x2={Math.min(Math.max(inTile, line.lx0), line.lx1)}
            y1={centre}
            y2={centre}
            stroke={sungColour === null ? color.voice : COLOUR[sungColour]}
            strokeWidth={3.5}
            strokeLinecap="round"
          />
        </G>
      ) : null}
      {voiceY !== null ? (
        <G>
          <Circle cx={x} cy={voiceY} r={12} fill={color.voice} fillOpacity={0.25} />
          <Circle cx={x} cy={voiceY} r={6} fill="#fff" stroke={color.voice} strokeWidth={2.5} />
        </G>
      ) : null}
      <Path d={`M${x - 5},0 L${x + 5},0 L${x},6 Z`} fill={color.cur} />
      <Gutter stage={stage} top={top} target={view.target} band={view.band} />
      {voiceY !== null ? <Path d={`M${stage.gutter + 1},${voiceY - 5} l6,5 l-6,5 Z`} fill={color.voice} /> : null}
    </Svg>
  );
}

/** The stage's size in the mock, for the screen's own layout. */
export const STAGE_SIZE = { width: STAGE.width, height: STAGE.height } as const;
