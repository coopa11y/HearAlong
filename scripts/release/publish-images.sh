#!/usr/bin/env bash
set -euo pipefail

: "${EXPECTED_VERSION:?release version is required}"
: "${GITHUB_SHA:?source commit is required}"
: "${APP:?app image package is required}"
: "${WORKER:?worker image package is required}"
: "${CONTROLLER:?controller image package is required}"
EXPECTED_REVISION="$GITHUB_SHA" node scripts/release/image-release.mjs hearalong:test hearalong-worker:test hearalong-controller:test
tag="v${EXPECTED_VERSION}-build-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"

publish() {
  local image="$1" target="$2" output digest
  docker tag "$image" "$target" || return
  output="$(docker push "$target")" || return
  printf '%s\n' "$output" >&2
  digest="$(awk '$2 == "digest:" { print $3 }' <<<"$output")"
  if [[ ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    printf 'Missing or ambiguous digest for %s\n' "$target" >&2
    return 1
  fi
  printf '%s@%s\n' "${target%:*}" "$digest"
}

app_ref="$(publish hearalong:test "$APP:$tag")"
controller_ref="$(publish hearalong-controller:test "$CONTROLLER:$tag")"
worker_ref="$(publish hearalong-worker:test "$WORKER:$tag")"

node --input-type=module - "$app_ref" "$worker_ref" "$controller_ref" >image-pins.json <<'NODE'
import { readFileSync } from "node:fs";

const [app, worker, controller] = process.argv.slice(2);
const { GITHUB_SHA: commit, EXPECTED_VERSION: version } = process.env;
const engineOriginCommit = readFileSync("ops/preparation/engine-revision.txt", "utf8").trim();
console.log(JSON.stringify({ commit, version, app: { image: app, version },
  controller: { image: controller, version }, worker: { image: worker, version, engineOriginCommit },
}, null, 2));
NODE

{
  printf '### Tested GHCR image pins\n\n'
  # These are literal Markdown code spans, not shell commands.
  # shellcheck disable=SC2016
  printf 'Version: `%s` · Commit: `%s`\n\n' "$EXPECTED_VERSION" "$GITHUB_SHA"
  # shellcheck disable=SC2016
  printf -- '- Application: `%s`\n- Worker: `%s`\n- Controller: `%s`\n' "$app_ref" "$worker_ref" "$controller_ref"
} >>"$GITHUB_STEP_SUMMARY"
