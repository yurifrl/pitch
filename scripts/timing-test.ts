#!/usr/bin/env bun
/**
 * Step 0 of the pitch plan (plan: build order row 0).
 *
 * One song and its lyrics go to ElevenLabs forced alignment. This prints every
 * syllable with the time it starts and ends, then writes four files the owner
 * can listen to and inspect:
 *
 *   elevenlabs.clicks.wav   one click at the start of every syllable
 *   elevenlabs.mix.wav      the clicks under the song, when the song is given
 *   elevenlabs.timing.json  the syllables this program derived
 *   elevenlabs.raw.json     exactly what the service answered
 *
 * Judgment is by ear, over the song: 20 syllables in a row from the second
 * verse, at least 16 of them starting within 0.1 s of the sung syllable.
 *
 * Usage:
 *   bun scripts/timing-test.ts --audio song.mp3 --lyrics song.txt
 *   bun scripts/timing-test.ts --from out/song --out /tmp/timing   (no key, no bill)
 *
 * The key, read from the environment and never printed:
 *   ELEVENLABS_API_KEY
 */

import { describeError, parseRunOptions, runSurvey } from "./cli";

const USAGE = `timing-test — where does each syllable of a song start?

  bun scripts/timing-test.ts --audio <song> --lyrics <file.txt> [options]
  bun scripts/timing-test.ts --from <folder> [--lyrics <file.txt>] [options]

Options
  --out <folder>              default: out/<song name>
  --language <iso-639-1>      e.g. pt; omitted lets the service decide

Needs ELEVENLABS_API_KEY unless --from replays a saved answer.

The pass mark is by ear: play elevenlabs.mix.wav and listen to 20 syllables in
a row from the second verse. The timing is good enough when at least 16 of the
20 clicks land within a tenth of a second of the sung syllable.
`;

async function main(argv: readonly string[]): Promise<number> {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return argv.length === 0 ? 2 : 0;
  }

  const options = parseRunOptions(argv);
  const { result, report } = await runSurvey({
    options,
    log: (line) => console.log(`  · ${line}`),
  });

  console.log(`\n${report}`);

  console.log("\nwrote");
  for (const file of result.files) console.log(`  ${file}`);
  console.log(`\nlisten: play elevenlabs.mix.wav over the song, or elevenlabs.clicks.wav alone.`);
  return 0;
}

try {
  process.exitCode = await main(Bun.argv.slice(2));
} catch (error) {
  const { message, exitCode } = describeError(error);
  console.error(message);
  process.exitCode = exitCode;
}
