# Engine provenance

The HearAlong Companion Engine is derived from [ADSync by Anilo](https://github.com/JohnnyTheCoder1/ADSync), with the downstream changes in commit `067d06d4259ebea98b8715bb2a54e23067623a4f` of the [former downstream fork](https://github.com/coopa11y/ADSync). The source includes lower-memory analysis, audio-only rendering, and timing-harness improvements. The distribution and executable have new names; this does not change the upstream copyright or MIT terms. See [LICENSE](LICENSE).

HearAlong builds this directory directly. The Python import is `hearalong_companion_engine` and the command is `hearalong-companion`. Existing receipt fields and engine report keys retain their on-disk format. Update the engine-origin pin and document compatibility explicitly when accepting new upstream alignment behavior.
