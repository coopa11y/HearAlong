# Sonarr and Radarr integration

Choose what you want HearAlong to do. Each option is off by default:

- [Read-only inventory](#5-opt-in-to-companion-inventory) reports missing companion files.
- [Catalog sync](#6-sync-a-companion-catalog) adds or monitors companion titles without requesting a search.
- [One manual search](#request-one-title-from-server-activity) asks the companion app to search for a specific movie or episode.
- [Scheduled searches](#7-scheduled-searches) let administrators authorize repeated checks for missing companions within limits.

Sonarr and Radarr select releases and manage downloads and imports. HearAlong never changes primary records, blocklists or source files. Only request media you have the right to acquire.

**Does Sonarr or Radarr automatically download new titles?** Even with searches off, a companion app can grab monitored releases from its own RSS feeds. If you only want a report, use read-only inventory and leave sync and scheduled searches off.

The optional [local preparation recovery](companion-preparation.md#performance-and-safe-rollout) retries temporary processing failures on files that are already present. It never requests searches or downloads.

## 1. Configure the controller

The optional `arr-automation` Compose profile is read-only by default. Choose Radarr for movies, Sonarr for TV, both, or neither. Each enabled integration needs its own primary and companion instance. Set the [approved Arr URLs](reference/configuration.md#media-automation), and connect the controller to their private Docker network. Set `HEARALONG_ARR_SECRET_DIR` to a private directory outside the repository containing `bindings.json`. If provisioning without the UI, include one key file per enabled role: `primary-radarr.key`, `ad-radarr.key`, `primary-sonarr.key`, or `ad-sonarr.key`. Never mount full Arr XML files. For private HTTP, use `HEARALONG_TRUSTED_HTTP_ARR_ORIGINS` and list exact origins with ports (for example, `http://radarr:7878`).

In Bash, [select your installation](administration.md#select-your-installation) from the checkout root. Include the controller (`--profile arr-automation`, `--controller` and `hearalong-arr-controller`), plus any existing plugins and the library and network overrides described below. Use that same shell for all commands on this page. To start the diagnostic controller, choose the command for your installation.

**Source checkout:**

```bash
"${compose[@]}" up -d --build hearalong-arr-controller
```

**Published images:** set `HEARALONG_CONTROLLER_IMAGE` from the same release as the app, add `pinned-controller.yaml` to your Compose selection and [verify and pull the matching pins](../examples/docker/README.md#run-pinned-images). The launcher includes the app, decoder and selected plugins:

```bash
"${pinned[@]}"
```

On a shared Docker network, the connection URL can use the service name and internal listening port, such as `http://radarr:7878` or `http://sonarr:8989`. Use the separate service name or network alias for each companion instance. The URL still needs to be approved for its role and its HTTP origin explicitly trusted.

The stock file shares a single primary/companion media pair. For four distinct library roots, include the [split-library sample](../examples/docker/README.md#separate-movie-and-tv-libraries) in the selection. If the Arr containers already use a private external network, configure the Compose network as external (the sample includes an optional override). Never share a mount between primary and companion roles.

## 2. Create and verify the bindings

Copy the [binding template](../examples/docker/arr-bindings.example.json) to `bindings.json` in the private mount, omitting both roles of any unused integration. Replace placeholders using the intended container mounts. Each included role needs:

- `endpoint`: the intended URL with an explicit port and any Arr URL base path.
- `credentialSha256`: the lowercase SHA-256 of the ASCII API key **without** surrounding whitespace or a trailing newline, or 64 zeros if supplying a key through Settings.
- `arrRoot` and `localRoot`: the single Arr library root and its corresponding read-only directory in the controller. Paths are absolute and have no trailing slash. If movies and series are separate host shares, add a separate read-only controller mount for each share before running the check.
- `marker`: the name of an empty directory created directly in that library root. Use `hearalong-identity-` followed by 32 unique lowercase hexadecimal characters per root. The same directory must be visible in Arr's filesystem listing and the local controller mount.

The preflight rejects missing or ambiguous markers, shared keys or endpoints, and overlapping controller roots. Multiple Arr roots per role are not supported by this check. A pass does not authorize writes or prove that the host has no nested alias mounts; inspect host mounts and shared download staging separately.

### Add or edit a connection pair

After you [install and enable Arr Automation](plugins.md), sign in as the owner and open **Admin settings → Plugins → Manage Arr Automation → Radarr and Sonarr**.

1. Choose **Add Arr integration**, then Radarr or Sonarr. For a saved pair, choose **Manage** on its row. If supplying keys in Settings, set both roles' `credentialSha256` values to 64 zeros in the manifest. You can add either app first without providing key files for the other Settings-managed pair.
2. Enter each instance's URL, **library root inside this instance** and API key. Two instances can both report `/movies` while pointing to different host libraries. Use the roots shown in Arr, not the HearAlong mounts or the folders under **Separate files I manage**. Leave an existing key blank to keep it only if the URL is unchanged. Changing a URL requires entering its key again.
3. Choose **Test connection** to check authentication and storage for each instance without saving or starting a search. Editing the form clears the results.
4. Choose **Save changes** and wait for verification in the dialog. The controller checks the edited pair again with read-only requests and checks for conflicts with other saved connections. A failed verification keeps the previous settings. A new row appears only after successful verification.

**Reset changes** restores saved values and clears key fields. **Done** closes the dialog without saving drafts. You can cancel an unclaimed edit. Inputs not taken into private storage expire after two minutes. Settings never displays saved keys.

If the plugin is offline, follow its status instructions before editing. Changing allowed hosts or Docker mounts is a deployment task. Approve alternate addresses with the matching role's `*_ALLOWED_ENDPOINTS` variable before saving.

Choose **Test all Arr connections** above the table to check every complete saved pair using its saved keys. The results identify the primary and companion instances separately. Unconfigured or incomplete pairs are skipped.

Use **Refresh connection status** to reread controller availability and any pending verification. It does not test the URLs again, save edits, or start searches.

### Disconnect or reconnect a pair

To change a key, use **Manage** on the existing row. A verified key change on the same pair keeps its inventory. If someone else saves a change while your editor is open, refresh connection status and reopen the editor before trying again.

To disconnect, choose **Manage → Remove connection** and confirm. The row disappears when the controller applies the change. The inventory stays on disk. This does not change the other pair, delete media or modify either Arr application.

To reconnect, use **Add Arr integration**. If the verified pair does not match its saved inventory, HearAlong leaves both the connection settings and inventory unchanged. Check both URLs, library roots and keys, then choose one of these options:

- To keep the inventory, restore the original pair and save again.
- To replace it, enter the new pair's details, select **Start a fresh Radarr inventory on save** or **Start a fresh Sonarr inventory on save**, then choose **Save changes**. Editing a field clears your selection. A different pair requires a new review.

Starting fresh clears only that app's findings and scan progress. The next [enabled inventory cycle](#5-opt-in-to-companion-inventory) starts a new baseline. Media files, search history and protection against duplicate searches stay intact. Reconnecting does not authorize searches. Review [catalog sync](#6-sync-a-companion-catalog) and [scheduled searches](#7-scheduled-searches) separately after a connection change.

An imported pair is valid only for its original Arr endpoints, library roots and storage markers. Rotating an API key on that pair does not disqualify the files. Disconnecting a pair suspends its handoffs. A replacement library cannot reuse old imports just because the filenames match. Older handoffs without storage proof stay on hold. Restore the original bindings and use the collection command below to recheck the import without submitting a search. Do not clear the search journal.

To check the effective bindings from a terminal, execute the read-only preflight:

```bash
"${compose[@]}" exec -T hearalong-arr-controller \
  python /opt/hearalong/arr_topology.py /secrets/bindings.json
```

## 3. Preview candidates without enabling searches

Check up to 20 distinct targets after verifying the bindings. The preview uses only reads, does not require search opt-in, and does not update the search journal:

```bash
"${compose[@]}" exec -T hearalong-arr-controller \
  python /opt/hearalong/arr_preview.py tmdb:12345 tvdb:12345:1:2
```

The result distinguishes an ineligible primary, a title not yet added to the companion Arr, an unlisted episode, an unmonitored record, an ineligible quality profile, an import already present, and a monitored missing companion. A missing companion is a catalog observation, not approval to search: this preview does not inspect Arr queues or history and does not change monitoring or replace any separate mirroring service.

If you have an external mirroring service, leave it in place while comparing results. Before retiring a mirroring service, account for its outstanding Arr commands and any library links it owns. Never run two services that can submit searches for the same targets during a cutover.

## 4. Enable searches and request a title

Set `HEARALONG_COMPANION_SEARCH=1` and `HEARALONG_ARR_PAIR_DB=/arr-search/companion-search.sqlite` in your Compose environment. The controller and worker require the same trusted UID to share the private handoff volume; the example uses UID 1000 for both. If you change it, set both service users and grant access to their private mounts before starting. Configure one primary/companion preparation mapping per media type, corresponding exactly to the pinned roots. Keep primary and companion download staging and media mounts separate, and disable upgrades in the companion quality profile. No Arr credentials reach the preparation worker.

For manual requests in the browser or scheduled searches, also set `HEARALONG_UI_COMPANION_SEARCH=1`. Both search flags default to off. The example mounts the same private `search-requests` volume on the app and controller. It stores the request history and schedule, not Arr keys. Keep this volume and the separate `arr-search` journal across updates.

Recreate the services together. [Select your installation](administration.md#select-your-installation) again with **both** plugins, keeping the same project, environment and overrides as in step 1. For a **source checkout**:

```bash
"${compose[@]}" up -d --build "${services[@]}"
```

For **published images**, include both `--controller` and `--preparation` in the launcher selection. Verify and pull the worker and controller pins for this release before starting:

```bash
"${pinned[@]}"
```

### Request one title from Server activity

Enable [inventory](#5-opt-in-to-companion-inventory), then open **Server activity → This installation → Companion inventory and searches → View inventory findings**. On a monitored missing row, choose **Search for companion audio**, then **Confirm one search**. You do not need a schedule. Follow progress in **Search requests**, even after the title leaves Inventory findings.

The controller rechecks monitoring on both instances, including the series and episode for TV. It verifies the plugin, connections and destination before submitting. If another request is queued or being sent, wait for it to finish. Four requests from the last 24 hours still waiting for import also pause new manual requests. Check **Activity** in companion Radarr or Sonarr. The search controls update automatically.

- **Not sent:** the request expired or stopped before submission. Correct the problem, refresh findings and confirm again if still needed.
- **Delivery unconfirmed:** the controller cannot match the request to a confirmed command. Check the companion app's Activity and History. HearAlong can still collect a matching import but will not repeat the search.
- **Needs review:** check **Activity** and **History** in the companion app and review preparation in HearAlong. The controller never resends a request in review. It checks up to four review items per status pass, waiting at least five minutes between checks of the same item. A late import or manual repair can restore verified status.
- **Prepared previously, not verified now:** the earlier search remains on record. Check both files and the current connection, correct any path or import problems in Arr and refresh findings after the next check. A missing finding, stale check, replacement file, changed connection or missing receipt cannot establish current readiness. The previous request still prevents a duplicate search.

### Request from the command line

Request one already monitored missing movie by TMDB ID or one missing episode by TVDB ID, season, and episode:

```bash
"${compose[@]}" exec -T hearalong-arr-controller \
  python /opt/hearalong/companion_search.py movie 12345 --wait-for-import 120
"${compose[@]}" exec -T hearalong-arr-controller \
  python /opt/hearalong/companion_search.py episode 12345 --season 1 --episode 2 --wait-for-import 120
```

The runner records a durable reservation pinned to the two installations, their mounted roots, and the specific companion record before sending the search. It does not send it a second time after a timeout or restart. The controller periodically checks a bounded batch of outstanding reservations with read-only requests, including when Arr accepted a command but didn't return its ID. Use `--collect` for an immediate check without searching again. A changed binding is held for review; the controller never adopts it automatically.

The worker verifies identity, timing, confidence, and audio independently. A failed identity check means the worker couldn't establish a match. It does not prove which release is wrong. Review that release in Sonarr or Radarr; HearAlong does not blocklist, replace, or remove it. The manual command searches only the one specified title.

## 5. Opt in to companion inventory

In **Admin settings → Plugins → Manage Arr Automation**, open **Read-only companion inventory**. Choose one or both options, then **Save inventory options**. View results in **Server activity → This installation → Companion inventory and searches**. Neither option starts searches, adds titles, changes monitoring or writes library links. You do not need the search flags to view findings.

The controller reads saved options on its next cycle. For a controller-only installation, set either flag in your private Compose environment and recreate the controller:

```dotenv
HEARALONG_COMPANION_MONITOR=1
HEARALONG_COMPANION_BACKFILL=1
```

- **Monitor ongoing** establishes a baseline on its first complete pass and reports titles that become eligible afterward.
- **Backfill** includes existing monitored movies and episodes with an imported primary file. No list or individual approval is needed.

### How long does an inventory scan take?

The controller starts an inventory cycle every 15 minutes by default. It saves a compact title list for each pair, then checks up to 128 movies and 8 series per slice. A single background task continues the pass at roughly five-second intervals when idle. Large scans resume after a restart. Network delays and other maintenance can extend the interval. Searches and catalog changes require fresh checks against Arr, not just the saved view.

Search requests are processed independently of the inventory cycle, even without the optional connection editor.

**View inventory findings** shows each app's progress and last complete scan. If a title moved outside a verified library root, correct its folder in Arr. Other safe findings can still appear. The affected pass remains incomplete and does not remove older findings. A changed catalog needs a new pass. If one provider is unavailable or rate-limits requests, its scan backs off for at least one minute while the other pair can continue.

**Partial scan** means the controller could not verify every title. If a row says **On hold**, check the file status in both Arr apps. Correct missing or inconsistent information there. The controller retries without starting a search for the uncertain title. Other titles can still be checked. Use **Refresh findings** after the next pass to see whether the hold cleared.

Choose **View inventory findings**. If only **Monitor ongoing** is enabled, that view opens first. Use **Show findings** to switch views and the page controls to move forward or back. **Refresh findings** rereads the current page without returning to the first page or forcing a new scan.

Findings are snapshots of what Arr reported, not statements about its queue or history. They include titles not added to the companion Arr. View up to 100 findings at a time with the command below; use the last identity as `--after` for the next page:

```bash
"${compose[@]}" exec -T hearalong-arr-controller \
  python /opt/hearalong/arr_inventory.py backfill --limit 50
```

Use `ongoing` instead of `backfill` to view the ongoing results. Turning a flag off stops adding findings for that mode; existing findings can still be refreshed or removed by the other mode.

## 6. Sync a companion catalog

Use **Companion catalog sync** to mirror movies from primary Radarr or series from primary Sonarr. Choose either pair or both. Unlike read-only inventory, sync can add titles even before the primary has a file. It never requests a search, import or deletion. **Arr can still grab monitored releases through its own RSS feeds.**

1. Verify both connections and the separate library roots. Stop any other list or service mirroring the same titles. Keep the controller state volume across upgrades.
2. Set `HEARALONG_COMPANION_SYNC=1` on the app and controller in Compose. Recreate those two services with the same project, profiles and overrides. This permits setup but does not select a pair.
3. In **Admin settings → Plugins → Manage Arr Automation → Companion catalog sync**, choose **Sync new** for future additions and monitoring changes, **Backfill existing** for the current library, or both. Select the quality profile from each companion instance. New entries use its own root and profile, never the primary profile ID.
4. Choose **Save catalog sync**, review the affected pairs, then **Confirm catalog sync**. Use **Refresh sync status** to read the last controller report. This does not force a pass. Clear both choices for a pair and save to stop; this does not undo completed changes.

The first complete scan establishes the baseline. Backfill snapshots existing primary IDs when the controller sees it enabled. Ongoing sync picks up later additions, including IDs lower than the last one seen. It follows title-level monitoring on entries it added and previously matching monitored pairs. Sonarr copies season choices on creation, not individual episode overrides. Existing quality profiles and folders do not change.

The controller checks about once a minute in the standard deployment, making at most eight changes per pair in a pass. It respects companion import-list exclusions, previously unmonitored records, observed manual changes and removals. A prepared track in a mapped title folder protects the title against creation or reactivation, including a series with a prepared episode. Removing a primary title never deletes its companion.

If the connection or profile list changes, verify it and select the companion profile again. After an interrupted write, the controller checks the catalog before doing anything else for that title. If the result is uncertain, it holds the title for review instead of repeating the write. A failed check before submission is safe to try on the next sync pass. Open **Review Radarr sync issues** or **Review Sonarr sync issues** for the affected titles, their TMDB or TVDB IDs and the next steps. Use **Previous** and **Next** to move through ten issues at a time. Longer lists also offer **Go to page**. Only titles still present in the primary catalog count as active issues. Restoring a title does not erase its earlier hold. Verify the result in the companion instance, correct it manually if needed, then check after the next pass. Do not erase the controller journal to force a retry.

## 7. Scheduled searches

Automatic companion searches and search backfill are off by default. The owner configures the connections and inventory. Any administrator can set the shared schedule in **Admin settings** and control runs from **Server activity**. Once you confirm a schedule, the first run can start as soon as the allowed hours and safety checks permit. The controller checks about once a minute. It does not replay missed runs after downtime.

1. Verify the [connections](#2-create-and-verify-the-bindings), turn on [both search flags](#4-enable-searches-and-request-a-title) and enable Arr Automation. Use one matching preparation mapping per selected app. The default mapping is for movies. For TV, configure a series mapping, as in the [split-library example](../examples/docker/README.md#separate-movie-and-tv-libraries).
2. Choose [inventory](#5-opt-in-to-companion-inventory) coverage. **Monitor ongoing** finds new titles after the first scan. Searching existing titles requires **Backfill** in inventory **and** **Include existing library titles** in the schedule. **Backfill existing** in catalog sync does not authorize searches.
3. Open **Admin settings → Plugins**. The owner chooses **Manage Arr Automation → Scheduled searches**. Other administrators see **Scheduled searches** directly. Select **Enable scheduled searches**, then companion Radarr for movies, companion Sonarr for episodes, or both. Only monitored titles already present in the companion catalog can qualify.
4. Set **Hours between runs** (default 6). Open **Run window** to restrict when searches can start. Equal start and end hours allow any time. For overnight searches, set **Start hour (UTC)** to 22:00 and **End hour (UTC)** to 06:00, for example. This stops new requests at 06:00 UTC.
5. Review **Search limits**, **Download safeguards** and **Retries**. Each section summarizes your choices, including unsaved edits. See [search limits and retries](#search-limits-and-retries) for what each limit counts. Choose **Save scheduled searches**, review the scope and select **Confirm scheduled searches**. No further confirmation is needed for each title.

**Prioritize new titles** is on by default. It puts recent ongoing findings first. Turn it off to start with the oldest findings. Movie and episode slots alternate when both have candidates.

### Run now, pause and resume

Open **Server activity → This installation → Scheduled searches**. **Refresh search schedule** reads the latest report, including the next run, daily allowance used, waiting imports and last run. **Preview next run** shows up to 20 candidates without starting a search. This is an inventory snapshot. The controller checks monitoring, existing files, prepared audio, queues and recent grabs again before sending a command.

- **Run now → Confirm run** requests one run without waiting for the interval. All other limits still apply. The request expires if the run cannot start within 10 minutes. A pending request is not a download.
- **Pause searches** stops further scheduled requests and clears a pending run. It survives restarts and settings edits. While paused, refresh the schedule after the next controller check to preview eligible titles without sending a search. **Resume searches** allows the next eligible run.
- To disable the schedule, clear **Enable scheduled searches** in the plugin settings, save and confirm. Enabling it again requires a fresh confirmation. A changed Arr connection also requires review and a new save.

Stopping scheduled searches does not cancel commands already sent, stop imports, disable manual searches or prevent Arr's own RSS downloads.

### Search limits and retries

| Setting | Default | What it limits |
| --- | --- | --- |
| Movies / episodes per run | 5 / 10 | Separate limits for Radarr and Sonarr. |
| Searches per day, both apps | 50 | Shared scheduled attempts, including **Run now**. Resets at midnight UTC, not on pause or restart. |
| Concurrent companion downloads | 3 | Stops new scheduled requests when active companion queue entries plus pending imports reach this number. |
| Minimum free space (GB) | 50 | Required on each selected companion library's storage. |
| Days before retrying | 7 | Cooldown from the previous scheduled attempt. |
| Attempts per title | 4 | Includes the initial attempt. An episode is one title. |

**Attempts per title** survives restarts. If Arr already acknowledged a scheduled command, HearAlong restores the command ID only when its private record matches that exact attempt, title and connection. An uncertain delivery stays protected against resubmission. Check Arr history rather than clearing the journal.

The controller sends at most one search command per minute across scheduled and manual browser requests. The download threshold is conservative: it counts all configured companion queues, and a pending import can count even if already in a queue. It cannot cap actual downloads. Four pending imports or four requests preparing audio also stop new scheduled submissions.

**No match** permits a later scheduled retry only if Arr confirms the exact search completed successfully with zero downloads and there is no conflicting file, queue entry, grab or prepared track. A timeout, missing command record, failed import or uncertain result is not a confirmed miss. Check [troubleshooting](troubleshooting.md#arr-search-does-not-start-or-finish) before taking action.

## 8. Transfer an existing library overlay (optional)

Inventory does not require a writable overlay. If you already maintain a dedicated symlink-based overlay, preview its planned links from the controller:

```bash
"${compose[@]}" exec -T hearalong-arr-controller \
  python /opt/hearalong/library_links.py
```

Keep the original read-only overlay at `/overlay`. For managed links, mount the exact same dedicated directory at `/managed-overlay` with write access **only** for the controller, verify the primary and companion media mounts remain read-only, and set `HEARALONG_MANAGE_LIBRARY_LINKS=1` on the controller. Use one movie and one series mapping with distinct overlay folders. The canonical target paths must be valid in the media server's namespace. The controller adopts links already matching the plan, updates only an owned link whose old target still matches, and never replaces ordinary files or follows link directories. It does not prune stale links or write to source media.

Stop the previous link writer before enabling the new writer. Check the next controller cycle for conflicts before removing the previous service. Inventory and links do not mirror monitoring. Use catalog sync separately if needed.

## 9. Review the result

A search command reports that Arr accepted the request, not that it downloaded a release. If no import arrives, check the companion instance's history, monitoring, quality profile, indexer and download client. Do not delete the search journal or repeat the request to work around an uncertain outcome. If an imported pair fails preparation, review it in HearAlong; work on any release replacement in the owning Arr app.

See [media preparation](media-automation.md) for review states and [troubleshooting](troubleshooting.md#arr-search-does-not-start-or-finish) for recovery.
