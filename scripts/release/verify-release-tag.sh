#!/usr/bin/env bash
set -euo pipefail

: "${EXPECTED_VERSION:?release version is required}"
: "${GITHUB_SHA:?source commit is required}"
[[ "$EXPECTED_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$ && "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ ]] || exit 1
ref="refs/tags/v${EXPECTED_VERSION}^{}"
# A peeled ref exists only for an annotated (or signed) tag.
actual=$(git ls-remote --exit-code origin "$ref") || actual=""
if [[ "$actual" != "$GITHUB_SHA"$'\t'"$ref" ]]; then
  printf 'The published source must have an annotated v%s tag at the selected commit.\n' "$EXPECTED_VERSION" >&2
  exit 1
fi
