#!/bin/sh
set -eu
# Includes the CVE-2026-109828 fix (1ccd2a18) and subsequent parser fixes.
revision=396a715daeae7316f047ee220b364ab983b66df4
work=$(mktemp -d)
git init -q "$work"
git -C "$work" fetch --quiet --depth 1 https://github.com/libsndfile/libsndfile.git "$revision"
git -C "$work" checkout -q --detach FETCH_HEAD
test "$(git -C "$work" rev-parse HEAD)" = "$revision"
# ADSync uses WAV for feature analysis and lossless FLAC for warp rendering.
# Preserve the Xiph codecs for the internal cache; disable MPEG and extras.
cmake -S "$work" -B "$work/build" -DBUILD_SHARED_LIBS=ON \
    -DCMAKE_BUILD_TYPE=Release -DENABLE_EXTERNAL_LIBS=ON -DENABLE_MPEG=OFF \
    -DBUILD_PROGRAMS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_TESTING=OFF
cmake --build "$work/build" --parallel 4
install -d -m 0755 /out/sndfile
install -m 0755 "$work/build/libsndfile.so" /out/sndfile/libsndfile.so
install -m 0644 "$work/COPYING" /out/sndfile/COPYING
printf '%s\n' "$revision" > /out/sndfile/REVISION
