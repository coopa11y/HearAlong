# Using HearAlong

This guide is for listeners. Server setup and Docker access are not required.

## Sign in and join playback

1. Open the HearAlong address provided by the server owner.
2. Sign in with your HearAlong username and password. They do not have to match your media server credentials.
3. Start a movie or episode in Emby, Jellyfin, or Plex on the television or another playback device.
4. Confirm the correct title and device in HearAlong.
5. Select **Join companion audio**.

HearAlong follows an approved playback session. Joining does not start or pause the TV, change its audio track, or update its watch progress. Headphone audio stays joined while you open Browse or Settings on the same media server. Listeners can join but cannot control the TV.

If you see **Playback access unavailable**, check [whether your linked profile is disabled](troubleshooting.md#playback-access-unavailable-linked-profile-is-disabled). If you're an administrator and the TV stops responding to **Pause TV** or **Resume TV**, see [The TV command timed out](troubleshooting.md#the-tv-command-timed-out).

## Add HearAlong to your phone

You can keep using HearAlong in your browser or add it to your Home Screen as a web app. Open the same HTTPS address supplied by your server owner. No app-store download is needed. Use the browser menu to install; HearAlong does not prompt you when you open the page.

- **iPhone (Safari):** Open **Share** (under the page menu in some Safari layouts), choose **Add to Home Screen**, turn on **Open as Web App** if shown, then choose **Add**. If **Add to Home Screen** is missing, look under **Edit Actions** in the share sheet. See [Apple's Safari instructions](https://support.apple.com/en-ie/guide/iphone/iphea86e5236/27/ios/27).
- **Android (Chrome):** Open Chrome's **More options** menu and choose **Add to Home screen** or **Install and create shortcut**, depending on your Chrome version. Choose **Install** if offered; a shortcut alone opens the browser tab. See [Google's Chrome instructions](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DAndroid&hl=en).

If installation is unavailable, you can still listen in the browser. The Home Screen app may ask you to sign in again. It still needs a connection to your HearAlong server to find playback and stream audio.

## Choose audio tracks

Open **Audio options** when you need to inspect or change tracks:

- **TV audio**, available to administrators when the primary device supports remote track changes, controls which track plays on the main device.
- **Headphone audio** controls which track plays on this device.

The labels come from the media file. A companion track can be any selectable audio stream, including another language, commentary, or audio description. Audio description is a track property, not a language: the same language can have both a regular track and a described track.

If the TV switches to a different cut of the same movie, join the new version again. If the next episode starts during a track change, reopen **Audio options** to check the tracks available on that episode.

### Play audio description through headphones

In **Audio options**, leave the regular soundtrack selected for the primary player, then choose the audio description track for companion audio. Listen on the device running HearAlong while everyone else hears the regular soundtrack. Use the [Browse filters](#browse-compatible-content) to find titles with a described track.

### Adjust headphone timing

Open **Audio options → Timing adjustment**. Use **Earlier** if the headphone audio is consistently behind the TV, or **Later** if speech starts ahead of the TV. Each step changes the manual offset by 100 ms. The adjustment applies immediately to every headphone track for your HearAlong account in this browser. It does not change the TV or another browser. Use **Reset timing** to return to zero. If the gap grows during playback or jumps after a seek, see [Companion audio is out of sync](troubleshooting.md#companion-audio-is-out-of-sync).

## Browse compatible content

Browse initially uses your saved primary language, companion language, and companion track type. Administrators can browse the shared catalog. Listeners linked to a profile can browse only titles that profile can access on the active media server. A shared-device-only login doesn't have Browse.

With a large linked library, Browse can take longer while HearAlong rechecks your profile. Leaving the search cancels the browser request. If a refresh fails, check **Server activity → Library refresh**. The per-server limits are 100,000 items and 96 MiB of serialized metadata, not video or audio size. Reduce the libraries exposed by that server before retrying. A rejected import keeps the last published catalog.

Use **Search library** to find a title. Use **Up/Down** to review suggestions, **Enter** to jump to a title without starting playback, or **Escape** to dismiss the suggestions. **Skip to results** moves past the filter controls to the full results.

Open **Filters** to narrow the catalog by:

- content type reported by the media provider
- primary language
- companion language or availability (**Missing companion audio** includes only titles checked and confirmed missing, not scans in progress, errors, or tracks needing review)
- companion track type (audio description or not audio description), independently of language

After adjusting filters, select **Show results** to collapse the controls, announce the result count, and focus the results heading.

If the catalog changes while you’re paging through titles, **Show updates** replaces **Load more**. Select it to start at the first page of the updated results with the same search and filters. Focus returns to **Library results**. If your access changes, HearAlong clears the old results immediately.

Scroll down through the cards, or use headings to find a title. On a phone, cards appear in a single column. Expand a series to see its seasons and episodes. If the server can't group an episode, its card includes the series name and episode number when available. Open **All companion tracks** to compare tracks for that title. You can use **Enter** or **Space** on a series or track list to expand or collapse it.

A general language such as Chinese includes its variants; a specific option such as Traditional Chinese only matches that tag. This applies to both primary and companion filters. If a language combination finds nothing, select **Show all languages** to remove the language and companion track type filters while keeping your search and content type. Browse filters do not change your account, library access, or the TV's audio. Select **Use account defaults** to clear the overrides. Listener filters are remembered for that account in the current browser. **Library actions → Copy Browse link** includes the administrator’s current filters, even when they come from account defaults. Search text is excluded unless you select **Include my search text**. An administrator opening the link still sees only their own authorized catalog.

### Movies with multiple editions: find tracks on the same cut

Both tracks must be available on the same cut. For example, English on the theatrical cut and Spanish on the director's cut alone won't match an English/Spanish filter. Browse lists the title once, even if several editions match.

Look below the track name for the matching version and its runtime, such as **Version 2 (102 min 30 sec)**. If several tracks are listed, expand **All companion tracks** to see which version has each one. The TV may list versions in a different order. Choose the cut by runtime on the TV, or compare its audio tracks if the runtime is missing or identical. Then select **Join companion audio** in HearAlong.

## Playback preferences

Under **My account → Playback preferences**, choose what happens when the next episode begins:

- **Always continue** follows it automatically.
- **Ask before continuing** pauses companion playback and asks first.
- **Stop after this item** disconnects at the boundary.

Open **Account and settings** with the person icon or your picture in the app header, next to Notifications for administrators. The menu contains **My account**, **Wiki**, and **Sign out**. Administrators also see **Admin settings**. Under **My account → Profile picture**, you can change or remove your display picture. HearAlong stores only a small, square copy, without the original image metadata. The picture is private to your account.

In **My account → Playback preferences**, choose a primary language, a companion language, and optionally a companion track type. Common languages are always listed, and languages indexed on the selected media server appear as the library updates. Choose **Other language code** to set an unlisted language. For example, choose Japanese as the companion language if you want Japanese in your headphones, or choose English and **Audio description** for described English. This sets your Browse defaults and helps HearAlong pick a headphone track when joining. If the preferred track is unavailable, HearAlong can use another track; you can also choose a track manually. None of these settings changes the TV track.

Open **My account → Listening history** to see or clear your history. HearAlong stores up to 100 distinct items per account and does not record what merely appears in Now playing. Clearing history also cancels pending entries for your account. Joining again or following a new episode can add a new entry.

For device checks, open **Wiki → [Troubleshooting](troubleshooting.md)**. Administrators can check the installation under **Admin settings → Diagnostics** and find the running version under **Server activity → About this installation**.

## Appearance on this device

Open **Account and settings → Appearance on this device**. **System** follows this device’s light or dark preference. **Light** and **Dark** override it immediately for HearAlong, its Wiki and browser diagnostics in this browser. This is not an account setting. If device storage is unavailable, the change lasts only for the current page.

## Keyboard navigation

- Tab to **Skip to main content** to go past the header. Use Tab and Shift+Tab to move between controls. Follow **Return to Now Playing** to get back to an active or interrupted session.
- Open **Account and settings** with Enter or Space. Tab to a destination, or press Escape to return to the menu button.
- In **Admin settings**, arrow keys change tabs. Home and End select the first or last tab. On narrow displays, choose the section from the list instead.
- Enter or Space expands a section. Use its **Save** action to apply edits, or **Reset** to restore the last saved values. **Done** closes the dialog. Escape also closes it. Confirm before discarding unsaved changes when prompted.
- In Browse or Wiki search, use Up and Down to highlight a suggestion. Enter opens it. Without a highlighted suggestion, Enter takes you to the results. Escape closes suggestions. **Skip to results** is also available.
- Wiki remembers your search and category in the current tab when session storage is available. Search terms are not copied into the URL. Use **Back to results** from an article.

## Phones, background audio, and assistive technology

For the most reliable mobile behavior:

- Join audio from a direct tap; mobile browsers require a user gesture.
- Keep the browser's media notification or lock-screen controls available.
- Allow audio playback and disable aggressive battery restrictions for the browser or installed app.
- Use the on-screen recovery action if the operating system suspends audio.

HearAlong uses semantic controls, visible focus, restrained status announcements, reduced-motion support, and large touch targets. Physical Apple VoiceOver, Bluetooth audio, and installed Android background behavior are not yet verified. See the [device test matrix](ACCESSIBILITY_TEST_MATRIX.md) for current coverage.

## Leave companion audio

Use **Stop headphone audio** to end listening on this device without changing the TV. Lock-screen and headset commands are detached from the primary player after the companion session ends.
