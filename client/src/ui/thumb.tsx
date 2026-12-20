/**
 * A song's picture: the mocks' blurred colour fields, one of five, picked from
 * the song's id so a song keeps its colours. The phone keeps no cover art (the
 * server sends a 240p video, not a picture), so this stands in for one.
 */

import { useId } from "react";
import { View, type ViewStyle } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

interface Layer {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly stops: readonly (readonly [offset: number, color: string, opacity: number])[];
}

interface Art {
  readonly base: string;
  readonly layers: readonly Layer[];
}

/** `.art1` … `.art5` from the mocks' CSS. */
const ARTS: readonly Art[] = [
  {
    base: "#141012",
    layers: [
      { cx: 0.1, cy: 0.9, rx: 0.7, ry: 0.9, stops: [[0, "#1E7F8E", 1], [0.7, "#1E7F8E", 0]] },
      { cx: 0.72, cy: 0.3, rx: 0.7, ry: 0.9, stops: [[0, "#F59253", 1], [0.35, "#A8462C", 0.6], [0.7, "#A8462C", 0]] },
    ],
  },
  {
    base: "#0F1418",
    layers: [
      { cx: 0.9, cy: 0.9, rx: 0.6, ry: 0.8, stops: [[0, "#C9844F", 1], [0.7, "#C9844F", 0]] },
      { cx: 0.25, cy: 0.3, rx: 0.7, ry: 0.9, stops: [[0, "#5BB7C9", 1], [0.4, "#1E5A6E", 0.6], [0.75, "#1E5A6E", 0]] },
    ],
  },
  {
    base: "#1C1512",
    layers: [{ cx: 0.6, cy: 0.2, rx: 0.8, ry: 0.9, stops: [[0, "#E9C38A", 1], [0.4, "#8C5A32", 0.5], [0.75, "#8C5A32", 0]] }],
  },
  {
    base: "#120E10",
    layers: [
      { cx: 0.15, cy: 0.2, rx: 0.6, ry: 0.7, stops: [[0, "#3B6E7C", 1], [0.7, "#3B6E7C", 0]] },
      { cx: 0.8, cy: 0.7, rx: 0.7, ry: 0.9, stops: [[0, "#D96A4A", 1], [0.4, "#6E2823", 0.6], [0.75, "#6E2823", 0]] },
    ],
  },
  {
    base: "#0E1210",
    layers: [
      { cx: 0.85, cy: 0.15, rx: 0.6, ry: 0.7, stops: [[0, "#E8A56A", 1], [0.7, "#E8A56A", 0]] },
      { cx: 0.3, cy: 0.7, rx: 0.7, ry: 0.9, stops: [[0, "#7FB59A", 1], [0.4, "#285A46", 0.5], [0.75, "#285A46", 0]] },
    ],
  },
];

/** The same art for the same id, every time. */
export function artIndex(id: string): number {
  // FNV-1a: spreads short ids over the five arts better than a plain polynomial hash.
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619) >>> 0;
  return hash % ARTS.length;
}

export function Thumb({ id, width, height, style }: { id: string; width: number; height: number; style?: ViewStyle }) {
  const art = ARTS[artIndex(id)] ?? ARTS[0]!;
  const prefix = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <View style={[{ width, height, borderRadius: 10, overflow: "hidden", backgroundColor: art.base }, style]}>
      <Svg width={width} height={height}>
        <Defs>
          {art.layers.map((layer, index) => (
            <RadialGradient key={index} id={`${prefix}l${index}`} cx={layer.cx} cy={layer.cy} r={Math.max(layer.rx, layer.ry)} rx={layer.rx} ry={layer.ry} fx={layer.cx} fy={layer.cy}>
              {layer.stops.map(([offset, stop, opacity]) => (
                <Stop key={offset} offset={offset} stopColor={stop} stopOpacity={opacity} />
              ))}
            </RadialGradient>
          ))}
          <RadialGradient id={`${prefix}v`} cx={0.5} cy={0.5} r={0.7}>
            <Stop offset={0.4} stopColor="#000" stopOpacity={0} />
            <Stop offset={1} stopColor="#000" stopOpacity={0.35} />
          </RadialGradient>
        </Defs>
        {art.layers.map((_, index) => (
          <Rect key={index} x={0} y={0} width={width} height={height} fill={`url(#${prefix}l${index})`} />
        ))}
        <Rect x={0} y={0} width={width} height={height} fill={`url(#${prefix}v)`} />
      </Svg>
    </View>
  );
}
