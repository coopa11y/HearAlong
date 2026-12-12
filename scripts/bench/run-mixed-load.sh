#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 ]]; then
  echo "Usage: bash scripts/bench/run-mixed-load.sh APP_IMAGE WORKER_IMAGE SCRATCH_PARENT" >&2
  exit 2
fi
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
fixtures=$(cd -- "$scripts/../../test/fixtures/emby" && pwd)
worker_script=${WORKER_SCRIPT:-"$scripts/mixed_load_worker.py"}
[[ -f "$worker_script" && -d "$3" ]]
lab=$(mktemp -d "$3/hearalong-mixed.XXXXXX")
run=${lab##*.}
app=hearalong-mixed-app-$run
worker=hearalong-mixed-worker-$run
volume=hearalong-mixed-scratch-$run
label="io.hearalong.benchmark=$run"
mapping='[{"overlayPath":"/bench/overlay","normalPath":"/bench/media","canonicalPath":"/bench/media","companionCanonicalPath":"/bench/ad","companionPath":"/bench/ad","outputGroup":"Fixture","mediaType":"movie"}]'

if command -v cygpath >/dev/null; then
  export MSYS_NO_PATHCONV=1
  scripts=$(cygpath -am "$scripts")
  fixtures=$(cygpath -am "$fixtures")
  worker_script=$(cygpath -am "$worker_script")
fi

cleanup() {
  for name in "$app" "$worker"; do
    if [[ "$(docker inspect -f '{{index .Config.Labels "io.hearalong.benchmark"}}' "$name" 2>/dev/null || true)" == "$run" ]]; then
      docker stop -t 2 "$name" >/dev/null 2>&1 || true
      docker logs "$name" > "$lab/$name.log" 2>&1 || true
      if [[ "$name" == "$app" ]]; then
        for log in app.log decoder.log fixture.log; do
          docker cp "$name:/bench/$log" "$lab/$log" >/dev/null 2>&1 || true
        done
      fi
      docker rm "$name" >/dev/null 2>&1 || true
    fi
  done
  if [[ "$(docker volume inspect -f '{{index .Labels "io.hearalong.benchmark"}}' "$volume" 2>/dev/null || true)" == "$run" ]]; then
    docker volume rm "$volume" >/dev/null || true
  fi
}
trap cleanup EXIT
echo "Mixed-load evidence: $lab"
docker volume create --label "$label" "$volume" >/dev/null
bench_mount="type=volume,source=$volume,target=/bench"
docker run --rm --network none --user 0:0 --mount "$bench_mount" --entrypoint sh "$2" -ec '
  mkdir -p /bench/state /bench/output /bench/work
  chown 1000:1000 /bench /bench/state /bench/output /bench/work
'
docker run -d --name "$worker" --label "$label" --network none --user 1000:1000 --memory=4000000000 --cpus=4 --entrypoint python \
  -e HEARALONG_PREPARATION_THREADS=4 -e HEARALONG_PREPARATION_WORK_DIR=/bench/work -e HEARALONG_MAX_PREPARATIONS_PER_CYCLE=1 \
  -e HEARALONG_PREPARE_ONLY=1 -e HEARALONG_LOAD_FIXTURE_SECONDS \
  -e HEARALONG_ENABLE_AUTO_WARP=0 -e "HEARALONG_PREPARATION_MAPPINGS=$mapping" \
  --mount "type=bind,source=$worker_script,target=/lab/worker.py,readonly" --mount "$bench_mount" \
  --mount "type=volume,source=$volume,target=/state,volume-subpath=state" \
  --mount "type=volume,source=$volume,target=/output,volume-subpath=output" \
  "$2" /lab/worker.py >/dev/null
docker exec "$worker" sh -ec '
  i=0
  until test -f /bench/worker-ready; do
    i=$((i + 1))
    test "$i" -le 600
    sleep 1
  done
' || exit 3
docker run -d --name "$app" --label "$label" --network none --user 1000:1000 --memory=2000000000 --cpus=2 --no-healthcheck \
  --entrypoint node -e HEARALONG_LOAD_ROWS -e HEARALONG_LOAD_CLIENTS -e HEARALONG_LOAD_SECONDS -e HEARALONG_LOAD_CHANGES \
  --mount "type=bind,source=$scripts,target=/lab/scripts/bench,readonly" \
  --mount "type=bind,source=$fixtures,target=/lab/test/fixtures/emby,readonly" --mount "$bench_mount" \
  "$1" /lab/scripts/bench/mixed-load.mjs >/dev/null
app_result=$(docker wait "$app")
[[ $app_result == 0 ]] || exit 4
worker_result=$(docker wait "$worker")
[[ $worker_result == 0 ]] || exit 5
for name in "$app" "$worker"; do
  docker inspect -f '{{.Name}} memoryLimit={{.HostConfig.Memory}} oomKilled={{.State.OOMKilled}}' "$name"
  [[ $(docker inspect -f '{{.State.OOMKilled}}' "$name") == false ]] || exit 6
done
for report in mixed-result worker-result; do
  docker run --rm --network none --user 1000:1000 --mount "$bench_mount,readonly" \
    --entrypoint cat "$2" "/bench/$report.json" | tee "$lab/$report.json"
  printf '\n'
done
