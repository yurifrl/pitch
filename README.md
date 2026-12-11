# pitch — step 0: timing and pitch

Answers two questions, cheaply, before any app exists: **where does each syllable of a song
start**, and **at what note is it sung**? ElevenLabs forced alignment gives the first answer, a
small RMVPE service gives the second, and together they become a chart: every syllable with a
time and a note, a click track to check the timing by ear, and a guide track to hear the melody.

Step 0 of `.agents/plans/2026-12-10_pitch-karaoke-app.md` (build order row 0). Two halves, two
commands: `scripts/timing-test.ts` for timing, `scripts/pitch-test.ts` for pitch. Neither is the
app.

## What "good enough" means

The plan's pass mark: take 20 syllables in a row from the second verse and play
`elevenlabs.mix.wav`. The timing is good enough when **16 of 20 clicks land within a tenth of a
second** of the sung syllable. The tool prints the mark but never claims it was met — it cannot
hear the voice; that call is yours.

## One timer, one interface

`timing/types.ts` declares `LyricTimer`: audio and lyrics in, a time per word out, plus the raw
response and what it cost. `timing/elevenlabs.ts` is its one implementation: forced alignment is
given the audio **and the exact lyrics**, and returns a time per character (`characters[]`) plus
words. One request per song.

Because the service is handed the text, its word list is the lyric's word list: word `i` of the
answer belongs to word `i` of the lyrics, and `timing/lyrics.ts` pairs them positionally. A short
answer — a tokeniser that split the text differently — has its missing tail interpolated between
the words that were heard and marked with no confidence.

## Keys

Read from the environment only. Never a flag, never printed, never written to disk. The key is
checked before the song is read or the `--out` folder is created, so a run that cannot finish
refuses first and leaves nothing behind.

```sh
export ELEVENLABS_API_KEY=...
```

## Commands

```sh
# one song, one timing
bun scripts/timing-test.ts --audio song.mp3 --lyrics song.txt --language pt

# replay the committed sample: no key, no network, no bill
# (the folder's own lyrics.txt is used when --lyrics is not given)
bun scripts/timing-test.ts --from fixtures/song --out out/sample

bun test              # no key needed
bun run typecheck
```

Flags: `--out <folder>` (default `out/<song name>`), `--language <iso-639-1>` (omitted lets the
service decide).

The answer lands in `<out>` as four files:

| File | What it is |
| --- | --- |
| `elevenlabs.raw.json` | what the service answered, exactly as it arrived (wrapped so `--from` can rebuild from it) |
| `elevenlabs.timing.json` | the syllables derived from it: text, start, end, confidence, word break, per line |
| `elevenlabs.clicks.wav` | one short click at the start of every syllable; the first syllable of each line clicks higher |
| `elevenlabs.mix.wav` | the clicks mixed under the song, when `--audio` is given |

`--out` is always a folder, created if missing, and it refuses to write into the committed
`fixtures/`.

## What it costs

For a 4-minute song: **$0.0133**, at $0.20 per hour of audio billed per second. ElevenLabs'
response carries no money field, so the report prints an estimate from the uploaded audio's
length and says so.

## Design choices

- **Syllables from spelling, not from a hyphenation library.** `hyphenation.pt` places line
  breaks, and TeX patterns never break a two-syllable word ("cantar" stays whole), so they are
  the wrong tool. `timing/syllables.ts` applies vowel-nucleus rules for Portuguese (hiatus,
  digraphs `nh`/`lh`/`ch`/`qu`/`gu`, diphthongs, a written hyphen is a boundary) and a simpler
  consonant-run rule for English. English is the fallback and gets some words wrong ("family" →
  "fa-mi-ly"); the confidence column is what tells you which rows to check.
- **Times for syllables.** Each syllable starts where its first letter starts and ends where the
  next syllable starts; a word with no character times has its span shared out by letter count.
- **Confidence is honest, not decorative.** 1 for a word the service placed, 0 when the word was
  never placed and its time was spread between its neighbours, and 0 for every syllable of a
  line whose whole span is under **60 ms per syllable** — that is too little time for the
  syllables to have been sung one after another, so the line's times are not trusted. Rows below
  0.5 are marked `?` and counted.

## What the documentation settles

Read on 2026-12-11. Everything the code asserts about the request or the response is on this
list.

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
  backing vocals) is undocumented. A real run settles it; the code pairs positionally and marks
  the tail it could not place.

## The pitch model service

