---
title: Pitch restructure — shared / api / client / services, the budget layout
date: 2026-12-20
description: Item 0 of the accounts-library-money plan. Moves every file of pitch into the package layout of the sibling app budget (shared, api, client, services, docker), so budget's login, admin and feature flags can be copied later instead of rewritten. Moves, import rewrites and config only; no behaviour changes.
tags: [pitch, restructure, monorepo, shared-package, docker, ci]
---

# Pitch restructure

## Why

`.agents/plans/2026-12-16_pitch-accounts-library-money.md` item 0. Today pitch is a
root-level pile: `chart/`, `audio/`, `timing/`, `pitch/`, `piano/`, `service/`,
`scripts/`, `test/`, `server/api/`, `app/`, one root `package.json`, one root
`tsconfig.json`. Budget (`/Users/yuri/Workdir/Yuri/apps/budget`) is already where
pitch is going: `shared/ api/ client/ admin/ docker/ k8s/`, no root package.json,
`@shared/*` as a tsconfig path that Bun, Metro and Vite all read.

Every later item (accounts, admin, library, budgets, keys, payments) copies budget
code. Copying into pitch's current shape means rewriting it. So the shape moves first.

**This plan changes no behaviour.** Moves, import rewrites, config. Same four images
with the same names, same endpoints, same tests passing.

## Target layout

```
pitch/
  shared/            pure TypeScript, zero runtime deps — what the app and the server both import
    src/
      chart/         build clicks edit excerpt guide layout measure pitch types
      audio/         capture delay detector score smoother synth signals
      contract.ts    the song server's wire contract
      wav.ts         WAV bytes for PCM samples
    test/            chart clicks edit excerpt guide layout pitch-math delay detector score contract
    package.json  bun.lock  bunfig.toml  tsconfig.json
  api/               the Bun + Hono song server
    src/             main app files jobs media
      timing/        elevenlabs errors json lyrics openrouter prices syllables types
      clients/       service pitch piano   (the HTTP clients for the Python services)
    scripts/         audio cli errors options pitch-run pitch-test preview* report timing-test
    test/            cli clients openrouter piano pitch pitch-run song-* store syllables timing + fakes
    fixtures/        song/ song-en/ pitch/
    package.json  bun.lock  bunfig.toml  tsconfig.json
  client/            the Expo app (today's app/)
    src/ test/ assets/ app.json app.config.ts eas.json metro.config.js
    package.json  bun.lock  bunfig.toml  tsconfig.json
  services/          the Python services
    core/            songcore, the shared library
    pitch/           the note service   -> ghcr.io/yurifrl/pitch
    piano/           the piano service  -> ghcr.io/yurifrl/pitch-piano
    .dockerignore    (context root for both Python image builds)
  docker/            every image definition in one place
    Dockerfile.api  Dockerfile.web  Dockerfile.pitch  Dockerfile.piano  nginx.conf
  deploy/home-systems/pitch.yaml      unchanged path, unchanged image names
  .github/workflows/                  unchanged names, new paths
  .dockerignore  .env.op  .gitignore  README.md  Taskfile.yml
```

Gone from the root: `package.json`, `bun.lock`, `tsconfig.json`, `index.ts`,
`chart/`, `audio/`, `timing/`, `pitch/`, `piano/`, `service/`, `scripts/`, `test/`,
`fixtures/`, `app/`, `server/`.

## Decisions

### D1 — `services/{core,pitch,piano}`, not `services/{core,note,piano}`

Item 0 suggests `services/note`; it also says to check what the folders really are
first. They are: `server/core` = the Python library `songcore`; `server/pitch` = the
Python package `pitch` (`pyproject.toml` `name = "pitch"`, `CMD ["python","-m","pitch"]`)
published as `ghcr.io/yurifrl/pitch`; `server/piano` = the package `piano`.

The folder keeps the package's name. `services/note` holding a package called `pitch`
built into an image called `pitch` adds a third name for one thing, and renaming the
Python package is a behaviour change (module path, pyproject name, test imports), which
this plan does not do. Prose keeps calling it "the note service"; the folder, the
package and the image keep calling it `pitch`.

### D2 — `audio/` goes to `shared/`, not to `client/`

