# Open-source references

HearAlong is an independent implementation. The following projects informed its architecture:

- [Emby Watch Party](https://github.com/Oratorian/emby-watchparty), MIT: Emby/Jellyfin session handling, per-listener media choices and drift-correction concepts.
- [sync.audio](https://github.com/tayyabahmadq/sync.audio), MIT: listener clock, jitter and correction concepts.
- [ADSync](https://github.com/JohnnyTheCoder1/ADSync), MIT: original engine source for alternate-audio alignment. The modified [HearAlong Companion Engine](vendor/companion-engine/UPSTREAM.md) is bundled in this repository and built locally from it. The image includes the original MIT license and copyright notice at `/licenses/Companion-Engine-LICENSE`.
- [libsndfile](https://github.com/libsndfile/libsndfile), LGPL-2.1-or-later: waveform I/O for the worker. The build uses the upstream source revision pinned in [build-libsndfile.sh](ops/preparation/build-libsndfile.sh). The worker carries the license and source revision under `/licenses/libsndfile/`.
- [MiniSearch](https://github.com/lucaong/minisearch), MIT: local full-text search in the Wiki. The built Wiki includes the license as `MiniSearch-LICENSE.txt`.
- [DescribeAT](https://github.com/ShazaCin/describeat-app-public), AGPL-3.0: accessibility-first PWA and acoustic-fingerprint workflow concepts. No DescribeAT code is included.
- [Ear Peace](https://github.com/sircharlo/ear-peace): acoustic matching and accessible control concepts. No code is included because the repository did not expose a license when reviewed.
- [HLS.js](https://github.com/video-dev/hls.js), Apache-2.0: dynamically loaded for segmented companion playback in browsers without native HLS.
- [TanStack Query](https://github.com/TanStack/query), MIT: loads profiles and folders in the media-server Settings dialog. The React Query and Query Core notice is included in the app image.

HearAlong's own application and worker integration code are licensed under [GPL-3.0-only](LICENSE). The app and worker images include this license and attribution under `/licenses/hearalong/`. Runtime dependencies retain their own licenses and notices. Production images do not include library media or companion tracks.

The source tree and engine test image include a [speech fixture](vendor/companion-engine/tests/fixtures/README.md) derived from [Kathleen's CMU Arctic recordings](https://github.com/rhasspy/dataset-voice-kathleen/tree/c51cb971036a127359b43c621f26ca5081eab13e) (CC0 1.0). It is used only for timing checks.
