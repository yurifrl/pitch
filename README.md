# pitch — step 0: timing and pitch

Answers two questions, cheaply, before any app exists: **where does each syllable of a song
start**, and **at what note is it sung**? ElevenLabs forced alignment gives the first answer, a
small RMVPE service gives the second, and together they become a chart: every syllable with a
time and a note, a click track to check the timing by ear, and a guide track to hear the melody.

Step 0 of `.agents/plans/2026-12-10_pitch-karaoke-app.md` (build order row 0). Two halves, two
commands: `api/scripts/timing-test.ts` for timing, `api/scripts/pitch-test.ts` for pitch. Neither
is the app.

## What "good enough" means

The plan's pass mark: take 20 syllables in a row from the second verse and play
`elevenlabs.mix.wav`. The timing is good enough when **16 of 20 clicks land within a tenth of a
second** of the sung syllable. The tool prints the mark but never claims it was met — it cannot
hear the voice; that call is yours.

## One timer, one interface

`api/src/timing/types.ts` declares `LyricTimer`: audio and lyrics in, a time per word out, plus
the raw response and what it cost. `api/src/timing/elevenlabs.ts` is its one implementation:
forced alignment is given the audio **and the exact lyrics**, and returns a time per character
(`characters[]`) plus words. One request per song.

Because the service is handed the text, its word list is the lyric's word list: word `i` of the
answer belongs to word `i` of the lyrics, and `api/src/timing/lyrics.ts` pairs them positionally.
A short answer — a tokeniser that split the text differently — has its missing tail interpolated
between the words that were heard and marked with no confidence.

## Keys

Read from the environment only. Never a flag, never printed, never written to disk. The key is
checked before the song is read or the `--out` folder is created, so a run that cannot finish
refuses first and leaves nothing behind.

```sh
export ELEVENLABS_API_KEY=...
```

## Commands

The commands live in `api/scripts/` and are run from `api/`, so every path below is relative to
that folder.

```sh
cd api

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
`api/fixtures/`.

## What it costs

For a 4-minute song: **$0.0133**, at $0.20 per hour of audio billed per second. ElevenLabs'
response carries no money field, so the report prints an estimate from the uploaded audio's
length and says so.

## Design choices

- **Syllables from spelling, not from a hyphenation library.** `hyphenation.pt` places line
  breaks, and TeX patterns never break a two-syllable word ("cantar" stays whole), so they are
  the wrong tool. `api/src/timing/syllables.ts` applies vowel-nucleus rules for Portuguese (hiatus,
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

`services/pitch/` is a small Python service that turns a song into a pitch line with RMVPE,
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
unset the process refuses to start, and a missing or wrong header is `401`, answered before any of
the upload is read (the check is middleware, so the multipart parser never spools a stranger's
file). The caps are checked before the audio is decoded (`413`), and an undecodable upload is `400`. ffmpeg decodes whatever
the client sends — mp3, m4a, wav, the audio track of a video.

| Environment | Default | What it does |
| --- | --- | --- |
| `PITCH_SECRET` | — | required; the shared secret above |
| `PITCH_WEIGHTS_PATH` | `/models/rmvpe.pt` | the checkpoint |
| `PITCH_DEVICE` | `cuda` if a card is visible, else `cpu`; the image sets `cpu` | where the model runs |
| `PITCH_MAX_UPLOAD_MB` | `64` | upload size cap |
| `PITCH_MAX_AUDIO_SECONDS` | `900` | decoded length cap, i.e. fifteen minutes |
| `PITCH_CONFIDENCE_THRESHOLD` | `0.03` | below this a frame is unvoiced |
| `PITCH_FAKE_MODEL` | off | serve silence without the weights, to check the wiring |
| `PITCH_PORT` | `8000` | uvicorn's port; a Kubernetes service link (`tcp://…`) is refused, so the deploy sets it |

The guard, the capped upload, the ffmpeg decode, the refusal shape and the setting parsers are not
this service's own: they live in `services/core/` (the Python package `songcore`), which the piano
service uses too. Neither service imports the other; both depend on `songcore` through a uv path
source, which is why both images are built from `services/`.

## The piano service

