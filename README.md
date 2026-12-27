# HearAlong

**Same screen. Your sound.**

HearAlong is a self-hosted companion-audio player. It follows a movie or episode playing in Emby, Jellyfin, or Plex while sending a different synchronized audio track to a listener's phone, tablet, or computer.

For example, leave the English soundtrack on the TV while someone listens in Spanish or hears English audio description through headphones. If the file already has both tracks, you don't need a plugin.

> [!IMPORTANT]
> HearAlong is under active development. Run it on a trusted network or behind authenticated HTTPS. Review the [current limitations](docs/troubleshooting.md#current-limitations) before relying on it.

## What it does

- Finds active playback from Emby, Jellyfin, and Plex media servers. Primary playback controls depend on the player.
- Keeps companion audio aligned through play, pause, seek, and episode changes.
- Lets the listener choose the primary and companion audio tracks independently.
- Finds movies and episodes by language and track type. For titles with several editions, [Browse matches tracks on the same cut](docs/using-hearalong.md#browse-compatible-content).
- Supports embedded tracks, separate media libraries, and prepared audio-only companions.
- Optionally aligns and verifies alternate soundtracks with the [companion preparation worker](docs/companion-preparation.md).
- Gives administrators optional tools for finding missing companion tracks, syncing catalogs and scheduling searches.
- Provides an installable, screen-reader-friendly web app.

## Start here

- **Setting up a server?** Follow the [Docker quick start](docs/getting-started.md) to join your first session with an embedded track. [Docker and Compose examples](examples/docker/README.md) cover split libraries and pinned images.
- **Adding optional automation?** See [Install and manage plugins](docs/plugins.md).
- **Joining as a listener?** See [Using HearAlong](docs/using-hearalong.md). You do not need Docker or a media server API key.
- **Running or contributing to HearAlong?** Use the [documentation map](docs/README.md) to find operational guides, reference material, and developer checks.

## Optional companion automation

Your media server handles video, watch progress and the main soundtrack. HearAlong follows that session. The [preparation worker](docs/companion-preparation.md) can align a separate soundtrack without changing either original file.

If you use Radarr for movies or Sonarr for TV, the **Arr Automation** plugin has four independent controls. All start off.

| I want to… | Use |
| --- | --- |
| See what's missing without changing either catalog | [Read-only inventory](docs/arr-integration.md#5-opt-in-to-companion-inventory) |
| Add new or existing titles to a companion instance without requesting searches | [Companion catalog sync](docs/arr-integration.md#6-sync-a-companion-catalog) |
| Request one missing movie or episode | [Search for companion audio](docs/arr-integration.md#request-one-title-from-server-activity) |
| Check regularly, within a time window and limits | [Scheduled searches](docs/arr-integration.md#7-scheduled-searches) |

Administrators can preview a run, pause or resume the schedule, and request a run from **Server activity**. Radarr and Sonarr choose releases and manage downloads and imports. HearAlong's queue threshold stops new scheduled requests, not downloads already in progress or independent RSS grabs.

## Project status

Use Emby, Jellyfin, and Plex in the same installation or configure just the servers you need. See [Media servers in Getting started](docs/getting-started.md) and the [roadmap](docs/roadmap.md).

HearAlong does not include or distribute media files or audio-description tracks. You are responsible for ensuring you may use the media and audio sources you configure.

## License

Copyright (c) 2026 Marcus Cooper.

HearAlong is licensed under the [GNU General Public License, version 3 only](LICENSE) (SPDX: `GPL-3.0-only`). Bundled third-party components retain their respective licenses. See [ATTRIBUTION.md](ATTRIBUTION.md).
