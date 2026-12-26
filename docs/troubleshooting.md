# Troubleshooting

## Waiting for media server setup

Ask the owner to finish connecting a media server. Choose **Check again** when it is ready, or **Sign out** to use another account. If setup is complete but you have no playback access, ask an administrator to check your link under **Users and access** for the selected server.

## Profiles and folders could not load

If **Manage** opens without the profiles or folders editor, you can still use **Connection**. Save or discard any edits first. Close the dialog to keep listening, or choose **Reload HearAlong** when you can interrupt playback. If the message returns, check that the browser and reverse proxy serve the scripts from the current app build.

## This page couldn’t load

If Browse, My account, Server activity or Settings fails to open after a connection drop or an update, use **Return to Now Playing** to keep listening. Check your connection. When you're ready to stop headphone audio, choose **Reload HearAlong** to fetch the current version. During initial setup, only reload is available.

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

In **Audio options**, a TV track marked **On player only** is visible but Plex did not provide a remote track ID. Select it with the player or its remote. Other TV tracks may still be selectable here. This restriction does not affect the headphone track list.

Joining companion audio and controlling the TV are separate. Plex playback controls require an administrator in HearAlong and a compatible Plex Companion receiver that the configured server can reach. If HearAlong cannot pause the TV, check whether that Plex client supports remote controls. Keep using the Plex remote if pause, resume, or TV audio selection is unavailable. HearAlong can still follow the session and play headphone audio. If the session itself does not appear, see [No active playback appears](#no-active-playback-appears).

## The TV command timed out

Check the TV before trying again. **Pause TV** or **Resume TV** may have worked even if the reply never arrived. After eight seconds without a response, HearAlong checks playback again without sending the command a second time. It adjusts headphone audio only if it can confirm the same player, title and edition.

If you see **Playback changed**, refresh HearAlong and check the title and player before trying again. This includes commands from the lock screen. HearAlong will not send a command for a previous episode or edition when the player has moved on. If the player cannot identify the edition, use its remote.

If the player rejected a request, check the selected playback device and use its remote. If TV control access ended, sign back in or ask an administrator to check your playback access on this server.

If the TV is already in the state you wanted, don't repeat the command. If it isn't, use the TV remote. Once HearAlong shows the correct playback state, try the on-screen controls again. Only administrators can control a supported player from HearAlong.

## Playback access unavailable: linked profile is disabled

If Now Playing or Browse says your linked Emby or Jellyfin profile is disabled, your HearAlong password isn't the problem. Ask the media server administrator to re-enable the profile. Alternatively, a HearAlong administrator can open **Admin settings → Users and access**, manage your account and choose **Change playback access** for that server to [link another authorized profile](administration.md#manage-accounts).

After access is restored, return to Now Playing and select **Join companion audio** again. If you're in Browse, retry the search.

## Library refresh failed or Browse still shows older titles

HearAlong keeps the previous catalog when a media server repeats results, stops before the expected total, or exceeds a refresh limit. Check **Server activity** for the last failed refresh, test the selected connection, wait for any library scan on the media server to finish, and try the library refresh again. A failed refresh does not delete source files.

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
- For prepared audio, check **Server activity → View preparation issues**. A file can exist but fail verification. Restore missing inputs first, then choose **Retry preparation** to rebuild from the existing files. A retry does not ask Arr to search.

### Headphone audio keeps buffering

If the headphone audio file changed while you were listening, HearAlong stops so it cannot splice together two versions. Open **Audio options**, check the headphone track and choose **Join companion audio** again. Replacing an unrelated track does not require rejoining.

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

## Arr inventory does not match after reconnecting

The controller verified the connection but could not safely reuse the old findings. Check the primary and companion URLs, roots and keys. Restore the original pair to keep its inventory, or follow [Disconnect or reconnect a pair](arr-integration.md#disconnect-or-reconnect-a-pair) to approve a fresh inventory for that app only. Do not delete the controller database or search history.

## Arr search does not start or finish

1. Verify the [Arr profile, binding preflight, and opt-in](arr-integration.md).
2. Check that the intended companion is already monitored, has no file, and uses an upgrade-disabled quality profile. The primary must have a file and still be monitored. For Sonarr, check both the series and the episode. **Not sent** means you can fix the problem and confirm a fresh search. **Needs review** is not permission to send another one.
3. If Arr accepted the search, check its history and import status. A reservation or timeout is not a reason to resubmit it. Use `--collect` after it imports to check the handoff without a new search.
4. If it imported but no audio appears, check preparation review and the worker's read-only import handoff volume. For non-Arr sources, check exact relative paths or your saved companion mappings.

HearAlong does not blocklist releases, replace files, or remove sources. Use the owning Arr app for those decisions.

If a manual search is unavailable, check **Search requests**. Another request may be queued or being sent, or four searches from the past 24 hours may still be waiting for import. Check **Activity** in the companion app. Status updates automatically.

After a late import or repair, leave the request in **Needs review**. The controller rechecks up to four review items per status pass, at least five minutes apart for each item. It can recognize verified prepared audio without resending the search.

### Interrupted before a search was sent

Restart the controller and leave **Search requests** open. Every minute it checks up to 16 interrupted reservations. Only when no submitter has the dispatch lock and the journal proves the command never reached transport will a first request become **Not sent**. Confirm a new search only if you still want one. A stopped scheduled retry returns to the previous confirmed **No match**, subject to the existing schedule, attempt limits and cooldown. Already charged attempts are not refunded.

On a command-line-only installation, use the [same one-title command](arr-integration.md#request-from-the-command-line) with `--release-unsent` instead of `--wait-for-import`. It releases only an interrupted, never-sent first reservation. It never issues a search. If delivery is uncertain, check Arr history and use `--collect` after import. Never delete the journal or its dispatch lock file.

### An API key changed while a search was waiting for import

Check the companion app's **History** for the original search and import. [Verify the connections](arr-integration.md#add-or-edit-a-connection-pair) with the new keys. Automatic checks put a changed connection on hold. After import, run the [one-title command](arr-integration.md#request-from-the-command-line) for the same movie or episode with `--collect` instead of `--wait-for-import 120`. This reads Arr without sending a search.

`"pairPublished": true` means the original endpoints, storage, title records and imported files were verified and handed to preparation. The original command stays on record. If either file is still missing, wait for the import and repeat only `--collect`.

If verification fails, leave the search in **Needs review**. Check both URLs, library roots, mount markers and record IDs. Restore the original pair if it changed. Older requests without storage and record proof cannot be matched across key changes. If the original binding cannot be verified, use [separate files you manage](companion-preparation.md) for the media. Do not delete the journal or submit a replacement search.

### Why a scheduled run is waiting

Open **Server activity → This installation → Scheduled searches → Refresh search schedule**. Read the reason and last check time. After saving or resuming, allow about a minute for a current report.

- **Controller unavailable:** verify Arr Automation is enabled, both [search switches](reference/configuration.md#media-automation) are on, and the app and controller share the request database. After a connection change, verify both instances with the owner before saving the schedule again.
- **No eligible titles:** check **Monitor ongoing** and wait for a complete inventory scan. For older titles, turn on both inventory **Backfill** and **Include existing library titles** in the [schedule](arr-integration.md#7-scheduled-searches). A missing companion that has not been added to Arr cannot be searched.
- **Run now did not start:** check the allowed UTC hours, daily allowance, free space, pending imports and preparation backlog. A request that has not started expires after 10 minutes. Check **Search requests** and Arr history before requesting another run.
- **No match:** only confirmed misses from scheduled searches can retry after the cooldown and below the per-title attempt limit. A missing import is not proof of a miss. Check the exact command and grab history in the companion app.
- **Search history limit:** there is no lifetime cap on the number of titles. If a search cannot start, check the pending imports and daily allowance instead. Keep the request database and search journal intact for duplicate protection. See [search limits and retries](arr-integration.md#search-limits-and-retries).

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
