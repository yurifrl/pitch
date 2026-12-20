/**
 * The meter's stage (mock s6): a row per semitone named in the gutter, the
 * last six seconds of voice as a glowing line, the note on show marked in the
 * gutter and its row lit, and the session's range as a blue band beside the
 * names.
 */

import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from "react-native-svg";

import { centsOff } from "../../../shared/src/chart/pitch";
import { colourFor } from "../../../shared/src/audio/score";
import { color, font } from "../ui/theme";
import type { MicReading } from "../mic/pitch-source";
import { TRAIL_SECONDS, type SessionRange } from "./session";
import { isSharp, noteLabel, smoothPath, STAGE_ROWS, trailRuns } from "./stage";

export const ROW = 34;
const PAD = 5;
const GUT = 40;
/** Room right of the "now" line for the cents label. */
const AFTER_NOW = 46;

export const TONE = { green: color.ok, amber: color.near, red: color.off } as const;

export function stageHeight(): number {
  return PAD * 2 + STAGE_ROWS * ROW;
}

export function StageView({
  width,
  top,
  trail,
  now,
  current,
  range,
}: {
  width: number;
  /** MIDI of the top row. */
  top: number;
  trail: readonly MicReading[];
  now: number;
  current: MicReading | null;
  range: SessionRange | null;
}) {
  const height = stageHeight();
  const nowX = width - AFTER_NOW;
  const perSecond = (nowX - GUT - 16) / TRAIL_SECONDS;
  const x = (t: number) => nowX + (t - now) * perSecond;
  const y = (midi: number) => PAD + (top - midi) * ROW + ROW / 2;
  const rows = Array.from({ length: STAGE_ROWS }, (_, index) => top - index);
  const note = current?.midi == null ? null : Math.round(current.midi);
  // A reading every 30 ms is plenty for a smooth line; every break is kept.
  const runs = trailRuns(
    trail.filter((reading, index) => reading.midi === null || index % 3 === 0 || index === trail.length - 1),
    x,
    y,
  );
  const cents = current?.midi == null ? 0 : centsOff(current.midi);
  const clamp = (value: number) => Math.max(PAD, Math.min(height - PAD, value));

  return (
    <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <Defs>
        <LinearGradient id="trail" x1="0" y1="0" x2={width} y2="0" gradientUnits="userSpaceOnUse">
          <Stop offset={GUT / width} stopColor={color.voice} stopOpacity={0} />
          <Stop offset={(GUT + (nowX - GUT) * 0.4) / width} stopColor={color.voice} stopOpacity={0.6} />
          <Stop offset={nowX / width} stopColor="#9BE0FF" stopOpacity={1} />
        </LinearGradient>
      </Defs>

      <G>
        {rows.map((midi, index) => (
          <G key={midi}>
            {isSharp(midi) ? <Rect x={GUT} y={PAD + index * ROW} width={width - GUT} height={ROW} fill="rgba(0,0,0,0.18)" /> : null}
            <Line x1={GUT} x2={width} y1={y(midi)} y2={y(midi)} stroke={`rgba(237,230,216,${isSharp(midi) ? 0.03 : 0.06})`} strokeWidth={1} />
          </G>
        ))}
        {note !== null && note <= top && note > top - STAGE_ROWS ? <Rect x={GUT} y={y(note) - ROW / 2} width={width - GUT} height={ROW} fill="rgba(92,200,255,0.07)" /> : null}
      </G>

      <G>
        {runs.map((run, index) => {
          const d = smoothPath(run.map(([px, py]) => [px, clamp(py)] as const));
          return (
            <G key={index}>
              <Path d={d} fill="none" stroke="url(#trail)" strokeWidth={9} strokeOpacity={0.18} strokeLinecap="round" strokeLinejoin="round" />
              <Path d={d} fill="none" stroke="url(#trail)" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
            </G>
          );
        })}
      </G>

      <G>
        <Line x1={nowX} x2={nowX} y1={0} y2={height} stroke="rgba(247,241,228,0.35)" strokeWidth={1.2} strokeDasharray="2 4" />
        {[TRAIL_SECONDS, TRAIL_SECONDS / 2].map((ago) => (
          <SvgText key={ago} x={nowX - ago * perSecond} y={height - 8} textAnchor="middle" fill="#4D4A45" fontFamily={font.mono} fontSize={9.5}>
            {`−${ago} s`}
          </SvgText>
        ))}
        {current?.midi != null ? (
          <G>
            <Circle cx={nowX} cy={clamp(y(current.midi))} r={12} fill={color.voice} fillOpacity={0.22} />
            <Circle cx={nowX} cy={clamp(y(current.midi))} r={6} fill="#fff" stroke={color.voice} strokeWidth={2.5} />
            <SvgText x={nowX + 14} y={clamp(y(current.midi)) + 4.5} fill={TONE[colourFor(cents)]} fontFamily={font.mono} fontWeight="600" fontSize={12}>
              {formatCents(cents)}
            </SvgText>
          </G>
        ) : null}
      </G>

      <G>
        <Rect x={0} y={0} width={GUT} height={height} fill="#0F1216" />
        <Line x1={GUT + 0.5} x2={GUT + 0.5} y1={0} y2={height} stroke="rgba(237,230,216,0.10)" strokeWidth={1} />
        {range !== null ? <RangeBand range={range} top={top} y={y} /> : null}
        {rows.map((midi) => {
          const { name, octave } = noteLabel(midi);
          const label = `${name}${octave}`;
          if (midi === note) {
            return (
              <G key={midi}>
                <Rect x={4} y={y(midi) - 11} width={GUT - 8} height={22} rx={6} fill={color.voice} />
                <SvgText x={GUT / 2} y={y(midi) + 4} textAnchor="middle" fill={color.bg} fontFamily={font.mono} fontWeight="700" fontSize={11.2}>
                  {label}
                </SvgText>
              </G>
            );
          }
          const sharp = isSharp(midi);
          return (
            <SvgText key={midi} x={GUT / 2} y={y(midi) + 4} textAnchor="middle" fill={sharp ? "#4D4A45" : "#9C958A"} fontFamily={font.mono} fontWeight={sharp ? "500" : "600"} fontSize={sharp ? 9.2 : 11.2}>
              {label}
            </SvgText>
          );
        })}
        {current?.midi != null ? <Path d={`M${GUT + 1},${clamp(y(current.midi)) - 5} l6,5 l-6,5 Z`} fill={color.voice} /> : null}
      </G>
    </Svg>
  );
}

/** The session's range beside the names, cut to the rows on show. */
function RangeBand({ range, top, y }: { range: SessionRange; top: number; y: (midi: number) => number }) {
  const high = Math.min(range.high, top);
  const low = Math.max(range.low, top - STAGE_ROWS + 1);
  if (high < low) return null;
  return <Rect x={GUT - 4} y={y(high) - ROW / 2 + 3} width={3} height={(high - low + 1) * ROW - 6} rx={1.5} fill={color.voice} fillOpacity={0.55} />;
}

/** "+8¢", "−12¢": the mocks write a true minus. */
export function formatCents(cents: number): string {
  const rounded = Math.round(cents);
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : "±"}${Math.abs(rounded)}¢`;
}
