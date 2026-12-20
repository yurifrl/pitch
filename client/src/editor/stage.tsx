/**
 * The editor's stage (mock s4): one screen of a phrase on the note rows, laid
 * out by `shared/src/chart/layout.ts` and only drawn here. A tap on a word selects it; the
 * selected word gets the mock's cream box and dashed edges, and a word the
 * chart is unsure of carries the amber "?".
 */

import { Pressable, StyleSheet, View } from "react-native";
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";

import { MARKER_FONT, MARKER_GAP, rowY as stageRowY, timeToX, type Screen, type ScreenSyllable } from "../../../shared/src/chart/layout";
import type { ChartPhrase } from "../shared/chart";
import { color, font } from "../ui/theme";

const INK = "rgba(239,232,218,.9)";
const SPOKEN = "rgba(239,232,218,.45)";

export function EditorStage({
  screen,
  phrase,
  selected,
  onSelect,
}: {
  screen: Screen;
  phrase: ChartPhrase;
  /** Index of the selected syllable in the phrase, or null. */
  selected: number | null;
  onSelect: (index: number) => void;
}) {
  const stage = screen.stage;
  const { width, height, gutter } = stage;
  const label = Math.min(11.5, Math.max(7, stage.rowHeight * 0.4));
  const chosen = screen.syllables.find((syllable) => syllable.index === selected) ?? null;
  const rowY = (midi: number) => stageRowY(stage, midi);
  const centre = (syllable: ScreenSyllable) =>
    syllable.onStrip ? stage.rowsBottom + stage.stripHeight / 2 : rowY(syllable.notes[0]?.midi ?? stage.top);

  return (
    <View style={[styles.frame, { width, height }]}>
      <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {stage.rows.map((row) => (
          <G key={row.midi}>
            {row.sharp ? <Rect x={gutter} y={row.y - stage.rowHeight / 2} width={width - gutter} height={stage.rowHeight} fill="rgba(0,0,0,.18)" /> : null}
            <Line x1={gutter} x2={width} y1={row.y} y2={row.y} stroke={row.sharp ? "rgba(237,230,216,.03)" : "rgba(237,230,216,.06)"} />
          </G>
        ))}
        {stage.stripHeight > 0 ? (
          <Line x1={gutter} x2={width} y1={stage.rowsBottom} y2={stage.rowsBottom} stroke="rgba(237,230,216,.10)" strokeDasharray="2 4" />
        ) : null}

        {chosen === null ? null : <Selection syllable={chosen} y={centre(chosen)} height={height} rowHeight={stage.rowHeight} />}

        {screen.syllables.map((syllable) => {
          const source = phrase.syllables[syllable.index];
          const spoken = source?.kind === "spoken";
          const fill = syllable.index === selected ? color.cur : spoken ? SPOKEN : INK;
          const size = syllable.onStrip ? stage.stripFont : stage.fontSize;
          const y = centre(syllable);
          const fromText = syllable.box.x + syllable.textWidth + syllable.marker + 4;
          const reach = syllable.box.x + syllable.box.width;
          return (
            <G key={syllable.index}>
              {syllable.notes.length > 1 && reach - fromText > 12 ? (
                <Melisma screen={screen} syllable={syllable} from={fromText} to={reach - 2} rowY={rowY} stroke={fill} />
              ) : syllable.connector > 0 && reach - fromText > 8 ? (
                <Line x1={fromText} x2={reach} y1={y} y2={y} stroke={fill} strokeWidth={2.2} strokeLinecap="round" strokeOpacity={0.75} />
              ) : null}
              <SvgText
                x={syllable.box.x}
                y={syllable.box.baseline}
                fill={fill}
                fontFamily={font.ui}
                fontWeight="600"
                fontStyle={spoken ? "italic" : "normal"}
                fontSize={size}
              >
                {syllable.text}
              </SvgText>
              {syllable.unsure && syllable.marker > 0 ? (
                <Unsure x={syllable.box.x + syllable.textWidth + MARKER_GAP + (size * MARKER_FONT) / 2} y={y - size * 0.62} r={size * MARKER_FONT * 0.42} />
              ) : null}
            </G>
          );
        })}

        <Rect x={0} y={0} width={gutter} height={height} fill="#0F1216" />
        <Line x1={gutter + 0.5} x2={gutter + 0.5} y1={0} y2={height} stroke="rgba(237,230,216,.10)" />
        {stage.rows.map((row) => (
          <SvgText
            key={row.midi}
            x={gutter / 2}
            y={row.y + 4}
            textAnchor="middle"
            fill={row.sharp ? "#4D4A45" : "#9C958A"}
            fontFamily={font.mono}
            fontWeight={row.sharp ? "500" : "600"}
            fontSize={row.sharp ? label * 0.83 : label}
          >
            {row.name}
          </SvgText>
        ))}
      </Svg>
      {/* Tap targets over the words, a row tall and at least 36 wide, so a short "a" can be hit. */}
      {screen.syllables.map((syllable) => {
        const y = centre(syllable);
        const w = Math.max(36, syllable.box.width);
        const h = Math.max(36, stage.rowHeight + 8);
        return (
          <Pressable
            key={syllable.index}
            accessibilityRole="button"
            accessibilityLabel={`Sílaba ${syllable.text}`}
            accessibilityState={{ selected: syllable.index === selected }}
            onPress={() => onSelect(syllable.index)}
            style={[styles.hit, { left: syllable.box.x + syllable.box.width / 2 - w / 2, top: y - h / 2, width: w, height: h }]}
          />
        );
      })}
    </View>
  );
}

