# Configuration reference

Use Settings for initial setup, provider credentials, and user access. Set your playback preferences in **My account**. Set host-side Compose variables in the repository's ignored `.env`; service environment variables must reach the container that reads them. A value under a service's Compose `environment` overrides its `env_file`.

## Core service

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Address the HTTP server binds inside the container. |
| `PORT` | `3000` | Port the HTTP server uses inside the container. |
| `TRUST_PROXY` | `false` | Comma-separated trusted proxy IPs or CIDRs. Boolean `true` and catch-all ranges are rejected. |
| `HEARALONG_CONFIG_DIR` | `/config` | Persistent configuration and catalog directory. |
| `HEARALONG_SETUP_CODE` | generated | Optional initial claim code: 32 cryptographically random hexadecimal characters. The private `setup-code` file expires after 30 minutes; a replacement is generated on the next startup. |
| `PLAYBACK_DEVICE_PATTERN` | match all | Optional additional device-name restriction. It cannot expand the saved device ID allowlist. |
| `ALIGNED_AUDIO_ROOT` | `/mnt/Aligned_Audio` | Root containing validated prepared audio and receipts. |
| `BROWSER_AUDIO_ROOT` | `/mnt/Browser_Audio` | Writable disk cache for the full-file playback fallback. On-demand segments use a separate bounded in-memory cache. |
| `HEARALONG_DECODER_SOCKET` | `/decoder/hearalong.sock` in Compose | Required in production; the app and decoder share this socket. |
| `HEARALONG_DECODER_INPUT_ROOTS` | `/media:/media-companion:/mnt/Aligned_Audio` in Compose | Colon-separated read-only roots seen by the decoder. Keep mounts in sync with the app. |
| `HEARALONG_REQUIRE_HTTPS` | unset | Set to `1` when all browser access is via trusted HTTPS. |
| `HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS` | empty | Comma-separated exceptions for trusted private HTTP provider origins. |
| `FFMPEG_PATH` | `ffmpeg` | FFmpeg executable path. |
| `FFPROBE_PATH` | `ffprobe` | FFprobe executable path. |
| `WEB_ROOT` | `/app/web` | Built web-client directory. |

