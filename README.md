# pitch — step 0: timing

Answers one question, cheaply, before any app exists: **where does each syllable of a song
start?** One song and its lyrics go to one or both timing services; each answer becomes a
click track (one click at the start of every syllable) and a printed table of syllable, start,
end and confidence. Play a click track over the song and the timing stops being a table: you
hear whether the clicks land on the voice.

Step 0 of `.agents/plans/2026-12-10_pitch-karaoke-app.md` (build order row 0). Timing only —
nothing here measures pitch. No app, no server, no screens.

## What "good enough" means

The plan's pass mark: take 20 syllables in a row from the second verse and play
`<service>.mix.wav`. The timing is good enough when **16 of 20 clicks land within a tenth of a
second** of the sung syllable. The tool prints the mark but never claims it was met — it cannot
hear the voice; that call is yours.

## The two services, one interface

`timing/types.ts` declares `LyricTimer`: audio and lyrics in, a time per word out, plus the
raw response and what it cost. Two implementations:

| Service | What it is given | What it returns | Used here |
| --- | --- | --- | --- |
| ElevenLabs forced alignment | the audio **and the exact lyrics** | a time per character (`characters[]`), plus words | one request per song |
| OpenRouter speech-to-text | the audio **only** | a time per word (`words[]`), no characters | 60 s pieces, merged |

That difference drives everything downstream. ElevenLabs knows the text, so its times are per
character and syllables fall out of it directly. OpenRouter transcribes what it hears, so its
word list drifts from the lyrics (misspellings, backing vocals, skipped lines); `timing/match.ts`
lines the two lists up in order and marks what it could not match.

## Keys

Read from the environment only. Never a flag, never printed, never written to disk. Every key a
run needs is checked before the song is read or the `--out` folder is created, so a run that
cannot finish refuses first and leaves nothing behind.

```sh
export ELEVENLABS_API_KEY=...
export OPENROUTER_API_KEY=...
```

## Commands

```sh
# both services, one song
bun scripts/timing-test.ts --audio song.mp3 --lyrics song.txt --language pt

# one of them
bun scripts/timing-test.ts --audio song.mp3 --lyrics song.txt --service openrouter

# replay the committed sample: no keys, no network, no bill
# (the folder's own lyrics.txt is used when --lyrics is not given)
bun scripts/timing-test.ts --from fixtures/song --out out/sample

bun test              # no key needed
bun run typecheck

Flags: `--service elevenlabs|openrouter|both` (default `both`), `--out <folder>` (default
`out/<song name>`), `--language <iso-639-1>` (omitted lets the service decide), `--model
<openrouter model>` (default `openai/whisper-large-v3`), `--piece-seconds <n>` (default 60),
`--overlap-seconds <n>` (default 2).

Each service lands in `<out>` as four files:

| File | What it is |
| --- | --- |
| `<service>.raw.json` | what the service answered, exactly as it arrived (wrapped so `--from` can rebuild from it) |
| `<service>.timing.json` | the syllables derived from it: text, start, end, confidence, per line |
| `<service>.clicks.wav` | one short click at the start of every syllable; the first syllable of each line clicks higher |
| `<service>.mix.wav` | the clicks mixed under the song, when `--audio` is given |

`--out` is always a folder, created if missing, and it refuses to write into the committed
`fixtures/`.

## What it costs

Per service, for a 4-minute song. The report prints the same number per run and says where it
came from; ElevenLabs' is an estimate (no money field in its response), OpenRouter's is a
reading whenever every piece returns `usage.cost`.

| Service | Rate | 4-minute song |
| --- | --- | --- |
| ElevenLabs forced alignment | $0.20 per hour of audio, billed per second | **$0.0133** |
| OpenRouter, default `openai/whisper-large-v3` | $0.0000075 per second (DeepInfra) | **$0.0019** |
| OpenRouter, cheapest word-timestamp model (`nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b`) | $0.000003325 per second (Morph) | $0.0008 |
| OpenRouter, dearest (`openai/whisper-1`) | $0.0001 per second (OpenAI) | $0.0248 |

The OpenRouter figure includes the overlap: 60 s pieces with a 2 s overlap bill 248 s for a
240 s song. Prices are read from the per-model endpoint list on the day the table was written
(`timing/prices.ts`); a model it does not know is reported as unknown rather than guessed.

## Design choices

- **60 s pieces, 2 s overlap.** The endpoint's upstream timeout is 60 s, so one request cannot
  hold a song. The overlap exists because a word starting at the very end of a piece is often
  timed by neither piece; 2 s covers any single sung word and costs ~3% extra. The seam between
  two pieces is the middle of their overlap, and a word belongs to the piece whose half contains
  its midpoint — a rule that cannot drop a word and needs no agreement on spelling.
- **Default model `openai/whisper-large-v3`.** It supports `timestamp_granularities: ["word"]`,
  it is the classic choice for messy audio, and at $0.0018 for four minutes it costs about what
  the plan predicted ("about $0.002 a song"). The cheaper turbo variants are listed in
  `timing/prices.ts` if the large model proves no better on singing.
- **Syllables from spelling, not from a hyphenation library.** `hyphenation.pt` places line
  breaks, and TeX patterns never break a two-syllable word ("cantar" stays whole), so they are
  the wrong tool. `timing/syllables.ts` applies vowel-nucleus rules for Portuguese (hiatus,
  digraphs `nh`/`lh`/`ch`/`qu`/`gu`, diphthongs, a written hyphen is a boundary) and a simpler
  consonant-run rule for English. English is the fallback and gets some words wrong ("family" →
  "fa-mi-ly"); the confidence column is what tells you which rows to check.
- **Times for syllables.** With character times (ElevenLabs) each syllable starts where its
  first letter starts and ends where the next syllable starts. Without them (OpenRouter) the
  word's span is shared out by letter count.
- **Confidence is honest, not decorative.** 1 for a word matched exactly, 0.7 for a near match,
  lower when the service's own word confidence is lower, and 0 when the word was never heard and
  its time was spread between its neighbours. Rows below 0.5 are marked `?` and counted.

## What the documentation settles

Read on 2026-12-11. Everything the code asserts about a request or a response is on this list.

**ElevenLabs forced alignment** — <https://elevenlabs.io/docs/overview/capabilities/forced-alignment>,
<https://elevenlabs.io/docs/api-reference/forced-alignment/create>,
<https://elevenlabs.io/docs/api-reference/authentication>

| Fact | Source |
| --- | --- |
| `POST https://api.elevenlabs.io/v1/forced-alignment`, `xi-api-key: <key>` | endpoint reference |
| Exactly two parts, `multipart/form-data`: `file` (binary) and `text` (plain string, not JSON-wrapped) | endpoint reference |
| 200 body: `{characters:[{text,start,end}], words:[{text,start,end,loss}], loss}`, seconds as doubles | endpoint reference |
| The one documented error is `422` with `detail: [{loc,msg,type}]` | endpoint reference |
| Billed "at the same rate as Speech to Text": $0.20 per hour, per second, no minimum | capability page, pricing page |

