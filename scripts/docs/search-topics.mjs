// Everyday words for concepts that have more formal names in the guides.
// Keys are article IDs and real section anchors, checked by the docs build.
export const searchTopics = {
  "getting-started": {
    install: ["install HearAlong", "first install", "Docker quick start"],
    "complete-first-run-setup": ["setup code expired", "claim code missing", "owner account setup"],
    "connect-emby-or-jellyfin": [
      "Emby server",
      "Jellyfin server",
      "add Emby or Jellyfin",
      "Emby Jellyfin API key",
      "Jellyfin profiles and devices",
    ],
    "connect-plex": [
      "Plex server token",
      "Plex API key",
      "Plex Media Server",
      "connect Plex",
      "Plex Companion receiver",
    ],
    "understand-path-mapping": ["media path mapping", "map library folders", "container paths"],
    "remote-access": ["secure remote access", "Tailscale Serve", "HTTPS reverse proxy"],
  },
  "using-hearalong": {
    "sign-in-and-join-playback": ["join companion audio", "sign in to HearAlong", "guest login", "headphone listening"],
    "add-hearalong-to-your-phone": [
      "install on iPhone",
      "install on Android",
      "add to home screen",
      "install PWA",
      "mobile install button",
    ],
    "choose-audio-tracks": ["audio settings", "switch audio tracks", "change TV audio", "choose headphone audio"],
    "play-audio-description-through-headphones": [
      "audio description",
      "narration for blind listeners",
      "described track through headphones",
    ],
    "adjust-headphone-timing": [
      "delay headphones",
      "manual timing offset",
      "adjust audio delay",
      "audio plays too early",
      "timing adjustment",
      "headphones slightly ahead or behind",
    ],
    "browse-compatible-content": [
      "browse filters",
      "find movies with described tracks",
      "filter movies by language",
      "search library",
      "share Browse link",
    ],
    "keyboard-navigation": ["keyboard", "keyboard shortcuts", "skip to main content", "settings tabs"],
    "playback-preferences": [
      "next episode",
      "play Spanish audio",
      "English audio description",
      "preferred language",
      "default headphone language",
      "episode autoplay",
      "listening history",
      "profile picture",
    ],
    "phones-background-audio-and-assistive-technology": [
      "VoiceOver iPhone",
      "phone lock screen controls",
      "TalkBack audio ducking",
      "mobile listening",
    ],
    "leave-companion-audio": ["stop headphones", "disconnect companion audio", "leave playback"],
  },
  troubleshooting: {
    "why-a-scheduled-run-is-waiting": ["search history limit", "scheduled run waiting", "run now did not start"],
    "check-the-browser-or-the-installation": [
      "diagnostics tab",
      "run checks",
      "check my browser",
      "play test sound",
      "test speaker",
      "browser sound test",
      "PWA diagnostics",
      "offline cache",
    ],
    "the-app-is-unhealthy": [
      "app health check",
      "decoder container not running",
      "decoder offline",
      "decoder unavailable",
      "audio decoder unavailable",
      "HearAlong unhealthy",
      "decoder socket missing",
    ],
    "media-server-connection-test-fails": [
      "server connection refused",
      "connection test failed",
      "private certificate",
      "wrong media server URL",
      "invalid API key",
      "media server not connecting",
      "Jellyfin certificate error",
    ],
    "plex-playback-controls-are-missing": [
      "Plex TV controls missing",
      "Plex remote controls not working",
      "Plex pause not available",
      "cannot pause Plex",
      "Plex TV audio selection",
    ],
    "no-active-playback-appears": [
      "TV does not show up",
      "nothing is playing",
      "missing playback device",
      "cannot see active session",
      "no TV session",
      "Now Playing empty",
    ],
    "media-is-found-but-audio-cannot-load": [
      "load failed",
      "audio will not start",
      "headphones have no sound",
      "no sound",
      "headphones are silent",
      "no companion audio",
      "headphone audio not playing",
    ],
    "headphone-audio-keeps-buffering": [
      "audio buffering",
      "audio stutters",
      "choppy headphone sound",
      "audio cuts out",
      "headphones keep pausing",
    ],
    "companion-audio-is-out-of-sync": [
      "audio not synced",
      "sound out of sync",
      "sync after seeking",
      "sound drifts out of sync",
      "growing audio delay",
      "headphones out of sync",
    ],
    "mobile-audio-stops-in-the-background": [
      "iPhone lock screen audio stops",
      "background playback stops",
      "Android lock screen audio stops",
      "audio stops when I lock my phone",
      "audio stops when screen locks",
      "sound stops in the background",
      "headphone audio stops on lock screen",
    ],
    "arr-search-does-not-start-or-finish": [
      "Sonarr search not working",
      "Radarr search stuck",
      "Arr import failed",
      "Radarr import stuck",
      "audio missing after import",
    ],
    "ask-for-help": ["copy support summary", "report a problem", "sanitized logs for a bug report"],
  },
  plugins: { "install-and-enable": ["save plugin", "save plugin settings", "enable a plugin"] },
  administration: {
    "server-activity-and-notifications": ["server activity", "dismiss notifications", "acknowledge for all admins"],
    "back-up": ["backup configuration", "save app data", "backup volumes"],
    "recover-owner-access": ["forgot my password", "owner password reset", "locked out of admin account"],
    "manage-accounts": ["create listener account", "listener permissions", "give account access to Browse"],
    "listener-passwords-and-sessions": [
      "temporary password expires",
      "reset listener password",
      "remembered device sign in",
    ],
    "link-a-plex-listener-profile": [
      "Plex sign in",
      "Plex profile link",
      "Plex profile sign in",
      "Plex Home managed profiles",
    ],
    "shared-playback-without-a-media-server-account": [
      "guest without a Plex account",
      "shared device grant",
      "guest headphone access",
    ],
  },
  "prepared-audio-storage": {
    "use-a-different-disk-or-share": [
      "move prepared tracks",
      "change prepared audio storage",
      "aligned audio location",
    ],
  },
  "arr-integration": {
    "2-create-and-verify-the-bindings": ["Arr bindings", "verify Arr bindings", "Arr preflight"],
  },
  "media-automation": {
    "choose-a-companion-source": ["sidecar audio", "separate files I manage", "subtitle-like companion audio files"],
    "bulk-imports": [
      "ignore credits",
      "ending rules",
      "automatic warp",
      "end credits timestamp",
      "credit cutoff percentage",
    ],
    "review-states": ["preparation error", "alignment failed", "retry preparation"],
  },
};

export function annotateSearchPassages(article, passages) {
  const topics = searchTopics[article.id] ?? {};
  const anchors = new Set(passages.map(passage => passage.id));
  for (const anchor of Object.keys(topics)) {
    if (!anchors.has(anchor)) throw new Error(`Unknown Wiki search topic: ${article.id}#${anchor}`);
  }
  return passages.map(passage => (topics[passage.id] ? { ...passage, topics: topics[passage.id] } : passage));
}
