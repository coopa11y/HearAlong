# Local development

## Requirements

- Node.js and pnpm at the versions declared in `.nvmrc` and `package.json`, installed in the developer's user profile
- FFmpeg and FFprobe
- Docker for container and worker tests

Use the versions declared by `.nvmrc`, `package.json`, and `pnpm-lock.yaml`.

## Run the development server

Run from the repository root. Build the shared contracts first:

```sh
pnpm install --frozen-lockfile
pnpm --filter @hearalong/shared build
```

In the API terminal, optionally enable local probes and non-seekable streaming for development. This mode does **not** support cold-cache seekable conversion. Without an isolated decoder, `/api/health` returns HTTP 503; Browse and Settings can still be exercised.

```powershell
$env:HOST = '127.0.0.1'
$env:HEARALONG_DECODER_MODE = 'local-development'
$env:HEARALONG_CONFIG_DIR = Join-Path (Get-Location) '.test-runtime/local-config'
pnpm --filter @hearalong/server dev
```

In a second terminal, run `pnpm --filter @hearalong/web dev` and open `http://127.0.0.1:5173`. Vite proxies API requests to port 3000. The native server reads process environment, not the Compose `.env` file. Both development servers, including when started with `pnpm dev`, bind to loopback by default. Use Settings with a disposable provider and the same [private HTTP policy](../reference/configuration.md#network-and-proxy-requirements).

For seekable playback tests, follow the [Docker quick start](../getting-started.md) with a disposable configuration and synthetic media. Start both the web app and the networkless decoder with the same media paths and socket volume, confirm `/api/health` is not 503, then join and seek using an empty browser-audio cache to exercise conversion.

## Project layout

The web client is organized by responsibility:

- `api` contains typed requests.
- `session` owns session discovery and stream-selection state.
- `media` owns companion playback, synchronization, and browser lifecycle behavior.
- `components` contains focused presentation components.
- `library` owns Browse, including the request/pagination lifecycle and result rendering.
- `useHearAlong.ts` coordinates those layers behind a small view model.

Keep browser APIs in the media layer and network calls in the API layer. Prefer small modules and pure policy functions over large UI components or orchestration functions.

## Media provider boundaries

Use the selected server’s `readiness` in an administrator’s setup response for the next configuration action and provider capabilities. It is not a health check, a playback grant or a promise that a receiver supports remote controls. The shared `setupAction` helper also reads earlier responses. Keep stored setup names and older response fields compatible. Read plugin activity from `/api/setup/plugins`, never from the legacy `draft.arrIntegration` placeholder.

Register each provider in the shared capability map and server playback adapter. Keep provider requests and linked-profile checks in the adapter; apply shared device and session restrictions before returning results. Only the raw server session read may be shared between simultaneous requests, never one listener's permission decisions. Test both shared-device and profile-linked listeners, disabled or revoked access, and a second server with overlapping session IDs.

## Python maintainability

Run `python scripts/release/check_python_complexity.py` from the repository root with Python 3.15. This standard-library check runs in CI before image builds. It parses worker and Companion Engine sources without importing the audio stack.

Keep each function within 100 code lines and a complexity score of 30. Blank lines and comments do not count. Nested functions are measured separately. The score starts at one and counts branches, loops, exception handlers, short-circuit operators, comprehension loops and filters. When a function grows, separate responsibilities rather than compressing code. The same limits apply to all production functions in both Python trees. TypeScript uses Oxlint with a complexity limit of 25 and a 155-line function limit.

## Documentation site

The Markdown in `docs/` and the other project guides listed in [`scripts/docs/catalog.mjs`](../../scripts/docs/catalog.mjs) form the source for the **Wiki** in the **Account and settings** menu. The web build renders static HTML into `apps/web/dist/docs/`; the development server generates its preview at startup. Restart it after editing a guide.

Use `pnpm docs:check` to check Markdown links, and `pnpm docs:build` to generate an independent site in `dist/documentation/` for a future static host such as GitHub Pages. Article URLs and assets are relative so the site works under a site subpath. This command builds locally; it does not publish. Add a new guide to the catalog with a permanent URL and leave unpublished notes, audits, and private setup details out of the catalog.

## Provider-free UI fixture

Build once, then serve the built app with two simulated media servers:

```powershell
pnpm build
$env:HEARALONG_FIXTURE_MULTI_SERVER = '1'
$env:HEARALONG_FIXTURE_OWNER_MODE = '1'
$env:HEARALONG_FIXTURE_PLAYBACK = '1'
node test/fixtures/browser/library-ui-fixture.mjs
```

Open `http://127.0.0.1:4175/` and use **Account and settings → Admin settings**, **Server activity**, or **Notifications**. Set `HEARALONG_FIXTURE_WORKER_OFFLINE=1` before starting the fixture to exercise the unavailable-worker state. It uses synthetic playback and simulated settings data, no real media servers or credentials. It does not verify authorization; run the assembled server integration tests for listener grants and account boundaries.

## Disposable Jellyfin release check

Run from the repository root on a Linux Docker host (or Git Bash with Docker Desktop on Windows):

```sh
docker build -t hearalong:test .
bash test/smoke/run-jellyfin-smoke.sh hearalong:test
```

The runner uses a digest-pinned official Jellyfin image, a synthetic dual-track recording, a private network, and new volumes. It tests first-run setup, sign-in, catalog access, companion audio and HTTP seeking, then restarts the app and verifies persistence. It never uses your existing provider, configuration or media. The isolated smoke is required in the candidate image workflow. To verify an upgrade from another app image, apply your migration plan to a copy of the disposable configuration and rerun the smoke's verification phase against the new app.

## Live playback fixture

`test/fixtures/emby/emby-playback-fixture.mjs` creates a dedicated controllable Emby session for repeatable tests. It reports playback progress and accepts pause, resume, seek, and stream commands without relying on a household television.

Use a dedicated test account. Supply credentials through environment variables or a protected state file outside the repository. If Emby is addressed by a Compose service name, run the fixture on the same Docker network; otherwise use a reachable LAN or private-VPN URL.

See [Testing and accessibility](testing-and-accessibility.md) before describing a change as complete.

### Interrupted Emby fixture provisioning

Rerun `test/fixtures/emby/provision-emby-test-user.mjs` with exactly the same isolated server, private state filename, folders, and device. The private `*.fixture-pending` file records the server and exact newly created user ID so retry can finish restrictions and credentials without touching any other account. Do not publish or delete this file while recovering. If Emby accepted the create request but the reply was lost before an ID was recorded, the script stops; an operator must verify the creation using Emby's audit information, remove only the verified disposable account if appropriate, and start a new fixture with a new private state path. Never adopt an existing account by username alone.
