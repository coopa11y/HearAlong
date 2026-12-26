# Mobile screen-reader and background-audio test matrix

HearAlong's automated tests cover semantic controls, focus management, live announcements, media-session handlers, frozen-clock recovery and browser feature fallbacks. Physical-device testing remains required because mobile operating systems own audio focus, lock-screen controls and assistive-technology mixing.

The rows below are a qualification plan, not a list of certified device combinations. Disposable Emby and Jellyfin integrations, the Plex protocol fixture, Windows NVDA/Chrome, and an Android/Chrome emulator cannot establish audible sync on real receivers or headset routes. Physical Apple VoiceOver, installed Android WebAPK playback, and restricted Plex access on a real Plex Companion receiver still require signoff.

## Sign off a release candidate

Record each run against the exact commit and image digest. The release maintainer assigns a named tester for each platform and receiver before testing. Record **blocked**, not passed, when a device, account or output route is missing. Never infer one platform's result from another.

Use original synthetic video with matching primary and companion pulses and a visible time marker. Measure the two outputs together with a common recording clock. Account for decoder and Bluetooth delay. Test both an alternate language and a described track. Start with no manual correction and record any correction separately.

Use these release targets unless the maintainer documents a different threshold before the run:

- After settling, absolute output difference at most 100 ms at start, midpoint and end. Measure again after a seek, audio interruption, output switch and unlock.
- Within five seconds of a fresh player update after resume, either return to that range or clearly report that playback needs attention. Record a recovery warning separately from a successful resync.
- No unintended player commands, lost focus, duplicate announcements or silent continuation on the wrong title. Confirm the listener still hears both screen-reader speech and the chosen companion track.

Copy this record for each run. Keep private device details and recordings out of the repository.

```text
Tester / date / commit / image digest:
Device / OS / browser or installed app / assistive technology:
Provider / receiver / account role / output route:
Track pair / correction / measured offsets in ms:
Seek / pause / interruption / background / lock / next episode:
Time to recover / spoken feedback / final keyboard focus:
Result (pass, fail, blocked) / evidence location / next owner:
```

## Shared flow

Run each platform row from a fresh page and from the installed web app when supported:

1. Start a movie or episode with normal primary audio on the configured media client. Run provider-specific checks for Emby, Jellyfin, and Plex. For Plex remote-control checks use a Plex Companion receiver.
2. Join companion audio and confirm the alternate track is audible.
3. Confirm the title, episode, track and play/pause state are announced accurately.
4. As an administrator on a client that supports remote controls, pause and resume from HearAlong, the lock screen, a headset and the platform media notification. With a listener account or a client that does not support remote control, confirm those HearAlong controls cannot command the primary player; pause and resume on the original client and check that the companion follows. Change the TV track only on clients that advertise remote audio-track selection.
5. Background and foreground the browser 20 times, including short five-to-nine-second interruptions.
6. Lock for 1, 5 and 15 minutes and verify audio, controls and synchronization after unlock.
7. Allow an episode boundary to pass while foregrounded and while locked.
8. Interrupt Wi-Fi briefly and switch between Wi-Fi and cellular when available.
9. Force-close only after recording whether HearAlong offered and completed an accessible recovery.

## Apple

| Platform | Browser surface | Screen reader cases | Audio cases |
| --- | --- | --- | --- |
| iPhone/iPad | Safari tab and Home Screen app | VoiceOver on; rotor headings and controls; recovery focus; lock-screen announcements | Audio ducking on/off; Ring/Silent both ways; speaker, wired and Bluetooth; Siri/notification interruption |
| Mac | Safari tab and installed web app | VoiceOver navigation, controls, dialogs, status announcements and media keys | Audio ducking on/off; background tab; minimize; sleep/wake; output-device change |

## Android

| Platform | Browser surface | Screen reader cases | Audio cases |
| --- | --- | --- | --- |
| Pixel/reference Android | Chrome tab and installed PWA | TalkBack headings and controls; touch exploration; recovery focus; notification and lock-screen labels | Audio ducking on/off; speaker, wired and Bluetooth; notification interruption; battery saver |
| Samsung Android | Samsung Internet and Chrome | TalkBack using touch and reading controls; verify vendor media panel | The same output and background cases, including One UI battery restrictions |

Android media notifications should show the episode or movie title, series name, selected companion track, and HearAlong artwork while joined. Check remote play, pause, and stop on a joined administrator session with a compatible primary client. TalkBack's global media play/pause command must not control the primary session for listeners, unsupported clients, or after leaving companion audio.

## Acceptance

Before listening, agree on the maximum acceptable steady headphone offset and time to settle after a seek. Record device model, OS and browser, receiver, output route, time to join, and measured offset before and after seek, repair and resume. Test English TV audio with both regular Spanish audio and a separate described track. For Plex, use a restricted listener profile and verify capabilities on the real receiver.

- Normal device audio remains on the television and the selected companion track remains on the personal device.
- Drift is not perceptible after foregrounding, unlocking, interruption recovery or episode handoff.
- Recovery never loops indefinitely. After two unsuccessful automatic attempts, an announced and focused Resume companion audio button is provided.
- Routine synchronization does not generate repeated screen-reader announcements.
- No lock-screen or notification control affects the primary player after leaving companion audio.
- A source transition loads the new item without emptying the persistent audio element.
