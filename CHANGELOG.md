# Changelog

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
