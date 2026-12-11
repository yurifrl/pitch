#!/usr/bin/env bun
/**
 * Step 0 of the pitch plan (plan: build order row 0): the song's pitch line.
 *
 * `bun scripts/pitch-test.ts --audio song.mp3 --timing out/song/elevenlabs.timing.json \
 *   --server https://pitch-model.syscd.space [--out out/song]`
 *
 * Prints every syllable with the note it was sung at, and writes the chart, the
 * guide track and the guide mix. `--from out/song` replays a saved answer with
 * no network.
 */

import { parsePitchOptions, runPitch } from "./pitch-run";
import { describeError } from "./cli";

async function main(argv: readonly string[]): Promise<number> {
  const options = parsePitchOptions(argv);
  const { report } = await runPitch({ options, log: (line) => console.log(line) });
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
