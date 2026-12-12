# Sonarr and Radarr integration

HearAlong does not download releases through Sonarr or Radarr, automatically or manually. It does not choose releases for Arr or change monitoring, blocklists, or media files. Preparation and its retry action work without Arr credentials.

The optional [local preparation recovery](companion-preparation.md#performance-and-safe-rollout) retries temporary processing failures on files that are already present. It never requests searches or downloads. An Arr search requires a separate operator request.

## 1. Configure the controller

The optional `arr-automation` Compose profile is read-only by default. Choose Radarr for movies, Sonarr for TV, both, or neither. Each enabled integration needs its own primary and companion instance. Set the [approved Arr URLs](reference/configuration.md#media-automation), and connect the controller to their private Docker network. Set `HEARALONG_ARR_SECRET_DIR` to a private directory outside the repository containing `bindings.json`. If provisioning without the UI, include one key file per enabled role: `primary-radarr.key`, `ad-radarr.key`, `primary-sonarr.key`, or `ad-sonarr.key`. Never mount full Arr XML files. For private HTTP, use `HEARALONG_TRUSTED_HTTP_ARR_ORIGINS` and list exact origins with ports (for example, `http://radarr:7878`).

Start the diagnostic controller from the repository root using the same Compose files and project as your installation:

```sh
docker compose -f compose.example.yaml --profile arr-automation up -d --build hearalong-arr-controller
```

On a shared Docker network, the connection URL can use the service name and internal listening port, such as `http://radarr:7878` or `http://sonarr:8989`. Use the separate service name or network alias for each companion instance. The URL still needs to be approved for its role and its HTTP origin explicitly trusted.

The stock file shares a single primary/companion media pair. For four distinct library roots, use the [split-library sample](../examples/docker/README.md#separate-movie-and-tv-libraries) and add it to every Compose invocation below. If the Arr containers already use a private external network, configure the Compose network as external (the sample includes an optional override). Never share a mount between primary and companion roles.

## 2. Create and verify the bindings

Copy the [binding template](../examples/docker/arr-bindings.example.json) to `bindings.json` in the private mount, omitting both roles of any unused integration. Replace placeholders using the intended container mounts. Each included role needs:

- `endpoint`: the intended URL with an explicit port and any Arr URL base path.
- `credentialSha256`: the lowercase SHA-256 of the key file for CLI setup, or 64 zeros if supplying a key through Settings.
- `arrRoot` and `localRoot`: the single Arr library root and its corresponding read-only directory in the controller. Paths are absolute and have no trailing slash. If movies and series are separate host shares, add a separate read-only controller mount for each share before running the check.
- `marker`: the name of an empty directory created directly in that library root. Use `hearalong-identity-` followed by 32 unique lowercase hexadecimal characters per root. The same directory must be visible in Arr's filesystem listing and the local controller mount.

The preflight rejects missing or ambiguous markers, shared keys or endpoints, and overlapping controller roots. Multiple Arr roots per role are not supported by this check. A pass does not authorize writes or prove that the host has no nested alias mounts; inspect host mounts and shared download staging separately.

After you [install and enable Arr Automation](plugins.md), open **Admin settings → Plugins → Manage Arr Automation → Radarr and Sonarr** and choose **Manage** on the app's row. Enable only the integrations you use and supply each instance's URL, **library root inside this instance**, and key. Two instances can both report `/movies` while pointing to different host libraries. These roots are not the HearAlong mount paths or the folders under **Separate files I manage**. Leave an existing key blank only if its URL is unchanged. **Save changes** queues verification and leaves the dialog open so you can check the result. **Reset changes** restores the last saved values and clears key fields, and **Done** leaves the dialog without saving drafts. The controller verifies all enabled connections with read-only requests; a failure keeps the previous configuration. If the plugin is offline, its status explains how to reconnect it before editing. You can cancel an unclaimed edit; inputs not taken into private storage expire after two minutes. Settings never displays saved keys. Changing the allowed hosts or the underlying Docker mounts remains a deployment task. If an alternate address is needed, approve it with the matching role's `*_ALLOWED_ENDPOINTS` variable before saving it.

For a new pair, choose **Add Arr integration**, then pick Radarr or Sonarr. A row appears after the controller accepts the saved pair. Use **Test connection** before saving to check the primary and companion instances separately. It uses the current draft and checks authentication and the library binding without changing settings or starting a search. An unchanged URL can use its existing key; changing a URL requires a new key. Results clear when you edit the form, and saving always verifies again.

Choose **Test all Arr connections** below the table to check every complete saved pair using its saved keys. The results identify the primary and companion instances separately. Unconfigured or incomplete pairs are skipped.

Use **Refresh connection status** to reread controller availability and any pending verification. It does not test the URLs again, save edits, or start searches.

To disconnect a pair, choose **Manage → Remove connection** and confirm. The row disappears when the controller applies the change. This preserves the other pair and does not delete media or change either Arr application.

To check the effective bindings from a terminal, execute the read-only preflight:

```sh
docker compose -f compose.example.yaml --profile arr-automation exec -T hearalong-arr-controller \
  python /opt/hearalong/arr_topology.py /secrets/bindings.json
```

## 3. Preview candidates without enabling searches

Check up to 20 distinct targets after verifying the bindings. The preview uses only reads, does not require search opt-in, and does not update the search journal:

```sh
docker compose -f compose.example.yaml --profile arr-automation exec -T hearalong-arr-controller \
  python /opt/hearalong/arr_preview.py tmdb:12345 tvdb:12345:1:2
```

The result distinguishes an ineligible primary, a title not yet added to the companion Arr, an unlisted episode, an unmonitored record, an ineligible quality profile, an import already present, and a monitored missing companion. A missing companion is a catalog observation, not approval to search: this preview does not inspect Arr queues or history and does not change monitoring or replace any separate mirroring service.

If you have an external mirroring service, leave it in place while comparing results. Before retiring a mirroring service, account for its outstanding Arr commands and any library links it owns. Never run two services that can submit searches for the same targets during a cutover.

## 4. Enable searches and request a title

Set `HEARALONG_COMPANION_SEARCH=1` and `HEARALONG_ARR_PAIR_DB=/arr-search/companion-search.sqlite` in your Compose environment. The controller and worker require the same trusted UID to share the private handoff volume; the example uses UID 1000 for both. If you change it, set both service users and grant access to their private mounts before starting. Configure one primary/companion preparation mapping per media type, corresponding exactly to the pinned roots. Keep primary and companion download staging and media mounts separate, and disable upgrades in the companion quality profile. No Arr credentials reach the preparation worker.

Recreate the controller and monitor with the updated settings. Use the same overrides as in step 1:

```sh
docker compose -f compose.example.yaml --profile arr-automation up -d --build hearalong-arr-controller preparation-worker
```

### Request from Settings

To allow administrator requests in the browser, also set `HEARALONG_UI_COMPANION_SEARCH=1` and rebuild/recreate **HearAlong, the Arr controller, and the preparation monitor** together. Both search flags default to off. The web app and controller share a private request database; Arr credentials and the existing search journal stay with the controller.

Open **Server activity → This installation → Companion inventory and searches**, then choose **View inventory findings**. On a monitored missing row, choose **Search for companion audio**, then **Confirm one search**. Only request content you have the right to acquire. The controller rechecks live eligibility before using the same workflow as the command below. It processes one queued request at a time, dispatches at most once per minute, and limits outstanding imports. An expired request or changed Arr binding goes to review without dispatch. If the result is uncertain or fails, review it in Arr; HearAlong does not send a second command. The **Search requests** list stays visible even if an imported title disappears from Inventory findings.

### Request from the command line

Request one already monitored missing movie by TMDB ID or one missing episode by TVDB ID, season, and episode:

```sh
docker compose -f compose.example.yaml --profile arr-automation exec -T hearalong-arr-controller \
  python /opt/hearalong/companion_search.py movie 12345 --wait-for-import 120
docker compose -f compose.example.yaml --profile arr-automation exec -T hearalong-arr-controller \
  python /opt/hearalong/companion_search.py episode 12345 --season 1 --episode 2 --wait-for-import 120
```

The runner records a durable reservation pinned to the two installations, their mounted roots, and the specific companion record before sending the search. It does not send it a second time after a timeout or restart. The controller periodically checks a bounded batch of outstanding reservations with read-only requests, including when Arr accepted a command but didn't return its ID. Use `--collect` for an immediate check without searching again. A changed binding is held for review; the controller never adopts it automatically.

The worker verifies identity, timing, confidence, and audio independently. A failed identity check means the worker couldn't establish a match. It does not prove which release is wrong. Review that release in Sonarr or Radarr; HearAlong does not blocklist, replace, or remove it. The manual command searches only the one specified title.

## 5. Opt in to companion inventory

Connection edits affect only the selected integration. If someone else saves a change while the editor is open, refresh connection status and reopen the editor before trying again.

In **Admin settings → Plugins → Manage Arr Automation → Radarr and Sonarr**, the status table shows each app's **Primary URL**, **Companion URL**, and whether its pair is configured. Choose **Manage** to see or edit the full connection details. Saving one pair preserves the other and queues verification, not a search. The two inventory options are on the settings page; their results are in **Server activity → This installation → Companion inventory and searches**. Both options are off by default. Neither starts searches, adds titles, changes monitoring, or writes library links. A controller sharing the policy mount reads saved options on its next cycle. The manual search flag is not needed. For a controller-only installation, set either flag in your private Compose environment and recreate the controller:

```dotenv
HEARALONG_COMPANION_MONITOR=1
HEARALONG_COMPANION_BACKFILL=1
```

- **Monitor ongoing** establishes a baseline on its first complete pass and reports titles that become eligible afterward.
- **Backfill** includes existing monitored movies and episodes with an imported primary file. No list or individual approval is needed.

The inventory walks both catalogs in bounded batches and resumes its position after restarts. Findings are snapshots of what Arr reported, not statements about its queue or history. They include titles not added to the companion Arr. View up to 100 findings at a time; use the last identity as `--after` for the next page:

```sh
docker compose -f compose.example.yaml --profile arr-automation exec -T hearalong-arr-controller \
  python /opt/hearalong/arr_inventory.py backfill --limit 50
```

Use `ongoing` instead of `backfill` to view the ongoing results. Turning a flag off stops adding findings for that mode; existing findings can still be refreshed or removed by the other mode.

## 6. Transfer an existing library overlay (optional)

Inventory does not require a writable overlay. If you already maintain a dedicated symlink-based overlay, preview its planned links from the controller:

```sh
docker compose -f compose.example.yaml --profile arr-automation exec -T hearalong-arr-controller \
  python /opt/hearalong/library_links.py
```

Keep the original read-only overlay at `/overlay`. For managed links, mount the exact same dedicated directory at `/managed-overlay` with write access **only** for the controller, verify the primary and companion media mounts remain read-only, and set `HEARALONG_MANAGE_LIBRARY_LINKS=1` on the controller. Use one movie and one series mapping with distinct overlay folders. The canonical target paths must be valid in the media server's namespace. The controller adopts links already matching the plan, updates only an owned link whose old target still matches, and never replaces ordinary files or follows link directories. It does not prune stale links or write to source media.

Stop the previous link writer before enabling the new writer. Check the next controller cycle for conflicts before removing the previous service. A deployment that retires external mirroring must be ready to manage new companion monitoring in Arr itself; inventory and library links do not mirror monitoring for you.

## 7. Review the result

A search command reports that Arr accepted the request, not that it downloaded a release. If no import arrives, check the companion instance's history, monitoring, quality profile, indexer and download client. Do not delete the search journal or repeat the request to work around an uncertain outcome. If an imported pair fails preparation, review it in HearAlong; work on any release replacement in the owning Arr app.

See [media preparation](media-automation.md) for review states and [troubleshooting](troubleshooting.md#arr-search-does-not-start-or-finish) for recovery.
