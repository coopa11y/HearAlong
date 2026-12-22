import { languageBase, languageKey, type CompanionAudio, type PlaybackPreferences } from "@hearalong/shared";

export type CompanionPreference = Pick<PlaybackPreferences, "companionLanguage" | "companionTrackType">;

export function preferredCompanionIndex(audio: CompanionAudio, preferences?: CompanionPreference): number | null {
  const preferredLanguage = languageKey(preferences?.companionLanguage);
  const kind = preferences?.companionTrackType ?? "any";
  if (preferredLanguage === "und" && kind === "any") return audio.streamIndex;

  let best = audio.streamIndex;
  let score = -1;
  for (const track of audio.streams) {
    const language = languageKey(track.language);
    const exactLanguage = preferredLanguage !== "und" && language === preferredLanguage;
    if (
      preferredLanguage !== "und" &&
      !exactLanguage &&
      (preferredLanguage.includes("-") || languageBase(language) !== preferredLanguage)
    )
      continue;
    const typeMatches = kind === "any" || track.audioDescription === (kind === "description");
    if (preferredLanguage === "und" && !typeMatches) continue;
    // Within a generic language, match the requested track type before preferring an exact tag.
    const next = 2 * Number(typeMatches) + Number(exactLanguage);
    if (next > score || (next === score && track.index === audio.streamIndex)) {
      score = next;
      best = track.index;
    }
  }
  return best;
}
