# Docker and Compose examples

Start with the [Docker quick start](../../docs/getting-started.md). Run Compose commands from the root of the checkout you want to use. The [base Compose file](../../compose.example.yaml) and [environment template](../../.env.example) are the shared starting point. The YAML overrides in this folder extend the base file.

Do not commit your `.env` or private Compose overrides. If you add or remove an override, use the same project name and Compose file list for subsequent `up`, `logs`, and `down` commands.

## Test a release candidate beside stable

Start **outside** your stable checkout in a clean Linux shell. Exported settings override `.env`, so do not load your production environment. Choose an unused Compose project name and local port (here `hearalong-candidate` and `18097`). Never copy the stable `.env`, configuration, bind mounts or existing volumes.

```sh
git clone --branch dev --depth 1 https://github.com/coopa11y/HearAlong.git HearAlong-candidate &&
  cd HearAlong-candidate &&
  sed -e 's/^HEARALONG_PORT=.*/HEARALONG_PORT=18097/' \
      -e 's/^MEDIA_NETWORK_NAME=.*/MEDIA_NETWORK_NAME=hearalong-candidate-media/' .env.example > .env &&
  printf '\nHEARALONG_DOCS_SOURCE_REVISION=%s\n' "$(git rev-parse HEAD)" >> .env
```

Stop if any command fails. Check that the version in `package.json` is the candidate you expect. The Wiki source links use this exact commit; update `HEARALONG_DOCS_SOURCE_REVISION` if you change revisions. Keep the sample storage defaults and put test media in `data/media`. Use a separate test server or profile for playback.

From the new checkout, start only HearAlong and its decoder. The project name keeps the named volumes separate from stable.

```sh
docker compose -p hearalong-candidate -f compose.example.yaml up -d --build hearalong
docker compose -p hearalong-candidate -f compose.example.yaml ps
docker compose -p hearalong-candidate -f compose.example.yaml exec hearalong cat /config/setup-code
```