`services/piano/` turns a song into a piano cover: Pop2Piano (*Pop2Piano: Pop Audio-based Piano
Cover Generation*, <https://arxiv.org/abs/2211.00895>) reads the whole mix and writes a piano
arrangement as MIDI on the song's own clock, and an upright piano soundfont plays it through
tinysoundfont. The answer is an MP3, loudness-normalised to about -16 LUFS, exactly as long as the
upload to the sample, so it lines up under the video.

It is a service of its own, image `ghcr.io/yurifrl/pitch-piano`, built for **linux/amd64 only**.
Pop2Piano's processor finds the beats with essentia, which publishes nothing for linux/arm64, and
its libraries took the note service's image from 847 MB to 1.5 GB when they lived there. Apart, the
note service stays small and multi-arch, the piano's pod is pinned to amd64 nodes, and when the
cluster has none only the piano is down.

| Route | What it does |
| --- | --- |
| `GET /health` | `{"status":"ok","model":"pop2piano","composer":"composer7","device":"cpu"}` when the model is loaded; `503` and `{"status":"unavailable","detail":"<reason>"}` when it is not. No secret. |
| `POST /piano` | multipart field `file` (audio) → `200`, `audio/mpeg`, with `X-Duration` (seconds, 3 decimals), `X-Model` (`pop2piano/composer7`) and `X-Seconds-Taken` |

Playing is this service's whole job, so a pod without its model is not ready: a model that does not
load leaves the process up, says why in its log, and answers `503` with the reason on `/health` and
`/piano`, rather than crash-looping. Every `POST` needs `X-Piano-Secret: $PIANO_SECRET`, checked
before the upload is read (`401`); the process refuses to start without the secret. One cover runs
at a time — a song takes a couple of GB and tens of seconds, and the work cannot be cancelled — so a
second request is turned away at once, unread, with `503` "the piano is busy with another song; try
again later". Refusals are `{"detail": "..."}`: `413` past a cap or empty, `400` for what ffmpeg
cannot decode, `422` when the model finds no beats to arrange, `500` when the model fails unexpectedly or the MP3 cannot be encoded.

| Environment | Default | What it does |
| --- | --- | --- |
| `PIANO_SECRET` | — | required; the shared secret above |
| `PIANO_MODEL_PATH` | `/models/pop2piano` | the Pop2Piano snapshot (config, vocab, weights) |
| `PIANO_SOUNDFONT_PATH` | `/models/piano.sf2` | the soundfont |
| `PIANO_COMPOSER` | `composer7` | the arranger style, one of the model's 21 |
| `PIANO_DEVICE` | `cuda` if a card is visible, else `cpu`; the image sets `cpu` | where the model runs |
| `PIANO_MAX_UPLOAD_MB` | `64` | upload size cap |
| `PIANO_MAX_AUDIO_SECONDS` | `900` | decoded length cap, i.e. fifteen minutes |
| `PIANO_FAKE_MODEL` | off | play silence of the right length without the model, to check the wiring |
| `PIANO_HOST` | `0.0.0.0` | the address uvicorn listens on |
| `PIANO_PORT` | `8000` | uvicorn's port; a Service named `piano` injects `PIANO_PORT=tcp://…`, which is refused, so the deploy sets it |

The image fetches the snapshot file by file from a pinned revision
(`services/piano/pop2piano.sha256` lists each file and its SHA-256) and the soundfont from a dated
FreePats release, checking both; the Hugging Face libraries run offline.
`.github/workflows/pitch-piano.yml` runs both Python suites and then pushes `latest`, the commit
SHA and `v<version>` from `services/piano/pyproject.toml`.

## Measuring a song

```sh
cd api
export PITCH_SECRET=...            # the same value the service was started with

# the song, and the timing an earlier run derived from it
bun scripts/pitch-test.ts \
  --audio song.mp3 \
  --timing out/song/elevenlabs.timing.json \
  --server https://pitch.syscd.space \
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

`shared/src/chart/build.ts` does the folding: it takes the voiced frames inside each syllable's
span and picks one note at their median pitch — or two, when both halves last at least
`minSplitSeconds`, each is steady, and the two medians are at least `minSplitSemitones` apart.
A syllable with no voiced frame gets no note and is left out of the guide track; the table still
lists it.

## Seeing the chart

The owner cannot judge a chart from sound alone, so the chart gets drawn on the singing screen
the app will use:

```sh
cd api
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

`shared/src/chart/layout.ts` places a phrase — rows, word positions, note bars, the strip — with a
text measurement the caller supplies, so the build-time preview estimates the width and the page
measures again with the font it draws. `shared/src/chart/excerpt.ts` cuts the chart and the pitch
frames to the window and rebases every time to the excerpt's start; `api/scripts/preview-page.ts`
is the page itself, and `api/scripts/preview-run.ts` is the command's work.

## The image and the cluster

`.github/workflows/pitch.yml` runs the pytest suites (`services/core`, then `services/pitch`) first
and only then builds and pushes `ghcr.io/yurifrl/pitch` on pushes to `main` that touch
`services/pitch/**` or `services/core/**`, tagging
`latest`, the commit SHA and `v<version>` read from `pyproject.toml`. The image is multi-arch
(linux/amd64 and linux/arm64) because the service is CPU-only. It uses only `GITHUB_TOKEN` with
`packages: write`.

The Dockerfile (`docker/Dockerfile.pitch`, built with `services/` as its context so it can reach
`services/core`) is a slim Python base with ffmpeg and PyTorch's **CPU** wheel, running as a
non-root user; the weights are **not** committed: the build downloads them from a commit-pinned
URL and verifies the SHA-256. `torch` comes from `download.pytorch.org/whl/cpu` rather than PyPI,
and that is what removed the CUDA base image and its driver pin: 180 MB of weights and a few
seconds on a couple of cores do not need a card, and the CPU wheel is the one published for both
architectures.

`uv.lock` is not committed. It is resolved per platform where it is used — CI, and the image build,
which runs `uv sync` without `--frozen` — and `pyproject.toml` names the three environments that
are supported (linux/x86_64, linux/aarch64, darwin/arm64; the piano names only linux/x86_64 and
darwin/arm64). A lock resolved on the owner's Mac is
what made the image build fail with "torch has no wheel for the current platform".

`deploy/home-systems/pitch.yaml` is the ArgoCD Application for the cluster repo: the support
chart with one Deployment, one ExternalSecret, one Service and one VirtualService. The support
chart attaches every VirtualService to all three gateways, so the one host name answers on four
domains and the gateway decides who can reach it. `pitch.syscd.live` and
`pitch.syscd.xyz` are served by the `cloudflare` gateway, whose external-dns annotation
points at a Cloudflare Tunnel (`*.cfargotunnel.com`) — that is the internet-facing path.
`pitch.syscd.space` is served by the `tailscale` gateway; `*.syscd.space` resolves to the
gateway's MetalLB VIP `192.168.68.201`, a private address, so it works from the LAN and from the
tailnet through the subnet router, not from the open internet. `pitch.syscd.dev` goes to
the `dev` gateway. Nothing authenticates in front of any of them, so the shared secret is the
whole of the access control — which is why `.live` deserves a long random value.

Three things are spelled out in that file rather than left to a default: the tag is pinned to
`v0.1.0` instead of `latest`, so a rollout is visible in git; `PITCH_DEVICE=cpu` is set, so the pod
never asks for a card even if one is scheduled beside it; and the probes point at `/health`, which
only answers once the model is in memory. The two caps (`PITCH_MAX_AUDIO_SECONDS`,
`PITCH_MAX_UPLOAD_MB`) are repeated there too, so changing one is a diff and not a surprise.

What the owner still has to do: create the 1Password item `pitch` in the `kubernetes` vault
with the fields `PITCH_SECRET` and `ELEVENLABS_API_KEY`, plus `OPENROUTER_API_KEY` and
`YOUTUBE_API_KEY` to turn on the optional features (`task envs:op` resolves them into this
repo's `.env` for local runs), copy
`deploy/home-systems/pitch.yaml` into the cluster repo's `k8s/applications/`, and make the
`ghcr.io/yurifrl/pitch` package public — the cluster pulls it anonymously.

## The song server

`api/` is what the phone talks to: a link (or an upload) and the lyrics go in, a chart, a small mp4
and the same mp4 with a piano in place of the song come out. It imports `shared/src/chart/`,
`api/src/timing/` and the service clients in `api/src/clients/` directly, so the chart the app
plays is built by the same code `api/scripts/pitch-test.ts` runs; only the processes around
that — yt-dlp, ffmpeg, the three services, Postgres — sit behind ports (`fetchSong`, `LyricTimer`,
`PitchClient`, `PianoClient`, `muxPiano`, a file store, a song store), which is why the whole
pipeline runs against fakes in `cd api && bun test`.

The contract is nine endpoints and one optional header, `X-Pitch-Job-Id` (the id the phone proposes
on a create, so it can cancel a song whose answer it never saw). A song id is 11 characters of
`A-Za-z0-9_-`, minted by `newJobId()` in `shared/src/contract.ts`; both sides make them the same way
and both refuse any other shape, so an id is as short as the YouTube video id beside it wherever it
is shown, logged or used as a folder name.

| | |
| --- | --- |
| `POST /songs` | JSON `{ youtubeUrl, lyrics, language?, title?, artist?, timing?, lyricsCheckOverride? }`, or multipart with a `file` part plus the same text fields. Answers `202 { id }`. |
| `POST /songs/lookup` | JSON `{ youtubeUrl }`; answers the video metadata, the identified song, lyrics candidates and the checks left (`remainingChecks`, or `null` when the check is off). Lyric-provider failures answer `200` with no candidates and `lyricsError`. |
| `GET /youtube/search?q=...` | `{ results: [{ videoId, title, channel, durationSeconds, thumbnailUrl }] }`; needs `YOUTUBE_API_KEY` on the server and is listed by `/health` as `youtubeSearch: true`. |
| `GET /songs/:id` | `{ id, status, progress, title, duration, error?, files?, piano? }`; `progress` runs 0..1 over `queued`, `fetching`, `timing`, `pitch`, `building`, `done`, and `files` (`/songs/<id>/video`, `/songs/<id>/chart`, and `/songs/<id>/piano` once the piano version is made) appears once it is done. `piano`, only on a done song, is `coming` (still being made, after the song), `ready` (named in `files`) or `none` (it failed, or the server has no piano service). A `failed` job keeps the step it died on and carries `error.code`. |
| `GET /songs/:id/chart` | the SongChart v1 JSON, byte for byte as the pipeline wrote it: the chart is a column on the song's row, not a file. |
| `GET /songs/:id/video` | the mp4; a `bytes=` request answers `206` with `Content-Range`, so the phone seeks in the song the way it seeks in any file. |
| `GET /songs/:id/piano` | the piano version, served exactly as the video: the same picture, the piano cover as its only sound, the same length to the frame, so the phone swaps one for the other mid-song. `404` for a song whose piano is not made (yet, or ever). |
| `DELETE /songs/:id` | `204`; a queued or running song is cancelled mid-download, a piano still coming is stopped, and the folder goes with them. |
| `GET /health` | `{ status: "ok", timing: [...], piano: true, lyricsCheck?, youtubeSearch? }`, for the kubelet's probe and the app's "Testar"; `timing` lists who may time the lyrics on this server, `piano` says whether it has a piano service configured (not whether that service is up), and the optional fields say whether the cheap lyrics check and YouTube search are enabled. |

No request carries a credential: the app holds none. The ElevenLabs key is the server's own,
`ELEVENLABS_API_KEY` from its environment (required: unset and the process refuses to start). No
request carries it and no answer returns it; it is sent to ElevenLabs and nowhere else, never stored,
never in a job's state and never in a log line (the app logs the method, the path and the status;
the pipeline logs the step).

`YOUTUBE_API_KEY` is optional: with it the server searches YouTube through the Data API v3
(`GET /youtube/search`), spending the server's own key and never logging it; without it the route
answers `503` and `/health` omits `youtubeSearch`.

Who times the lyrics is chosen per song: `timing` on `POST /songs`, `elevenlabs` (the default) or
`openrouter`. The second needs `OPENROUTER_API_KEY` in the server's environment and sends the song,
a minute at a time, to a model that listens (`OPENROUTER_MODEL`, default `openai/gpt-6.3-astra`),
which answers with a start and an end per word (`api/src/timing/openrouter.ts`). The notes are
measured by the pitch service either way. The app shows the choice on the import screen only when
`/health` lists both.

The pipeline is `fetch` → `timing` → `pitch` → `building`: yt-dlp pulls the audio and a picture
and probes the length, ElevenLabs aligns the lyrics with the server's key,
`api/src/timing/lyrics.ts` folds the answer into syllables, the pitch service measures the line,
and in `building` `shared/src/chart/build.ts` turns the timing and the pitch into the chart. The
song is `done` then, singable, with `piano: "coming"`. The piano is made after it, in the
background, because a cover takes about as long as the song itself: the piano service's `POST
/piano` plays the same audio on a piano, and ffmpeg lays that MP3 under a copy of the video's
picture as `piano.mp4` (padded with silence or cut, so it is exactly as long as `video.mp4`); then
the song says `piano: "ready"` and `files.piano` appears. The piano service plays one song at a
time and answers `503` to a second, so the pianos have a queue of their own in `jobs.ts`, one at a
time, beside the songs' queue and blocking none of it; a `503` that still comes (a request a dead
process left in the service, another server) is asked again every 15 s within the piano's budget.
The piano has no status of its own on purpose: the statuses are a closed list every installed app
checks, so a new one would fail their imports, and an installed app that saves the song at `done`
and deletes the job just gets no piano — the delete stops it. It is an extra: whatever goes wrong
making it — the service down, refusing or busy past its budget, ffmpeg failing — is one log line
(`job <id>: no piano: …`), and the song says `piano: "none"`, still `done`, without `files.piano`.

**Where a song lives: a row in Postgres, and its files on the volume.** `DATABASE_URL` is
required — the server refuses to start without one — and boot applies every migration in
`api/db/migrations` before the first request is served (`api/src/core/db.ts` holds the one pool,
`api/src/core/migrate.ts` the runner, `api/src/songs.ts` the one place SQL is written). The row
carries the step the song reached, its title and length, why it failed and the chart itself, so a
restart finds every song again; the process keeps only the songs it is making now. The video and
its piano version stay on the volume, one folder per id, because a chart is small and an mp4 is
not — and on the cluster that volume is an `emptyDir`, so a restart keeps the songs and loses
their files. Boot puts the two sides back in step before it serves anything: a song neither
`done` nor `failed` is one a dead process left, so it is failed as `internal` (`boot: failed the
N songs a previous process left mid-flight`); a folder no row names is unreachable and goes
(`boot: dropped the N folders no song claims`); a `done` song whose folder is gone can never be
played, so the row goes too (`boot: forgot the N songs whose files are gone`). A done song whose
piano was still `coming` is resumed when its folder still holds `audio.m4a` and `video.mp4` and
the server still has a piano service (`boot: resumed the N piano versions …`), and is marked
`none` when not (`boot: gave up on the N piano versions …`): a volume that outlives the pod gets
its pianos, and an `emptyDir` has already lost the song with its files. Migration `0002` adds the piano's state beside the old
`piano` boolean, which the server keeps writing (true exactly when the piano is `ready`), so the
previous image still works against a database this one migrated, and a rollback needs nothing; a
row that image writes is read from the boolean. A later migration removes the boolean.

**The piano is its own service, and optional.** It runs apart from the note service
(`services/piano`, image `ghcr.io/yurifrl/pitch-piano`) because its beat tracker has no
linux/arm64 build: the deployment pins it to amd64 nodes, and when there is none only the piano is
down — songs still import, without a piano version. The song server reaches it with `PIANO_URL`
and sends `PIANO_SECRET` as `X-Piano-Secret`. Leave either unset and the piano is off: the boot
log says so once and names what is missing (`boot: the piano is off, PIANO_URL is not set; …`),
`/health` answers `piano: false`, and every song skips the step quietly. The client
(`api/src/clients/piano.ts`) shares the upload, the secret header, the refusal and the abort with
the note service's client through `api/src/clients/service.ts`, and raises its own `PianoError`,
so a piano failure can never be read as `pitch_failed`. Anything that stops it becomes one of a
closed set of codes the phone can act on: `youtube_blocked`, `youtube_unavailable`, `too_long`,
`unsupported_media`, `elevenlabs_key_refused` (a `401` from the aligner, mapped from the status
the client now carries), `elevenlabs_failed`, `pitch_failed`, `internal`. A failure deletes the
files at once and keeps only the record, so a phone can show why the song did not arrive.

The requests the app refuses answer in the same shape, out of the same closed set: `bad_request`
(`400` when the body is not JSON or a field is missing, `413` for lyrics past the limit or a file past
`MAX_UPLOAD_MB`, `415` for a part that is not audio), `not_found` (`404` — no such song, chart, video
or route) and `busy` (`429` — the queue is full, or an upload is already being read).

**What protects it: the network, and nothing else.** The song server asks no password, so it must
only be reachable on a private network — the owner's tailnet or the home LAN — never from the open
internet. Anyone who can reach it can queue songs, and every song spends the owner's ElevenLabs
credit (a few cents each) and makes the server download from YouTube on the owner's address. The
limits below bound how fast that can happen, not whether it can: one song running, `MAX_QUEUED`
waiting, `MAX_SONG_SECONDS` per song, `MAX_UPLOAD_MB` per upload, one upload read at a time. The
one secret left is server to server: the song server sends `PITCH_SECRET` (from its environment) to
the note service as `X-Pitch-Secret`, and `PIANO_SECRET` to the piano service as `X-Piano-Secret`
(the deployment gives both the same value), and the phone never sees either.

**Browsers.** The phone's native app needs no CORS; the web build does. `CORS_ORIGINS` (comma
separated, default none) lists the browser origins allowed to call the server, written exactly as the
browser sends them (`http://localhost:8081`, no trailing slash — anything else and the process refuses
to start). A listed origin gets the preflight for a JSON or multipart `POST`, a `GET` with `Range`
and a `DELETE`, and `Access-Control-Allow-Origin` on every real answer, with `Content-Range` exposed
so the player can seek. Any other origin gets no `Access-Control-*` header at all. It is for local
development (`task dev:api` sets the Expo web ports); the deployment lists none.

