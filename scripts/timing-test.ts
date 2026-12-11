#!/usr/bin/env bun
/**
 * Step 0 of the pitch plan (plan: build order row 0).
 *
 * One song and its lyrics go to both timing services. For each service this
 * prints every syllable with the time it starts and ends, then writes four
 * files the owner can listen to and inspect:
 *
 *   <service>.clicks.wav   one click at the start of every syllable
 *   <service>.mix.wav      the clicks under the song, when the song is given
 *   <service>.timing.json  the syllables this program derived
 *   <service>.raw.json     exactly what the service answered
 *
 * Judgment is by ear, over the song: 20 syllables in a row from the second
 * verse, at least 16 of them starting within 0.1 s of the sung syllable.
 *
 * Usage:
 *   bun scripts/timing-test.ts --audio song.mp3 --lyrics song.txt
 *   bun scripts/timing-test.ts --audio song.mp3 --lyrics song.txt --service openrouter
 *   bun scripts/timing-test.ts --from fixtures/song --out /tmp/timing   (no keys, no bill)
 *
 * Keys, read from the environment and never printed:
 *   ELEVENLABS_API_KEY   for --service elevenlabs or both
 *   OPENROUTER_API_KEY   for --service openrouter or both
 */

import { DEFAULT_MODEL } from "../timing/openrouter";
import { describeError, parseRunOptions, runSurvey } from "./cli";

const USAGE = `timing-test — where does each syllable of a song start?

  bun scripts/timing-test.ts --audio <song> --lyrics <file.txt> [options]
  bun scripts/timing-test.ts --from <folder> [--lyrics <file.txt>] [options]

Options
  --service elevenlabs|openrouter|both   default: both
  --out <folder>                         default: out/<song name>
  --language <iso-639-1>                 e.g. pt; omitted lets the service decide
  --model <openrouter model>             default: ${DEFAULT_MODEL}
  --piece-seconds <n>                    length of one OpenRouter request (default 60)
  --overlap-seconds <n>                  overlap between requests (default 2)

The pass mark is by ear: play <service>.mix.wav and listen to 20 syllables in
a row from the second verse. The service is good enough when at least 16 of the
20 clicks land within a tenth of a second of the sung syllable.
`;

async function main(argv: readonly string[]): Promise<number> {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return argv.length === 0 ? 2 : 0;
  }

  const options = parseRunOptions(argv);
  const { results, reports } = await runSurvey({
    options,
    log: (line) => console.log(`  · ${line}`),
  });

  for (const report of reports) console.log(`\n${report}`);

  console.log("\nwrote");
  for (const result of results) {
    for (const file of result.files) console.log(`  ${file}`);
  }
  console.log(`\nlisten: play each <service>.mix.wav over the song, or <service>.clicks.wav alone.`);
  return 0;
}

try {
  process.exitCode = await main(Bun.argv.slice(2));
} catch (error) {
  const { message, exitCode } = describeError(error);
  console.error(message);
  process.exitCode = exitCode;
}
