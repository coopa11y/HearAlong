import {
  languageKey,
  type ManagedAccount,
  type NextEpisodeBehavior,
  type PlaybackPreferences,
} from "@hearalong/shared";
import type { SetupAuth } from "./auth.js";
import { defaultPreferences } from "./account-playback-store.js";

function languageCode(value: unknown, label: string, optional = false): string {
  const code = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (optional && typeof value === "string" && !code) return "";
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(code) || languageKey(code) === "und") {
    throw new Error(`Enter a valid ${label} language code, such as es, uk, or zh-Hant.`);
  }
  return code;
}

export function updatedPlaybackPreferences(
  current: PlaybackPreferences,
  body: Record<string, unknown>,
): PlaybackPreferences {
  const behavior = (body.nextEpisodeBehavior ?? current.nextEpisodeBehavior) as NextEpisodeBehavior;
  if (behavior !== "always" && behavior !== "ask" && behavior !== "stop")
    throw new Error("Choose how HearAlong should handle the next episode.");
  const primaryLanguage = languageCode(body.primaryLanguage ?? current.primaryLanguage, "primary");
  const companionLanguage =
    body.companionLanguage === undefined
      ? current.companionLanguage
      : languageCode(body.companionLanguage, "companion", true);
  const companionTrackType =
    body.companionTrackType === undefined ? (current.companionTrackType ?? "any") : body.companionTrackType;
  if (companionTrackType !== "any" && companionTrackType !== "description" && companionTrackType !== "standard") {
    throw new Error("Choose a valid companion track type.");
  }
  return {
    nextEpisodeBehavior: behavior,
    primaryLanguage,
    ...(companionLanguage ? { companionLanguage } : {}),
    ...(companionTrackType !== "any" ? { companionTrackType } : {}),
  };
}

export function playbackPreferences(auth: SetupAuth, account: ManagedAccount | null): PlaybackPreferences {
  if (!account) return { ...defaultPreferences };
  return account.owner
    ? (auth.accounts.ownerPreferences() ?? { ...defaultPreferences })
    : auth.accounts.preferences(account.id);
}

export function savePlaybackPreferences(
  auth: SetupAuth,
  account: ManagedAccount,
  body: Record<string, unknown>,
): PlaybackPreferences {
  const value = updatedPlaybackPreferences(playbackPreferences(auth, account), body);
  auth.accounts.savePreferences(account.id, value);
  return value;
}