One song at a time, on purpose: the service is a queue of one, with `MAX_QUEUED` (3) waiting behind
it, because yt-dlp and a pitch pass are what the pod's CPU is for. An upload is held to the same rule
one step earlier: only one is read at a time, because the body and the copy of the file are both in
memory while it is, and the server turns away a body above `MAX_UPLOAD_MB` (200) plus the form's own
overhead before the app sees it.

`MAX_SONG_SECONDS` (600) and `MAX_UPLOAD_MB` are handed to yt-dlp as its own filters
(`--match-filter duration<=…` and `--max-filesize`), so a song the service would refuse is never
downloaded; the probe repeats the length check when it lands, as the backstop. Every outbound call
carries a ceiling of its own — `FETCH_BUDGET_MINUTES` (15) for the download and the cuts made from
it, `TIMING_BUDGET_MINUTES` (6) for the aligner, `PITCH_BUDGET_MINUTES` (10) for the pitch service —
and a running song older than all three put together is failed as `internal` with the slot freed, so
a call that never answers cannot wedge the queue. `PIANO_BUDGET_MINUTES` (10) is the piano's own,
counted from its turn in the piano queue: the cover, the waits while the service is busy and the
mux; a piano past it (plus a second's grace for a call that never answers its signal) is `none`
and the next one starts. Finished songs are dropped after
`JOB_TTL_MINUTES` (1440), row and files alike, on a sweep and on the read that finds them stale.

What it does not do: it never downloads a picture bigger than it serves (`VIDEO_MAX_HEIGHT`, 240,
caps the yt-dlp format and the mp4 alike), and it never trusts what
was pasted — a link is matched against YouTube's host list and rebuilt from the 11-character id, and
yt-dlp runs with an argument list, never a shell, so neither a hostile link nor a hostile title can
add a flag.

`docker/Dockerfile.api` builds the image from the repository root, so `shared/` sits beside `api/`
(the service imports it as `@shared/*`, and the image carries the `api/tsconfig.json` that
resolves it), on `oven/bun` with ffmpeg, and installs yt-dlp as its
**universal zipapp** at a pinned version, checked against the release's `SHA2-256SUMS` on the file
it downloads — it is pure Python, so one download serves both architectures. The container runs as
uid 1000, so `runAsNonRoot` can be verified. `.github/workflows/pitch-api.yml` runs the shared and
the server suites and both typechecks first and only then pushes `ghcr.io/yurifrl/pitch-api`,
tagged `latest` and the commit SHA: the service carries no version of its own, so the commit is
the version.

`deploy/home-systems/pitch.yaml` is the one ArgoCD Application; the song server in it is one Deployment, one Service, one
VirtualService, the `pitch` ExternalSecret carrying `ELEVENLABS_API_KEY`, `OPENROUTER_API_KEY`, `YOUTUBE_API_KEY`
and `PITCH_SECRET` from the item `pitch` in the `kubernetes` vault, two more for the `pitch_app` role's password
into the `databases` namespace where the CNPG cluster `pg` reads it and for that same password assembled into
`DATABASE_URL`, a 5Gi-capped `emptyDir` for `/data` — the
cap evicts the pod rather than filling the
node — and `1 replica` — `strategy: Recreate`, because a queue of one is not worth sharding. The songs
survive a restart and their files do not: the rows are in Postgres, the mp4s are in the `emptyDir`, and boot
forgets a song whose folder went with the pod. Postgres is **not** in this file — the `pitch` database and the
`pitch_app` role are added to `home-systems`' own `k8s/applications/postgres.yaml`, the way `food_tracker` is, before
this Application can start. `PITCH_URL` and `PIANO_URL` point at the in-cluster
Services; the piano's Deployment carries `nodeSelector: kubernetes.io/arch: amd64` and its
Service has no outside address, like the note service's. The chart binds the VirtualService to all three gateways, so the file gives it a route only
for what arrives through the `tailscale` gateway: `pitch-api.syscd.space` answers from the LAN and
the tailnet, and the same host on the cloudflare and dev gateways (`.live`, `.xyz`, `.dev`) answers
`404`. That is the access control — the service asks no password, and anyone who reached it would
spend the owner's ElevenLabs credit — so it must never get a public host. No `CORS_ORIGINS` is set
there: no browser page talks to the deployed service.

Locally, once `task install` has installed the three TypeScript packages and `task envs:op` has
written `.env`, each in its own terminal:

```sh
task db:up       # the dev Postgres on :55433, `pitch_dev` (`task db:down` stops it, `task db:psql` opens a shell)
task dev:pitch   # the note service on :8000, weights from .cache/rmvpe.pt
task dev:api     # the song server on :8090, against that Postgres, CORS for the Expo web ports 8081 and 8082
task dev:app     # bunx expo start; a development build talks to http://localhost:8090
```

## Licence

Read on 2026-12-11. The code and the weights are two different stories, and the weights are the
awkward one.

| What | Licence | Where |
| --- | --- | --- |
| Model code (`DeepUnet`, `E2E`, the mel front end), vendored as one module in `services/pitch/pitch/rmvpe.py` with `LICENSE-RMVPE` beside it | **Apache-2.0** | <https://github.com/Dream-High/RMVPE/blob/main/LICENSE> |
| Weights `rmvpe.pt` | **MIT text plus a research-use clause** — see below | <https://huggingface.co/lj1995/VoiceConversionWebUI> |
| Pop2Piano weights and config (`sweetcocoa/pop2piano`), downloaded by the piano image | **None stated** — see below | <https://huggingface.co/sweetcocoa/pop2piano> |
| Pop2Piano model and processor code, from `transformers` | **Apache-2.0** | <https://github.com/huggingface/transformers> |
| essentia, the processor's beat tracker, installed in the piano image | **AGPL-3.0** | <https://github.com/MTG/essentia/blob/master/COPYING.txt> |
| Soundfont UprightPianoKW (FreePats, 2022-02-21), downloaded by the piano image | **CC0 1.0** | <https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html> |
| tinysoundfont, the synth | **MIT** | <https://pypi.org/project/tinysoundfont/> |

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

**The piano's weights have no licence at all,** read on 2026-12-16: the Hugging Face card's
metadata is empty and the original repository (<https://github.com/sweetcocoa/pop2piano>) declares
none. No licence means no grant, so the same line is drawn as for RMVPE, only firmer: nothing of
the model is committed, the image downloads it at build time from a pinned revision, and use stays
personal and non-commercial. **essentia is AGPL-3.0**: the image runs it unmodified behind HTTP;
modifying it and serving the result would oblige offering that source to the service's users. The
soundfont is CC0 and needs nothing.

If that is not acceptable, the drop-in alternatives with settled licences are **torchfcpe** (MIT,
<https://github.com/CNChTu/FCPE>, the FCPE model) and **torchcrepe** (MIT,
<https://github.com/maxrmorrison/torchcrepe>). Both are weaker than RMVPE on a polyphonic mix —
CREPE in particular wants a clean monophonic signal — so the trade is accuracy for a licence that
reads cleanly.

## Layout

```
shared/      the pure code the server and the app both import
             src/chart/: pitch math, the SongChart document, the chart builder, guide track,
             click track, layout.ts (a phrase on the singing screen), excerpt.ts (a window of a
             chart), edit.ts (the editor's moves)
             src/audio/: the microphone capture and its pitch detector, the smoother, the delay
             measurement, the score, the synth and the test signals
             src/contract.ts: the song server's wire types
             src/wav.ts: WAV bytes for a buffer of PCM samples
             test/: the suite for all of it
api/         the song server and the commands
             src/: main.ts (the only file that reads the environment), app.ts (the HTTP
             contract), jobs.ts (the pipeline and its queue), songs.ts (the songs table, the one
             place SQL is written), media.ts (yt-dlp and ffmpeg, with the argument builders as
             pure functions), files.ts (the volume)
             src/core/: db.ts (the one pool) and migrate.ts (the runner that applies
             db/migrations at boot)
             src/timing/: the LyricTimer interface, the ElevenLabs client, syllable rules, prices
             src/clients/: service.ts (what every service client shares: the multipart upload,
             the secret header, the refusal (ServiceError) and the health call), pitch.ts (the
             pitch client, PitchFrame[] out) and piano.ts (the piano client, the cover's MP3 out)
             db/migrations/: the schema, one numbered .sql file at a time, applied in filename
             order and never edited once applied
             scripts/: timing-test.ts (timing entry), pitch-test.ts (pitch entry), preview.ts
             (preview entry), cli.ts and pitch-run.ts (the two pipelines), options.ts (the flag,
             out-folder and fixtures rules every command shares), preview-run.ts (the preview's
             work), preview-page.ts (the preview page), audio.ts (the only place ffmpeg runs),
             report.ts, test-db-preload.ts (the throwaway database the suite runs against)
             fixtures/: committed samples, so --from runs with no key, network or bill
             test/: the suite
client/      the Expo app: src/ (the screens, the microphone, storage, the editor and the
             settings), test/, assets/, and its Expo configuration (app.json, app.config.ts,
             eas.json, metro.config.js)
services/    core/: songcore, what both Python services share (settings, the upload guard,
             the ffmpeg decode), with its own suite
             pitch/: the note service — FastAPI app, vendored RMVPE, pytest suite
             piano/: the piano service — Pop2Piano, the soundfont render, the MP3 (linux/amd64),
             pytest suite
docker/      Dockerfile.api and Dockerfile.web (built from the repository root), Dockerfile.pitch
             and Dockerfile.piano (built from services/), and nginx.conf
deploy/      home-systems/pitch.yaml, the one ArgoCD Application
docker-compose.yml   the dev Postgres on :55433, and nothing else: the deployed one is the
             cluster's own, and no service of this repo runs in compose
```

`shared`, `api` and `client` are three separate Bun packages: each owns its `package.json`,
`bun.lock`, `tsconfig.json` and `node_modules`, and there is no root install and no workspace.
`task install` runs the three in order. `api` and `client` reach the shared package through one
path alias, `@shared/*`, declared in each one's `tsconfig.json` and pointing at `../shared/src`:
bun reads it at run time, `tsc` at check time, and Metro through Expo's tsconfig-paths support.
Nothing is linked, published or built between them, so the modules the commands and the tests
use are the ones that run in the image — the API's image carries `api/tsconfig.json` and runs
from the folder it sits in, so the alias resolves in the container too.

`api/fixtures/song` and `api/fixtures/song-en` are real excerpts: the first three lines of a
Portuguese song and of an English one, cut from saved ElevenLabs answers, so they carry the shape
the service actually returns — a word row for every space and line break, and CRLF line endings.
They are what proves the pairing, and they cover both syllable rule sets. `api/fixtures/pitch` is
two syllables on a 2 s timeline, a perfect fifth apart, so the chart builder's notes are
predictable.

## Tests

Every package runs its own suite; there is no root install and no root `bun test`. The server's
needs a Postgres: `task db:up`, then `bun test` in `api/`.

```sh
cd shared && bun test && bun run typecheck     # no network, no key, no GPU
cd ../api && bun test && bun run typecheck
cd ../client && bun test && bun run typecheck
```

`api/` is the one suite with a dependency outside the repository. `api/bunfig.toml` preloads
`scripts/test-db-preload.ts`, which creates a database named after this checkout
(`pitch_test_<hash>`), applies `api/db/migrations` into it and hands it to the pool, so a run
never touches `pitch_dev` and two checkouts never collide. With no Postgres reachable the
database-backed files skip and the rest of the suite runs; `PITCH_REQUIRE_TEST_DB=1` turns that
skip into a failure, which is what CI sets.

`shared/test/` holds the pure suites: the chart and its layout, pitch math, the click and guide
tracks, the excerpt, the editor, the contract, and the microphone detector with its smoother, its
delay measurement and its score. `api/test/` holds the commands, the timing half (the ElevenLabs
client, the OpenRouter timer, the syllable rules), the three service clients, the disk store, the
song store and the song server. `client/test/` holds the app's own: adding a song (saved at done, its
piano fetched later, after an app restart too, and an older server followed as before), its
client for the song server, the library, the editor session, the microphone stream, the delay setup, the
meter, the singing screen, the settings and the Expo file store.

They pin the documented request shapes and their error paths (both services), the syllable rules
(Portuguese hiatus, diphthong, digraphs, hyphen; five English words), syllable times from
characters and from proportional spreading, the click track (positions, the higher line-start
track), the pitch client (header, multipart field, refusals, frame conversion), the piano client
(its own header, the MP3, refusals as `PianoError` and never `PitchError`, health), the layout of a
phrase (a word on its note's row, no two words overlapping, the strip for words with no note, the
font shrinking on a tall phrase, pitch lines breaking at silence), excerpt slicing (rebasing,
clipping at the window's edges, which frames survive), and two end-to-end `--from` runs that check
the printed tables and that the files land inside `--out` and nowhere else.

The song server is tested without a socket, a song or a key: `api/test/song-fakes.ts` hands the
pipeline a fetcher, a timer and a pitch client that answer from `api/fixtures/pitch`, and the
suite then pins a whole run (the chart's notes are the fixture's two, a perfect fifth apart),
every step in the contract's order with its progress (and none outside the list old apps accept),
a song `done` with `piano: "coming"` before its piano exists and `ready` with the file served
after, a piano that fails five ways (a service busy past its budget among them) and leaves the
song `done` with `piano: "none"`, a busy service asked again until the piano comes, two songs
finishing together both getting one, a piano that never answers given up on without holding the
next, a server with no piano service saying `none` without a word, a delete while the piano plays
or waits its turn leaving nothing, a restart resuming a piano left coming or giving up on it, the
piano version served in ranges like the video, the mux run for real with ffmpeg when it is installed (a short and a long piano
both held to the video's length), the error path a `401` from the aligner takes, the queue
refusing the fifth song with `429`, a stale song leaving the disk on `prune`, and — through the
real HTTP app — that no request needs a credential, CORS for a listed origin and none for another,
the `202`, the `206` range, a rejected link, an over-long song, a delete mid-download, and — with
the real ElevenLabs client posting to a stub — that the server's key goes to ElevenLabs exactly
once and into no answer, log line or file at all. `api/test/song-server-config.test.ts` starts
`api/src/main.ts` without `ELEVENLABS_API_KEY` and checks that it refuses to start, and with and
without `PIANO_URL`/`PIANO_SECRET` that it says once, naming what is missing, when the piano is
off. `api/test/song-media.test.ts` covers the pure builders: the link guard against poisoned
hosts, encoded ids and junk after the id, and the yt-dlp and ffmpeg argument lists, which are
arrays and never a shell line.

The Python services and the layer they share each have their own suite:

```sh
cd services/core && uv run pytest
cd ../pitch && uv run pytest
cd ../piano && uv run pytest
```

ffmpeg must be on the `PATH` (the audio tests decode real bytes). `uv sync` resolves for this
platform and writes `uv.lock` here, untracked, which is intended: see the note above on why the
lock is not committed.

The suite covers the settings, the audio caps and the decode timeout, the HTTP contract with a stub
model, the salience decoding arithmetic, and — when a checkpoint is present at `PITCH_WEIGHTS_PATH` or
`~/.cache/pitch/rmvpe.pt` — the real network on synthetic tones: 220 Hz, 440 Hz and 660 Hz
come back within 2% and silence comes back unvoiced. That last test is the one that proves the
port is faithful; it is skipped when the weights are absent, because they are not in this repo.

`services/core`'s suite pins the guard (the secret refused before any multipart parsing, the
announced size, GET left open, the secret checked before a service's own middleware), the capped
read, the decode and its timeout, and the setting parsers. The piano's suite covers its settings,
which notes are kept and how a key struck twice is played, the MP3 held to the sample (288.16 s
included) and silence encoded without `loudnorm`, the HTTP contract with stub pianos (health ready
and unready, every refusal, one cover at a time with the second turned away unread), and — when
`PIANO_MODEL_PATH` and `PIANO_SOUNDFONT_PATH` point at a snapshot and a soundfont — the real model
on a synthetic beat.
