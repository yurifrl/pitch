/**
 * A text width estimate for `layoutPhrase` where no font can be measured: on
 * the phone, before a frame is drawn. The same em table as the build-time
 * preview (`api/scripts/preview-run.ts`), which errs wide on purpose: running wide
 * costs a slightly smaller font, running narrow costs a squeezed word.
 * Pure; no I/O.
 */

import type { MeasureText } from "./layout";

export const estimateTextWidth: MeasureText = (text, fontSize) => {
  let em = 0;
  for (const char of text) {
    if (char === " ") em += 0.28;
    else if ("ijltfrI.,;:!|'\"()[]".includes(char)) em += 0.31;
    else if ("mwMW@".includes(char)) em += 0.86;
    else if (char >= "A" && char <= "Z") em += 0.72;
    else em += 0.55;
  }
  return em * fontSize * 1.14;
};