Open `http://127.0.0.1:18097` on the Docker host. Use **this** code for [first-run setup](../../docs/getting-started.md#complete-first-run-setup), skipping the stable code command. Keep `-p hearalong-candidate` on every command. To stop the candidate and keep its data:

```sh
docker compose -p hearalong-candidate -f compose.example.yaml stop
```

## Separate movie and TV libraries

Use [split-libraries.yaml](split-libraries.yaml) when movies and television are stored separately, or when the optional Arr controller needs four distinct read-only roots. Add these settings to your existing `.env`, replacing the sample paths:

```dotenv
MOVIES_HOST_PATH=/srv/media/movies
TV_HOST_PATH=/srv/media/tv
COMPANION_MOVIES_HOST_PATH=/srv/companion/movies
COMPANION_TV_HOST_PATH=/srv/companion/tv
PROVIDER_MOVIES_PATH=/library/movies
PROVIDER_TV_PATH=/library/tv
```

The four host paths are on the Docker server, not the browser device. The two provider paths must match what Emby, Jellyfin or Plex reports, even when it runs on another machine. Use absolute POSIX paths with no trailing slash, quotes, or backslashes in the provider paths.

In **Admin settings → Media servers → Manage → Primary media folders**, map the movie provider path to `/library-movies` with aligned-audio group `Movies`, and the TV path to `/library-tv` with group `TV`. If using separate companion copies, pair those container roots with `/companion-movies` and `/companion-tv` under **Companion audio → Audio sources**. See [first-run setup](../../docs/getting-started.md#complete-first-run-setup).

**Pinned images:** add `--compose-file examples/docker/split-libraries.yaml` to each [pinned launcher command](#run-pinned-images). Keep your project name, environment file and enabled plugins. Skip the source build below.

**Source builds only**, with the preparation worker enabled:

```sh
docker compose -f compose.example.yaml -f examples/docker/split-libraries.yaml config --quiet
docker compose -f compose.example.yaml -f examples/docker/split-libraries.yaml up -d --build hearalong preparation-worker
```

## Optional Radarr and Sonarr automation

Use [the controller setup guide](../../docs/arr-integration.md#1-configure-the-controller) to connect a primary and companion pair for movies, TV or both. The [binding template](arr-bindings.example.json) uses the split-library paths. If you use the base Compose file for movies alone, remove the Sonarr entries and set the Radarr `localRoot` values to `/media` and `/media-companion`. The `arrRoot` values are the paths each Radarr instance sees.

Add [external-arr-network.yaml](external-arr-network.yaml) if the Arr services are on an existing Docker network. Set `MEDIA_NETWORK_NAME` to that exact network. The override does not attach the main app, decoder, or preparation worker to Arr's network.

Start with [read-only inventory](../../docs/arr-integration.md#5-opt-in-to-companion-inventory). [Catalog sync](../../docs/arr-integration.md#6-sync-a-companion-catalog) and [scheduled searches](../../docs/arr-integration.md#7-scheduled-searches) have separate opt-ins. Updating a Compose flag does not approve a schedule. Preserve the controller state and both search volumes when recreating containers.

## Run pinned images

These checks use the 1.2 or newer launcher. If you are running the 1.1.0 checkout, use its [tagged instructions](https://github.com/coopa11y/HearAlong/blob/v1.1.0/examples/docker/README.md#run-pinned-images) instead. Its `--check` does not perform the manifest or active-plugin checks described here.

Use [pinned-images.yaml](pinned-images.yaml) when you have access to prebuilt images listed in a reviewed release's `image-pins.json`. Use the recorded `image@sha256:…` references, not local image IDs or moving tags:

- Set `HEARALONG_APP_IMAGE` for the app and its required decoder.
- Set `HEARALONG_WORKER_IMAGE` if starting the preparation monitor or manual worker.
- Set `HEARALONG_CONTROLLER_IMAGE` if enabling the optional Arr controller.

These values are complete image references from your release manifest. The Compose files do not assume a GitHub repository or package name, so the same installer works with private builds or a public release without changing the YAML.

Download the complete `image-pins.json` from the release you trust. Save it beside `compose.example.yaml`, or pass `--manifest /path/to/image-pins.json` to each command. Do not create the manifest from your local overrides: the independent download lets the launcher catch incorrect digests and swapped roles. A core-only installation still needs the complete manifest but only pulls the app.

Run `--check` offline to compare the selected Compose services and dependencies against the manifest. Authenticate if needed and `docker pull` each selected digest. On the Docker host, `--preflight` also checks the local version, source commit, matching build labels, and running plugins in this project. Neither check changes the stack. The final command repeats all checks before starting services. The overrides remove builds and prevent implicit pulls. If Compose cannot read the `!reset` tags, update the Docker Compose v2 plugin.

```sh
node scripts/release/pinned-compose.mjs --check
node scripts/release/pinned-compose.mjs --preflight
node scripts/release/pinned-compose.mjs
```

Pass `--preparation` and/or `--controller` for each installed plugin on every command. Include all active plugins or deliberately stop the ones you are retiring. Let manual preparation finish first. Use `--project-name`, `--env-file`, and repeatable `--compose-file` options to match your existing deployment. Subsequent Compose commands must use the same project and file list, including [pinned worker](pinned-worker.yaml) or [pinned controller](pinned-controller.yaml) when enabled. Before an update, keep the Compose files, image manifest, and configuration backup together. See [Recovery and rollback](../../docs/development/releases.md#recovery-and-rollback).

With the launcher, `--env-file ./site.env` uses that file for both Compose interpolation and the app container's environment. To keep those separate, set `HEARALONG_ENV_FILE` to the absolute path of the app's environment file. When running plain `docker compose` instead of the launcher, set `HEARALONG_ENV_FILE` explicitly if the app should use a file other than `.env`.

## Build the Dockerfiles from source

The shipped Dockerfiles, including their pinned dependencies, are the build examples. Build from the repository root so each Dockerfile has the full source context:

```sh
version=$(node -p "require('./package.json').version")
docker build --build-arg VERSION="$version" -t "hearalong:$version" .
docker build --build-arg VERSION="$version" -f ops/preparation/Dockerfile -t "hearalong-worker:$version" .
docker build --build-arg VERSION="$version" -f ops/preparation/Controller.Dockerfile -t "hearalong-controller:$version" .
```

- [App and decoder Dockerfile](../../Dockerfile): one image, two services. Compose starts the decoder on a private Unix socket with no network.
- [Companion preparation worker Dockerfile](../../ops/preparation/Dockerfile): optional audio preparation with no network at runtime.
- [Arr controller Dockerfile](../../ops/preparation/Controller.Dockerfile): optional inventory, companion catalog sync, manual and scheduled searches, and import handoff.

Do not start just the application image with `docker run` and no decoder. Use Compose to give both services the socket and matching read-only media paths. See [architecture](../../docs/reference/architecture.md) and [release verification](../../docs/development/releases.md) for details.
