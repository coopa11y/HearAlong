# Release process

HearAlong uses semantic versioning and keeps user-visible changes in `CHANGELOG.md`.

## Dependency checks before public release

Run the JavaScript and Python advisory gates, then scan all final images and the FFmpeg build stage. Review upstream advisories for Node's linked OpenSSL and the source-built FFmpeg and libsndfile: package scanners do not reliably identify components built from source. A pending security release for a runtime HearAlong uses is a reason to hold public release until the fixes are available and validated.

When changing Node, update `.nvmrc`, `mise.toml`, and the Dockerfile's runtime package pin together. Verify the Node and OpenSSL versions from inside both running services with the packaged plugin smoke test. Rebuild and scan the exact candidate images, then rerun provider playback and decoder health checks before removing the release hold.

To refresh the worker's wheel locks, run `python scripts/release/lock-python-wheels.py runtime vendor/companion-engine/pyproject.toml` in a Linux amd64 CPython 3.15 environment. Repeat for `build` and `test`, and review the pins and hashes before replacing the matching files. The full engine suite runs from the worker Dockerfile's `engine-test` target. The release image omits its test and build tools.

The preparation worker and Arr controller share a plugin-policy schema and a separate policy wheel lock. In the same Linux amd64 CPython 3.15 environment, run `python scripts/release/lock-python-wheels.py policy` and review the output before replacing `ops/preparation/policy-wheels-linux-amd64-cp315.lock`. The resolver checks the glibc and musl targets separately and refuses to combine different dependency versions. Run both final-image checks after updating the lock. For JavaScript, remove version-specific package-age exceptions once those exact versions clear the normal age gate.

## Prepare

1. Confirm the intended scope and close or defer release-blocking issues.
2. Update the package version, web version, Compose image tags, and changelog together.
3. Run the full test and accessibility requirements for the changed surfaces.
4. Build the production application and container from a clean checkout.
5. Scan the exact source tree and its proposed Git history for secrets and deployment-specific details. For a first release, create a new checkout from the reviewed source export, verify it has one root commit, and push only the intended branch and tag. Do not mirror another repository.
6. Validate a clean install. If a supported public release already exists, test updating from it as well.
7. Review dependency and attribution changes.

Vite writes the license inventory from the modules bundled into the production web build. Run `node test/smoke/check-browser-notices.mjs --image hearalong:test` after building the application and candidate image. It checks the browser artifact against the installed license texts and verifies both packaged copies.

For Arr changes, test one missing movie and one missing episode with disposable instances and synthetic media. Verify that the primary mounts stay untouched, a changed binding stops submission, and the controller can recover an uncertain import with read-only requests without submitting a second search. Confirm the packaged worker has no Arr code or credentials. Test a bad alignment against an existing ready track. Image scans and a clean-install smoke test do not cover those behaviors.

### Shared-host load and recovery

Run the mixed-load harness on a Linux Docker host with Bash, using the release-candidate images and an existing disk-backed scratch parent. Run with permission to manage Docker and to set ownership on the newly created scratch directory.

```sh
bash scripts/bench/run-mixed-load.sh hearalong:test hearalong-worker:test /path/to/benchmark-scratch
```

The harness defaults to 20,000 synthetic catalog entries, six request clients and 30 seconds per test phase. Override these with `HEARALONG_LOAD_ROWS`, `HEARALONG_LOAD_CLIENTS` and `HEARALONG_LOAD_SECONDS`. It measures Browse, playback-session API visibility, seekable audio requests, real-time audio decoding, and pause/seek response before and during a catalog refresh and worker batch. It does not measure timing at a television or browser audio output.

Set `HEARALONG_LOAD_CHANGES=1` to replace 128 entries during the mixed phase and verify the new entries are visible after the refresh without retaining stale counts or deleted items. Use the same inputs and resource limits when comparing builds.

Both containers have no external network and never mount production data. The companion preparation worker is limited to 4 GB and one preparation per cycle. The test interrupts a preparation, checks recovery and one publication per title, and verifies that an invalid replacement leaves the last good receipt and audio checksum unchanged. Review the two JSON reports and logs in the printed scratch directory; keep that directory out of source control.

### Deploy images built by GitHub Actions

The publishing workflow pushes three Linux amd64 images to GHCR: the app/decoder, the preparation worker, and the optional Arr controller. All three must carry the version from the root package, the source commit, and the URL of the repository that built them. CI checks these labels before publishing, records the exact references in `image-pins.json`, and gives all three the same versioned build tag. Package access is controlled by GitHub. Pull requests can test the images but cannot publish them.

Set publication destinations under **Settings → Secrets and variables → Actions → Variables** in the source repository. These variables are not secrets or Compose environment settings. The registry is `ghcr.io`; enter the namespace and package names without a registry prefix, tag, or digest.

| Repository variable | Official package setting |
| --- | --- |
| `HEARALONG_IMAGE_NAMESPACE` | `coopa11y` (defaults to the repository owner) |
| `HEARALONG_APP_IMAGE_NAME` | `hearalong-server` |
| `HEARALONG_WORKER_IMAGE_NAME` | `hearalong-preparation-worker` |
| `HEARALONG_CONTROLLER_IMAGE_NAME` | `hearalong-arr-controller` |
| `HEARALONG_PUBLISH_IMAGES` | Leave unset while staging; set `true` on an approved public release repository |

