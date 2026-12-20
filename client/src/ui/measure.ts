/**
 * How wide a word is, for `layoutPhrase` and the lyric line, on every screen
 * that draws a phrase (the editor, the singing screen). The browser preview
 * measures with the font it draws; the phone uses the chart package's
 * estimate (`shared/src/chart/measure.ts`), which errs wide.
 */

import { Platform } from "react-native";

import type { MeasureText } from "../../../shared/src/chart/layout";
import { estimateTextWidth } from "../../../shared/src/chart/measure";
import { font } from "./theme";

let measure: MeasureText | null = null;

export function measureText(): MeasureText {
  if (measure !== null) return measure;
  const context = Platform.OS === "web" && typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
  measure =
    context === null
      ? estimateTextWidth
      : (text, size) => {
          context.font = `600 ${size}px ${font.ui ?? "sans-serif"}`;
          return context.measureText(text).width;
        };
  return measure;
}
