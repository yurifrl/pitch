# pitch — step 0

Answers one question, cheaply: **can Music.ai chart a song well enough to build the
karaoke-with-pitch app on?** It sends one song to Music.ai, then prints every syllable
with the time it starts and ends and the note it is sung on. You listen to the song and
check twenty of those rows against your ear.

Step 0 of `.agents/plans/2026-12-10_pitch-karaoke-app.md`. No app, no server, no screens.

## What "good enough" means

Spot-check 20 syllables by ear: **16 of 20 start within 0.12 s** of where you hear them and
**16 of 20 are within one semitone** of the sung note. Below that, the plan's editor has to
fix more than it can afford to.

## Setup, once

1. Account and API key: sign up at <https://music.ai/dash/auth/signup>, then create an
   application and copy its key at <https://music.ai/dash/org/_/settings>. A job can only be
   read back with the key that created it.
2. **Build a workflow in the dashboard.** This is the part the docs do not do for you. The
   API takes a workflow *slug*, not module names, and the docs publish no list of slugs — only
   an authenticated `GET /workflow` returns them. In the workflow builder, chain:

   | Step | Module (dashboard name) | What it gives |
   | --- | --- | --- |
   | 1 | Stem separation — Vocals stems | the vocal stem the pitch tracker listens to |
   | 2 | Stem separation — Instrumental stem | backing track (not needed for the spot check) |
   | 3 | Lyrics and Speech Alignment | aligned lyrics: audio + subtitle in, JSON out |
   | 4 | Classification — Vocal Pitch Tracker | notes with start/end timestamps |

   Feed step 3 and step 4 the vocal stem, not the original audio. Name the workflow, then
   `bun scripts/service-test.ts --list-workflows` prints the slug to pass as `--workflow`.
3. Export the key into the environment. Never a flag, never a file this repo writes:

   ```sh
   export MUSICAI_API_KEY=...        # MUSIC_AI_API_KEY also works
   ```

## Commands

```sh
bun scripts/service-test.ts --list-workflows
bun scripts/service-test.ts --audio song.mp3 --lyrics song.txt \
  --workflow <slug> \
  --param inputFileUrl=@audio --param subtitleInputFileUrl=@lyrics
bun scripts/service-test.ts --from out/2026-12-10-14-30     # re-print, no key, no network
bun test                                                    # no key needed
bun run typecheck
```

`--param` names must match what your workflow's modules call their inputs. `@audio` and
`@lyrics` are replaced with the uploaded file URLs; the lyrics file is converted to the
documented subtitle JSON (`[{"start","end","text"}]`) first, because plain text is not a
format the alignment module accepts.

The run prints the table, then one summary block: syllable count, how many are below 0.6
confidence (marked `?`), wall-clock per stage, song minutes, and the cost.