Item 0 lists "audio math" in shared. Only `client/` imports `audio/` today, so the
"both import it" rule alone would put it in the client. It goes to shared anyway
because it is pure DSP with zero platform dependencies (verified: no `Bun.`, no
`node:`, no `process.` anywhere in `audio/` or `chart/`), it is the half of the domain
the editor and the scoring screen share with the chart, and keeping `client/src` to UI
and platform code is the point of the split. It also keeps the detector and scoring
suites runnable without Expo.

### D3 — `test/synth.ts` becomes `shared/src/audio/signals.ts`

`test/synth.ts` (sine, tone, pinkNoise, silence, frames) is imported by the detector
and score suites **and** by `app/test/pitch-stream.test.ts` — a client test reaching
into the repo's root test folder. Test helpers cannot be shared across packages by
relative path once the packages are separate. It is pure signal generation over
`audio/synth.ts`, so it becomes part of the shared audio module and both sides import
`@shared/audio/signals`.

### D4 — `scripts/wav.ts` becomes `shared/src/wav.ts`

`encodeWav`/`writeWav` are used by the api's scripts and CLI tests **and** by the guide
test, which follows `chart/guide.ts` into shared. Pure byte work; it belongs beside the
audio module rather than being duplicated.

### D5 — the root `index.ts` is deleted

It is a barrel re-exporting chart + timing + the three clients "as a library". Nothing
imports it: verified across all 73 root TypeScript files and the whole app. It is
already in `.dockerignore`. After the split it cannot exist as one surface without
making `shared/` depend on `api/`, which is exactly the dependency the split removes.
Recoverable from git if the owner wants a published surface later; this is the only
deletion in the plan.

### D6 — all four Dockerfiles move to `docker/`

The api and web images must have their Dockerfile outside the package, because their
build context is the repo root (`shared/` sits beside `api/` and `client/`). Budget
puts every image in `docker/`. The two Python Dockerfiles could stay in their service
folders — their context is `services/` — but splitting four images across two
conventions is worse than one directory holding all of them. Contexts stay what they
are today: repo root for api and web, `services/` for pitch and piano.

### D7 — one root `.dockerignore`, budget-style

