# Develop a compatible plugin

A plugin is an operator-installed service container. HearAlong supports one implementation of each built-in capability, `preparation` and `arr`. A replacement uses the existing capability's Settings panel and data contracts; it does not add routes, tabs, packages, or new capability names. The host operator decides which container to trust. HearAlong does not have the Docker socket or execute code from those containers.

## Follow the control contract

1. Mount the same app-owned **policy volume** read-only and set `HEARALONG_PLUGIN_POLICY_PATH` to the mounted `plugins.json`. The app is its only writer; permissions must let the runtime read it. The stock Compose file uses supplemental group 1000 for preparation when its media UID/GID is different.
2. Read a regular JSON file (maximum 4096 bytes). In managed mode, an unreadable, invalid, or missing file means no permission to start work. Read the file again before starting a job or submitting an external action. A change in permission does not undo a request already sent. Without the environment variable, only an explicitly Compose-managed deployment may run without this file.
3. Publish `plugin-heartbeat.json` atomically beside the capability's state file. Keep publishing while disabled so the app can discover the service before approval. Do not publish from one-shot tasks. Use a regular UTF-8 JSON file no larger than 4096 bytes. Make it readable by the app, and mount that state directory read-only in the app. Never include paths, credentials, or other private data in the heartbeat.

Example policy, written by HearAlong:

Use strict UTF-8 JSON without a byte-order mark. Both the app and stock plugins validate it against the same versioned schema in `packages/shared/src/plugin-policy.schema.json`.

```json
{"version":1,"installationId":"0123456789abcdef0123456789abcdef","enabled":{"preparation":false,"arr":false}}
```

Example heartbeat, written by the plugin:

```json
{"version":1,"capability":"preparation","id":"example.preparation","timestamp":0,"policyMode":"managed","installationId":"0123456789abcdef0123456789abcdef"}
```

Use the current Unix time in milliseconds, a capability of `preparation` or `arr`, and an ID matching `[a-z][a-z0-9.-]{0,63}`. Copy `installationId` from the policy actually read; never generate it in a plugin. Report `unavailable` with a null ID when the policy is configured but unreadable or invalid; report `compose` with a null ID only for an externally managed deployment. The bundled plugins refresh every five seconds; the app rejects a heartbeat more than 25 seconds from the app's clock. Managed mode requires both a fresh heartbeat from the same installation and explicit approval before dependent API requests can start. The observation is a mount and liveness check, not authentication or a guarantee that a healthy service follows policy.

## Keep the capability isolated

- **Preparation:** Follow the [audio and receipt handoff](../companion-preparation.md) and [configuration reference](../reference/configuration.md). Mount source media read-only, keep the service off the network, and publish audio and verified receipts without modifying originals. Do not receive Arr credentials.
- **Arr:** Follow the [connection, journal, and import handoff contract](../arr-integration.md). Keep active credentials on a controller-only volume. Do not give the web app or preparation worker access to it. Approval to run the plugin is not approval for new catalog sync, search or inventory permissions. Preserve explicit revocation and check it before dispatch.

Use the [shipped Compose file](../../compose.example.yaml) for the reference mounts. States must be separate per capability and per installation. The bundled app/decoder, worker, and controller release under [one version and source commit](releases.md#deploy-images-built-by-github-actions); use a matching set when testing replacements.

## Verify before sharing

Run `node test/smoke/smoke-plugin-images.mjs` with the three locally built `:test` images, or set `HEARALONG_SMOKE_APP`, `HEARALONG_SMOKE_WORKER`, and `HEARALONG_SMOKE_CONTROLLER` to alternate local image references. The disposable Compose run checks an app with no plugins, a mis-mounted controller, independent opt-in, a preparation preference written to shared policy, restart persistence, disable, and stale-heartbeat rejection. It uses no real credentials, providers, or media. CI runs the same smoke test on its release candidates.

Run the [unit and accessibility checks](testing-and-accessibility.md) for areas you edit. Test the capability-specific handoff with generated content or stubbed Arr responses before sharing a replacement. The lifecycle smoke test does not exercise real downloads or prove a replacement's alignment quality.
