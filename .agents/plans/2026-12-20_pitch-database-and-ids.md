---
title: Pitch — a Postgres for the song server, and short song ids
date: 2026-12-20
description: Items 1 and 4 of the accounts-library-money plan. A song's state moves from the process's memory into Postgres, the way budget does it, so a song survives a restart; and a song id becomes 11 URL-safe characters instead of a UUID.
tags: [pitch, database, postgres, migrations, ids, api, client]
---

# A Postgres for the song server, and short song ids

Two items of `2026-12-16_pitch-accounts-library-money.md`, done together because
both rewrite the same two files (`api/src/jobs.ts`, `shared/src/contract.ts`)
and the id's shape is a column constraint:

- **Item 1** — a Postgres database for the song server, done the way budget
  does it. A `songs` table replaces the in-memory job map, so a song survives a
  restart.
- **Item 4** — short song ids, like YouTube's: 11 URL-safe characters instead
  of a UUID, in the server, the shared contract and the client.

**Not in this plan: item 2.** The video, the piano version and the upload stay
files on the volume, and `/songs/:id/video` keeps serving them byte-range and
all. Only *where a song's record lives* changes.

## 1. What a song is, today

`createJobs()` (`api/src/jobs.ts:218`) holds every song in one
`Map<string, Job>` inside its closure, with a single-slot queue in front of it
(`running: Work | null`, `pending: Work[]`). A restart drops the map, so
`main.ts:169` deletes every folder on the volume at boot — otherwise the files
of songs nobody can reach would stay for good.

That is the whole of it: one process, one map, one disk sweep.

## 2. The table

`api/db/migrations/0001_songs.sql`:

```sql
-- One row per song the server was asked to make. The row is the truth: the
-- queue in the process is only what is running now, and a restart finds every
-- song again.
create table songs (
  id            text        primary key check (id ~ '^[A-Za-z0-9_-]{11}$'),
  status        text        not null check (status in ('queued','fetching','timing','pitch','building','done','failed')),
  -- The furthest step reached, so a failure keeps its own progress.
  reached       text        not null check (reached in ('queued','fetching','timing','pitch','building','done')),
  title         text,
  -- Seconds; known once the song is fetched.
  duration      integer     check (duration is null or duration >= 0),
  -- The watch link, or null for an upload.
  youtube_url   text,
  language      text,
  -- Who timed the lyrics.
  timing        text,
  -- Whether the piano step left a piano.mp4 beside the video.
  piano         boolean     not null default false,
  -- One of the contract's closed set of codes, and the line the phone shows.
  error_code    text,
  error_message text,
  -- The chart, as the exact text the pipeline built: `json`, not `jsonb`, so
  -- GET /songs/:id/chart answers the same bytes it answered before the
  -- database existed. Nothing queries inside it.
  chart         json,
  created_at    timestamptz not null,
  finished_at   timestamptz
);

-- The ttl sweep reads finished songs oldest first.
create index songs_finished_at_idx on songs (finished_at) where finished_at is not null;
```

**The lyrics are not a column.** They live in the queue's `Work` while the song
is being made and are never written down: the pasted words are the one piece of
a request this service has no reason to keep, and a song still waiting when the
process dies is failed at boot rather than resumed (§4), so nothing needs them
back. Item 37 decides what lyrics this platform may hold.

**`reached` and `piano` are in the brief's list by force:** `JobView.progress`
comes from `reached` and `JobView.files.piano` from `piano`, and the HTTP
contract has to come back identical after a restart.

## 3. The database layer — budget's, trimmed

Three new files under `api/src/core/`, copied from
`/Users/yuri/Workdir/Yuri/apps/budget/api/src/core/` and cut to what a
greenfield database needs:

| file | what it is |
|---|---|
| `core/db.ts` | one lazily-built `pg.Pool`, `configureDb(config)`, `getPool()`, `query()`, `withTransaction()`, the `Queryable` type, `closePool()`. **No file under `core/` reads `process.env`** — each entrypoint configures it. |
| `core/migrate.ts` | `runMigrations()`: `pg_advisory_lock`, `create table if not exists schema_migrations (filename text primary key, applied_at timestamptz not null default now())`, every `.sql` in `api/db/migrations` in filename order, each in its own transaction, skipping the ones already recorded. ~45 lines. |

