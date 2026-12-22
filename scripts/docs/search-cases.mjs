// A group describes an intent, not a required wording. Broad queries may
// have several good answers; the named guide must appear within maxRank.
export const searchCases = [
  ["using-hearalong#keyboard-navigation", 1, ["keyboard"]],
  ["using-hearalong#playback-preferences", 1, ["next episode"]],
  ["using-hearalong#adjust-headphone-timing", 1, ["delay headphones"]],
  ["using-hearalong#play-audio-description-through-headphones", 1, ["audio descriptons"]],
  ["troubleshooting#check-the-browser-or-the-installation", 1, ["test speaker"]],
  ["plugins#install-and-enable", 1, ["save plugin"]],
  ["administration#server-activity-and-notifications", 1, ["server activity"]],
  ["using-hearalong#play-audio-description-through-headphones", 1, [
    "audio description", "audio descriptions", "AD", "descriptive audio", "audo descriotions", "how do I turn on audio description?",
  ]],
  ["using-hearalong#choose-audio-tracks", 1, [
    "audio settings", "switch audio tracks", "how do I change TV audio?", "choose headphone audio",
  ]],
  ["using-hearalong#adjust-headphone-timing", 1, [
    "manual timing offset", "adjust audio delay", "reset headphone timing", "timing adjustment", "speech audio starts ahead of the TV",
  ]],
  ["using-hearalong#playback-preferences", 1, [
    "play Spanish audio", "English audio description", "default headphone language", "listening history", "profile picture", "episode autoplay",
    "change display picture", "Japanese companion language",
  ]],
  ["using-hearalong#browse-compatible-content", 3, [
    "browse filters", "find movies with described tracks", "share Browse link", "filter movies by language", "missing companion audio filter",
  ]],
  ["using-hearalong#sign-in-and-join-playback", 3, ["join companion audio", "sign in to HearAlong", "guest login", "headphone listening"]],
  ["using-hearalong#add-hearalong-to-your-phone", 1, [
    "install on iPhone", "install on Android", "add to home screen", "install PWA", "mobile install button",
  ]],
  ["using-hearalong#phones-background-audio-and-assistive-technology", 3, [
    "VoiceOver iPhone", "phone lock screen controls", "TalkBack audio ducking", "mobile listening",
  ]],
  ["using-hearalong#leave-companion-audio", 3, ["stop headphones", "disconnect companion audio", "leave playback"]],
  ["troubleshooting#no-active-playback-appears", 1, [
    "my TV does not show up", "my TV doesn’t show up", "nothing is playing", "cannot see active session", "missing playback device",
  ]],
  ["troubleshooting#companion-audio-is-out-of-sync", 1, [
    "audio not synced", "companion audio out of sync", "sync after seeking", "sound drifts out of sync", "audio lags after seeking",
  ]],
  ["troubleshooting#headphone-audio-keeps-buffering", 1, ["buffering", "audio stutters", "choppy headphone sound", "audio cuts out"]],
  ["troubleshooting#mobile-audio-stops-in-the-background", 1, [
    "iPhone lock screen audio stops", "background playback stops", "Android lock screen audio stops", "phone screen locks and audio stops",
  ]],
  ["troubleshooting#media-server-connection-test-fails", 3, ["server connection refused", "connection test failed", "private certificate"]],
  ["troubleshooting#media-is-found-but-audio-cannot-load", 3, ["load failed", "audio will not start", "headphones have no sound", "I can see the movie but headphones are silent"]],
  ["troubleshooting#arr-search-does-not-start-or-finish", 3, ["Sonarr search not working", "Radarr search stuck", "Arr import failed"]],
  ["getting-started#connect-emby-or-jellyfin", 1, ["Emby", "Jellyfin", "Emby API key", "Jellyfin API key", "Jellyfin profiles and devices"]],
  ["getting-started#connect-plex", 1, ["Plex", "Plex docs", "Plex authentication token", "Plex server token", "Plex API key", "Plex Media Server", "Plex Companion receiver"]],
  ["administration#link-a-plex-listener-profile", 1, ["Plex sign in", "Plex profile link", "Plex profile sign in", "Plex Home managed profiles", "Plex listener approval"]],
  ["administration#shared-playback-without-a-media-server-account", 1, ["guest without a Plex account", "shared device grant", "guest headphone access", "do headphones need a Plex login?"]],
  ["troubleshooting#plex-playback-controls-are-missing", 1, ["Plex TV controls missing", "Plex remote controls not working", "Plex pause not available", "Plex TV audio selection", "Plex client cannot pause TV"]],
  ["getting-started#complete-first-run-setup", 1, ["setup code expired", "claim code missing", "owner account setup"]],
  ["getting-started#understand-path-mapping", 3, ["media path mapping", "map library folders", "container paths"]],
  ["getting-started#remote-access", 3, ["Tailscale Serve", "secure remote access", "HTTPS reverse proxy"]],
  ["administration#recover-owner-access", 1, ["reset owner password", "forgot my password", "locked out of admin account", "recover owner access", "lost admin password"]],
  ["administration#manage-accounts", 3, ["create listener account", "listener permissions"]],
  ["administration#listener-passwords-and-sessions", 1, ["temporary password expires", "reset listener password", "remembered device sign in"]],
  ["administration#back-up", 3, ["backup configuration", "save app data", "backup volumes"]],
  ["prepared-audio-storage#use-a-different-disk-or-share", 1, ["ALIGNED_AUDIO_PATH", "prepared audio storage", "move prepared tracks", "change prepared audio storage"]],
  ["docker-examples", 1, ["Docker Compose", "split libraries", "run pinned images", "separate movie and TV libraries"]],
  ["arr-integration", 1, ["Sonarr Radarr", "Sonarr and Radarr integration", "Arr bindings", "Arr companion inventory", "preview candidates", "does Sonarr automatically download things"]],
  ["arr-integration", 1, ["companion catalog sync", "mirror movies", "backfill existing titles"]],
  ["arr-integration#how-long-does-an-inventory-scan-take", 2, ["how long does an inventory scan take", "inventory cycle"]],
  ["using-hearalong#movies-with-multiple-editions-find-tracks-on-the-same-cut", 1, ["movies with multiple editions", "tracks on the same cut"]],
  ["arr-integration#7-scheduled-searches", 1, [
    "scheduled searches", "automatic companion searches", "schedule Sonarr searches", "include existing library titles",
  ]],
  ["arr-integration#run-now-pause-and-resume", 1, ["preview next run", "pause searches", "resume searches", "run now"]],
  ["arr-integration#search-limits-and-retries", 1, [
    "concurrent companion downloads", "attempts per title", "days before retrying", "search limits",
  ]],
  ["troubleshooting#why-a-scheduled-run-is-waiting", 1, ["scheduled run waiting", "run now did not start", "search history limit"]],
  ["media-automation#bulk-imports", 3, ["ignore credits", "ending rules", "automatic warp", "end credits timestamp"]],
  ["media-automation#choose-a-companion-source", 3, ["sidecar audio", "separate files I manage", "companion source"]],
  ["companion-preparation", 3, ["prepare tracks without internet"]],
  ["configuration", 1, ["HEARALONG_PREPARATION_THREADS", "HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS", "HEARALONG_CONFIG_DIR", "HEARALONG_WORKER_UID", "HEARALONG_COMPANION_SEARCH_REQUEST_DB"]],
  ["testing-and-accessibility", 3, ["accessibility testing", "listener catalog capacity", "local quality gates"]],
  ["accessibility-test-matrix", 3, ["mobile screen reader test matrix", "Apple accessibility test matrix", "Android TalkBack test matrix"]],
  ["local-development", 3, ["Emby fixture provisioning", "run development server", "developer Jellyfin smoke check"]],
  ["plugin-development", 3, ["develop a compatible plugin", "plugin heartbeat contract", "isolate plugin capability"]],
  ["release-process", 3, ["dependency checks before public release", "release image digest", "verify source export"]],
  ["security", 3, ["report a vulnerability", "security policy", "private security advisory"]],
];

export const noMatchQueries = [
  "zorbium switchboard", "quasar telescope firmware", "eiffel tower", "qzxnonexistentword", "sourdough bread recipes", "weather forecast",
  "lawn mower battery", "install a dishwasher", "bitcoin exchange rate", "concert tickets", "spaceship maintenance", "whale migration",
  "customer payroll exports", "open an online bank account", "kernel printer drivers", "cast directly from Spotify", "play music from a turntable", "is the the", "☃ ? #", "", "   ",
];
