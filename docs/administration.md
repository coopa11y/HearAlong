# Administration

This guide covers routine operation after setup is complete.

## Select your installation

Run the examples in one Bash session from the checkout root. Start again here after opening a new shell or switching checkouts. Use the **current** release for backup and the **candidate** for upgrade checks. The repository's `compose.example.yaml` is not selected automatically.

Choose **one** starting point. For the default core installation with a configured `.env`:

```bash
compose=(docker compose --env-file .env -f compose.example.yaml)
pinned=(node scripts/release/pinned-compose.mjs --env-file .env)
services=(hearalong hearalong-decoder)
```

Or adapt this example for project `den`, a private `site.env`, [split libraries](../examples/docker/README.md#separate-movie-and-tv-libraries) and both plugins:

```bash
export HEARALONG_SELECTED_ENV_FILE="$PWD/site.env"
compose=(docker compose --project-name den --env-file site.env -f compose.example.yaml
  -f examples/docker/split-libraries.yaml --profile media-preparation --profile arr-automation)
pinned=(node scripts/release/pinned-compose.mjs --project-name den --env-file site.env
  --compose-file examples/docker/split-libraries.yaml --preparation --controller)
services=(hearalong hearalong-decoder preparation-worker hearalong-arr-controller)
```

Match the original project name, environment and overrides in order. Repeat `-f` in `compose` and `--compose-file` in `pinned` for each site override after the base file. Keep the profile, launcher flag and service together: `media-preparation` / `--preparation` / `preparation-worker` or `arr-automation` / `--controller` / `hearalong-arr-controller`. Omit unused plugins. Leave `preparation-tools` out of `services`: it is a one-off job. A separate `HEARALONG_ENV_FILE` still takes precedence for the app. Check for stale exported values, which override file settings.

**Published images only:** configure the [reviewed image pins](../examples/docker/README.md#run-pinned-images). Add the core override to `compose`. The `pinned` launcher adds its own image overrides automatically.

```bash
compose+=(-f examples/docker/pinned-images.yaml)
```

Append only the overrides for installed plugins (both shown):

```bash
compose+=(-f examples/docker/pinned-worker.yaml)
compose+=(-f examples/docker/pinned-controller.yaml)
```

**Both installation types:** check the resolved services and images against the installation before continuing. Inspect the mounts privately with `"${compose[@]}" config`; it can print secrets. Confirm the source of `/config` and each media and plugin mount. If an existing installation shows no containers or different storage, stop and correct the selection.

```bash
"${compose[@]}" config --services
"${compose[@]}" config --images
"${compose[@]}" ps --all
```

## Health and logs

Open **Admin settings → Diagnostics**. Use **Run check** in an individual row or select **Run all checks** above the table. Read **Status** and **Last run** for the outcome and timestamp. If a check needs attention, the row provides a next step. Optional services that are not in use are not treated as failures. Use **Copy support summary** to share completed checks without credentials, addresses, server or library names, or media paths. See the [Troubleshooting guide](troubleshooting.md#check-the-browser-or-the-installation) for listener and browser checks.

Check container state and recent logs after [selecting the installation](#select-your-installation):

```bash
"${compose[@]}" ps
"${compose[@]}" logs --tail 200 hearalong
```

Check `http://localhost:8097/api/health` from the Docker host (adjust the port if you changed it). This Docker health check returns `setup-required` before setup, `ok` when the app and decoder are available, or HTTP 503 if the decoder is unavailable. An offline media server does not make HearAlong itself unhealthy. An authenticated administrator can test the connection from its Settings row or query `/api/media-server/health` for the original server and append `?server=<connection-id>` for an additional server. Do not publish diagnostics that contain private library names or paths.

For media preparation, open **Server activity → This installation → Companion preparation** before using worker logs. The interface intentionally summarizes work without exposing filesystem paths.

## Server activity and notifications

**View activity** opens the affected section. An unavailable media server requires an explicit choice of another server. Check the named server before using **Refresh now**. After changing audio sources or folder mappings, refresh to verify companion availability if your schedule is off. A successful metadata scan is not by itself a new audio check.

**Acknowledge for all admins** clears a shared issue for every administrator. **Dismiss for me** clears only your personal alert. Neither action repairs the underlying problem. A new occurrence can notify you again.

Use **Admin settings → Diagnostics → Test sound on this device** for a short local tone. It does not control a TV or check synchronization.

## Back up

Use the [current installation](#select-your-installation). Record which services are running, wait for manual jobs to finish, then stop the app, decoder and installed plugins before copying any writable state:

```bash
"${compose[@]}" stop "${services[@]}" || exit 1
"${compose[@]}" ps
```

Copy the entire `/config` mount, not selected files. On a Linux or Unraid shell, this works with the default named volume as well as a host directory:

```bash
umask 077
mkdir -p "$HOME/private-hearalong-backups"
archive="$HOME/private-hearalong-backups/hearalong-config-$(date +%Y%m%d-%H%M%S).tar"
(set -C; "${compose[@]}" run --rm --no-deps -T --entrypoint tar hearalong -C /config -cf - . > "$archive") || exit 1
tar -tf "$archive" || exit 1
```

Use a private backup destination outside the checkout. Check the archive listing for the initialized installation's settings and accounts. Keep the matching Compose files, private environment, release tag and any image manifest with this backup. The command above archives **only** `/config`.

The configuration directory contains `setup-state.json` (the current atomic configuration and secret generation), a setup-initialized marker, the account database (`accounts.sqlite`, including personal preferences and listening history), and the rebuildable library catalog. Back up the directory while the service is stopped and protect it like an API key. Do not delete the account database to refresh the catalog. Back up prepared audio and worker state separately.

For optional preparation, back up the worker policy and aligned audio to avoid reprocessing. Keep both source libraries.

For Arr, stop the app, controller and preparation worker before copying writable state. Keep these volumes from the same backup:

- `worker-policy` and `arr-state`: saved plugin, catalog sync and inventory policies, inventory progress and the catalog write journal.
- `arr-search` and `search-requests`: duplicate protection, pending imports, search schedule, pause state and attempt counts.

Protect `arr-active` and the host directory containing the bindings separately because they can contain credentials. When restoring, leave the Compose sync and search switches off until you reconcile recent Arr activity and review the saved rules. A restored schedule may already be due.

Keep services stopped for an update or restore. Otherwise, once all copies are verified, restart only the services that were running before the backup. If any were intentionally stopped, replace `"${services[@]}"` with the names you recorded:

```bash
"${compose[@]}" start "${services[@]}"
```

## Check folder overrides before upgrading

If you set `HEARALONG_MEDIA_PATH_MAPPINGS` or `HEARALONG_COMPANION_PATH_MAPPINGS`, check the **candidate** image with your deployment values before replacing any running service. [Select the installation](#select-your-installation) from the candidate checkout. For source, build the candidate with `"${compose[@]}" build "${services[@]}"`. For published images, use the [pinned image checks](../examples/docker/README.md#run-pinned-images) with `"${pinned[@]}"` and pull the selected digests first. Do not start the candidate yet.

```bash
"${compose[@]}" run --rm --no-deps -T hearalong node dist/check-folders.js || exit 1
```

This checks override syntax, not disk access. It does not open the database or start the server. If two rows share a HearAlong folder, keep the provider path that matches your prepared receipts. If both paths are needed, mount them at distinct container paths and update the conflicting rows. Check the preparation mapping and canonical path for each. Run the check again before switching images. An invalid override disables that entire mapping list, including otherwise valid rows. Verify mounted folders and try a movie and an episode after starting the candidate.

## Update

1. Read the release notes and [back up the current installation](#back-up), including plugin state. Keep a rollback copy of its settings and pins.
2. Select the intended release tag, not a moving branch. Preserve your project name and storage. If the checkout directory changes, check relative paths and set the original project name explicitly.
3. [Select the installation](#select-your-installation) again using the candidate's files. For published images, put its manifest and selected digests in place before resolving Compose. Include **every installed plugin**, even while stopped.
4. [Prepare and check the candidate](#check-folder-overrides-before-upgrading). Stop on any error. Never substitute a local build for a missing published image.
5. Start the selected services together using **one** of the following commands.

Source, after building the candidate:

```bash
"${compose[@]}" up -d --no-build "${services[@]}"
```

Published images, after checking and pulling the pins:

```bash
"${pinned[@]}"
```

Check `"${compose[@]}" ps` and `"${compose[@]}" images`. Confirm the running services match your selection. For published images, compare each running container's image ID with `docker image inspect --format '{{.Id}}'` for its exact manifest reference. Check health, Settings, one Browse refresh, plugin connections and a short playback session.

## Restore

An older archive cannot say which passwords, sessions, administrators, linked profiles, or device grants were revoked after it was created. **Do not boot HearAlong from an extracted archive.** The offline restore guard keeps the new volume offline until access has been reconciled.

[Select the installation](#select-your-installation) with the release and storage compatible with your backup. Verify the pinned images or build the matching source before running recovery. Keep the original config volume intact. Create a new empty, private configuration directory owned by the app user (UID and GID 1000 in the supplied image). Replace both example paths:

```bash
"${compose[@]}" stop "${services[@]}" || exit 1
export HEARALONG_CONFIG_PATH=/absolute/path/to/new-config
archive=/absolute/path/to/trusted-config-backup.tar
"${compose[@]}" config || exit 1
```

In this private output, verify that `/config` resolves to the **new** directory, not the active volume. An override can replace the mount instead of using `HEARALONG_CONFIG_PATH`. Check the media paths, project and image pins again. Keep sync and searches off. Continue in the same shell only when the mounts are correct:

```bash
recovery=( "${compose[@]}" run --rm --no-deps -T --entrypoint node hearalong dist/setup/recover-owner.js )
"${recovery[@]}" --begin-restore || exit 1
"${compose[@]}" run --rm --no-deps -T --entrypoint tar hearalong \
  -x -f - -C /config --exclude='./.hearalong-runtime.sqlite*' --exclude='./.hearalong-restore-pending' \
  < "$archive" || exit 1
"${recovery[@]}" --review || exit 1
```

Review the archived accounts, profiles and device grants. If you keep the review, store it privately. Choose an owner password different from the one in the backup. If finalization is interrupted, keep the app stopped and retry with a fresh password. If extraction was interrupted, start again in a separate empty volume.

```bash
IFS= read -r -s -p "New owner password: " hearalong_new_password
printf '\n'
if ! printf '%s\n' "$hearalong_new_password" | "${recovery[@]}" --finish-restore; then
  unset hearalong_new_password
  printf 'Restore was not opened. Keep services stopped.\n' >&2
  exit 1
fi
unset hearalong_new_password
"${recovery[@]}" --review || exit 1
"${compose[@]}" up -d --no-build hearalong hearalong-decoder
```

Persist the new config path in your deployment environment. Sign in as owner with the new password. Restoring preserves saved media-server connections, preferences and listening history, but clears every old session and delegated grant, disables managed accounts, and invalidates their archived passwords. Issue fresh passwords, reenable only approved accounts, and explicitly relink profiles or devices. Reconfirm archived media-server credentials and paths, verify playback, and review automation before restarting optional services.

The library catalog is rebuildable. If only `library.sqlite` is damaged, stop the service, preserve the file for diagnosis, remove it from the active configuration directory, and run a library refresh after restart.

### Recover owner access

If the owner forgot their password but the installation is intact, [select the current installation](#select-your-installation) with the **active** configuration volume mounted. Use `node dist/setup/recover-owner.js --reset-owner` and supply the new password through private standard input:

```bash
"${compose[@]}" stop hearalong || exit 1
IFS= read -r -s -p "New owner password: " hearalong_new_password
printf '\n'
if printf '%s\n' "$hearalong_new_password" |
  "${compose[@]}" run --rm --no-deps -T --entrypoint node hearalong dist/setup/recover-owner.js --reset-owner; then
  unset hearalong_new_password
  "${compose[@]}" up -d --no-build hearalong
else
  unset hearalong_new_password
  printf 'Recovery failed; HearAlong was not restarted.\n' >&2
fi
```

Check that the reset succeeded before restarting. Only the owner is signed out. Active connections, keys, paths, automation settings, managed accounts, listener grants, and other users' sessions are preserved. The command refuses unclaimed or damaged state; do not use a backup for a routine password reset.

If initialized owner state is missing or invalid, HearAlong does not issue a fresh claim code or silently restore a password from backup. Stop HearAlong, the preparation worker, and the Arr controller if enabled. Use the same Compose file list and project for all operations. Mount a separate trusted backup directory read-only and run `node dist/setup/recover-owner.js /backup` in the app image with the active configuration volume mounted. Provide a fresh owner password through private standard input, never as an argument or shell history entry. Recovery revokes all sessions and atomically saves the restored configuration with the new owner password. If interrupted or unsuccessful, leave the services stopped and retry using the same trusted backup; restart only after success. The Compose search opt-in is separate: leave it off until you verify access and the Arr bindings. Use `--review` to inspect the account database without modifying it.

## Change configuration

Use **Admin settings** for deployment configuration and the all-server library refresh schedule. Use **Server activity** for individual provider health and refreshes, worker heartbeat and retries, inventory findings and search requests. Settings tabs retain edits while you switch between them. If you leave a form with unsaved changes, choose **Keep editing** or **Discard changes**. If a save is in progress, wait for its result before leaving. Acknowledging a shared notification clears it for every administrator. A personal notification clears only for its recipient. Neither action resolves the underlying problem.

**Settings → Library → Automatic refresh** applies to every server. If another administrator changes the interval while you are editing, reload Settings and compare the saved interval before choosing a new one. If the connection drops while saving, HearAlong checks the current interval without sending the change again. If it cannot confirm the result, reopen Settings and check the value before retrying.

Under **Server activity → This installation → Scheduled searches**, administrators can preview candidates, request one run, or pause and resume the [shared search schedule](arr-integration.md#7-scheduled-searches). These controls affect all selected companion apps, regardless of which media server is open.

Under **Server activity**, choose **Refresh now** to refresh the selected server, or open **Browse → Library actions → Refresh library**. The app reports when a refresh starts, completes, or fails. In **Inventory findings**, **Refresh findings** reads the latest controller report; it does not request a search or start a new backfill.

Follow [Getting started](getting-started.md#connect-another-media-server) to use Emby, Jellyfin, and Plex in the same installation. Changing a connection's provider or URL requires a new credential, library access selection, and path verification. Listener grants are tied to the provider, URL, and reported server identity. If a save would replace that identity, **Keep editing** returns to the form without making changes. **Replace connection** removes access for that server and resets its playback profile, devices and folder mappings. Rotating an API key for the same verified server does not remove listener access. To grant access to a replacement server, select **Settings → Users and access → Manage** for the listener, then **Change playback access** under that server.

## Manage accounts

After setup, open **Account and settings → Admin settings**, then select the **Users and access** tab. The owner is always an administrator.

- **Listener:** Give this account a separate username and password. Linking a media server profile is recommended; it follows that profile across playback devices and enables read-only Browse for titles the profile can access. A shared-device grant follows that device regardless of who is playing and does not grant Browse. Listeners cannot refresh the shared index, control the TV, or change server settings. If the media server can't verify a linked profile's access, the listener doesn't see the shared catalog.
- **Administrator:** Can configure the service, manage listener accounts, view the shared Browse catalog, and operate playback on allowed devices. Only the owner can create, disable, or reset delegated administrators. The owner cannot be disabled from this screen.

The HearAlong administrator grants the profile link. There is no approval prompt in Emby or Jellyfin, and listeners do not enter their media server passwords in HearAlong. Confirm with the profile owner before linking their profile to someone else's HearAlong account.

### Shared playback without a media server account

A guest listening on headphones does not need a Plex, Emby, or Jellyfin login. Create a HearAlong listener account and grant access to a **Shared playback device**. The guest signs in to HearAlong and joins whatever is playing on that device. This does not grant Browse or TV controls. To give a listener account access to Browse, link a media server profile instead.

### Link a Plex listener profile

Select the Plex server, then choose **Plex profile** in **Add account** or **Change playback access**. Select **Prepare Plex sign-in** and have the listener approve the link in the Plex tab using their own Plex account with access to this server. Return to HearAlong, select **Check Plex sign-in**, confirm the displayed profile, and save. This does not change the HearAlong login. HearAlong follows that profile across devices and shows only titles the linked account can access. If the link is revoked in Plex, repeat the authorization to restore it. Authorizations are separate per server and cannot grant TV controls to a listener.

Plex profile links require a claimed Plex server and Plex authentication to be enforced for requests from HearAlong. Do not include HearAlong in Plex's allowed-without-authentication networks. This flow uses Plex-hosted approval; share access to the Plex server with the listener first. Plex Home managed profiles that cannot authorize the link can use **Shared playback device**.

### Listener passwords and sessions

Use distinct passwords and share temporary passwords privately. A password issued by **Reset password** permits only the password change and sign-out, and expires after 24 hours. The user signs in, chooses a different password, then signs in again. A new administrative reset replaces the old one. Disabling an account or resetting its password invalidates all of that account's sessions.

Under **My account**, people can change their password, manage playback preferences, review their own listening history, and sign out other devices. Browser-session sign-in is the default, with a 24-hour server expiry. **Stay signed in on this device** remembers the browser for up to 30 days. Resetting a listener's password from a remembered browser requires the acting administrator's current password.

## Remove HearAlong

**Temporary stop:** let manual jobs finish. Use the same Compose project, environment file, overlays, image pins and profiles you used to start the installation. Check `ps --all`, then use the `stop` subcommand for HearAlong, its decoder and installed plugins. The containers and data remain. Use `start` for the same services to resume. A due schedule may run immediately.

**Permanent removal (uninstall):** preserve data by default. Removing a media server in Settings only disconnects that server. Removing containers does not revoke external access or erase host data.

1. **Stop new work.** Pause scheduled searches, clear catalog sync choices and turn off both [plugins](plugins.md) if installed. Disable external timers, update jobs and any supervisor that could recreate the stack. Let preparation finish. Check pending requests against Sonarr and Radarr Activity and History: stopping HearAlong cannot cancel a command already sent. Review monitoring and RSS in the companion apps separately.
2. **Inventory and back up.** Privately review the resolved Compose configuration and actual container mounts before removing anything. Record project-prefixed volume names, host paths, shared mounts and external networks. [Back up the stopped installation](#back-up), including plugin journals and policies. Keep the verified backup private and leave the services stopped.
3. **Remove only this installation.** For a dedicated project, use the same Compose options and the `down` subcommand **without** `-v` or `--volumes`. In a shared project, remove only the stopped HearAlong containers by service name with `rm`. Leave shared networks and volumes alone. Remove dedicated proxy routes and remote access links. Check that no HearAlong containers restarted and the old URL no longer serves the app.
4. **Revoke dedicated access at the source.** Revoke HearAlong's Emby or Jellyfin API keys and Plex authorizations, including listener links. Review dedicated library shares and service accounts. Remove dedicated Arr credentials; coordinate rotation of any shared API key with all other clients first. Keep unrelated users, devices and shares intact.
5. **Decide what to retain.** Review private environment files, binding files, secrets, `/config`, `arr-active`, `arr-intake`, account history, search journals and all backup copies. Set a retention date and protect retained copies. A backup may contain old keys even after revocation. Review preparation state, work directories and browser caches separately. Do not prune volumes or delete a directory just because its name contains HearAlong.

**Protect the originals.** Prepared tracks and receipts live in [aligned audio storage](prepared-audio-storage.md) (`ALIGNED_AUDIO_PATH`, mounted at `/output` on the worker and `/mnt/Aligned_Audio` on the app). Primary and companion media, including split movie and TV roots, are source libraries, not disposable output. Check managed overlay links without following them into a source directory. Keep any uncertain or shared path until ownership and backup coverage are confirmed.