Use three distinct packages. Regular pushes and pull requests verify without publishing. To publish from a public repository, run **CI** manually on `main` with **Publish the tested images** selected. The workflow requires an annotated release tag at the exact commit being built. Leave other packages' visibility and access unchanged.

1. Open the successful run for the intended commit. Use the three exact `@sha256:…` references (app/decoder, companion preparation worker, and Arr controller) in the run summary or the `image-pins.json` manifest. Do not use a mutable tag in production Compose.
2. Public images can be pulled anonymously. If a registry requires authentication, keep it in a Docker credential helper or a root-only persistent Docker config directory, never in Compose, Git, or app configuration.
3. Explicitly `docker pull` each changed reference by digest. Verify its version and revision labels, and keep the previous digests available for rollback. A registry manifest digest is not the local image ID.
4. Use the [pinned image Compose sample](../../examples/docker/README.md#run-pinned-images) with the references from the tested run. Upgrade the app/decoder and any enabled plugins as one release. Verify health, playback, and plugin connections as applicable.

CI builds and tests all three candidates for the current commit. It can reuse unchanged build layers, including the worker's native dependencies, but never substitutes a whole worker image from another release. For an intentional base or OS dependency refresh, run CI on `main` with **refresh_images** enabled. Pinned bases and Python dependencies require explicit source updates to change their versions. Docker only downloads missing layers on the deployment host.

Configure **Rescan deployed image digests** after deployment with the exact `image@sha256:…` references from that deployment. Use `HEARALONG_DEPLOYED_APP_IMAGE`, `HEARALONG_DEPLOYED_WORKER_IMAGE`, and `HEARALONG_DEPLOYED_CONTROLLER_IMAGE` together. These pins are independent of the current publication targets, so a staging or rollout change cannot silently redirect a production scan. The scheduled job skips a repository that has no deployed references configured. The workflow retains all three inventories before failing on High or Critical findings. The deployment maintainer owns triage and must subscribe to failed workflow notifications. Run the history scan against a release candidate commit before publishing; a working-tree audit cannot verify past commits.

## Publish

1. Merge only reviewed, passing changes.
2. Update the workspace package versions, example Compose tags, and changelog before pushing a release commit. If the bundled companion engine changes, update its package version and the worker version check and verify receipt compatibility. Create a signed or annotated `vX.Y.Z` tag from the tested HearAlong release commit.
3. After a successful verification run, dispatch the publishing job. Attach its `image-pins.json` to a draft GitHub Release for that tag, with release notes based on the changelog. Do not rely on the expiring Actions artifact as the only copy.
4. Verify that the source archives and the compiled Wiki contain no operator-only notes, local configuration, or generated artifacts from the development workspace. Check that example image versions and Wiki source links match the release.
5. Once approved, make only the intended release packages public, publish the release, and verify anonymous pulls and access to matching source. Deploy those exact digests to a reference instance and complete a short playback smoke test.

For GPL-3.0-only releases, when distributing images, make the corresponding source available to image recipients under the GPL. Point recipients to the source matching the build commit in `image-pins.json`, including the Dockerfiles, lockfiles, build scripts, and the pinned worker sources as applicable. Verify that recipients can actually access the matching source; a link to a private repository alone is not enough if they lack permission. Keep third-party notices with the distribution.

Never change repository visibility as an incidental part of a release. Making the project public is a separate owner-approved operation after the public-readiness checklist passes.

## Browser compatibility

The HTTP routes serve the bundled HearAlong browser. They are not a general public integration API. Keep the previous release's status, session and Browse reads usable during an upgrade. Prefer additive fields. Test the previous request shapes against the candidate, not just the latest shared types.

When a mutation can no longer be applied safely, return a conflict or validation error with a specific recovery step. Never guess a playback target or replay a request after a lost response. In particular, an older tab must reload before sending TV controls. Test unchanged reads, changed targets and stale writes on both sides of a server restart in `browser-compatibility.integration.test.ts`. Update the release notes before retiring a request shape.

## Recovery and rollback

Before an update, keep your Compose files, image digest manifest, and a stopped-service configuration backup together. If the update fails, stop the affected services and preserve their logs and current data. Only roll back to a supported release whose image pins and compatible backup you already have. Use the app, decoder, and enabled plugins from one build and follow the [guarded restore procedure](../administration.md#restore).

If no compatible earlier release or backup is available, do not substitute another version against the failed configuration volume. Keep the original data intact and repair or reinstall the intended release in a separate configuration volume.

## Verify the source export

On Windows, use `scripts/release/export-audit.ps1 -Revision <commit> -Destination <new-directory>` to export committed source without Git history. The revision defaults to HEAD. To review local edits or new modules before committing, provide `-ReviewedFiles <manifest>` with one explicitly reviewed repository-relative file per line. Unlisted files and edits are omitted, and known runtime state is forbidden even in that list. The exporter checks required files and contents and runs the pinned secret scanner in Docker against the staged package before releasing it. Do not rely on the scan or file count alone; review the manifest and build the exported source separately.

From the exact exported snapshot (or a byte-for-byte disposable copy), run `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, and `node test/smoke/smoke-built-server.mjs`. In a disposable Linux amd64 CPython 3.15 environment, install the [hashed policy dependencies](testing-and-accessibility.md#local-quality-gates) from that copy and run `python scripts/release/strict_unittest.py -s ops/preparation -p 'test_plugin*.py'` there too. This checks both runtimes against the same fixture. The smoke test boots the built Fastify app with disposable settings, serves the production shell, and checks real setup JSON. Synthetic web fixtures are not a substitute for this gate.
