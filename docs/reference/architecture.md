# Architecture

HearAlong separates the media provider, synchronization service, browser player, and optional preparation worker so each has a narrow responsibility.

## Runtime flow

```text
                    control and session status
Primary client ◄────────────────────────────────► Media server
                                                      ▲
                                                      │ API key
                                                      ▼
Listener browser ◄──── HTTPS / range requests ─── HearAlong server
       │                                              │ Unix socket
       ▼                                              ▼
headphones                                      isolated decoder
                                                      │ read-only
                                                      ▼
                                              original/prepared media

Optional: Arr controller → Sonarr / Radarr → download client
                │ verified import paths
                ▼
          preparation worker → verified audio + receipt
```

## Components

### Web application

The installable React application discovers available sessions through HearAlong, lets the listener choose tracks, and keeps one persistent audio element synchronized to the selected session. Timing Object and browser media-session APIs provide the shared clock and platform controls.

### Server

The Fastify server keeps media server credentials out of the browser. It discovers sessions, resolves safe media paths, validates preparation receipts, serves seekable audio with byte ranges, maintains owner configuration, and builds the Browse catalog.

Playback position and pause state must come from the same receiver report. HearAlong measures its age from the start of the session request. If the selected player reports incomplete timing or the report is four seconds old, the server asks the browser to retry and withholds TV commands. A reported position of zero is valid.

Emby, Jellyfin, and Plex share configuration, provider transport policy, normalized session metadata, the catalog, and audio delivery. Emby and Jellyfin read a linked profile through the configured server. Plex uses Plex-hosted approval and stores only the resulting server credential for a listener, encrypted and bound to the HearAlong account and server. Listener reads intersect the shared index with Plex's current item permissions; profile-based playback verifies both the session identity and item access. Shared-device grants still confer no Browse access. The preparation and Arr workers operate on files and receipts, not provider APIs.

### Media preparation

The optional Python worker uses the bundled companion engine. It fingerprints primary and companion releases, produces aligned audio, verifies hashes and timing, and publishes a ready receipt atomically. Unverified output never becomes a playable prepared companion. The app reads an isolated heartbeat for each [supported plugin](../plugins.md) and publishes the owner's opt-in decisions through a read-only mount to the plugins.

### Decoder

The app requests probing and browser-audio conversion over a private Unix socket. The decoder has no network, no provider credentials, and no write access to either source media or the app's browser cache. It returns short audio segments directly and uses private scratch space for full-file conversion.

When the media server provides a duration, the browser receives a seekable HLS playlist that does not require encoding any media to build. HearAlong encodes only the roughly ten-second pieces the browser requests and keeps up to 128 recent pieces within a 24 MiB in-memory cache shared by listeners. Each request still checks playback access. Browsers or sources that cannot use segmented playback fall back to the existing seekable M4A file and bounded on-disk cache. Neither path preconverts the library.

Each headphone track has an opaque file generation. The app pins that generation in playlist and direct audio URLs; segment links also bind the selected file, track and receiver timeline. Direct HTTP clients resuming a file must use the selected track's `generation` parameter or send the original response's `ETag` in `If-Range`. A different file at the same path requires a new join. This check does not replace account and playback authorization.

Update the HearAlong app and decoder together. An older decoder cannot generate these segments, so the app will fall back to converting the full track.

### Media automation

The optional controller inventories existing or newly eligible monitored media through two independent, read-only opt-ins. Neither starts a search. Administrators can request a single title or authorize [scheduled searches](../arr-integration.md#7-scheduled-searches) separately. Sonarr and Radarr select releases and manage downloads and imports. Blocklisting, replacement and source retirement are outside this integration.

The app and controller share a SQLite request database. The app checks the administrator session, schedule revision and current connection identities before committing an enabled schedule. The controller stores progress, limits and retry history there. It rechecks the policy and live eligibility before dispatch. A changed pair cannot inherit approval.

Manual and scheduled commands use the same submission path and durable reservation in the separate search journal. The controller verifies the imported pair and publishes relative paths for the networkless worker through a read-only mount. It can resume the handoff without repeating the search. Only positive evidence of a missed scheduled search can permit a later retry. An interrupted or uncertain submission stays protected.

## Data ownership

- The configured media server owns playback, watch state, users, devices, and primary track selection.
- HearAlong owns its configuration, sessions, library index, and browser-ready cache.
- Primary Sonarr and Radarr instances own permanent media.
- Dedicated companion Arr instances own companion releases. HearAlong retains both originals.
- The preparation worker owns staging, reports, receipts, and aligned audio artifacts.

## Trust boundaries

The browser receives a revocable HearAlong session cookie. Settings does not return saved media server API keys or Arr credentials. The Arr controller takes new submissions from a separate intake volume and owns the only mount with saved Arr keys. The server enforces administrator permissions on settings and playback-control routes. Listener sessions and audio are scoped to the account's linked profile or shared device, bound to its provider and server URL. Browse and artwork check current profile access; device-only listeners cannot browse.

Emby and Jellyfin listener Browse fetches permission-scoped IDs in bounded pages. A server with smaller responses can return more IDs per request; large payloads and providers with tighter limits fall back to smaller pages. HearAlong remembers only the page-size hint, never a completed permission decision, and discards a multi-page result if the profile policy changed during the read.

Only the optional Arr controller receives Arr key files and joins the Arr network. The preparation worker has no network or credentials. It reads the controller's import handoff from a read-only mount. Neither service exposes a public HTTP endpoint.

[Catalog sync](../arr-integration.md#6-sync-a-companion-catalog) has its own deployment switch and per-pair policy. The app writes the selected scopes, binding pin and quality profile to the policy volume. The controller checks current credentials, storage markers and profile choices, journals each intent in SQLite and writes only companion titles or single-title monitoring flags. Inventory and search permissions do not grant catalog writes.

HearAlong is designed for a trusted household network with authenticated HTTPS for remote access. It is not a multi-tenant or anonymous streaming service.

## Stored data

Protected JSON stores owner configuration and secrets. SQLite separates durable user accounts, hashed session tokens, personal preferences and bounded listening history from the rebuildable catalog. Prepared-audio receipts contain source identity, hashes, confidence, and the compatible engine revision. Logs and public status responses should not expose API keys or raw media paths.

## Source organization

- `apps/web` contains the browser application.
- `apps/server` contains provider integration, media serving, catalog, and setup APIs.
- `packages/shared` contains types shared across the applications.
- `ops/preparation` contains the preparation worker and the distinct Arr controller.
- `scripts` contains controlled test and provisioning utilities.

### Boundaries to preserve when changing code

- Keep browser transport and device lifecycle in `apps/web/src/media`, session discovery and episode following in `apps/web/src/session`, and rendering in components. `useHearAlong.ts` composes those pieces. Route new transport behavior through a single session-aware command path rather than adding more independent effects or callbacks.
- Keep Browse persistence and filtering distinct from provider imports and companion-track inspection. Preserve catalog ordering, filter options, and series counts when changing pagination or SQLite queries.
- Keep engine invocation in `prepare.py`, report validation in `alignment_validation.py`, and atomic audio publication in `aligned_artifacts.py`. The worker consumes imported pairs without network access. The controller owns Arr transport, topology checks, and the durable search journal.
- Treat receipts, import handoffs, and preparation retry requests as contracts between processes. Test malformed state, restarts, and policy changes when changing their formats or write order. A search reservation prevents replay; it is not authorization to issue another search.
