#!/usr/bin/env bun
/**
 * Step 0 of the pitch plan (plan: build order row 0).
 *
 * Sends a song to Music.ai, then prints, syllable by syllable, when each one
 * starts and which note it is sung on, plus what the run cost and how long it
 * took. Spot-check 20 rows by ear: the API is good enough for a karaoke chart
 * when at least 16 of 20 start within 0.12 s and at least 16 of 20 sit within
 * one semitone of what you hear.
 *
 *   bun scripts/service-test.ts --audio song.mp3 --lyrics song.txt \
 *     --workflow <workflow-slug> \
 *     --param inputUrl=@audio
 *
 *   bun scripts/service-test.ts --from ./out/2026-12-10-1402
 *   bun scripts/service-test.ts --list-workflows
 */

import { mkdir } from "node:fs/promises";
import { JobFailedError, MusicAiClient, MusicAiError } from "../providers/musicai";
import { PUBLISHED_RATES, parseRate, type Rate } from "./cost";
import {
  UsageError,
  describeError,
  first,
  parseFlags,
  parseParams,
  renderFolder,
  required,
  runSurvey,
} from "./cli";

const HELP = `Ask Music.ai whether it can chart a song well enough for karaoke.

  bun scripts/service-test.ts --audio <file> --lyrics <file> --workflow <slug> \\
    --param name=value [...]
  bun scripts/service-test.ts --from <results-dir> [--out <chart.json>]
  bun scripts/service-test.ts --list-workflows

Run flags
  --audio <file>          Song to send. Required unless --from.
  --workflow <slug>       Workflow slug from --list-workflows or the dashboard.
                          Omitted: the slugs this key can run are printed.
  --param name=value      Workflow parameter, repeatable. "name=@audio" sends the
                          uploaded song's URL, "name=@lyrics" the uploaded lyrics
                          (converted to the documented subtitle JSON). One value
                          must be @audio.
  --lyrics <file>         Plain-text lyrics, one line per sung line. Uploaded as
                          subtitle JSON when a --param asks for @lyrics, and used
                          to number lines in the printed table.
  --language <code>       Language hint sent as the "language" parameter
                          (e.g. pt). Omitted means the service auto-detects,
                          which is billed separately.
  --title <text>          Song title in the report (default: file name).
  --content-type <mime>   Override the guessed upload type.
  --out <dir>             Where result files land (default: out/<timestamp>).
  --rate "name=price"     Per-minute price used for the cost estimate,
                          repeatable. Defaults to the four published prices in
                          scripts/cost.ts.

Offline flags
  --from <dir>            Build and print the table from files a previous run
                          saved. Needs no API key.
  --out <file>            Where chart.json goes (default: <dir>/chart.json).

Other
  --list-workflows        List the workflow slugs this key can run.
  --help                  This text.

Environment
  MUSICAI_API_KEY         API key (or MUSIC_AI_API_KEY); create it at
                          https://music.ai/dash/org/_/settings.
`;

const timestamp = (): string => new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);

async function main(argv: readonly string[]): Promise<number> {
  const { flags } = parseFlags(argv);
  if (argv.length === 0 || flags["help"] !== undefined) {
    process.stdout.write(HELP);
    return 0;
  }

  const apiKey = process.env["MUSICAI_API_KEY"] ?? process.env["MUSIC_AI_API_KEY"];
  const client =
    apiKey === undefined
      ? null
      : new MusicAiClient({ apiKey, fetch: (input, init) => fetch(input, init) });

  if (flags["list-workflows"] !== undefined) {
    if (!client) throw new UsageError("MUSICAI_API_KEY is not set");
    for (const workflow of await client.listWorkflows()) {
      process.stdout.write(`${workflow.slug}\t${workflow.name}\n`);
    }
    return 0;
  }

  const rateFlags = flags["rate"];
  const rates: readonly Rate[] =
    rateFlags === undefined ? PUBLISHED_RATES : rateFlags.map((value) => parseRate(value));

  const from = first(flags, "from");
  if (from !== undefined) {
    const out = first(flags, "out");
    const result = await renderFolder({
      dir: from,
      title: first(flags, "title"),
      language: first(flags, "language"),
      lyricsPath: first(flags, "lyrics"),
      outPath: out,
      rates,
    });
    process.stdout.write(
      `${result.report}\n\nchart: ${result.chartPath}\nguide: ${result.guidePath}\n`,
    );
    return 0;
  }

  if (!client) throw new UsageError("MUSICAI_API_KEY is not set (or MUSIC_AI_API_KEY)");
  const audioPath = required(flags, "audio");
  const workflow = first(flags, "workflow");
  if (workflow === undefined) {
    const slugs = (await client.listWorkflows()).map((w) => w.slug);
    throw new UsageError(
      `--workflow is required. This key can run: ${slugs.length > 0 ? slugs.join(", ") : "no workflows — create one in the dashboard first"}`,
    );
  }
  const resultsDir = first(flags, "out") ?? `out/${timestamp()}`;
  await mkdir(resultsDir, { recursive: true });

  const result = await runSurvey({
    client,
    workflow,
    params: parseParams(flags["param"]),
    audioPath,
    lyricsPath: first(flags, "lyrics"),
    language: first(flags, "language"),
    title: first(flags, "title"),
    contentType: first(flags, "content-type"),
    resultsDir,
    rates,
  });

  process.stdout.write(`${result.report}\n\n`);
  process.stdout.write(
    `job ${result.jobId}; files: ${result.resultsDir}\nguide: ${result.guidePath}\n`,
  );
  if (result.unrecognized.length > 0) {
    process.stdout.write(
      `not parsed (kept for inspection): ${result.unrecognized.join(", ")}\n` +
        "  Open one and extend providers/normalize.ts to its columns.\n",
    );
  }
  process.stdout.write(
    `\nSpot-check 20 rows by ear. Ready to build on when 16+ start within 0.12 s\n` +
      `and 16+ notes are within one semitone. Then re-print without the service:\n` +
      `  bun scripts/service-test.ts --from ${result.resultsDir}\n`,
  );
  return 0;
}

try {
  process.exitCode = await main(Bun.argv.slice(2));
} catch (error) {
  const { message, exitCode } = describeError(error);
  process.stderr.write(`${message}\n`);
  if (exitCode === 2) process.stderr.write(`\n${HELP}`);
  if (error instanceof JobFailedError || error instanceof MusicAiError) {
    process.stderr.write("\nNothing was retried: the request itself is the open question.\n");
  }
  process.exitCode = exitCode;
}
