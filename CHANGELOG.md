# Changelog

## 1.2.0

HearAlong can now keep your companion library in step with your primary library. You decide separately whether to search for missing tracks, when to run searches and how much work to allow. Both features are off by default. If your media already has the tracks you want, you still don't need a plugin.

### Highlights

- **Catalog sync:** The owner can sync new titles or backfill existing titles for Radarr, Sonarr or both. [Catalog sync](docs/arr-integration.md#6-sync-a-companion-catalog) never requests searches or deletes primary media.
- **Scheduled searches:** Administrators can set hours, search limits, queue and disk thresholds, and retry rules. [Preview, pause or request a run](docs/arr-integration.md#run-now-pause-and-resume) from Server activity. A paused schedule still shows candidates. Only confirmed misses qualify for another automatic search.
- **Browse and playback:** Plex library scans now include audio tracks. Language filters match tracks on the same edition. Moving prepared audio triggers a fresh availability check on the next scan. HearAlong rechecks the playing edition before sending TV controls or serving audio.
- **Ending rules:** Search prepared titles or page through them, even when the full collection no longer fits in the worker’s recent activity list.
- **Faster startup:** Now playing loads first. Browse, My account, Server activity and Settings load when opened. If a page fails to load, you can return to the player without stopping headphone audio.
- **Review queues:** Move between inventory pages without losing your place. Search buttons explain what is blocking them. Late imports can clear review when the audio is verified, without repeating the search.
- **Safer setup:** Add either Arr pair first. When reconnecting, you can confirm a fresh inventory for just that pair. Replacing a media server now asks before removing listener access.
- **Listening:** Browse identifies matching versions by number and runtime when available. Disabled profiles and timed-out TV controls show a next step instead of leaving you waiting.
- **Settings and Browse:** Plugin switches take effect immediately. Collapsible sections keep pending edits and show schedule limits at a glance. Browse uses a responsive grid and compact phone rows with keyboard-accessible track lists.

### Fixes

- **Playback:** Missing or stale player updates no longer send headphones back to the beginning. If you seek while a live stream is starting, HearAlong uses the latest confirmed position unless you requested a specific starting point.
- **Browse:** Retry incomplete results without leaving your listening session. Large linked libraries get longer to verify access. A failed refresh keeps the previous catalog available and explains when a size limit was reached.
- **My account:** HearAlong asks before discarding unsaved changes. Clearing your listening history prevents a delayed player update from putting old entries back.
- **Search recovery:** A restart or paused automation no longer strands a search known not to have been sent. Retries keep their budget and cooldown. HearAlong does not replay commands with uncertain delivery. After an API key change, an operator can collect a pending import if the original servers, folders and records still match.
- **Installation:** Pinned upgrades check each service against its release manifest, reject mixed builds and flag omitted running plugins before startup. Maintenance and recovery instructions now keep your Compose project, environment file and folder overrides together.

### Before you update

- Stop services and [back up your configuration, controller state, policies and search history](docs/administration.md#back-up). Use app and plugin images from the same build.
- For pinned deployments, keep the release's `image-pins.json` beside `compose.example.yaml` or specify it with `--manifest`. Include every running plugin and run the [preflight check](examples/docker/README.md#run-pinned-images) before updating.
- Browse upgrades its local track index. To roll back, stop all services and restore the matching pre-upgrade configuration, catalogs and worker state with the previous images. Do not start the older images on upgraded state.
- [Check folder overrides](docs/administration.md#check-folder-overrides-before-upgrading) against the new image. Two provider paths pointing at one HearAlong folder can disable the entire mapping list.
- Preserve your provider paths, output groups and complete preparation state mount. If an older connection has no verified server ID, review the warning before confirming a reset of listener access and folder mappings.
- Reload any open tabs after the update before using TV controls or saving the library refresh schedule. Older tabs cannot identify the playing edition or check whether another administrator changed the schedule.
- The bundled Companion Engine is now `0.1.0+hearalong.5`. Existing verified tracks do not need to be prepared again just because the package version changed.
- The owner manages connections, inventory settings and catalog sync. Other administrators can view inventory, request individual searches and manage the schedule. Catalog sync never requests a search, but Radarr or Sonarr can still download monitored titles through their own RSS processing. Check [the setup guide](docs/arr-integration.md) before enabling automation.

### Compatibility

Remote commands depend on the receiver. This release was tested with disposable Emby and Jellyfin servers and a Plex protocol fixture. Restricted accounts on a claimed Plex server, physical receiver controls and phone lock-screen audio still need device testing. See [current limitations](docs/troubleshooting.md#current-limitations).

## 1.1.0

This release makes it easier to follow a show while you browse, keep your place when the library changes, and tell which settings affect you or everyone on the server.

### Before you update

- [Back up your configuration](docs/administration.md#back-up) and keep the current Compose files and image references.
- Use the app and decoder from the same image. Update any installed preparation worker and Arr controller from the same release’s [image manifest](examples/docker/README.md). You don’t need to install either plugin to listen.
- Replacing a media server clears its old listener access and folder mappings. Check the new paths and grant access again. Rotating a key on the same server keeps those settings.
- If you manage preparation, check that the worker policy file is configured and writable. A pending update means HearAlong saved the change locally but the worker may still be using its previous policy.

### Highlights

- **Know what’s playing.** See the TV and headphone tracks together. A returning show waits for audio to advance before reporting sync. Stop and Cancel stay within reach during interruptions.
- **Keep your place in Browse.** Return to your search, expanded series and episode after checking playback or settings. Background scans no longer discard the pages you loaded.
- **Choose an appearance.** Open **Account and settings → Appearance on this device** to follow the system or choose Light or Dark. The Wiki and browser diagnostics use the same choice.

### Other changes

- **Security:** The app and audio decoder now use [Node.js 26.15.1](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability) to address a critical issue in JSON parsing. Update both services together.
- **Playback:** Track changes wait for confirmation. A failed headphone switch tries to restore the previous track. An unavailable TV no longer causes a silent switch to another device.
- **Accessibility:** Keyboard focus follows dialog returns, path edits and search results. Narrow layouts keep Join prominent and separate selected controls from keyboard focus.
- **Settings:** Saving confirms the submitted values, not edits made while waiting. Reset restores the acknowledged values. Missing device or profile assignments require an explicit choice. The last admin tab is remembered separately for each account.
- **Administration:** Source edits preserve owner policies. Notifications say who an acknowledgement affects. History, outages and library checks distinguish replacement servers.
- **Privacy:** Wiki searches stay out of links. Changing accounts or losing access clears private Browse context.
- **Preparation:** Changes to audio sources and folder mappings trigger targeted availability checks. The worker reuses verified metadata instead of probing the same input twice.

## 1.0.0

First public release.

- Follow playback from Emby, Jellyfin, and Plex and listen to a separate synchronized soundtrack through headphones.
- Browse by TV language, headphone language, media type, and audio-description availability. Share filters without sharing listening history or catalog access.
- Use embedded or separate companion tracks, or enable the optional preparation worker to align alternate audio while preserving the original video.
- Give owners, administrators, and listeners separate access. Use the optional Arr controller to manage companion inventory and explicitly request searches.
- Install on supported mobile browsers, and find setup, playback, and troubleshooting guides in the bundled Wiki.
- Deploy version-matched images by digest and use the documented backup and recovery procedure.
