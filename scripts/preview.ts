#!/usr/bin/env bun
/**
 * The command behind the chart preview.
 *
 * `bun scripts/preview.ts --chart out/pt/chart.json --pitch out/pt/pitch.raw.json \
 *   --audio out/songs/pt.mp3 [--start 60 --seconds 90] [--title "Anunciação"] \
 *   --out out/pt/preview.html`
 *
 * Writes one self-contained HTML page: it plays the excerpt and moves the chart
 * with it, so a song's chart can be judged by eye instead of by ear.
 */

import { describeError } from "./cli";
import { parsePreviewOptions, runPreview } from "./preview-run";

async function main(argv: readonly string[]): Promise<number> {
  const options = parsePreviewOptions(argv);
  const { report } = await runPreview({ options, log: (line) => console.log(line) });
  console.log(report);
  return 0;
}

try {
  process.exitCode = await main(Bun.argv.slice(2));
} catch (error) {
  const { message, exitCode } = describeError(error);
  console.error(message);
  process.exitCode = exitCode;
}