**OpenRouter speech-to-text** — <https://openrouter.ai/docs/guides/overview/multimodal/stt.md>,
<https://openrouter.ai/docs/api/api-reference/stt/create-transcription.md>,
<https://openrouter.ai/api/v1/audio/transcriptions/models>

| Fact | Source |
| --- | --- |
| `POST https://openrouter.ai/api/v1/audio/transcriptions`, `Authorization: Bearer <key>` | guide, endpoint reference |
| Body: `{model, input_audio:{data:<base64>,format}, language?, response_format, timestamp_granularities?}`; audio inline is base64, **not** a data URI | guide, `STTRequest` schema |
| `response_format` must be `verbose_json` for timestamps; `json`/`text`/`srt`/`vtt`/`diarize_json` carry none — `text`/`srt`/`vtt` are rejected with 400 | guide |
| `timestamp_granularities` enum is exactly `["word","segment"]` — **there is no character granularity** | guide, schema |
| `verbose_json` word entry: `{word,start,end}` required, plus optional `confidence`, `speaker`, `type` | `STTWord` schema |
| `usage.cost` is the request's total in USD; `usage.seconds` is the audio duration | `STTUsage` schema |
| 25 MB request cap, and the upstream provider timeout is 60 s — "split long recordings into smaller segments" | guide, best practices |

## What it leaves open

- **ElevenLabs has no published price for forced alignment itself.** The $0.20/hour is the
  speech-to-text rate the capability page says it bills at. Its response carries no duration and
  no cost field, so the report's number is an estimate from the uploaded audio's length.
- **ElevenLabs' limits contradict each other.** The capability page says 3 GB / 10 h / 675,000
  characters; the endpoint reference says the file "must be less than 1 GB". The client sends the
  whole song and reports what the service says, rather than pre-rejecting.
- **ElevenLabs `loss` direction is unstated.** It is "an average alignment loss/confidence
  score" with no range and no direction, so it is kept in the saved response and not used.
- **What ElevenLabs does when the text and the audio disagree** (extra lines, unsung lines,
  backing vocals) is undocumented. A real run settles it; the code does not guess.
- **Whether OpenRouter's prices are per second or per token** is not stated for audio models: the
  catalog exposes no pricing at all, and the per-model endpoint list shows `pricing.prompt`
  without a unit. The table's cross-checks (Whisper-1 = $0.006/min, Scribe = $0.22/hour) say
  seconds, and `usage.cost` overrides the estimate on every live run anyway.
- **How well any of this handles singing** — vibrato, backing vocals, a held note across a word
  boundary — is exactly what this step exists to measure, by ear.
- **Portuguese support** is documented for ElevenLabs (29 languages) but not listed per model
  for OpenRouter, where `language` is an ISO-639-1 hint the provider may ignore. Compare
  `--language pt` against no language at all.

## Layout

```
chart/       pitch math, the SongChart document, the chart builder, guide track, click track
timing/      the LyricTimer interface, the two clients, syllable rules, word matching,
             piece planning/merging, prices
scripts/     timing-test.ts (entry), cli.ts (pipeline), audio.ts (the only place ffmpeg runs),
             report.ts, wav.ts
fixtures/    a committed sample answer from each service, so --from runs with no key or bill
test/
```

`chart/build.ts` and `chart/guide.ts` are the pitch half of step 0, kept and tested; they are
not wired into the timing command, because the pitch model is a later change.

`fixtures/song` is synthetic: 36 Portuguese syllables in four lines, one hand-written
character timing (ElevenLabs) and one word timing with a dropped word, a misspelling and an
extra backing vocal (OpenRouter). It proves the plumbing — matching, interpolation, the seam,
the click track — not the services.

## Tests

```sh
bun test        # 59 tests, no network and no key
```

They pin the two documented request shapes and their error paths, the syllable rules
(Portuguese hiatus, diphthong, digraphs, hyphen; five English words), syllable times from
characters and from proportional spreading, the click track (positions, the higher line-start
click, silence between), word matching and interpolation, the piece plan and the seam rule, the
chart builder and guide track, and an end-to-end `--from` run that checks the printed table and
that the six files land inside `--out` and nowhere else.
