# Companion audio preparation

In **Server activity**, choose **View preparation issues**. The total includes every item, with 25 per page. Use **Previous**, **Next** or, on long lists, **Go to page**. If a prepared track is damaged, choose **Retry preparation**. If the source files are missing, restore them and let the worker scan again before retrying. Briefly disconnecting a share does not reset the automatic retry limit for unchanged files.

The optional preparation worker aligns an alternate soundtrack to the primary video, verifies the match, and publishes only the audio. It works with regular audio or audio description in any supported language. It can prepare tracks without internet access when both source files are mounted locally. Media servers and any optional acquisition tools have their own network requirements. The worker does not replace either input or request a different release when alignment fails.

Preparation accepts any three-letter language code, provided the source track is tagged. Look up common codes in the [Library of Congress language code list](https://www.loc.gov/standards/iso639-2/php/English_list.php) and use its ISO 639-2 column. Browse and the worker use one checked-in [language alias table](../packages/shared/src/language-aliases.json) so matching does not drift across browsers and runtimes. Run `node scripts/generate-language-aliases.mjs --check` to verify the table format. Run it with `--check-runtime` in the production Node image to compare with its ICU data, or with no flags in that image to print a replacement for review. The app and worker run [the same language cases](../ops/preparation/language_contract_cases.json). Unknown codes are matched literally; untagged streams are not guessed.

Under **Admin settings → Plugins → Manage Companion Preparation → Preparation settings**, **Minimum confidence** sets the alignment score required to accept a prepared track (0.70–1.00, default 0.90). Raising it may keep more prepared tracks out of playback; lowering it allows weaker matches but does not bypass the other sync checks. The bundled worker uses CPU, independently of your media server's hardware transcoding settings.

Under **Companion Preparation → Advanced ending rules**, the owner can use **Edit global ending rule** or set a per-title override. Type part of the name in **Search prepared titles** to filter verified tracks, review items and existing overrides. Use **Previous titles** and **Next titles** to move through 25 results at a time. Choose a **Media title**, then **Edit title ending rule**. To remove the override, choose **Use the global default** and save.

The worker rebuilds the title list from verified receipts after each complete scan. Keep the entire preparation state folder shared read-only with the app, including `ending-titles.sqlite`. If the list is incomplete after an upgrade, check the state mount and permissions, wait for the next scan, then reopen the section. Existing overrides are stored separately from this index.

HearAlong can use embedded tracks without the preparation worker. [Install and enable the plugin](plugins.md) when you want scheduled preparation. The optional `media-preparation` profile also adds manual commands through `preparation-tools`.

The preparation service schedules jobs and invokes `hearalong-companion` for alignment and rendering. The CLI is also useful for manual checks; it does not start the background service or submit a search.

By default, `preparation-worker` waits 15 minutes between passes. It discovers pairs from matching relative paths, configured overlays, or verified Arr import handoffs. Path layouts come from `HEARALONG_PREPARATION_MAPPINGS`. A changed source invalidates the remembered pair signature. A private control volume lets the app queue preparation retries without access to the Docker socket.

When customizing the Compose file, share [the same mapping](reference/configuration.md#path-mapping-environment-variables) across HearAlong, preparation tools, the worker and the Arr controller. An empty or invalid explicit mapping stops startup instead of scanning default locations. If the services disagree on a field or the [prepared-audio volume is full](prepared-audio-storage.md#capacity-and-recovery), check **Admin settings → Diagnostics** before retrying.

A preparation retry asks the networkless worker to process the pair again and does not submit a search. The [optional Arr controller](arr-integration.md) is separate.

```sh
# Show the installed command and engine version.
docker compose -f compose.example.yaml --profile media-preparation run --rm preparation-tools --version

# Show detected resources without processing media.
docker compose -f compose.example.yaml --profile media-preparation run --rm preparation-tools

# Analyze a candidate pair without producing output.
docker compose -f compose.example.yaml --profile media-preparation run --rm preparation-tools analyze \
  "/media/Movie (2026)/Movie.mkv" \
  "/media-companion/Movie (2026)/Movie.mkv" \
  --report /output/movie.report.json --device cpu
```

## Engine and development

The worker builds the MIT-licensed [HearAlong Companion Engine](../vendor/companion-engine/UPSTREAM.md) from this checkout. It uses the engine for signal processing and audio rendering. The worker owns discovery, track selection, verification, publication, and retries. The controller does not install the engine. See [Attribution](../ATTRIBUTION.md) for original notices and [the import reference](../ops/preparation/engine-revision.txt) for source provenance.

Build with `docker build -f ops/preparation/Dockerfile -t hearalong-worker:test .`. The worker and Arr controller use CPython 3.15. Engine changes are reviewed in this repository. Keep the engine distribution version, worker [Dockerfile](../ops/preparation/Dockerfile), and hash-locked [runtime](../ops/preparation/wheels-linux-amd64-cp315.lock), [build](../ops/preparation/build-wheels-linux-amd64-cp315.lock) and [test](../ops/preparation/test-wheels-linux-amd64-cp315.lock) dependencies in sync.

The worker ships without build tools, test tools or optional debugging charts. Audio processing and JSON reports do not require plotting libraries. A developer using the engine’s debug mode without the optional plotting packages still gets audio and data files, but no PNG charts.

The engine timing harness generates WAV data, applies precisely known cuts and measures the reported time map. No movie, television, music or third-party sample audio is downloaded or committed. Run it from a source checkout; the worker image does not ship development tools.

```sh
docker run --rm --network none \
  --mount "type=bind,source=$(pwd)/vendor/companion-engine/tools,target=/engine-checks/tools,readonly" \
  --entrypoint python hearalong-worker:test \
  /engine-checks/tools/timing_edge_harness.py --workdir /tmp/synthetic --device cpu
```

The regression gate covers a 0.75-second middle cut and a 10-second terminal cut. It verifies content identity, recovered timing points, and maximum error. Generated WAV files are temporary and must not be committed.

To compare standard-track rendering with the former extra file copy, run the optional synthetic 90-minute 5.1 benchmark in the worker image. Allow at least 2 GiB of disposable disk space. It checks the encoded audio digest, layout, timing, title, language and description flag. The timing and peak child-process RSS measurements cover rendering, not analysis or host-wide memory.

```sh
docker run --rm --network none --memory 4g --entrypoint python \
  --mount "type=bind,source=$(pwd)/scripts/bench/standard_track.py,target=/standard_track.py,readonly" \
  hearalong-worker:test /standard_track.py
```

Preparation jobs follow this order:

1. Discover a primary and companion pair without changing either source.
2. Run analysis and store its content hashes, confidence, warnings and revision.
3. Keep uncertain or mismatched pairs in `review-required` state.
4. Render only the companion audio from the verified timing map into local staging.
5. Verify the aligned audio output, including its channel layout and duration.
6. Publish the verified files and atomically swap the ready receipt. Neither source nor any overlay link is changed.

The [orchestration](../ops/preparation/prepare.py), [evidence validation](../ops/preparation/alignment_validation.py), and [publication](../ops/preparation/aligned_artifacts.py) are separate modules. Automatic warp is off by default. Unresolved mismatches go to review, and the last verified output is preserved if a replacement attempt fails against the same primary file.

The terminal-surplus policy permits unmatched material only after the complete primary playback timeline has been verified. It caps the prepared companion to the primary duration without replacing either source. Internal gaps or unresolved identity mismatches remain review-required.

## Performance and safe rollout

Keep the persistent analysis cache if disk space allows; a retry can reuse decoded audio and extracted features when the source files and settings are unchanged. Cached analysis does not bypass verification or publication checks.

**Optional local recovery:** Set `HEARALONG_AUTO_RETRY_PREPARATION=1` in the Compose environment and recreate the preparation worker to enable self-healing. This works with already-imported Radarr/Sonarr files and with manually managed files. It retries classified temporary I/O errors and timeouts on the same files, at most twice: first after at least 15 minutes, then after at least an hour. The worker starts at most one automatic retry per scan and journals attempts before it starts, so recreating the container with the same state volume does not reset the budget. It does not retry identity mismatches, lower confidence thresholds, enable warp, change Arr monitoring or blocklists, or request a replacement. A failed retry preserves the last verified track when it still matches the primary file.

A generated 90-minute 5.1 Warp test with a known edit and clock drift peaked at 2.08 GiB in isolated containers under a 4 GB cap. Analysis took about 5 minutes 33 seconds and rendering about 7 minutes 44 seconds on the test host. Non-offset rendering uses disk-backed scratch space in addition to RAM. These are fixture results, not timing guarantees for other titles or hardware.

Keep automatic Warp off until you verify a manual full-length job while the target host is serving playback. The worker uses AAC by default and reuses verified audio when its source files and preparation settings still match.
