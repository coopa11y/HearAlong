# Media preparation and automation

HearAlong can play existing embedded tracks without automation. Everything in this guide is optional and should be enabled only after basic playback works.

## Choose a companion source

Settings offers three source types:

- **Embedded tracks:** use another track already present in the primary media file.
- **Separate media libraries:** pair the primary file with a second release containing the desired track.
- **Standalone audio files:** use externally managed companion audio.

Separate sources may not share the primary video's exact edit or timing. The preparation worker analyzes, aligns, and verifies those pairs before serving prepared audio.

## Enable managed preparation

Start the preparation services only after configuring the mappings and writable state directories described in the [configuration reference](reference/configuration.md#path-mapping-environment-variables). For the stock single-root layout, set `MEDIA_PATH` and `COMPANION_MEDIA_PATH` on the host. Set `PROVIDER_MEDIA_PATH` to the folder your primary media server reports, keep the same relative path and filename for each pair, and assign prepared audio subfolder `Media` to the primary mapping in Settings. Use the [split-library example](../examples/docker/README.md#separate-movie-and-tv-libraries) if movies and television have separate roots.

```powershell
docker compose -f compose.example.yaml up -d --build hearalong preparation-worker
```

Preparation follows a fail-safe sequence:

1. Discover a primary and companion candidate without changing either source.
2. Analyze identity and timing.
3. Hold uncertain matches for review.
4. Render into staging and verify the result.
5. Extract aligned audio and publish its receipt atomically.
6. Make the prepared track available only after verification succeeds.

HearAlong accepts a prepared result only when its source path, hashes, pinned worker revision, and confidence satisfy the receipt policy.

## Optional Sonarr and Radarr integration

Follow the [Sonarr and Radarr guide](arr-integration.md) for read-only inventory, one-way catalog sync, a single companion search or [scheduled searches](arr-integration.md#7-scheduled-searches). Retrying preparation uses existing files. It does not need Arr credentials or request a new release.

## Source retention and failed matches

HearAlong does not automatically replace or retire downloads or mark them as failed in Arr. If you choose to replace a release, do it in the owning Arr app and keep the recovery copy there. A preparation retry in HearAlong does not start another download. Both original files are retained so prepared audio can be rebuilt if its cache or output is lost.

## Bulk imports

The monitor prepares one pair at a time and starts at most four new or changed pairs per pass by default. Unprocessed pairs remain discoverable and the saved scan cursor lets later passes pick up the backlog. Completed pairs with unchanged inputs do not need to be prepared again. These settings apply to the monitor, not to a standalone preparation command:

- `HEARALONG_MAX_PREPARATIONS_PER_CYCLE`: new or changed pairs started per pass (default `4`).
- `HEARALONG_MONITOR_INTERVAL`: seconds to wait between passes (default `900`).
- `HEARALONG_PREPARATION_COMMAND_TIMEOUT_SECONDS`: maximum time for an individual alignment, render, or audio extraction command (default `7200`).

Increase the per-pass limit for a dedicated worker or lower it to leave headroom for streaming. Download queue concurrency and bandwidth remain the download client's responsibility.

On Linux, the worker locks the staging workspace during preparation. After a crash, a later monitor pass removes abandoned HearAlong job directories with known temporary files only. It skips the sweep while another preparation is active and does not touch published audio, reports, receipts, or unknown files.

Preparation reads audio and does not remux video. Use disk-backed staging and leave room for the analysis and render caches. For pipeline details and measured fixture results, see [Companion audio preparation](companion-preparation.md#performance-and-safe-rollout).

By default the worker requires an English track explicitly marked as audio description. In **Admin settings → Plugins → Manage Companion Preparation → Preparation settings**, choose a different track language and either audio description or regular audio. This installation-wide setting applies to future preparation and manual retries. It does not change Arr profiles, run a search, or rebuild already-ready tracks.

The worker keeps the last verified audio and ready receipt if a replacement fails against the same primary file. A worker or renderer failure requires review and does not trigger a replacement download. A new track publishes only after alignment, output language and track type, channel layout, and duration checks pass. Different voice mixes can produce weaker alignment evidence; those pairs stay in review instead of publishing on the strength of a language tag alone.

The monitor reads the saved confidence policy (the shipped worker runs on CPU) from the app-authored `/worker-policy/policy.json`, mounted read-only. Never mount HearAlong's configuration or account database into the worker. Keep host binds private (service-owned mode 0750 or 0700, with the app and worker sharing the deployment's UID or trusted group). Worker output and state are not intended to be world-readable.

Automatic warp is off by default. Unattended analysis stays in offset/drift mode and sends inconsistent local timing evidence to review. A deliberate `prepare --warp` run uses the same confidence and fingerprint checks. If an operator enables `HEARALONG_ENABLE_AUTO_WARP=1`, the worker can use or retry warp alignment. An unmatched interior span is not treated as a short unverified ending. Enable automatic warp only after benchmarking full-length media under concurrent playback on the target host.

In **Admin settings → Plugins → Manage Companion Preparation → Advanced ending rules**, the global cutoff percentage is opt-in. Every title without an override inherits it; when it's off, those titles verify the full runtime. A title known to preparation can override the default with a timestamp, a percentage, or full-runtime verification. Use a timestamp when you know where the credits begin. The worker retains verified audio up to the actual gap, pads the remaining companion stream with silence, and records the verified endpoint. This is not credits detection or a confidence adjustment. Primary playback, interior gaps, and identity or confidence failures are unchanged. A saved rule applies on the next preparation and does not rewrite audio that is already ready.

The worker reads `/worker-policy/endings.json` from its read-only policy mount. Never give the worker write access to the policy directory. The retry queue remains a separate mount.

## Review states

The header shows items that need preparation review. Low-confidence matches, missing paths, and worker errors do not authorize file replacement. Detailed errors and local media paths stay in private operator logs.

Detailed worker internals are documented in [Companion audio preparation](companion-preparation.md).
