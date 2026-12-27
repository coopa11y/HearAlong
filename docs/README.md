# HearAlong documentation

Choose the guide that matches what you are trying to do. In the Wiki, search **All categories** by default or choose a category in **Search in**. Without a search term, the same control browses that category.

Type in **Search documentation** from any guide or the Wiki homepage. Use **Up/Down** to review suggestions, **Enter** to open one, or **Escape** to dismiss them without clearing your search. Select **Search** for the full list, then use **Skip to results** to reach the results heading.

## Install & setup

- [Docker quick start](getting-started.md): install the app and decoder, complete setup, and join a first session.
- [Docker and Compose examples](../examples/docker/README.md): split movie and TV paths, use an external Arr network, or run pinned images.

## Listening & playback

- [Listener guide](using-hearalong.md): join playback, choose tracks, browse media, and set preferences. No Docker access needed.

## Troubleshooting & support

- [Troubleshooting](troubleshooting.md): troubleshoot setup, playback, sync, or an Arr handoff by symptom.
- [Support and bug reports](../SUPPORT.md): request help and gather useful diagnostic details.
- [Security policy](../SECURITY.md): report a security concern privately.

## Administration & integrations

- [Administration](administration.md): verify health, manage accounts, back up, update, and recover.
- [Optional plugins](plugins.md): install, enable, and troubleshoot compatible services.
- [Prepared audio storage](prepared-audio-storage.md): keep the default volume or move prepared tracks and receipts to another disk or share.
- [Companion audio preparation](companion-preparation.md): configure the worker and alignment limits.
- [Prepare companion audio](media-automation.md): add separate copies, tune ending rules, and review failures.
- [Integrate Sonarr and Radarr](arr-integration.md): report missing titles, sync a companion catalog, request one title or set up [scheduled searches](arr-integration.md#7-scheduled-searches).

## Reference

- [Configuration reference](reference/configuration.md): environment variables, volumes, paths, and network behavior.
- [Architecture](reference/architecture.md): understand trust boundaries and data flow.
- [Project overview](../README.md): features and supported use cases.
- [Open-source references](../ATTRIBUTION.md): third-party projects, licensing, and attribution.

## Development

- [Local development](development/local-development.md)
- [Plugin development](development/plugins.md)
- [Testing and accessibility](development/testing-and-accessibility.md)
- [Mobile screen-reader test matrix](ACCESSIBILITY_TEST_MATRIX.md)
- [Release process](development/releases.md)
- [Roadmap](roadmap.md)
- [Contributing guidelines](../CONTRIBUTING.md)
- [Code of conduct](../CODE_OF_CONDUCT.md)

## Terms

- **Primary audio** is the soundtrack used by the main playback device.
- **Companion audio** is the synchronized track played by HearAlong.
- **Primary media** is the permanent movie or episode owned by the main library.
- **Companion source** is an embedded track, separate release, or standalone file used to provide companion audio.
- **Arr integration** is the optional search and import handoff. Arr handles release selection, acquisition, and import; HearAlong never replaces or deletes the source.
