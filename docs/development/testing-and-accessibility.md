# Testing and accessibility

## Local quality gates

Run the complete baseline before submitting a change. The worker tests require Linux with FFmpeg, FFprobe and symlink support. The image workflow runs them inside the built worker with its own codecs.

Use a disposable Linux amd64 CPython 3.15 environment for the Python checks. Install the development-only Ruff tool and shared policy dependencies once:

```sh
python -m pip install --only-binary=:all: --no-deps ruff==0.17.8
python -m pip install --only-binary=:all: --require-hashes -r ops/preparation/policy-wheels-linux-amd64-cp315.lock
```

```sh
export CI=true
pnpm lint
pnpm lint:python
pnpm format:check
python scripts/release/check_python_complexity.py
pnpm docs:check
pnpm typecheck
pnpm test
pnpm test:tooling
python scripts/release/strict_unittest.py -s scripts/release -p 'test_*.py'
python scripts/release/strict_unittest.py -s ops/preparation -p 'test_*.py'
python scripts/release/strict_unittest.py -s test/fixtures/emby -p 'test_*.py'
pnpm build
node test/smoke/smoke-built-server.mjs
docker build -t hearalong:test .
docker build -f ops/preparation/Dockerfile --target engine-test -t hearalong-engine-test:local .
docker run --rm --network none --cpus 2 --memory 4g hearalong-engine-test:local
```

### Required and platform-specific tests

CI rejects skipped tests. Set `CI=true` for full Vitest, Playwright and Node runs, including pending tests. Use the strict Python discovery commands above. The engine runs offline using [recorded CC0 speech](../../vendor/companion-engine/tests/fixtures/README.md) and deterministic mixes. Restore missing fixtures from the checkout instead of disabling the test.

The ordinary engine suite exercises CPU behavior and fallback handling. Two additional standalone suites require a specific host. From `vendor/companion-engine` in an isolated Python 3.15 environment:

- **Native Windows:** install with `python -m pip install -e ".[dev]"`, then run `python -m pytest -q platform/test_windows.py` for network paths, byte-range locks and child process cleanup.
- **NVIDIA CUDA:** on a compatible NVIDIA driver and GPU, install with `python -m pip install -e ".[dev,cuda]"`, then run `python -m pytest -q -x hardware/test_cuda.py` to check GPU results against CPU without fallback.

Run the corresponding suite when changing that integration. A missing prerequisite fails the requested suite. Record unavailable hardware as unverified, never as a passing hardware check.

Add focused regression coverage for every bug fix. Use deterministic synthetic media rather than copyrighted samples. For documentation-only changes, run `pnpm docs:check`. If Compose examples changed, also run `pnpm docs:check-compose`; it resolves the [Docker samples](../../examples/docker/README.md) with placeholder values without pulling images or starting containers.

The Compose check imports the worker's mapping parser. Set `PYTHON` to the interpreter in your development environment if needed. Otherwise it uses `python`, falling back to `python3` only if the first command is missing.

`pnpm lint` runs Oxlint with its native TypeScript linting backend. `pnpm typecheck` runs the workspace's pinned TypeScript compiler across the shared package, server, and web app. Run both: lint rules and compiler diagnostics check different things.

### Linting and formatting

Run `pnpm lint:python` and `pnpm format:check` from the repository root. These checks do not rewrite source. CI runs the same commands on pull requests. To apply formatting, run `pnpm format:write`, inspect the diff, then rerun the checks and `pnpm lint`.

Prettier checks JavaScript, TypeScript and CSS. Ruff checks Python, including the worker, Companion Engine, scripts and tests. Both include new files before they are staged and work without Git metadata. Generated output and installed dependencies are excluded. Keep unrelated reformatting separate from behavior changes.

