# Testing and accessibility

## Local quality gates

Run the complete baseline before submitting a change:

Use a disposable Linux amd64 CPython 3.15 environment for the Python checks. Install its shared policy dependencies once before running the tests:

```sh
python -m pip install --only-binary=:all: --require-hashes -r ops/preparation/policy-wheels-linux-amd64-cp315.lock
```

```powershell
pnpm lint
pnpm docs:check
pnpm typecheck
pnpm test
pnpm test:tooling
python -m unittest discover -s scripts/release -p 'test_*.py'
python -m unittest discover -s ops/preparation -p 'test_*.py'
python -m unittest discover -s test/fixtures/emby -p 'test_*.py'
pnpm build
node test/smoke/smoke-built-server.mjs
docker build -t hearalong:test .
```

Add focused regression coverage for every bug fix. Use deterministic synthetic media rather than copyrighted samples. For documentation-only changes, run `pnpm docs:check`. If Compose examples changed, also run `pnpm docs:check-compose`; it resolves the [Docker samples](../../examples/docker/README.md) with placeholder values without pulling images or starting containers.

`pnpm lint` runs Oxlint with its native TypeScript linting backend. `pnpm typecheck` runs the workspace's pinned TypeScript compiler across the shared package, server, and web app. Run both: lint rules and compiler diagnostics check different things.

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

Use disposable provider fixtures for Emby, Jellyfin and Plex. Verify a restricted listener can access an allowed item but not a denied title, then remove the grant and check again after restarting. A provider smoke test does not prove a claimed Plex account and real receiver work together.

 Physical-device coverage is required for operating-system-owned behavior such as background audio, lock-screen controls, audio ducking, interruptions, and installed PWAs.

Use the full [mobile screen-reader and background-audio matrix](../ACCESSIBILITY_TEST_MATRIX.md) before a public release.

Backend-only, deployment, data-processing, and documentation changes do not require NVDA unless they change a user-facing interface.

## Reporting results

State exactly which automated and physical checks ran. Do not describe a UI change as accessibility-tested when the required screen-reader environment was unavailable. Record a blocker instead.
### Listener catalog capacity

Run `pnpm --filter @hearalong/server test library-scope` to measure 20 sequential searches and 20 sequential page loads at 1,000, 10,000, and 50,000 visible titles. The test uses generated provider responses and a real SQLite catalog; it does not include network or provider response latency. One local run measured search/next-page p95 of 16.4/11.3 ms, 82.7/26.1 ms, and 344.0/111.5 ms, respectively. Each request made 2, 11, or 51 provider calls, plus identity verification when configured. Scope enumeration has a 25-second budget.

Do not replace a fresh permission check with a timed cache. Provider-side title search cannot alone preserve HearAlong's cross-track facets, prepared-audio filters, ordering, or exact counts. An optimization that skips enumeration needs an authoritative revision for visibility changes, including disabled profiles and removed items. Until there is one, the security boundary stays fresh on each request; overlapping reads may share work.