Configure Emby, Jellyfin, or Plex in [Settings](../getting-started.md#complete-first-run-setup). Never commit media server credentials.

## Core host paths

The example Compose file accepts these local variables:

| Variable | Default | Container use |
| --- | --- | --- |
| `HEARALONG_PORT` | `8097` | Published HTTP port. |
| `HEARALONG_BIND_IP` | `127.0.0.1` | Host bind address. Use a specific trusted LAN address if clients connect directly. |
| `HEARALONG_CONFIG_PATH` | `hearalong-config` | Named volume or host path for persistent `/config`. |
| `MEDIA_PATH` | `./data/media` | Read-only primary media at `/media`. |
| `COMPANION_MEDIA_PATH` | `./data/media-companion` | Read-only companion media at `/media-companion`. |
| `ALIGNED_AUDIO_PATH` | `aligned-audio` | Named volume or host path for prepared audio; app and decoder mount it read-only. |
| `BROWSER_AUDIO_PATH` | `browser-audio` | App-only browser-ready audio cache. |
| `HEARALONG_PREPARATION_STATE_PATH` | `preparation-state` | Host-side worker state volume or directory. |
| `HEARALONG_PREPARATION_WORK_PATH` | `preparation-work` | Host-side worker scratch volume or directory. |
| `HEARALONG_PREPARATION_CONTROL_PATH` | `preparation-control` | Host-side retry queue volume or directory. |
| `HEARALONG_WORKER_UID` | `1000` | Non-root UID used by the preparation worker. |
| `HEARALONG_WORKER_GID` | `1000` | Non-root GID used by the preparation worker. |

Add narrower media mounts when separate movie and television roots are preferable. The paths saved in Settings must match the container side of these mounts.

### Prepared audio storage

No configuration is needed to use the default `aligned-audio` Docker volume. See [Prepared audio storage](../prepared-audio-storage.md) to choose a host directory or move existing tracks and receipts.

## Path mapping environment variables

Most installations should save mappings through Settings. Externally managed deployments can supply these JSON variables:

```text
HEARALONG_MEDIA_PATH_MAPPINGS=[{"embyPath":"/library/movies","containerPath":"/media/movies","alignedAudioGroup":"Movies"}]
HEARALONG_COMPANION_PATH_MAPPINGS=[{"normalPath":"/media/movies","companionPath":"/media-companion/movies"}]
```

`HEARALONG_PREPARATION_MAPPINGS` configures the preparation worker. Each entry identifies the overlay, primary source, companion source, canonical paths, output group, and media type. Override it in the worker service's Compose `environment`; setting it in the app's `.env` alone does not replace the stock worker mapping. See the [split-library example](../../examples/docker/README.md#separate-movie-and-tv-libraries).

## Preparation worker

| Variable | Default | Purpose |
| --- | --- | --- |
| `HEARALONG_PREPARATION_DEVICE` | `cpu` | The shipped worker uses CPU processing. |
| `HEARALONG_PREPARATION_CPUS` | `2.0` | CPU quota for preparation services in the Compose example. Do not exceed Docker's available CPUs. |
| `HEARALONG_PREPARATION_THREADS` | `2` in the Compose example | CPU worker threads. Keep the count at or below the quota when possible. |
| `HEARALONG_PREPARATION_MINIMUM_CONFIDENCE` | `0.9` | Fallback if the monitor has no app-authored preparation policy; Settings owns the saved confidence. Also the default for manual preparation. |
| `HEARALONG_PREPARATION_WORK_DIR` | `/work` | Writable staging directory. |
| `HEARALONG_PREPARATION_CACHE_DIR` | `/state/cache` | Persistent model and analysis cache. |
| `HEARALONG_PREPARATION_CACHE_MAX_GB` | `16` | Maximum size of the analysis cache in GiB. |
| `HEARALONG_PREPARATION_OUTPUT_DIR` | Command default | Destination for manual CLI commands that publish files. An explicit output path takes precedence. |
| `HEARALONG_MONITOR_INTERVAL` | `900` | Seconds between monitor cycles. |
| `HEARALONG_MONITOR_STATE` | `/state/remediation.json` | Worker checkpoint, seen by the app at `/preparation-state/remediation.json`. |
| `HEARALONG_MAX_PREPARATIONS_PER_CYCLE` | `4` | Maximum new or changed pairs started per pass. |
| `HEARALONG_ENDING_POLICY_PATH` | `/worker-policy/endings.json` | App-authored ending rules, read-only in the worker. |
| `HEARALONG_PLUGIN_POLICY_PATH` | `/worker-policy/plugins.json` in the Compose example | Owner opt-in decisions. Use the same shared volume in the app (writable) and the plugin containers (read-only). See [Optional plugins](../plugins.md). |

The worker needs writable state, work, control, and output paths. The overlay, primary media, companion media, and policy mounts are read-only. The worker can't change source files.

For optional CLI-only variables, pass `-e NAME=value` to `docker compose run` or set the variable in the service's `environment`. A value in Compose's `.env` only reaches the container if the Compose file passes it through.

Pre-create writable worker directories with ownership matching `HEARALONG_WORKER_UID` and `HEARALONG_WORKER_GID`. On Unraid, `99:100` is commonly appropriate; verify the ownership used by your shares instead of assuming it.

The monitor also needs supplemental GID `1000` (the app policy group), irrespective of its primary share GID. Keep `worker-policy` mounted read-only in the monitor. On an existing volume, stop the affected services and use the app image, with the same Compose project and overrides, to repair only this policy directory: `docker compose -f compose.example.yaml run --rm --no-deps --entrypoint sh hearalong -c 'chgrp 1000 /worker-policy && chmod 2750 /worker-policy; for f in /worker-policy/policy.json /worker-policy/endings.json; do if [ -f "$f" ]; then chgrp 1000 "$f" && chmod 0640 "$f" || exit 1; fi; done'`. Do not apply these permissions to `/config` or any credential mount.

Set `HEARALONG_WORKER_MONITOR_ENABLED=1` on the app service when an enabled preparation worker should raise an alert even if it never reports. Without this setting, HearAlong starts monitoring after it sees a worker heartbeat. Set it to `0` to suppress heartbeat alerts. The default stale interval is four hours (`HEARALONG_WORKER_STALE_SECONDS`). A deliberately disabled plugin does not generate worker alerts.

## Media automation

| Variable | Default | Purpose |
| --- | --- | --- |
| `PRIMARY_RADARR_URL` | `http://radarr:7878` | Primary Radarr URL from the controller network. |
| `COMPANION_RADARR_URL` | `http://radarr-ad:7878` | Companion Radarr URL. |
| `PRIMARY_SONARR_URL` | `http://sonarr:8989` | Primary Sonarr URL. |
| `COMPANION_SONARR_URL` | `http://sonarr-ad:8989` | Companion Sonarr URL. |
| `MEDIA_NETWORK_NAME` | `media` | Private Docker network for the Arr controller. |
| `HEARALONG_ARR_SECRET_DIR` | `./secrets/arr-keys` | Controller-only bind directory for `bindings.json` and optional CLI-provisioned key files. |
| `HEARALONG_ARR_SETTINGS_DIR` | unset | Shared write intake for new Settings submissions. Mount a fresh `arr-intake` volume, not a credential volume. |
| `HEARALONG_ARR_ACTIVE_DIR` | unset | Controller-only directory for verified credentials and edit recovery. Never mount in the web app, preparation worker, or decoder. |
| Role-specific `*_ALLOWED_ENDPOINTS` | empty | Comma-separated additional approved URLs for that role. Private HTTP also needs an exact trusted origin. |
| `HEARALONG_TRUSTED_HTTP_ARR_ORIGINS` | empty | Explicit trusted Arr HTTP origins with ports; no URL paths. |
| `HEARALONG_COMPANION_SEARCH` | `0` | Set to `1` to allow an operator-requested missing-companion search. |
| `HEARALONG_COMPANION_MONITOR` | `0` | Set to `1` to make a baseline and report missing companions for newly eligible media, without searching. |
| `HEARALONG_COMPANION_BACKFILL` | `0` | Set to `1` to include existing monitored media in the read-only inventory, without searching. |
| `HEARALONG_INVENTORY_POLICY_FILE` | unset | Shared JSON policy; writable by the app and read-only to the controller. A saved policy takes precedence over the flags above. |
| `HEARALONG_INVENTORY_DB` | unset | Read-only app path to the controller's inventory database. |
| `HEARALONG_MANAGE_LIBRARY_LINKS` | `0` | Optional controller-only adoption and maintenance of links on a dedicated writable overlay mount. |
| `HEARALONG_ARR_PAIR_DB` | unset | Set to `/arr-search/companion-search.sqlite` to let the networkless worker read verified import handoffs. |

The optional `arr-automation` profile is read-only by default. See [Sonarr and Radarr integration](../arr-integration.md) for the binding file, supported commands, and duplicate-search protection. The preparation worker does not join the controller network or receive any Arr keys.

## Network and proxy requirements

- Prefer HTTPS from the HearAlong container to the media server. For a trusted private HTTP connection, list the exact origin the container reaches in `HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS`, such as `http://jellyfin:8096` or `http://plex:32400`. Do not include a path or trailing slash. This exception is separate from browser-facing HTTPS.
- Listener devices must reach HearAlong over HTTPS for installable-app and reliable browser media features.
- Reverse proxies must preserve cookies, WebSockets, and HTTP range requests.
- Replace any old `TRUST_PROXY=true` with the immediate proxy's exact IP or narrow CIDR. Keep the backend private and have the proxy replace client-supplied forwarding headers.
- Do not cache `/api` or companion-audio responses.
- Do not expose worker or Arr services to listener devices.

## Persistent files

`/config` contains the authoritative `setup-state.json` (mode 0600), the setup-initialized marker, the account database, and the rebuildable library catalog. Keep this directory private and include it in your [backups](../administration.md#back-up).
