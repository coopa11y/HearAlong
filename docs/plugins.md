# Optional plugins

HearAlong plays embedded and already-synchronized tracks without installing any plugins. **Media servers** is where you configure Emby, Jellyfin, and Plex. **Plugins** is where the HearAlong owner manages optional background work.

| Plugin | What it does | What enabling it does not do |
| --- | --- | --- |
| Companion Preparation | Aligns alternate audio from a separate file, verifies it, and publishes an audio-only companion. | Replace either source or search for a release. |
| Arr Automation | Connects Radarr and Sonarr for inventory, [catalog sync](arr-integration.md#6-sync-a-companion-catalog), manual or [scheduled searches](arr-integration.md#7-scheduled-searches) and import handoffs. | Opt you into catalog writes, backfill or searches, or download media directly. |

## Install and enable

1. Use the [Compose example](../compose.example.yaml) and [quick start](getting-started.md) to start HearAlong. The main app and decoder start without either plugin.
2. [Select your installation](administration.md#select-your-installation) with the plugin profiles and existing overrides. For **published images**, [verify and pull the pins](../examples/docker/README.md#run-pinned-images) and run `"${pinned[@]}"` with all installed plugins selected. For a **source checkout only**, run the relevant line below:

   ```bash
   "${compose[@]}" up -d --build preparation-worker
   "${compose[@]}" up -d --build hearalong-arr-controller
   ```

3. Open **Admin settings → Plugins** as the owner. Choose **Refresh plugin status** if the plugin hasn't appeared under **Installed plugins** yet. **Connected** means the service is running and has read this installation's policy; **Enabled** gives it permission to start new work. Both plugins start disabled in a new installation.
4. Choose **Manage** on the plugin's row. The **On/Off** switch changes the plugin immediately. Before turning Arr Automation back on, review saved catalog sync and scheduled searches, which may resume. Configure [preparation rules](companion-preparation.md) or [Radarr and Sonarr](arr-integration.md). Checkboxes edit a draft. Collapsing a section keeps the draft. Save each edited section before choosing **Done**. Done closes the dialog without saving. If a worker update is pending, the local save succeeded. Check the worker and allow HearAlong to retry before relying on the new rules. Enabling the plugin does not change separately configured search or inventory options. Install or remove services in Compose, not in the dialog.

Before turning Arr Automation back on, review **Companion catalog sync** and **Scheduled searches**. Previously enabled work can resume immediately. A paused schedule stays paused.

Administrators who are not the owner see only **Scheduled searches** under **Admin settings → Plugins**. They can edit the shared search schedule without access to plugin management. The owner sets up the connections and inventory.

The **Support** column uses the main app's trusted deployment settings. The example Compose file declares the bundled services official with `HEARALONG_OFFICIAL_PLUGINS=preparation,arr`. If you replace a bundled service with a community or custom image, remove its capability from that setting (use an empty value when replacing both). A plugin ID alone does not prove who supplied the image. Without a matching deployment designation and built-in ID, an installed plugin is labeled **Community / custom**.

If a plugin isn't in **Installed plugins**, check **Add plugins** for Compose service names, or **Needs attention** for an incompatible or previously enabled service. **Offline** means a matching heartbeat expired; the plugin stays in the table. **Incompatible** usually means a mismatched release, wrong policy volume, or bad heartbeat. Check that the app and plugin images are from the same build and mount the same policy volume. **Plugin policy is unavailable** means the app cannot read its own policy. Restore the file or fix mount permissions and restart the app. Invalid policy is left unchanged and no plugin work is authorized. You can disable an offline plugin when the policy is available. Disabling prevents new work; work already sent to a service may finish. Verified audio remains available.

## Developing a compatible plugin

See the [plugin development guide](development/plugins.md) for supported capabilities, the policy and heartbeat formats, isolation rules, and acceptance tests.