Today there are two root-context ignore files: `.dockerignore` (a denylist for the api
build) and `app/Dockerfile.dockerignore` (an allowlist for the web build, resolved by
BuildKit's per-Dockerfile lookup). The per-Dockerfile lookup is a BuildKit feature and
the Apple `container` CLI's support for it is not something to depend on. Both
Dockerfiles `COPY` explicit paths, so the ignore file only controls context size, never
correctness. One root `.dockerignore` with `**/`-style patterns (budget's) covers both.
`services/.dockerignore` stays: it is the context root for the Python builds.

### D8 — `deploy/home-systems/pitch.yaml` does not move

Budget has `k8s/values.yaml`, which is Helm values for a chart; pitch's file is a
standalone ArgoCD Application copied into the cluster repo. Different thing, and item 0
names the path as it is. It changes only where it mentions source paths in comments.
Image names do not change: `ghcr.io/yurifrl/pitch`, `pitch-api`, `pitch-web`, `pitch-piano`.

### D9 — `client/src/shared/{chart,contract}.ts` stay

Their stated reason ("the relative path out of `app/` is written once") dies with the
alias, but the curated re-export surface is still the right boundary for 23 importers,
and keeping them makes the client diff a two-file rewrite instead of a 23-file one.
Their doc comments are updated to say what they are now.

## Complete mapping

Every tracked path at the root, and where it lands.

### TypeScript sources

| today | new |
|---|---|
| `chart/*.ts` (9) | `shared/src/chart/*.ts` |
| `audio/*.ts` (6) | `shared/src/audio/*.ts` |
| `test/synth.ts` | `shared/src/audio/signals.ts` (D3) |
| `server/api/contract.ts` | `shared/src/contract.ts` |
| `scripts/wav.ts` | `shared/src/wav.ts` (D4) |
| `server/api/{main,app,files,jobs,media}.ts` | `api/src/{main,app,files,jobs,media}.ts` |
| `timing/*.ts` (8) | `api/src/timing/*.ts` |
| `service/client.ts` | `api/src/clients/service.ts` |
| `pitch/client.ts` | `api/src/clients/pitch.ts` |
| `piano/client.ts` | `api/src/clients/piano.ts` |
| `scripts/*.ts` (11, minus `wav.ts`) | `api/scripts/*.ts` |
| `fixtures/` | `api/fixtures/` |
| `index.ts` | deleted (D5) |
| `app/` | `client/` |

### Tests

`shared/test/`: `chart` `clicks` `edit` `excerpt` `guide` `layout` `pitch-math`
`delay` `detector` `score` `contract` — 11 files.

`api/test/`: `cli` `clients` `openrouter` `piano` `pitch` `pitch-run` `song-api`
`song-image` `song-jobs` `song-media` `song-server-config` `store` `syllables`
`timing` + the helpers `service-fakes.ts` `song-fakes.ts` — 16 files.

`client/test/`: unchanged content, moved with `app/`.

The split follows what each file imports: anything reaching `scripts/`, `timing/`,
the clients or `server/api/` is an api test; the rest are shared.

### Non-TypeScript

| today | new |
|---|---|
| `server/api/Dockerfile` | `docker/Dockerfile.api` |
| `app/Dockerfile` | `docker/Dockerfile.web` |
| `app/nginx.conf` | `docker/nginx.conf` |
| `app/Dockerfile.dockerignore` | deleted, folded into root `.dockerignore` (D7) |
| `server/pitch/Dockerfile` | `docker/Dockerfile.pitch` |
| `server/piano/Dockerfile` | `docker/Dockerfile.piano` |
| `server/.dockerignore` | `services/.dockerignore` |
| `server/core/` | `services/core/` |
| `server/pitch/` (minus Dockerfile) | `services/pitch/` |
| `server/piano/` (minus Dockerfile) | `services/piano/` |
| `package.json`, `bun.lock`, `tsconfig.json` | deleted; one per package |
| `app/{package.json,bun.lock,bunfig.toml,tsconfig.json,metro.config.js,app.json,app.config.ts,eas.json,.gitignore,assets/}` | same under `client/` |
| `deploy/`, `.env.op`, `.github/`, `.gitignore`, `README.md`, `Taskfile.yml`, `.dockerignore` | stay, contents updated |

`graft/` and `providers/` are named in the brief and the root tsconfig but do not
exist in the worktree; nothing to move. There is no root `AGENTS.md` or `CHANGELOG.md`.

## Package configs

### `shared/package.json`

```json
{
  "name": "@pitch/shared",
  "private": true,
  "type": "module",
  "devDependencies": {
    "@types/bun": "^1.4.5",
    "typescript": "^7.0.2"
  },
  "scripts": {
    "test": "bun test",
    "typecheck": "tsc --noEmit"
  }
}
```

Zero runtime dependencies — unlike budget's shared, which owns zod. That means no
`overrides: { zod: link:... }` in api or client, and no `bun install` in shared during
an image build.

### `shared/tsconfig.json`

Pitch's root compiler options, not budget's: same `target`/`lib`/`module`,
`noUncheckedIndexedAccess`, `noImplicitOverride`, `allowImportingTsExtensions`. Copying
budget's stricter-in-other-ways options would turn a move into a type-error hunt.

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "lib": ["ESNext"],
    "module": "Preserve",
    "moduleResolution": "bundler",
    "moduleDetection": "force",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "noEmit": true,
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "skipLibCheck": true,
    "types": ["bun"]
  },
  "include": ["src", "test"]
}
```

### `api/package.json`

```json
{
  "name": "@pitch/api",
  "private": true,
  "type": "module",
  "scripts": {
    "server": "bun src/main.ts",
    "timing": "bun scripts/timing-test.ts",
    "pitch": "bun scripts/pitch-test.ts",
    "test": "bun test",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": { "hono": "^4.13.23" },
  "devDependencies": { "@types/bun": "^1.4.5", "typescript": "^7.0.2" }
}
```

`api/tsconfig.json` is `shared/tsconfig.json` plus

```json
"paths": { "@shared/*": ["../shared/src/*"] },
"include": ["src", "scripts", "test"]
```

Bun reads `paths` from the tsconfig nearest the entry file, so `bun src/main.ts`
resolves `@shared/*` at runtime, in dev and in the image. This is how budget's api runs.

### `client/tsconfig.json`

Today's `app/tsconfig.json` plus

```json
"paths": { "@shared/*": ["../shared/src/*"] }
```

Metro picks that up through Expo's built-in tsconfig-paths support (SDK 58, on by
default). `client/metro.config.js` gains the watch folder, the way budget's does:

```js
const sharedRoot = path.resolve(__dirname, "../shared");
config.watchFolders = [...(config.watchFolders ?? []), sharedRoot];
```

`disableHierarchicalLookup` and the per-checkout `FileStore` cache stay as they are.
No `nodeModulesPaths` addition: shared has no runtime deps, and a shared file importing
a client-only package should fail to bundle rather than silently work.

### `bunfig.toml`

One per package, identical, the registry line that is already in `app/bunfig.toml`:

```toml
[install]
registry = "https://registry.npmjs.org/"
```

### Lockfiles

`client/bun.lock` moves with `app/`. `shared/bun.lock` and `api/bun.lock` are generated
by `bun install` in each new package. The root `bun.lock` is deleted. Bun resolves
`@types/bun` and `typescript` fresh in shared; api additionally resolves `hono` — pin
to the versions the root lock already holds so no dependency moves in this change.

## Import rewrites

Mechanical, by directory. Every specifier in the repo is relative today, so the set is
closed.

| in | from | to |
|---|---|---|
| `shared/src/audio/*` | `../chart/x` | unchanged (same shape under `src/`) |
| `shared/src/audio/signals.ts` | `../audio/synth` | `./synth` |
| `shared/test/*` | `../chart/x`, `../audio/x` | `../src/chart/x`, `../src/audio/x` |
| `shared/test/*` | `./synth` | `../src/audio/signals` |
| `shared/test/guide.test.ts` | `../scripts/wav` | `../src/wav` |
| `shared/test/contract.test.ts` | `../server/api/contract` | `../src/contract` |
| `api/src/timing/types.ts` | `../chart/types` | `@shared/chart/types` |
| `api/src/clients/*` | `../timing/x` | `../timing/x` (unchanged) |
| `api/src/clients/{pitch,piano}.ts` | `../service/client` | `./service` |
| `api/src/*.ts` | `../../chart/x` | `@shared/chart/x` |
| `api/src/*.ts` | `../../timing/x` | `./timing/x` |
| `api/src/*.ts` | `../../{pitch,piano,service}/client` | `./clients/{pitch,piano,service}` |
| `api/src/*.ts` | `./contract` | `@shared/contract` |
| `api/scripts/*` | `../chart/x` | `@shared/chart/x` |
| `api/scripts/*` | `./wav` | `@shared/wav` |
| `api/scripts/*` | `../timing/x`, `../{pitch,service}/client` | `../src/timing/x`, `../src/clients/{pitch,service}` |
| `api/test/*` | `../chart/x` | `@shared/chart/x` |
| `api/test/*` | `../timing/x` | `../src/timing/x` |
| `api/test/*` | `../{pitch,piano,service}/client` | `../src/clients/{pitch,piano,service}` |
| `api/test/*` | `../server/api/contract` | `@shared/contract` |
| `api/test/*` | `../server/api/x` | `../src/x` |
| `api/test/*` | `../scripts/x` | unchanged |
| `client/src/**` | `../../../chart/x`, `../../../audio/x` | `@shared/chart/x`, `@shared/audio/x` |
| `client/src/shared/contract.ts` | `../../../server/api/contract` | `@shared/contract` |
| `client/test/pitch-stream.test.ts` | `../../test/synth` | `@shared/audio/signals` |

## Files that need thought, not a rewrite

### `api/test/song-image.test.ts`

It walks the **relative** imports out of the server's entry point and asserts the
Dockerfile copies every file it reaches. Two things break it:

1. `ROOT`/`DOCKERFILE`/`ENTRY` point at the old places. New values:
   `ROOT = resolve(import.meta.dir, "../..")` (the repo root, because the Dockerfile's
   COPY paths are repo-root-relative), `DOCKERFILE = docker/Dockerfile.api`,
   `ENTRY = api/src/main.ts`.
2. `importsOf` only matches `./` and `../` specifiers, so every `@shared/*` import is
   invisible and the test would silently stop guarding `COPY shared`. `fileOf` must
   resolve `@shared/x` to `shared/src/x` as well. Without this the test passes while
   defending nothing.

The negative test ("a Dockerfile without the piano client's folders is caught") now
filters `^COPY shared` and expects `shared/src/contract.ts` in the missing list — same
intent, a copy line the image cannot do without.

### `api/test/song-server-config.test.ts`

`MAIN = resolve(import.meta.dir, "../server/api/main.ts")` → `"../src/main.ts"`. It
spawns the entry in a temp cwd; Bun finds `api/tsconfig.json` from the entry's path, so
`@shared/*` still resolves. This test is the proof that it does.

### `api/scripts/options.ts`

`const FIXTURES_DIR = resolve("fixtures")` — resolved against the **current directory**,
and `api/test/{cli,pitch-run}.test.ts` pass `--from fixtures/song` the same way. Both
keep working because each package runs `bun test` from its own directory, so the cwd is
`api/` and `fixtures/` is `api/fixtures/`. Nothing to change; worth knowing before
someone "fixes" it to an absolute path.

### `docker/Dockerfile.api`

Context stays the repo root. The COPY block changes from six root folders to two
packages:

```dockerfile
WORKDIR /app
COPY api/package.json api/bun.lock api/bunfig.toml api/
RUN cd api && bun install --frozen-lockfile --production
COPY shared/tsconfig.json shared/
COPY shared/src shared/src
COPY api/tsconfig.json api/
COPY api/src api/src
WORKDIR /app/api
CMD ["bun", "src/main.ts"]
```

No `bun install` in shared: it has no runtime dependencies. `api/tsconfig.json` must be
in the image — it carries the `@shared/*` path Bun reads at boot. The yt-dlp/deno/ffmpeg
layers, the uid-1000 lines, `DATA_DIR`, `PORT`, `EXPOSE 8080` and the healthcheck are
untouched.

### `docker/Dockerfile.web`

Context stays the repo root; nginx stays (budget serves with busybox httpd — not a
change this plan makes).

```dockerfile
COPY client/package.json client/bun.lock client/bunfig.toml client/
RUN cd client && bun install --frozen-lockfile
COPY shared shared
COPY client client
RUN cd client && bun run export:web
...
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/client/dist /usr/share/nginx/html
```

### `docker/Dockerfile.{pitch,piano}`

Contents unchanged: their COPY paths (`core/…`, `pitch/…`, `piano/…`) are relative to
the context, and the context moves from `server/` to `services/` as a whole. Only the
header comments naming the build command change.

### Root `.dockerignore`

```
# Build contexts are the repo root (docker/Dockerfile.api, docker/Dockerfile.web).
**/node_modules
**/dist
**/.expo
**/.venv
**/__pycache__
**/ios
**/android
.git
.agents
.tasks
out
data
.cache
.env
*.log
.DS_Store
```

### `.github/workflows/`

| workflow | changes |
|---|---|
| `pitch-api.yml` | paths → `api/**`, `shared/**`, `docker/Dockerfile.api`, the workflow itself. Test job installs and runs `bun test` + `bun run typecheck` in `shared/` then `api/` (today one root suite — same tests, two directories). Build job: `file: docker/Dockerfile.api`, context `.` unchanged. |
| `pitch-web.yml` | paths → `client/**`, `shared/**`, `docker/Dockerfile.web`, the workflow. `working-directory: app` → `client`. `file: app/Dockerfile` → `docker/Dockerfile.web`. |
| `pitch.yml` | paths → `services/pitch/**`, `services/core/**`, `services/.dockerignore`, the workflow. working-directories → `services/core`, `services/pitch`. Version step reads `services/pitch/pyproject.toml`. Build: context `services`, `file: docker/Dockerfile.pitch`. |
| `pitch-piano.yml` | same shape with `services/piano` and `docker/Dockerfile.piano`. |
| `app-release.yml` | `working-directory: app` → `client` (three places: install, test, the EAS steps). |

Image names, tags, platforms, concurrency groups and permissions stay exactly as they are.

### `Taskfile.yml`

| task | change |
|---|---|
| `envs:op` | unchanged |
| `dev:pitch` | `dir: server/pitch` → `services/pitch` |
| `dev:api` | `bun server/api/main.ts` → `dir: api` + `bun src/main.ts`; `DATA_DIR: out/data` stays relative to the task dir, so it becomes `{{.ROOT_DIR}}/out/data` to keep writing where it writes today |
| `dev:app` | `dir: app` → `client` |
| `release:app` | `dir: app` → `client` |
| new `install` | `cd shared && bun install`, then api, then client — the one command that sets a clean checkout up |

### `README.md` and `deploy/home-systems/pitch.yaml`

Every path in prose and comments. `git grep` for the old names is the check, not a
reading pass.

## Commits

Small, each one leaving the tree in a state where the packages that exist pass.

1. **`shared`: the pure package** — `git mv` chart, audio, contract, wav, signals and
   the 11 suites; write the four config files; rewrite shared-internal imports.
   Check: `cd shared && bun install && bun test && bun run typecheck`.
2. **`api`: the song server** — `git mv` server/api, timing, the three clients, scripts,
   fixtures and the 16 suites; configs; rewrite imports; fix `song-image.test.ts` and
   `song-server-config.test.ts`.
   Check: `cd api && bun install && bun test && bun run typecheck`. shared + api test
   counts must sum to at least today's 499.
3. **`client`: the app** — `git mv app client`; add the `@shared/*` path and the Metro
   watch folder; rewrite the cross-package imports.
   Check: `cd client && bun install && bun test && bun run typecheck`, ≥ 172 tests.
4. **`services`: the Python trio** — `git mv server/{core,pitch,piano} services/` and
   `server/.dockerignore` → `services/.dockerignore`.
   Check: `uv run pytest -q` in each of the three.
5. **`docker`: every image in one place** — move the four Dockerfiles and nginx.conf,
   rewrite their COPY paths and headers, replace the two ignore files with one root
   `.dockerignore`.
   Check: all four build with `container build`, then the images are removed.
6. **CI** — the five workflows.
7. **Taskfile, .gitignore, deploy manifest** — paths and comments.
8. **README** — the layout, the commands, the paths.
9. **Remove the root** — `package.json`, `bun.lock`, `tsconfig.json`, `index.ts`.
   Check: `git grep` finds no stale path; the three suites still pass.

## Done

Every one of these runs and its output goes in the final report.

```sh
cd shared && bun install && bun test && bun run typecheck
cd api    && bun install && bun test && bun run typecheck
cd client && bun install && bun test && bun run typecheck
cd client && bun run export:web

cd services/core  && uv run pytest -q
cd services/pitch && uv run pytest -q
cd services/piano && uv run pytest -q

container build -f docker/Dockerfile.api   -t pitch-api-check   .
container build -f docker/Dockerfile.web   -t pitch-web-check   .
container build -f docker/Dockerfile.pitch -t pitch-check       services
container build -f docker/Dockerfile.piano -t pitch-piano-check services
container image rm pitch-api-check pitch-web-check pitch-check pitch-piano-check

git grep -nE '(^|[^a-z/])(server/api|server/pitch|server/piano|server/core|app/src|app/test|^chart/|^audio/|^timing/|^scripts/|^fixtures/)' -- . ':!*.lock'
```

- Test counts: shared + api ≥ 499, client ≥ 172 (today's numbers, measured, not the
  "about 441 / 148" in item 0).
- Python: 5 + 24 + 35 passing, same skips.
- Workflows: every `paths:`, `working-directory:`, `context:` and `file:` points at a
  path that exists.
- `deploy/home-systems/pitch.yaml` still names `ghcr.io/yurifrl/pitch`,
  `pitch-api`, `pitch-web`, `pitch-piano`.
- No container left running, no image left behind.

## Risks

- **`@shared/*` at runtime under Bun.** The api's entry resolves it through
  `api/tsconfig.json`. `song-server-config.test.ts` spawns `main.ts` from a temp cwd,
  so it proves resolution does not depend on the working directory. Budget's api has
  shipped this for months.
- **`@shared/*` in Metro.** Expo SDK 58 reads tsconfig paths by default and the watch
  folder makes `../shared` bundleable. `bun run export:web` is the check; the web image
  build is the second one.
- **The image-content guard losing its teeth.** `song-image.test.ts` must learn
  `@shared/*` or it stops checking anything. Called out in its own section above.
- **Apple `container` vs per-Dockerfile ignore files.** Avoided entirely by D7.
- **A missed path in CI.** Nothing in a pull request would catch a workflow whose
  `paths:` filter no longer matches — it just silently stops triggering. The `git grep`
  sweep over `.github/` is the only guard, so it runs over workflows too.