/** The mock's selection: a cream box round the word, dashed edges top to bottom, and handles. */
function Selection({ syllable, y, height, rowHeight }: { syllable: ScreenSyllable; y: number; height: number; rowHeight: number }) {
  const x0 = syllable.box.x - 8;
  const x1 = syllable.box.x + Math.max(syllable.textWidth + syllable.marker, syllable.box.width) + 8;
  return (
    <G>
      {[x0, x1].map((x) => (
        <Line key={x} x1={x} x2={x} y1={0} y2={height} stroke="rgba(247,241,228,.35)" strokeDasharray="3 4" />
      ))}
      <Rect x={x0} y={y - rowHeight / 2 - 2} width={x1 - x0} height={rowHeight + 4} rx={9} fill="rgba(247,241,228,.10)" stroke={color.cur} strokeWidth={1.5} />
      {[x0, x1].map((x) => (
        <Rect key={`h${x}`} x={x - 4} y={y - 9} width={8} height={18} rx={4} fill={color.cur} />
      ))}
    </G>
  );
}

function Unsure({ x, y, r }: { x: number; y: number; r: number }) {
  return (
    <G>
      <Circle cx={x} cy={y} r={r} fill={color.near} stroke={color.bg} strokeWidth={2} />
      <SvgText x={x} y={y + r * 0.5} textAnchor="middle" fill={color.bg} fontFamily={font.ui} fontWeight="700" fontSize={r * 1.45}>
        ?
      </SvgText>
    </G>
  );
}

/**
 * A syllable sung over several notes, as the mock draws "gar": level on each
 * note's row, a short curve to the next where that note starts, a dot at each
 * end of the curve, kept inside the room past the text.
 */
function Melisma({
  screen,
  syllable,
  from,
  to,
  rowY,
  stroke,
}: {
  screen: Screen;
  syllable: ScreenSyllable;
  from: number;
  to: number;
  rowY: (midi: number) => number;
  stroke: string;
}) {
  const notes = syllable.notes;
  const k = notes.length - 1;
  const r = Math.min(14, (to - from) / (2 * k + 1));
  let d = `M${from},${rowY(notes[0]!.midi)}`;
  const dots: Array<[number, number]> = [];
  for (let i = 1; i <= k; i += 1) {
    const lo = from + r + (i - 1) * 2 * r;
    const hi = Math.max(lo, to - r - (k - i) * 2 * r);
    const at = Math.min(Math.max(timeToX(screen, notes[i]!.start), lo), hi);
    const y0 = rowY(notes[i - 1]!.midi);
    const y1 = rowY(notes[i]!.midi);
    d += ` L${at - r},${y0} C${at},${y0} ${at - (r * 4) / 14},${y1} ${at + (r * 10) / 14},${y1}`;
    dots.push([at - r, y0], [at + (r * 10) / 14, y1]);
  }
  d += ` L${to},${rowY(notes[k]!.midi)}`;
  return (
    <G>
      <Path d={d} fill="none" stroke={stroke} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" strokeOpacity={0.75} />
      {dots.map(([x, y], i) => (
        <Circle key={i} cx={x} cy={y} r={2.6} fill={stroke} />
      ))}
    </G>
  );
}

const styles = StyleSheet.create({
  frame: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: color.hair, backgroundColor: color.bg },
  hit: { position: "absolute" },
});