**Cost.** Music.ai reports no billed amount per job — nothing in the API returns one. The
printed number is an estimate from the published per-minute list prices
(<https://music.ai/pricing/>): alignment $0.09/min + pitch tracker $0.05/min + vocals stem
$0.10/min + instrumental stem $0.05/min = **$0.29/min**, so a 4-minute song is about
**$1.16**. `--rate "name=price"` drops or re-prices any of them; the page also shows a lower
committed-plan column (pitch tracker $0.0475/min there instead of $0.05).

Every result file the job returns is saved to `--out` (default `out/<timestamp>/`), plus
`job.json` with the service's raw answer and `chart.json` with the built chart. When a file is
not recognised, the run says so and keeps it: the output formats are unpublished, so the
parsers in `providers/normalize.ts` accept several plausible shapes and there is no way to
know in advance which one the service will send.

## What the documentation confirms

| Fact | Source |
| --- | --- |
| Base URL `https://api.music.ai/v1` | <https://music.ai/docs/api/reference/> |
| Auth is one header, `Authorization: <api key>` — the raw key, no `Bearer` | <https://music.ai/docs/api/authentication/> |
| Upload is two steps: `GET /upload` → `{uploadUrl, downloadUrl}` (both temporary), then `PUT` the bytes to `uploadUrl`; the job is given the `downloadUrl` | <https://music.ai/docs/api/file-upload/> |
| `POST /job` takes `{name, workflow, params, metadata?}`; `params` is free-form and workflow-specific | <https://music.ai/docs/api/reference/> |
| Exactly four job states: `QUEUED`, `STARTED`, `SUCCEEDED`, `FAILED` | same |
| Poll `GET /job/:id/status` → `{id, status}`; `GET /job/:id` returns the job with `result`, described as URLs to output files | same |
| `401` = missing or invalid key, `400` = invalid parameters | same |
| `GET /workflow` lists workflows, paginated (`?page=0&size=20`) | same |
| Vocal Pitch Tracker: input `inputUrl`, output `notes` — "Vocal pitch detected from audio with start/end timestamps", MIDI 0–127, names C-1…G9 | <https://music.ai/modules/classification/vocal-pitch-tracker/> |
| Lyrics and Speech Alignment: inputs `audioInputFileUrl` + `subtitleInputFileUrl`, output `alignmentV2` (a URL), "word-by-word and line-by-line aligned data in JSON format"; settings `language`, `alignment`, `diarization` | <https://music.ai/modules/utilities/lyrics-and-speech-alignment/> |
| Subtitle input format: JSON array of `{start, end, text}` | <https://music.ai/docs/api/file-formats/> |
| Price list, per minute: Lyrics and speech alignment (Syllable alignment) $0.09, Vocal pitch tracker $0.05, Vocals stems $0.10, Instrumental stem $0.05, Language identification $0.02 | <https://music.ai/pricing/> |

## What it does not confirm

- **No SDK, no OpenAPI file, no published workflow slugs.** Docs describe modules
  declaratively but the API runs workflows; the module → slug mapping exists only in the
  dashboard. This is why step 2 above is manual.
- **No output schemas.** Every module's output is declared `Type string`, i.e. a URL, and the
  file behind it is never specified. The field names inside `alignmentV2` and `notes` are
  unknown until you download one.
- **No `alignment` setting enum, no `language` enum.** Language is a free-form string that
  defaults to auto-detection; no supported-language list is published anywhere on the site.
- **No cost, no duration, no rate limit, no documented job timeout.** The client polls every
  5 s and gives up after 15 min (its own choice, not a documented limit).
- **Whether the pitch tracker is a curve or a note list.** The page says notes with start/end
  timestamps and mentions no frame rate. `Vocal Pitch Map` is per-MIDI-key aggregate profile
  (<https://music.ai/modules/classification/vocal-pitch-map/>), not a curve either. So the
  first real run answers this: `providers/normalize.ts` reads both `{time, frequency}` frames
  and `{start, end, note}` rows, and the saved files show which one arrived.

## Where the plan disagrees with the documentation

1. **A pitch line vs notes.** The plan's `ChartProvider` returns "a pitch line … the sung
   pitch measured many times a second", and step 3 builds the notes on the phone from it. The
   only two pitch modules published return a note list and a per-key profile — no continuous
   curve. The plan's own escape hatch applies: measure the curve on the phone from the voice
   stem with its own detector. Nothing in the docs contradicts that, and it saves
   $0.05/min.
2. **Syllable-level alignment is sold, not promised.** "Syllable alignment" exists only as a
   priced SKU. The alignment module's prose promises word-by-word and line-by-line. The plan
   assumes syllables and keeps word-level as a fallback; the fallback may be the real
   outcome, and only a real run settles it.
3. **Portuguese is unproven.** The plan assumes pt-BR works. No language list is published;
   multilingual subtitling appears only in workflow marketing copy, and language
   identification is a separate $0.02/min SKU. Test with `--language pt` and compare against
   no language at all.
4. **~$1 per song holds only at the list prices and a ~4-minute song.** At $0.29/min the
   estimate is $1.16 for 4:00, $1.02 for 3:30, $1.45 for 5:00. Drop the instrumental stem if
   the spot check does not need it: $0.24/min.
5. **"Price per minute the provider reports" is not a thing.** The plan wants the add-song
   screen to show cost from the provider's own numbers. The API reports nothing; the price
   table is a web page, so prices live in `scripts/cost.ts` and will drift.

## Layout

```
chart/       SongChart v1, pitch math, chart builder — pure, tested
providers/   Music.ai client and output normalisers
scripts/     service-test.ts (entry), cli.ts (pipeline), report.ts, cost.ts
fixtures/    committed sample outputs so tests and --from run without a key
test/
```

`fixtures/song` is synthetic: 36 Portuguese syllables, four lines, a pitch track derived from
a hand-written melody. It proves the plumbing, not the service.

## Tests

```sh
bun test
```

36 tests, no network and no key. They pin the documented request shapes (header, upload flow,
job body, status polling), the normalisers (nested JSON, CSV, note rows, frame tracks, the
`start`-field ambiguity between alignment and frames), the chart builder (held note, two notes
in one syllable, octave correction, unvoiced syllable, phrase breaks), the cost estimate, and
an end-to-end run against a stub client through `--from`.
