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
| `PROVIDER_MEDIA_PATH` | `/media` | Stable canonical root for prepared tracks in the single-root Compose layout. On a new installation use the primary provider's folder, for example `/library`. Keep it unchanged once tracks exist. |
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
HEARALONG_MEDIA_PATH_MAPPINGS=[{"embyPath":"/library/movies","containerPath":"/media/movies","alignedAudioGroup":"Media"}]
HEARALONG_COMPANION_PATH_MAPPINGS=[{"normalPath":"/media/movies","companionPath":"/media-companion/movies"}]
```

`HEARALONG_PREPARATION_MAPPINGS` is a shared deployment setting. The example uses one YAML anchor for HearAlong, preparation tools, the worker and the optional Arr controller. Keep all four identical when overriding it; setting JSON in the app's `.env` alone does not replace the anchor. See the [split-library example](../../examples/docker/README.md#separate-movie-and-tv-libraries).

For a file at `/library/movies/Film.mkv` reported by your primary media server:

1. With `PROVIDER_MEDIA_PATH=/library`, the single-root layout uses `canonicalPath=/library` as its stable receipt identity and `normalPath=/media` as the primary mount. In Media servers map `/library` to `/media`. A second provider can map its own folder to the same mount.
2. The paired relative filename is `movies/Film.mkv`. The worker looks for the second copy under `companionPath=/media-companion`. Overlay links use `overlayPath` and `companionCanonicalPath` to translate a separate library's link target. These paths are not download destinations.
3. The prepared track and receipt go in the `Media/movies` folder on the prepared volume. Set **Prepared audio subfolder** to `Media`. Nested worker mounts take precedence over broader mounts. Within one server, do not repeat a provider or container root, even with another trailing slash.

If Diagnostics reports a mapping mismatch, compare the named field in each service's resolved Compose environment, check the matching primary folder and output group in Settings, and recreate services whose environment changed. The policy check does not grant access to any new directory.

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
| `HEARALONG_ALIGNED_AUDIO_MAX_BYTES` | `34359738368` | Prepared output limit in bytes (32 GiB), independent of analysis and browser caches. See [capacity and recovery](../prepared-audio-storage.md#capacity-and-recovery). |
| `HEARALONG_PREPARATION_MIN_FREE_BYTES` | `536870912` | Disk space to leave free on the output volume (512 MiB). |
| `HEARALONG_PREPARATION_OUTPUT_DIR` | Command default | Destination for manual CLI commands that publish files. An explicit output path takes precedence. |
| `HEARALONG_MONITOR_INTERVAL` | `900` | Seconds between monitor cycles. |
| `HEARALONG_MONITOR_STATE` | `/state/remediation.json` | Worker checkpoint, seen by the app at `/preparation-state/remediation.json`. |
| `HEARALONG_MAX_PREPARATIONS_PER_CYCLE` | `4` | Maximum new or changed pairs started per pass. |
| `HEARALONG_ENDING_POLICY_PATH` | `/worker-policy/endings.json` | App-authored ending rules, read-only in the worker. |
| `HEARALONG_PLUGIN_POLICY_PATH` | `/worker-policy/plugins.json` in the Compose example | Owner opt-in decisions. Use the same shared volume in the app (writable) and the plugin containers (read-only). See [Optional plugins](../plugins.md). |

The worker needs writable state, work, control, and output paths. The overlay, primary media, companion media, and policy mounts are read-only. The worker can't change source files.

For optional CLI-only variables, pass `-e NAME=value` to `docker compose run` or set the variable in the service's `environment`. A value in Compose's `.env` only reaches the container if the Compose file passes it through.

### Worker ownership and shared directories

The simplest installation keeps the worker, app, decoder and controller at `1000:1000` with the example's named volumes. If a media share requires a different worker identity, verify its UID and GID first. Changing only `HEARALONG_WORKER_UID` and `HEARALONG_WORKER_GID` does not change ownership of existing storage.

For example, for a worker running as `99:100`, keep supplemental group `1000` on both preparation services. For **new, empty, dedicated bind mounts** on a Linux filesystem that supports setgid directories, create these host directories as the host administrator. Replace the paths with your own. Do not point these commands at existing shares, media roots or credential directories.

```sh
install -d -o 99 -g 1000 -m 2750 /srv/hearalong/prepared /srv/hearalong/preparation-state
install -d -o 99 -g 1000 -m 2770 /srv/hearalong/preparation-control
install -d -o 99 -g 100 -m 0700 /srv/hearalong/preparation-work
```

Set the matching Compose variables and recreate the affected services:

```dotenv
HEARALONG_WORKER_UID=99
HEARALONG_WORKER_GID=100
ALIGNED_AUDIO_PATH=/srv/hearalong/prepared
HEARALONG_PREPARATION_STATE_PATH=/srv/hearalong/preparation-state
HEARALONG_PREPARATION_CONTROL_PATH=/srv/hearalong/preparation-control
HEARALONG_PREPARATION_WORK_PATH=/srv/hearalong/preparation-work
```

The leading `2` makes child directories and files inherit group `1000`. Group membership alone does not do this. Keep the worker's umask at `0022` or `0027` so new directories allow group traversal and files remain group-readable. For network shares or filesystems that strip setgid, use inherited ACLs providing the same access or use matching IDs. Changing a parent does not repair existing nested files. Stop affected services and check each failing path, including parent traversal; do not recursively loosen unrelated storage.

| Symptom | Check the specific operation |
| --- | --- |
| Prepared track unavailable | Worker must create nested directories and rename outputs in `/output`. App and decoder must traverse the same folders and read the receipt and audio at `/mnt/Aligned_Audio`, mounted read-only. The controller reads `/output` read-only. |
| Worker online but status missing | Worker must atomically replace `/state/remediation.json`; the app must read it at `/preparation-state/remediation.json`. A heartbeat alone does not verify this. |
| Permission denied staging a job in `/work` | Verify the worker can create files here as its configured UID. With a custom UID, use the pre-owned scratch bind mount above. An empty named volume can inherit `1000:1000` from the image when first mounted. Keep scratch private (`0700`). |
| Retry fails or stays queued | App must create and link a retry file in `/preparation-control`; the worker must read and unlink it in `/control`. Only this shared directory needs group write. |
| Worker cannot read policy | Keep `/worker-policy` owned by `1000:1000` with mode `2750` and policy files group-readable (`0640`). Only the app writes them; monitor and controller mount policy read-only. |

Never share `/config`, `/secrets`, or controller credentials with the preparation worker or decoder. The worker's `/work` is private. Keep source media read-only in all preparation services.

### Worker alerts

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
| `PRIMARY_RADARR_ALLOWED_ENDPOINTS`, `AD_RADARR_ALLOWED_ENDPOINTS`, `PRIMARY_SONARR_ALLOWED_ENDPOINTS`, `AD_SONARR_ALLOWED_ENDPOINTS` | empty | Comma-separated additional approved URLs for each role. The `AD_` names refer to the companion instances, regardless of audio language or type. Private HTTP also needs an exact trusted origin. |
| `HEARALONG_TRUSTED_HTTP_ARR_ORIGINS` | empty | Explicit trusted Arr HTTP origins with ports; no URL paths. |
| `HEARALONG_COMPANION_SEARCH` | `0` | Set to `1` to permit companion search commands. Required for both CLI and browser requests. |
| `HEARALONG_UI_COMPANION_SEARCH` | `0` | Set both search switches to `1` on the app and controller for administrator requests and [scheduled searches](../arr-integration.md#7-scheduled-searches). A schedule also needs a saved opt-in and matching inventory. |
| `HEARALONG_COMPANION_SEARCH_REQUEST_DB` | unset | Shared app/controller SQLite path for requests, scheduling, cooldowns and status. The example sets `/search-requests/requests.sqlite` on both. Preserve the volume. |
| `HEARALONG_COMPANION_SYNC` | `0` | Set to `1` on app and controller to allow [companion catalog sync](../arr-integration.md#6-sync-a-companion-catalog). Each pair also needs a saved profile and explicit opt-in. No searches. |
| `HEARALONG_COMPANION_MONITOR` | `0` | Set to `1` to make a baseline and report missing companions for newly eligible media, without searching. |
| `HEARALONG_COMPANION_BACKFILL` | `0` | Set to `1` to include existing monitored media in the read-only inventory, without searching. |
| `HEARALONG_INVENTORY_POLICY_FILE` | unset | Shared JSON policy; writable by the app and read-only to the controller. A saved policy overrides the two inventory flags only. |
| `HEARALONG_INVENTORY_DB` | unset | Read-only app path to the controller's inventory database. |
| `HEARALONG_MANAGE_LIBRARY_LINKS` | `0` | Optional controller-only adoption and maintenance of links on a dedicated writable overlay mount. |
| `HEARALONG_ARR_PAIR_DB` | unset | Set to `/arr-search/companion-search.sqlite` for browser and scheduled requests. The controller writes the search journal; the networkless worker reads verified import handoffs. |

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

Settings and credentials share one generation in `setup-state.json`. On Linux, HearAlong syncs the new file, atomically replaces the old one, then syncs the containing directory before confirming the save. This depends on storage that honors these operations. A restart loads a complete generation or stops for offline recovery if the pair is inconsistent.

If a save reports uncertain durability, the new file may already be visible. HearAlong blocks further setup edits to avoid overwriting it. Check the configuration volume for storage errors, restart the app and review the saved settings before retrying.