`server/pitch-model/` is a small Python service that turns a song into a pitch line with RMVPE,
the vocal-pitch model from *RMVPE: A Robust Model for Vocal Pitch Estimation in Polyphonic Music*
(<https://arxiv.org/abs/2306.15412>). ElevenLabs says *when* each syllable is sung; this says *at
what note*. It runs on the full mix — no voice separation — because the model was trained to
ignore accompaniment.

It speaks HTTP on port 8000:

| Route | What it does |
| --- | --- |
| `GET /health` | `{"status":"ok","model_loaded":true,"model":"rmvpe","device":"cpu"}`; `503` and `"status":"loading"` before the model is in memory. No secret. |
| `POST /pitch` | multipart field `file` (audio) → `{"hop_ms":10,"frames":[[440.0,0.82],[0,0.01], …],"duration":201.4,"model":"rmvpe","device":"cpu","seconds_taken":3.9}` |

`frames` is one pair per 10 ms of audio, in order: hertz (`0` when nothing was sung) and the
model's confidence, which is its salience peak — sigmoid output, so 0 to 1. A frame is reported
unvoiced when that peak is under `PITCH_CONFIDENCE_THRESHOLD`.

Every request needs `X-Pitch-Secret: $PITCH_SECRET`. There is no open mode: with `PITCH_SECRET`
unset the process refuses to start, and a missing or wrong header is `401`. The caps are checked
before the audio is decoded (`413`), and an undecodable upload is `400`. ffmpeg decodes whatever
the client sends — mp3, m4a, wav, the audio track of a video.

| Environment | Default | What it does |
| --- | --- | --- |
| `PITCH_SECRET` | — | required; the shared secret above |
| `PITCH_MODEL_PATH` | `/models/rmvpe.pt` | the checkpoint |
| `PITCH_DEVICE` | `cuda` if a card is visible, else `cpu`; the image sets `cpu` | where the model runs |
| `PITCH_MAX_UPLOAD_MB` | `64` | upload size cap |
| `PITCH_MAX_AUDIO_SECONDS` | `900` | decoded length cap, i.e. fifteen minutes |
| `PITCH_CONFIDENCE_THRESHOLD` | `0.03` | below this a frame is unvoiced |
| `PITCH_FAKE_MODEL` | off | serve silence without the weights, to check the wiring |
| `PITCH_PORT` | `8000` | uvicorn's port |

## Measuring a song

```sh
export PITCH_SECRET=...            # the same value the service was started with

# the song, and the timing an earlier run derived from it
bun scripts/pitch-test.ts \
  --audio song.mp3 \
  --timing out/song/elevenlabs.timing.json \
  --server https://pitch-model.syscd.space \
  --out out/song

# replay the committed sample: no network, no secret, no GPU
bun scripts/pitch-test.ts --from fixtures/pitch --out out/sample
```

Flags: `--audio <song>`, `--timing <*.timing.json>`, `--server <base url>`, `--out <folder>`
(default `out/<song name>`), `--title <name>` (defaults to the song's file name), `--from
<folder>` to replay a saved answer. A live run needs the secret before it reads anything or
creates the folder; `--from` needs neither secret nor server.

The run writes four files into `--out`:

| File | What it is |
| --- | --- |
| `pitch.raw.json` | what the service answered, exactly as it arrived |
| `chart.json` | the SongChart: every syllable with its note or notes, per lyric line |
| `guide.wav` | each chart note as a sine tone, so the melody can be heard without the song |
| `guide.mix.wav` | the guide tones under the song, when `--audio` is given |

and prints the table the owner actually reads:

```
  syllable    note          start      end  conf
  Vo          A4             1.00     1.50  1.00
  cê          A4             1.50     2.00  1.00
```

`chart/build.ts` does the folding: it takes the voiced frames inside each syllable's span and
picks one note at their median pitch — or two, when both halves last at least
`minSplitSeconds`, each is steady, and the two medians are at least `minSplitSemitones` apart.
A syllable with no voiced frame gets no note and is left out of the guide track; the table still
lists it.

## Seeing the chart

The owner cannot judge a chart from sound alone, so the chart gets drawn on the singing screen
the app will use:

```sh
bun scripts/preview.ts \
  --chart out/song/chart.json \
  --pitch out/song/pitch.raw.json \
  --audio song.mp3 \
  [--start 60] [--seconds 90] [--title "Song name"] \
  --out out/song/preview.html
```

One self-contained HTML file — no requests, no server, opens on a phone. It carries 90 seconds of
the song as a mono 40 kbps mp3 data URL, cut sample-accurately with `ffmpeg`, and plays it while
the chart moves with it. Without `--start` the excerpt begins at the phrase nearest 30% of the
song, which is usually the second verse. `--title` names the song on the card where a video would
be, so a preview of a renamed file still reads right. The file refuses to go over 1.5 MB; a longer
`--seconds` is answered with that number, not a bigger page.

On the stage: note names in the left gutter, one row per semitone, and each word on the row of its
first note at the x its time falls on. The measured pitch is the dotted line, the note the chart
claims is the short bar behind each word, and the moving line is now. A word that had to leave its
row to clear its neighbour sits one lane above it; a word with no note at all waits in the strip at
the bottom, because the chart has nothing to place it on. Words the chart marks unsure
(`confidence` under 0.6) are dimmer and carry a `?`.

The legend the page prints is the test: **words should sit on the dotted line; a word above or below
it is a wrong note; a word that lights up before or after you hear it is wrong timing.**

`chart/layout.ts` places a phrase — rows, word positions, note bars, the strip — with a text
measurement the caller supplies, so the build-time preview estimates the width and the page
measures again with the font it draws. `chart/excerpt.ts` cuts the chart and the pitch frames to
the window and rebases every time to the excerpt's start; `scripts/preview-page.ts` is the page
itself, and `scripts/preview-run.ts` is the command's work.

## The image and the cluster

`.github/workflows/pitch-model.yml` runs the pytest suite first and only then builds and pushes
`ghcr.io/yurifrl/pitch-model` on pushes to `main` that touch `server/pitch-model/**`, tagging
`latest`, the commit SHA and `v<version>` read from `pyproject.toml`. The image is multi-arch
(linux/amd64 and linux/arm64) because the service is CPU-only. It uses only `GITHUB_TOKEN` with
`packages: write`.

The Dockerfile is a slim Python base with ffmpeg and PyTorch's **CPU** wheel, running as a non-root
user; the weights are **not** committed: the build downloads them from a commit-pinned URL and
verifies the SHA-256. `torch` comes from `download.pytorch.org/whl/cpu` rather than PyPI, and that
is what removed the CUDA base image and its driver pin: 180 MB of weights and a few seconds on a
couple of cores do not need a card, and the CPU wheel is the one published for both architectures.

`uv.lock` is not committed. It is resolved per platform where it is used — CI, and the image build,
which runs `uv sync` without `--frozen` — and `pyproject.toml` names the three environments that
are supported (linux/x86_64, linux/aarch64, darwin/arm64). A lock resolved on the owner's Mac is
what made the image build fail with "torch has no wheel for the current platform".

`deploy/home-systems/pitch-model.yaml` is the ArgoCD Application for the cluster repo: the support
chart with one Deployment, one ExternalSecret, one Service and one VirtualService. The support
chart attaches every VirtualService to all three gateways, so the one host name answers on four
domains and the gateway decides who can reach it. `pitch-model.syscd.live` and
`pitch-model.syscd.xyz` are served by the `cloudflare` gateway, whose external-dns annotation
points at a Cloudflare Tunnel (`*.cfargotunnel.com`) — that is the internet-facing path.
`pitch-model.syscd.space` is served by the `tailscale` gateway; `*.syscd.space` resolves to the
gateway's MetalLB VIP `192.168.68.201`, a private address, so it works from the LAN and from the
tailnet through the subnet router, not from the open internet. `pitch-model.syscd.dev` goes to
the `dev` gateway. Nothing authenticates in front of any of them, so the shared secret is the
whole of the access control — which is why `.live` deserves a long random value.

Three things are spelled out in that file rather than left to a default: the tag is pinned to
`v0.1.0` instead of `latest`, so a rollout is visible in git; `PITCH_DEVICE=cpu` is set, so the pod
never asks for a card even if one is scheduled beside it; and the probes point at `/health`, which
only answers once the model is in memory. The two caps (`PITCH_MAX_AUDIO_SECONDS`,
`PITCH_MAX_UPLOAD_MB`) are repeated there too, so changing one is a diff and not a surprise.

What the owner still has to do: create the 1Password item `pitch-model` in the `kubernetes` vault
with a field `PITCH_SECRET` (the same value goes in this repo's `.env` for local runs), copy
`deploy/home-systems/pitch-model.yaml` into the cluster repo's `k8s/applications/`, and make the
`ghcr.io/yurifrl/pitch-model` package public — the cluster pulls it anonymously.

## Licence

Read on 2026-12-11. The code and the weights are two different stories, and the weights are the
awkward one.

| What | Licence | Where |
| --- | --- | --- |
| Model code (`DeepUnet`, `E2E`, the mel front end), vendored as one module in `server/pitch-model/pitch_model/rmvpe.py` with `LICENSE-RMVPE` beside it | **Apache-2.0** | <https://github.com/Dream-High/RMVPE/blob/main/LICENSE> |
| Weights `rmvpe.pt` | **MIT text plus a research-use clause** — see below | <https://huggingface.co/lj1995/VoiceConversionWebUI> |

**The weights are the unclear part, and it matters.** `rmvpe.pt` is not published by the paper's
authors: Dream-High/RMVPE ships the architecture and the training code and no checkpoint, and its
README says nothing about weights. The checkpoint everyone uses comes from `lj1995`'s RVC model
bundle, which carries `使用需遵守的协议-LICENSE.txt` — the MIT licence text, followed by one
sentence in Chinese: the software is for **research use only**, whoever uses it or distributes
audio exported from it bears full responsibility, and anyone who does not accept that clause may
not use or cite any code or file in the package. A research-use restriction is not part of MIT,
so the file grants MIT and restricts it in the same breath; and the file covers the bundle, not
this converted checkpoint in particular. The Hugging Face card's `license: mit` metadata repeats
the MIT half and not the clause.

What this repo therefore does: vendors only the Apache-2.0 code, commits no weights, and has the
image download them at build time from
`https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/e6d0c1a17da07c33557852f9dfa2bd44cc75737d/rmvpe.pt`
(SHA-256 `6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193`, 181,184,272 bytes,
checked by the Dockerfile). Personal, non-commercial use sits inside "research use only"; a
commercial product or a redistribution of the weights does not, on this text, have a clear grant.

If that is not acceptable, the drop-in alternatives with settled licences are **torchfcpe** (MIT,
<https://github.com/CNChTu/FCPE>, the FCPE model) and **torchcrepe** (MIT,
<https://github.com/maxrmorrison/torchcrepe>). Both are weaker than RMVPE on a polyphonic mix —
CREPE in particular wants a clean monophonic signal — so the trade is accuracy for a licence that
reads cleanly.

## Layout

```
chart/       pitch math, the SongChart document, the chart builder, guide track, click track,
             layout.ts (a phrase on the singing screen) and excerpt.ts (a window of a chart)
timing/      the LyricTimer interface, the ElevenLabs client, syllable rules, prices
pitch/       the pitch-model client: multipart upload in, PitchFrame[] out
scripts/     timing-test.ts (timing entry), pitch-test.ts (pitch entry), preview.ts (preview
             entry), cli.ts and pitch-run.ts (the two pipelines), options.ts (the flag, out-folder
             and fixtures rules every command shares), preview-run.ts (the preview's work),
             preview-page.ts (the preview page), audio.ts (the only place ffmpeg runs), report.ts,
             wav.ts
server/      pitch-model/: FastAPI app, vendored RMVPE, Dockerfile, pytest suite
deploy/      home-systems/pitch-model.yaml, the ArgoCD Application for the cluster
fixtures/    committed samples, so --from runs with no key, network or bill
test/
```

`fixtures/song` and `fixtures/song-en` are real excerpts: the first three lines of a Portuguese
song and of an English one, cut from saved ElevenLabs answers, so they carry the shape the service
actually returns — a word row for every space and line break, and CRLF line endings. They are what
proves the pairing, and they cover both syllable rule sets. `fixtures/pitch` is two syllables on a
2 s timeline, a perfect fifth apart, so the chart builder's notes are predictable.

## Tests

```sh
bun test        # no network, no key, no GPU
bun run typecheck
```

They pin the documented request shapes and their error paths (both services), the syllable rules
(Portuguese hiatus, diphthong, digraphs, hyphen; five English words), syllable times from
characters and from proportional spreading, the click track (positions, the higher line-start
track, the pitch client (header, multipart field, refusals, frame conversion), the layout of a
phrase (a word on its note's row, no two words overlapping, the strip for words with no note, the
font shrinking on a tall phrase, pitch lines breaking at silence), excerpt slicing (rebasing,
clipping at the window's edges, which frames survive), and two end-to-end `--from` runs that check
the printed tables and that the files land inside `--out` and nowhere else.

The service has its own suite:

```sh
cd server/pitch-model && uv sync && uv run pytest
```

ffmpeg must be on the `PATH` (the audio tests decode real bytes). `uv sync` resolves for this
platform and writes `uv.lock` here, untracked, which is intended: see the note above on why the
lock is not committed.

The suite covers the settings, the audio caps and the decode timeout, the HTTP contract with a stub
model, the salience decoding arithmetic, and — when a checkpoint is present at `PITCH_MODEL_PATH` or
`~/.cache/pitch-model/rmvpe.pt` — the real network on synthetic tones: 220 Hz, 440 Hz and 660 Hz
come back within 2% and silence comes back unvoiced. That last test is the one that proves the
port is faithful; it is skipped when the weights are absent, because they are not in this repo.
