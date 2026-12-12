# HearAlong

**Same screen. Your sound.**

HearAlong is a self-hosted companion-audio player. It follows a movie or episode playing in Emby, Jellyfin, or Plex while sending a different synchronized audio track to a listener's phone, tablet, or computer.

One household can keep the primary soundtrack on the television while another listener privately hears audio description, another language, or another available track through headphones.

> [!IMPORTANT]
> HearAlong is under active development. Run it on a trusted network or behind authenticated HTTPS. Review the [current limitations](docs/troubleshooting.md#current-limitations) before relying on it.

## What it does

- Finds active playback from Emby, Jellyfin, and Plex media servers. Primary playback controls depend on the player.
- Keeps companion audio aligned through play, pause, seek, and episode changes.
- Lets the listener choose the primary and companion audio tracks independently.
- Browses compatible movies and television by content type and audio language.
- Supports embedded tracks, separate media libraries, and prepared audio-only companions.
- Optionally aligns and verifies alternate soundtracks with the [companion preparation worker](docs/companion-preparation.md).
- Optionally requests one missing companion search in Sonarr or Radarr. Arr still selects, downloads through its client, and imports the release.
- Provides an installable, screen-reader-friendly web app.

## How it fits together

```text
Primary playback device ──► HearAlong ──► shared playback clock
                              │
Primary media + companion source
                              │
                     prepared companion audio
                              │
                    listener device + headphones
```

The primary media server remains responsible for video playback, watch progress, and the primary soundtrack. HearAlong follows that session and plays only the selected companion audio.

## Start here

- **Setting up a server?** Follow the [Docker quick start](docs/getting-started.md) to join your first session with an embedded track. [Docker and Compose examples](examples/docker/README.md) cover split libraries and pinned images.
- **Adding optional automation?** See [Install and manage plugins](docs/plugins.md).
- **Joining as a listener?** See [Using HearAlong](docs/using-hearalong.md). You do not need Docker or a media server API key.
- **Running or contributing to HearAlong?** Use the [documentation map](docs/README.md) to find operational guides, reference material, and developer checks.

## Project status

Use Emby, Jellyfin, and Plex in the same installation or configure just the servers you need. See [Media servers in Getting started](docs/getting-started.md) and the [roadmap](docs/roadmap.md).

HearAlong does not include or distribute media files or audio-description tracks. You are responsible for ensuring you may use the media and audio sources you configure.

## License

Copyright (c) 2026 Marcus Cooper.

HearAlong is licensed under the [GNU General Public License, version 3 only](LICENSE) (SPDX: `GPL-3.0-only`). Bundled third-party components retain their respective licenses. See [ATTRIBUTION.md](ATTRIBUTION.md).
