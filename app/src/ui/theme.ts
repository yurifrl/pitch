/**
 * The mocks' palette and type, as React Native values. Taken from the `:root`
 * of `.agents/mocks/pitch-karaoke/s1-library.html`, which every screen shares.
 */

import { Platform } from "react-native";

export const color = {
  bg: "#0B0D10",
  panel: "#13161B",
  panel2: "#1A1E24",
  panel3: "#22272F",
  hair: "rgba(237,230,216,0.07)",
  hair2: "rgba(237,230,216,0.14)",
  ink: "#EFE8DA",
  ink2: "#A59E92",
  ink3: "#69655E",
  /** The singer's own voice, and anything live. */
  voice: "#5CC8FF",
  ok: "#3DDC97",
  near: "#FFC247",
  off: "#FF5D5D",
  /** The cream of the main call to action. */
  cur: "#F7F1E4",
  /** Text on cream. */
  onCur: "#0B0D10",
  onCurSoft: "#4A463F",
  okSoft: "rgba(61,220,151,0.14)",
  nearSoft: "rgba(255,194,71,0.13)",
  offSoft: "rgba(255,93,93,0.13)",
  voiceSoft: "rgba(92,200,255,0.12)",
} as const;

/** Avenir Next on iOS and in the browser preview, as the mocks use; the system face elsewhere. */
export const font = {
  ui: Platform.select({
    ios: "Avenir Next",
    web: '"Avenir Next", "Avenir", "Segoe UI", system-ui, sans-serif',
    default: undefined,
  }),
  mono: Platform.select({
    ios: "Menlo",
    web: '"SF Mono", ui-monospace, Menlo, monospace',
    default: "monospace",
  }),
} as const;

/** The mocks' screen edge, card radius and row rhythm. */
export const space = {
  edge: 16,
  radius: 18,
} as const;
