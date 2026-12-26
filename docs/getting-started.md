# Getting started

Install HearAlong with Docker Compose and verify a session using an existing audio track. You do not need the optional preparation worker, Sonarr, or Radarr for this first run.

## Before you begin

You need:

- Docker Engine and Docker Compose v2
- Linux AMD64 (`linux/amd64`, also called x86-64) for the published images. Check with `docker info --format '{{.OSType}}/{{.Architecture}}'`: the expected result is `linux/x86_64` or `linux/amd64`. Native ARM64 images are not published or verified.
- An Emby, Jellyfin, or Plex Media Server that the container can reach
- A dedicated API key for Emby or Jellyfin, or a Plex token with access to the selected Plex Media Server
- The media server profile whose accessible library HearAlong should index
- The Docker host's path to the primary media, and the path the media server reports for it
- A movie or episode with an embedded alternate audio track and a client on which to play it

For Emby and Jellyfin, create an API key in the media server's administration dashboard (in Jellyfin, **Dashboard → API Keys**). For Plex, see [Connect Plex](#connect-plex). Do not reuse an administrator password or commit any media server credential.

## Install

**Testing 1.2.0-rc.1:** [Run the candidate beside stable](../examples/docker/README.md#test-a-release-candidate-beside-stable) instead of following the stable commands below. The candidate builds from `dev` with its own settings, storage and local port. It does not require a published tag.

For an installation using published images, start from the matching stable release tag. For version 1.1.0:

```sh
git clone --branch v1.1.0 --depth 1 https://github.com/coopa11y/HearAlong.git
cd HearAlong
cp .env.example .env
```

In PowerShell, use `Copy-Item .env.example .env` for the copy step. If you already have a checkout or an existing `.env`, keep your file and compare it with [the example](../.env.example).

Set `MEDIA_PATH` in `.env` to the library directory **on the Docker host**. It will be mounted read-only at `/media` in both HearAlong and the decoder. For trusted private HTTP to any media server, set [the exact provider origin](reference/configuration.md#network-and-proxy-requirements) before starting.

**Published images:** Save the release's complete `image-pins.json` beside `compose.example.yaml` and copy its exact app reference, including the digest, to `HEARALONG_APP_IMAGE` in `.env`. Pull that exact digest, then use the pinned launcher from the tagged checkout (requires Node):

```sh
node scripts/release/pinned-compose.mjs --check --env-file .env
node scripts/release/pinned-compose.mjs --env-file .env
```

The app and decoder use the same image. For 1.1.0, follow [the tagged Docker guide](https://github.com/coopa11y/HearAlong/blob/v1.1.0/examples/docker/README.md#run-pinned-images) for optional services. That launcher does not support `--preflight` or `--manifest`. The [current pinned image checks](../examples/docker/README.md#run-pinned-images) require the 1.2 launcher or later.

**Stable source build:** From the tagged checkout, build and start the app and its required decoder:

```powershell
docker compose -f compose.example.yaml up -d --build hearalong
docker compose -f compose.example.yaml ps
```

The example binds to localhost by default. Open `http://localhost:8097` on the Docker host or connect through an authenticated HTTPS reverse proxy. For a temporary test on a trusted LAN, set `HEARALONG_BIND_IP` to the Docker host's LAN address before starting. Do not expose this HTTP port to the internet.

## Complete first-run setup

Read the one-time setup code on the server. It is stored in a private file, not logged:

```powershell
docker compose -f compose.example.yaml exec hearalong cat /config/setup-code
```

The code expires after 30 minutes. If it expires, restart the unclaimed app and read the current code again. Enter it to unlock **Settings**. Save each section as you configure it; saving a section does not move you to another tab. The **Setup guide** link in Settings opens this guide in the Wiki.

1. **Owner security:** save an owner name and a password of at least 12 characters. HearAlong opens the regular **Media servers** tab as soon as the owner account is created.
2. **Media servers → Media server:** choose **Add media server**. Select **Emby**, **Jellyfin**, or **Plex**. Enter the URL reachable inside the HearAlong container and provide the API key or Plex server token. Use **Test connection** before saving. If it fails, use the server or Docker service name and its reachable port, not `localhost`. Add the exact private HTTP origin if HearAlong rejects an HTTP address. Include Jellyfin's base URL path if configured.
3. **Media servers → Media server → Manage → Profiles and devices:** choose a profile for the selected server. Allow all playback devices or pick specific devices.
4. In the same server's **Manage** dialog, open **Primary media folders**. Map each path reported by that server to the same folder mounted inside HearAlong. If a path fails, first check that the same file exists under the HearAlong container path, not just on the host.
5. **Companion audio → Audio sources:** select and save one or more sources. **Separate files I manage** matches files under folders mounted inside HearAlong; use a file that is already synchronized. **Tracks prepared by HearAlong** uses the default Docker volume unless you [choose different prepared audio storage](reference/configuration.md#prepared-audio-storage).

After saving the required settings, **Save configuration** appears at the top of Settings. Select it to enable playback.

Settings atomically saves configuration and credentials in `/config/setup-state.json` (mode 0600). Back up the whole private configuration volume; the browser never receives the saved API key.

You can use a Docker service name in the media server URL when it resolves from the HearAlong container on a shared Docker network. Enter the full URL with the container's listening port, not the host-published port: for example, `http://emby:8096`, `http://jellyfin:8096`, or `http://plex:32400`. Outbound provider credentials require HTTPS unless the operator explicitly trusts the private HTTP origin. To do that, add the exact origin, including its port, to `HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS` on the app. This does not change the browser-facing URL or its HTTPS settings.

Use the save button within the section or dialog you are editing. **Reset changes** discards only that section’s unsaved edits after confirmation. In a media server’s **Manage** dialog, choose **Done** after saving the sections you changed; Done does not save drafts. **Cancel** discards an editor’s draft. Switching tabs keeps ordinary unsaved inline edits while Settings is open, but clears unsaved passwords and API keys. Save before closing or refreshing the page.

After setup, **Admin settings** reopens on the last tab used in that browser, with focus on the tabs or the **Settings section** chooser. A direct link can open a specific section. If you [install and enable Arr Automation](plugins.md), use **Add Arr integration** under **Plugins → Arr Automation → Radarr and Sonarr**. No rows appear until you add a connection. Personal playback defaults are in **My account**, not **Admin settings**.

### Connect another media server

After initial setup, return to **Admin settings → Media servers → Media server** and choose **Add media server**. Use **Test connection** to check the current URL, server type, and key. Editing those fields clears the previous test result. Save the connection, then choose **Manage** on its row to save **Profiles and devices** and **Primary media folders** for that server. Editing a server here does not change the server selected for playback. HearAlong supports four connections total across Emby, Jellyfin, and Plex. Each has its own catalog and playback scope. Use the **Media server** picker on Now playing or Browse to switch, or open servers in separate tabs to use them at the same time.

Use **Test all media servers** next to **Add media server**, above the connection table, to check saved connections without changing settings or switching the active server.

To disconnect a media server, open **Manage → Remove connection**. This removes the saved credential, paths, and playback grants for that connection. It does not delete media files or HearAlong accounts. Remove any additional servers before removing the default server.

If a disconnect reports incomplete cleanup, the connection is disabled. Fix configuration-storage errors, then restart HearAlong or try saving the media-server connection again. HearAlong retries grant and catalog cleanup before allowing reconnection. Reconnecting a removed server always requires new listener grants.

To grant a listener access to another server, choose **Manage** on that server's row, then **HearAlong account access**. Manage the listener to assign a profile or a shared device. **Remove playback access** removes only the selected server's grant. Access to one server does not grant access to the others. Radarr and Sonarr inventory remain installation-wide.

If an additional media server uses separate companion files, set **Primary library folder inside HearAlong** to that server's local HearAlong mount, not the path the media server reports. This keeps two servers that report the same path from sharing unrelated companion audio. Suggestions use the selected server's primary folders; separate-file mappings are shared across the installation.

### Connect Emby or Jellyfin

In **Admin settings → Media servers**, choose **Add media server**, then select Emby or Jellyfin. Enter the server URL as seen from the HearAlong container and a dedicated API key from that server's dashboard. Use **Test connection** before saving. In **Manage → Profiles and devices**, select a library profile and the playback devices HearAlong should follow. Include any Jellyfin base URL path in the connection URL.

An Emby connection created from environment variables may have **no verified server ID**. That does not mean the server changed. Enter the dedicated API key and test the connection. Before saving, note the current profile, devices, folder mappings and listener grants. **Keep editing** leaves them intact. **Replace connection** resets them because the address alone cannot prove server identity. Set up that server again and relink its listeners.

### Connect Plex

Use the URL of **Plex Media Server**, not the Plex Web player or `app.plex.tv`. For example, enter `http://plex:32400` on a shared Docker network and add that exact origin to `HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS` if using trusted private HTTP. Enter a Plex authentication token that can read the server's libraries and active sessions, not an account password or claim code. [Plex's token guide](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/) explains how to get a temporary token for troubleshooting. Paste the token only in **Plex server token**; never add it to the server URL.

Use **Profiles and devices** to save the token's library access and choose which players to follow. In **Primary media folders**, map Plex's paths to the same files inside HearAlong. [Link a Plex listener profile](administration.md#link-a-plex-listener-profile) for playback and permission-scoped Browse, or grant [shared-device playback](administration.md#shared-playback-without-a-media-server-account) without a Plex account. Start video playback if the device does not appear.

Pause, resume, and primary audio selection require a compatible [Plex Companion receiver](https://support.plex.tv/articles/203082707-supported-plex-companion-apps/) reachable through the configured server. If the controls are unavailable, see [Plex playback controls are missing](troubleshooting.md#plex-playback-controls-are-missing). HearAlong will not guess which file is playing when Plex reports ambiguous editions or a multi-part video.

## Understand path mapping

Your media server and HearAlong may see one file under different paths. For example:

```text
Media server:    /library/movies/Example (2026)/Example.mkv
HearAlong path:  /media/movies/Example (2026)/Example.mkv
```

The mapping is therefore `/library/movies` to `/media/movies`. Mount the host directory at `/media/movies:ro` in Compose. Do not map a parent directory more broadly than needed.

For separate companion copies, the default Compose worker pairs exact relative paths and filenames across `MEDIA_PATH` and `COMPANION_MEDIA_PATH`. For example, put the two versions of `Movie/Movie.mkv` in the two respective directories. On first setup, if your primary server reports `/library` instead of `/media`, set `PROVIDER_MEDIA_PATH=/library` in the Compose project’s `.env` and map `/library` to `/media` in **Primary media folders**. Set **Prepared audio subfolder** to `Media`. See [path mapping examples](reference/configuration.md#path-mapping-environment-variables) for nested folders and additional servers. HearAlong verifies the track and alignment before publishing audio. This mode does not replace or delete either media file and needs no Arr accounts.

## Verify the installation

1. Start a movie or episode in an Emby, Jellyfin, or Plex client.
2. Open HearAlong and confirm that it names the active item and playback device.
3. Choose **Join companion audio**.
4. Open **Audio options** and verify the primary and companion selections.
5. Pause, resume, and seek from the primary player; confirm HearAlong follows the session.

If the session is missing or audio does not start, continue with [Troubleshooting](troubleshooting.md).

## Remote access

Use an authenticated HTTPS reverse proxy, a private VPN, or Tailscale Serve. Do not enable Tailscale Funnel or publish the plain HTTP port to the internet. Preserve cookies, byte-range requests, and WebSocket upgrades through the proxy.

## Next steps

- Learn the listener workflow in [Using HearAlong](using-hearalong.md).
- Add separate sources or automatic preparation in [Media preparation and automation](media-automation.md).
- Review backups and updates in [Administration](administration.md).
