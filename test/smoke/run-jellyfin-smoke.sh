#!/usr/bin/env bash
# Run only against project-owned disposable content, volumes, and DNS aliases.
set -euo pipefail
export MSYS_NO_PATHCONV=1
image=${1:-hearalong:test}
provider='ghcr.io/jellyfin/jellyfin@sha256:7da5184caa38c553f219f6772476540081f392a68049e2b68c923f6daf877f8e'
name="hearalong-jellyfin-smoke-$(node -p 'require("node:crypto").randomBytes(5).toString("hex")')"
network="$name-network"
media="$name-media"
config="$name-config"
decoder="$name-decoder-socket"
jelly="$name-provider-config"
evidence="$name-evidence"
label="io.hearalong.fixture=$name"
smoke_source="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/jellyfin-smoke.mjs"
if command -v cygpath >/dev/null; then
  smoke_source="$(cygpath -m "$smoke_source")"
fi

cleanup() {
  local result=$?
  for part in app provider decoder; do
    local container="$name-$part"
    if [[ "$(docker inspect --format '{{index .Config.Labels "io.hearalong.fixture"}}' "$container" 2>/dev/null || true)" == "$name" ]]; then
      if (( result != 0 )); then
        docker inspect --format '{{.Name}}: {{.State.Status}} (exit {{.State.ExitCode}}) {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$container" >&2 || true
        docker logs --tail 35 "$container" >&2 || true
      fi
      docker rm -f "$container" >/dev/null || true
    fi
  done
  for volume in "$media" "$config" "$decoder" "$jelly" "$evidence"; do
    if [[ "$(docker volume inspect --format '{{index .Labels "io.hearalong.fixture"}}' "$volume" 2>/dev/null || true)" == "$name" ]]; then
      docker volume rm "$volume" >/dev/null || true
    fi
  done
  if [[ "$(docker network inspect --format '{{index .Labels "io.hearalong.fixture"}}' "$network" 2>/dev/null || true)" == "$name" ]]; then
    docker network rm "$network" >/dev/null || true
  fi
}
trap cleanup EXIT
docker image inspect "$image" >/dev/null
docker pull --platform linux/amd64 "$provider" >/dev/null
docker network create --internal --label "$label" "$network" >/dev/null
for volume in "$media" "$config" "$decoder" "$jelly" "$evidence"; do docker volume create --label "$label" "$volume" >/dev/null; done
docker run --rm --network none --user 0:0 -v "$media:/fixture-media" --entrypoint ffmpeg "$image" -v error \
  -f lavfi -i 'color=s=160x120:r=5' -f lavfi -i 'sine=frequency=220:sample_rate=48000' \
  -f lavfi -i 'sine=frequency=440:sample_rate=48000' -t 30 -map 0:v -map 1:a -map 2:a -c:v libx264 -c:a aac \
  -metadata:s:a:0 language=eng -metadata:s:a:1 language=eng -metadata:s:a:1 'title=English Audio Description' \
  -disposition:a:1 visual_impaired '/fixture-media/Fixture Movie.mkv'
docker run -d --name "$name-provider" --label "$label" --network "$network" --network-alias jellyfin-fixture \
  -v "$jelly:/config" -v "$media:/fixture-media:ro" "$provider" >/dev/null
docker run -d --name "$name-decoder" --label "$label" --network none \
  -e HEARALONG_DECODER_SOCKET=/decoder/hearalong.sock -e HEARALONG_DECODER_INPUT_ROOTS=/media \
  -v "$decoder:/decoder" -v "$media:/media:ro" "$image" node dist/media-decoder.js >/dev/null
docker run -d --name "$name-app" --label "$label" --network "$network" --network-alias hearalong-smoke-app \
  -e HEARALONG_DECODER_SOCKET=/decoder/hearalong.sock -e HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS=http://jellyfin-fixture:8096 \
  -v "$decoder:/decoder:ro" -v "$media:/media:ro" -v "$config:/config" "$image" >/dev/null
run_phase() {
  docker run --rm --network "$network" --user 0:0 -v "$config:/smoke-config:ro" -v "$evidence:/evidence" \
    --mount "type=bind,src=$smoke_source,dst=/smoke.mjs,readonly" \
    -e HEARALONG_FIXTURE_CLAIM_FILE=/smoke-config/setup-code --entrypoint node "$image" /smoke.mjs "$1"
}
run_phase fresh
docker restart "$name-app" >/dev/null
run_phase resume