Dropped from budget's copies, on purpose: the `INT8` type parser (no bigint
column here — times are `timestamptz`, mapped to epoch ms at the edge so
`deps.now()` stays the pipeline's only clock), and `MIGRATION_SIGNATURES` /
`MIGRATION_EXEMPT` / `signaturePresent` (those exist because budget's database
predates its runner; pitch's starts empty).

`pg` (`^8.23.1`) joins `api/package.json`, with `@types/pg`.

## 4. Where a song's state lives now

`api/src/songs.ts` — the port and its one implementation, beside `files.ts`:

```ts
export interface SongStore {
  create(row: NewSongRow): Promise<void>;
  /** Without the chart: /songs/:id is polled once a second. */
  get(id: string): Promise<SongRow | null>;
  update(id: string, patch: SongPatch): Promise<void>;
  remove(id: string): Promise<void>;
  /** The exact text stored, for GET /songs/:id/chart. */
  chart(id: string): Promise<string | null>;
  /** Every id the database knows, for the boot sweep. */
  ids(): Promise<string[]>;
  /** Fail every song a dead process left mid-flight. Returns how many. */
  failInterrupted(): Promise<number>;
  /** Delete every finished song older than `before`. Returns their ids. */
  expire(before: Date): Promise<string[]>;
}

export function pgSongs(db: Queryable): SongStore;
```

`createJobs()` keeps its queue exactly as it is — one slot, `maxQueued`
waiting, the watchdog, `idle()`, `pump()`, `abandon()` — and loses its map. In
its place:

- `Work` carries what only a live job has: the `NewSong`, its `AbortController`,
  `cancelled`, and the `reached` step. No second index: `remove(id)` finds a
  live job by scanning `pending` (at most `maxQueued`, 3 by default) and
  comparing `running`.
- every `step()` writes the new `status`/`reached` through to the row; `done`
  and `failed` also set `finished_at`; the chart is written to the row where
  `deps.store.put(id, "chart", …)` used to write the file.
- `create`, `get`, `remove` on the `Jobs` interface become `async`. Their
  callers in `api/src/app.ts` are already async handlers; `main.ts` awaits at
  boot. **No route, status code, header or JSON body changes.**
- the ttl rules do not move: `get()` still drops a finished song past its ttl on
  read, `prune()` still sweeps on the minute — both now via `expire()`.

**Boot** (`main.ts`), replacing the `store.clear()` at line 169:

1. `configureDb({ connectionString: required("DATABASE_URL") })`, then
   `await runMigrations()`.
2. `await songs.failInterrupted()` — a song whose status is not `done` or
   `failed` was being made by a process that is gone. It is failed with code
   `internal` and the line *"the server restarted while this song was being
   made"*, keeping its `reached`. A failure is a shape the phone already knows;
   resuming is not (the lyrics are gone, §2).
3. `FileStore.clear()` becomes `FileStore.sweep(known: ReadonlySet<string>)`:
   it deletes job folders the database has no row for, instead of all of them.
   That is the line that makes a finished song survive a restart with its video.

## 5. Where `DATABASE_URL` comes from

**Local.** Not a secret, so not in `.env.op` — the same call budget makes. The
Taskfile computes it, beside the other dev values:

```yaml
  dev:api:
    env:
      DATABASE_URL: postgres://postgres:postgres@localhost:55433/pitch_dev
```

`docker-compose.yml` at the repo root gives that Postgres: `postgres:18`,
container `pitch-postgres`, host port **55433** (budget holds 55432 and
syscd-app holds 5432), database `pitch_dev`, `PGDATA` in a subdirectory because
Apple container volumes carry a `lost+found`. Locally it runs under
`container compose`; the file says `docker` so it is portable. `task db:up` /
`task db:down` wrap it, and `task migrate` applies the migrations against
`DATABASE_URL`.

**On the cluster.** budget and food-tracker do not run a Postgres of their own:
both use the single CNPG cluster `pg` in namespace `databases`, dialled at
`pg-rw.databases.svc.cluster.local:5432`, with the database and the login role
declared in `k8s/applications/postgres.yaml` and the URL assembled by an
ExternalSecret from one 1Password field. Pitch follows food-tracker's shape
exactly — it is the cleaner of the two, because budget's `envFrom` pours every
field of its 1Password item into the pod.

`deploy/home-systems/pitch.yaml` in this repo carries the proposed change and
the note saying what has to exist first. **Nothing is applied to the cluster by
this plan**, and `home-systems` is not touched: §10 is the owner's list.

## 6. How the tests get a Postgres

budget's arrangement, which the brief names:

- `api/bunfig.toml` gains `[test] preload = ["./scripts/test-db-preload.ts"]`.
- `api/scripts/test-db-preload.ts` creates a throwaway database
  (`pitch_test_<hash of DATABASE_URL>`), runs the migrations into it once, and
  points `DATABASE_URL` at it for the suite. **It never touches `pitch_dev`,
  and never touches any database it did not create.**
- With no Postgres reachable, the db-backed tests skip — unless
  `PITCH_REQUIRE_TEST_DB=1`, which makes a skip a failure. That is the flag CI
  sets, so a green CI can never mean "the database tests did not run".
- Every suite that has no database stays exactly as it is: 161 shared, 167 api,
  174 client tests today, and they keep passing with no Postgres anywhere.

**The restart test** (`api/test/song-restart.test.ts`) is the proof item 1 asks
for: make a song to `done` through one `createJobs()` over a real database,
throw that object away, build a second one over the same database — a new
`Jobs`, a new queue, the same rows — and read the song back: same id, same
`done`, same title and duration, same chart bytes from `/songs/:id/chart`, and
its video still on the volume. A second case leaves a song `fetching`, boots
again, and finds it `failed` with `internal`.

## 7. Ids: 11 characters

`shared/src/contract.ts` becomes the one place an id is made *and* checked —
today the client has its own `newJobId()` and the server calls
`crypto.randomUUID()` in a third place:

```ts
/** The characters a song id is made of: URL-safe, like YouTube's video ids. */
const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** How long a song id is: 11 characters, 66 bits. */
export const JOB_ID_LENGTH = 11;

const JOB_ID = /^[A-Za-z0-9_-]{11}$/;

export function isJobId(value: unknown): value is string;

/** A new song id. The platform's random bytes when there are any, else Math.random. */
export function newJobId(): string;
```

Each character is one random byte masked to 6 bits; 64 divides 256, so every
character is uniform and there is no base64 encoder to carry to a phone. The
fallback chain the client already has (`crypto.getRandomValues`, else
`Math.random`) moves here with it, because a React Native runtime may have no
`crypto`.

- **The server refuses the old shape.** `api/src/app.ts:227` mints with
  `newJobId()`, and a proposed `X-Pitch-Job-Id` that is not 11 characters fails
  `isJobId` and gets the 400 `bad_request` it already gets, with its message
  reworded. A UUID is refused like any other malformed id. The column's own
  `check` constraint refuses it a second time, at the floor.
- **The client ignores the old shape.** D16: songs already on devices are
  dropped, and no migration is written. `songFolders()`
  (`client/src/storage/library.ts:229`) is the one place a folder name is
  trusted; it keeps every name `isJobId` accepts and deletes the rest. That is
  the policy `entry()` already applies to a folder that is neither a song nor a
  job, so a UUID folder is reclaimed instead of sitting unreadable and
  uncounted by `usage()` for good. Nothing throws, on any screen.

## 8. The client, line by line

| file | change |
|---|---|
| `client/src/add/add-song.ts` | delete the local `newJobId()` (lines 73-84); import it from `@shared/contract` |
| `client/src/api/client.ts` | `PROBE_ID` becomes an 11-character id; `isJobId` gate on the server's answer is unchanged |
| `client/src/storage/library.ts` | `songFolders()` reclaims the names `isJobId` refuses (§7) |
| `client/src/demo.ts` | `demoId(n)` makes 11-character ids |
| `client/test/fakes.ts`, `client/test/add-song.test.ts`, `client/test/client.test.ts` | the fixture ids |

Everything else in the client is id-shape-agnostic: the id is a bare folder name
on all three storage backends and `encodeURIComponent`'d into every URL, and
11 URL-safe characters need no encoding at all.

## 9. The commits

1. `feat(api): a Postgres pool, a migration runner and the songs table`
2. `feat(api): a song's state lives in the database, not in the process`
3. `test(api): a song survives a restart`
4. `feat(shared): a song id is eleven characters`
5. `refactor(client): the shared id maker, and old ids reclaimed`
6. `chore(dev): a local Postgres, and the tasks that use it`
7. `docs: the database, in the README and the deploy manifest`

## 10. What only the owner can do

Writing the manifest is this plan's job; creating these is not, and nothing here
touches the cluster:

1. **The 1Password item.** The `pitch` item in vault `kubernetes` needs a new
   `DB_PASSWORD` field. Until it exists the two new ExternalSecrets report
   `SecretSyncedError` and `pitch-api` will not start.
2. **`home-systems/k8s/applications/postgres.yaml`** — the `pitch_app` role
   (`ensure: present`, `login: true`, `passwordSecret.name: pitch-app-db`) and
   the `pitch` database (`ensure: present`, `owner: pitch_app`,
   `databaseReclaimPolicy: retain`). Not `inRoles: [syscd]`: pitch owns its
   database and shares nothing.
3. **`home-systems/k8s/applications/pitch.yaml`** — the two ExternalSecrets and
   the `DATABASE_URL` env on `pitch-api`, as written in
   `deploy/home-systems/pitch.yaml` here.

A song's video stays in the 5 GiB `emptyDir`, so a restart still loses the
*files* of finished songs even once their rows survive. Giving `/data` a volume
is item 2's decision, not this one's.

## 11. Done means

- `bun test` and `bun run typecheck` pass in `shared/`, `api/` and `client/`.
- A test proves a song survives a restart: written by one server object, read
  back by another over the same database.
- Ids are 11 characters; the server refuses a UUID with 400 `bad_request`; the
  client reclaims a UUID folder and shows nothing.
- `docker/Dockerfile.api` still builds.
- The README and `deploy/home-systems/pitch.yaml` say what the database is and
  what the owner must create.
