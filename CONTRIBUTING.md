# Contributing to HearAlong

Thank you for helping make companion audio easier to use.

## Before starting

Search existing issues and open a focused issue before beginning a large feature, provider integration, new write-capable integration, or major interface redesign. Small fixes and documentation improvements can go directly to a pull request.

Do not include library media, companion tracks, credentials, private server addresses, personal library data, or generated test artifacts. Prefer synthetic fixtures. A recorded test sample must have a documented reason, source and redistribution rights, and stay out of production images. See the [timing test fixture](vendor/companion-engine/tests/fixtures/README.md).

## Development workflow

1. Fork the repository and create a focused branch.
2. Follow [Local development](docs/development/local-development.md).
3. Add or update tests for the changed behavior.
4. Run the checks in [Testing and accessibility](docs/development/testing-and-accessibility.md).
5. Update documentation and the changelog when behavior changes.
6. Open a pull request using the repository template.

Keep changes narrow. Avoid mixing broad refactors with a behavior change unless the refactor is necessary to make the behavior safe and testable.

## Repository layout

- [apps](apps): API and media-server integrations in `server`, browser UI in `web`.
- [packages/shared](packages/shared): shared types and contracts.
- [ops/preparation](ops/preparation) and [vendor/companion-engine](vendor/companion-engine): optional preparation and Arr services, and the bundled alignment engine.
- [docs](docs/README.md) and [examples/docker](examples/docker/README.md): user and contributor guides, plus optional Compose overrides for the root example.
- [test](test): reusable synthetic fixtures and release smoke tests. App and worker unit tests live next to the code they cover. Machine-specific device and Arr lab harnesses stay outside the repository.
- [scripts](scripts): source checks and generators. Release tools are in `scripts/release`; performance runners are in `scripts/bench`.

## Code expectations

- Use strict TypeScript and the existing lint rules.
- For shell scripts, install ShellCheck and shfmt (tested with 0.10.0 and 3.8.0). Run `pnpm lint:shell` and `pnpm format:shell:check` separately. Apply the shared two-space style with `pnpm format:shell:write`, optionally followed by individual script paths.
- Keep network calls behind typed API modules and browser behavior behind the media layer.
- Prefer small functions, pure policy modules, and durable state transitions.
- Fail closed around authentication, filesystem paths, prepared-media receipts, and Arr search reservations.
- Keep media source mounts read-only, and keep release selection, downloads, and file replacement in Arr.
- Use synthetic or freely licensed test fixtures and document their provenance.

## Accessibility

Accessibility is a product requirement. Any user-interface change must include appropriate automated coverage and screen-reader validation described in [Testing and accessibility](docs/development/testing-and-accessibility.md). Do not remove semantics or focus behavior to work around a browser problem.

## Pull requests

Explain the user problem first, then the behavior that changed. Include brief testing notes and call out untested physical-device or browser cases. A maintainer may ask for a smaller pull request when review or rollback would otherwise be difficult.

By contributing, you agree that your contribution is licensed under the project's [GNU General Public License, version 3 only](LICENSE) (`GPL-3.0-only`).