Install the Ruff version pinned in `scripts/release/schedule-ruff.toml`. If Node and Python use different environments, set `RUFF_BIN` to the absolute path of the pinned executable. The [complexity checks](local-development.md#python-maintainability) and Oxlint run independently.

### Startup performance

After `pnpm build`, run `node test/smoke/smoke-built-server.mjs` to compare uncompressed, gzip and Brotli entry scripts. The production server must return the same code for all three. Run `pnpm --filter @hearalong/web test:browser` to check that Now playing stays under 375,000 decoded JavaScript bytes, including preloads. The browser checks also cover navigation during playback, a delayed page, and recovery after an unavailable page.

## Accessibility expectations

User-interface changes must preserve:

- semantic native controls and useful accessible names
- a logical heading and landmark structure
- complete keyboard operation and visible focus
- stable focus after filtering, dialogs, preparation retries, and navigation
- concise status announcements without synchronization chatter
- large touch targets, strong contrast, and reduced-motion behavior
- independent primary and companion track selection

Automated DOM and browser tests supplement screen-reader testing; they do not replace it.

## Required validation

### Portable contributor checks

After the build, run `pnpm --filter @hearalong/web exec playwright install chromium` and `pnpm --filter @hearalong/web test:browser`. This starts a loopback-only copy of the production bundle with generated playback. No provider, account, or maintainer machine is needed. See [local development](local-development.md#provider-free-ui-fixture) for interactive checks.

Tab and Shift+Tab through the changed task. Check focus, selection and return after an error or cancellation. Repeat in light and dark modes, forced colors, and at phone widths with enlarged text. Describe what was checked. Mark maintainer review pending if you cannot perform it.

### Maintainer signoff

Before approving UI changes, use the dedicated NVDA Automation VM workflow and review the result, focus and event traces, NVDA speech log, and screenshots. Check for a single useful announcement and correct keyboard position. A passing browser test is not screen-reader approval. Report emulator, physical devices, and installed app results separately.

The browser fixture is file-only. It tests seekable audio and UI continuity, not HLS. For a segmented pass require a signed-in playlist, a successful nonempty segment response during playback, and advancing decoded time. Fail the segmented check if playback falls back to a file.

Use disposable provider fixtures for Emby, Jellyfin and Plex. Verify a restricted listener can access an allowed item but not a denied title, then remove the grant and check again after restarting. A provider smoke test does not prove a claimed Plex account and real receiver work together. On an isolated claimed Plex server, share one generated library and withhold another. Check Browse, artwork, joining and controls with the restricted profile. Verify the real receiver acknowledges allowed commands, revoke the share and repeat the access checks on a new request and after restart. Record the receiver and account scope separately from protocol-double results.

 Physical-device coverage is required for operating-system-owned behavior such as background audio, lock-screen controls, audio ducking, interruptions, and installed PWAs.

Use the full [mobile screen-reader and background-audio matrix](../ACCESSIBILITY_TEST_MATRIX.md) before a public release.

Backend-only, deployment, data-processing, and documentation changes do not require NVDA unless they change a user-facing interface.

### Upgrade rehearsal

Run `pnpm --filter @hearalong/server test upgrade-rehearsal library-index-upgrade browser-compatibility playback-upgrade companion-policy`. The [sanitized 1.1 fixture](../../test/fixtures/upgrade-1.1.json) freezes the previous configuration, provider identities, scoped grants, worker policy and retry reservation. The test generates disposable secrets and a matching account database. It checks two starts and a guarded restore: an in-place upgrade preserves valid access, but a restored backup must not revive sessions or grants. The companion tests cover catalog rollback, previous-browser requests and interrupted policy delivery.

Run `python scripts/release/strict_unittest.py -s ops/preparation -p 'test_worker_upgrade.py'` to check that the same fixture retains the previous worker's track policy and does not replay an interrupted last attempt.

When storage changes, capture a new sanitized fixture from the previous supported release. Keep old inputs independent of the current model defaults and identity helpers so an incompatible change fails the rehearsal.

## Reporting results

State exactly which automated and physical checks ran. Do not describe a UI change as accessibility-tested when the required screen-reader environment was unavailable. Record a blocker instead.
### Listener catalog capacity

Run `pnpm --filter @hearalong/server test library-scope` to measure 20 sequential searches and 20 sequential page loads at 1,000, 10,000 and 50,000 visible titles. The test reports p95 timings with generated provider responses and a real SQLite catalog, without network latency. With 5,000 items per page, these fixtures require 2, 4 and 12 provider calls per request, respectively, plus identity verification when configured. Multi-page reads check the profile again after the last page. Scope enumeration has a 25-second budget.

Do not replace a fresh permission check with a timed cache. Provider-side title search cannot alone preserve HearAlong's cross-track facets, prepared-audio filters, ordering, or exact counts. An optimization that skips enumeration needs an authoritative revision for visibility changes, including disabled profiles and removed items. Until there is one, the security boundary stays fresh on each request; overlapping reads may share work.
