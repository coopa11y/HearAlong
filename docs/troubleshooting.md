# Troubleshooting

Check the first layer that fails: [container health](#the-app-is-unhealthy), [connection to your media server](#media-server-connection-test-fails), [active session](#no-active-playback-appears), [audio](#media-is-found-but-audio-cannot-load), or [Arr import](#arr-search-does-not-start-or-finish).

## Check the browser or the installation

- In the Wiki bundled with HearAlong, use **Check this browser and play a test sound**. The tone tests browser sound on this device only, not your media, the companion stream, or the TV. The remaining checks cover HTTPS, app installation, and the offline cache.
- In **Admin settings → Diagnostics**, administrators can check the app and decoder, check a single saved media-server connection, or select **Run all checks**. The owner can also check the Companion Preparation and Arr Automation plugin heartbeats. These are health checks, not end-to-end playback or Sonarr/Radarr connection tests. They do not start searches, retry preparation, or change settings. See the next step beside a result that needs attention.

If you're looking for the browser's install command, see [Add HearAlong to your phone](using-hearalong.md#add-hearalong-to-your-phone).

## The app is unhealthy

Run `docker compose -f compose.example.yaml ps`, adding your normal overrides if you use them. If the decoder is absent or unhealthy, check `hearalong-decoder` logs and the shared decoder socket volume. Starting only the app image without that service is unsupported. If the app and decoder pass but the media-server check fails, check the connection below.

## First-run Settings does not appear

Make sure `.env` does not define placeholder `EMBY_URL`, `EMBY_API_KEY`, and `EMBY_USER_ID` values. Those three variables together bootstrap an Emby connection when the configuration volume is empty. For interactive installs, leave them unset and follow first-run setup.

If `/config` already contains configuration, HearAlong resumes that setup. Preserve the directory before resetting anything.

## Media server connection test fails

- Select the correct provider and use its URL as seen from inside the container, not necessarily the browser URL. Include Jellyfin's base URL path if configured.
- Confirm DNS and routing from the HearAlong container.
- Confirm the API key is active and dedicated to HearAlong.
- Avoid `localhost`; inside the container it means the HearAlong container itself.
- If the provider is on trusted private HTTP, set the [exact origin exception](reference/configuration.md#network-and-proxy-requirements) and recreate the app. A browser-facing HTTPS proxy does not authorize outbound HTTP.
- If your media server uses a private certificate authority, make that CA trusted in the container rather than disabling certificate checks.
- For Plex, enter the Plex Media Server URL and token separately. Check that the token can see active sessions, not just the libraries.

### Plex playback controls are missing

Joining companion audio and controlling the TV are separate. Plex playback controls require an administrator in HearAlong and a compatible Plex Companion receiver that the configured server can reach. If HearAlong cannot pause the TV, check whether that Plex client supports remote controls. Keep using the Plex remote if pause, resume, or TV audio selection is unavailable. HearAlong can still follow the session and play headphone audio. If the session itself does not appear, see [No active playback appears](#no-active-playback-appears).

## No active playback appears

If Now playing says **Nothing is playing**, or your TV or playback device does not show up, check the active media server and its allowed devices.

- Start playback before opening HearAlong.
- Confirm that the listener is linked to the correct profile or device on the active media server.
- Check the Users and devices setting. Temporarily allowing all devices can isolate a stale device selection.
- Some clients report a paused session before playback has progressed; play for several seconds and refresh.

## Media is found but audio cannot load

If you can see the movie in Now playing but the headphones are silent, check that you've joined companion audio and selected an available headphone track. If the player reports **Load failed**, check the server and file paths below.

- Verify that each media server path maps to the same file inside the HearAlong container.
- Confirm the media mount is readable by the container and mounted read-only.
- Check that the file contains the selected stream with `ffprobe`.
- Confirm a reverse proxy preserves HTTP byte-range requests.
- For prepared audio, verify that the artifact and its ready receipt are both present.

### Headphone audio keeps buffering

Check that HearAlong can reach the media server and that the phone can reach HearAlong reliably. If you use a reverse proxy, confirm it passes byte-range requests and does not buffer the audio responses. If only one title stutters, verify the selected track and file first. Check decoder logs if buffering affects every title. If audio stops only when the phone locks, see [Mobile audio stops in the background](#mobile-audio-stops-in-the-background).

## Companion audio is out of sync

- Confirm the primary and companion sources are the same cut.
- Use Earlier or Later only for a stable small offset.
- Do not manually compensate for growing drift; prepare the pair with the companion preparation worker.
- Review low-confidence or internal-mismatch results instead of forcing them ready.
- After a primary release changes, allow the worker to invalidate and rebuild the old companion.

## Mobile audio stops in the background

- Install the app to the Home Screen where supported.
- Disable aggressive battery optimization for the browser or installed app.
- Keep media notifications and lock-screen playback enabled.
- Rejoin from the visible recovery control after the operating system revokes playback.
- Test without VoiceOver or TalkBack audio ducking only to isolate the cause; companion playback should remain usable with the screen reader enabled.

## Arr search does not start or finish

1. Verify the [Arr profile, binding preflight, and opt-in](arr-integration.md).
2. Check that the intended companion is already monitored, has no file, and uses an upgrade-disabled quality profile. The primary must already have a file.
3. If Arr accepted the search, check its history and import status. A reservation or timeout is not a reason to resubmit it. Use `--collect` after it imports to check the handoff without a new search.
4. If it imported but no audio appears, check preparation review and the worker's read-only import handoff volume. For non-Arr sources, check exact relative paths or your saved companion mappings.

HearAlong does not blocklist releases, replace files, or remove sources. Use the owning Arr app for those decisions.

## Ask for help

Search existing GitHub issues first. In **Admin settings → Diagnostics**, select **Copy support summary** to copy the version, check time, and results without private connection details. Add your browser and operating system, provider/client type, steps to reproduce, and expected behavior. Never post API keys, passwords, cookies, private hostnames, public IP addresses, or media paths.

Security problems belong in the private process described by [SECURITY.md](../SECURITY.md), not a public issue.

## Current limitations

- Emby, Jellyfin, and Plex can coexist. See [Getting started](getting-started.md) for connection limits, Plex listener access, and client-control requirements.
- The primary player must advertise remote control and audio selection for those actions to appear. If it doesn't, choose the primary track and control playback in that player; HearAlong can still follow it.
- Mobile background behavior is partly controlled by the operating system and browser.
- Consult the [accessibility test matrix](ACCESSIBILITY_TEST_MATRIX.md) for tested devices and known gaps.
- Media automation assumes separate, dedicated companion-acquisition Arr instances.
- HearAlong is designed for a trusted household deployment, not anonymous public access.
