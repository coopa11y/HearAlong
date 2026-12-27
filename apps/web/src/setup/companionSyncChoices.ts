import {
  isSyncReduction,
  type CompanionSyncChoice,
  type CompanionSyncPair,
  type CompanionSyncPage,
} from "@hearalong/shared";
import type { ArrIntegration } from "./arrConnectionLabels.js";

export function sameChoice(a?: CompanionSyncChoice, b?: CompanionSyncChoice) {
  return a?.pin === b?.pin && a?.profileId === b?.profileId && a?.ongoing === b?.ongoing && a?.backfill === b?.backfill;
}

export function syncProfile(pair: CompanionSyncPair | undefined, choice: CompanionSyncChoice) {
  if (!pair?.pin || pair.pin !== choice.pin || pair.state === "unavailable") return undefined;
  return pair.profiles.find(profile => profile.id === choice.profileId);
}

export function needsSyncProfile(page: CompanionSyncPage, kind: ArrIntegration["kind"], choice?: CompanionSyncChoice) {
  if (!choice || isSyncReduction(choice, page.options[kind])) return false;
  return !page.enabled || !syncProfile(page.pairs[kind], choice);
}

export function syncSummary(pair: CompanionSyncPair | undefined, choice?: CompanionSyncChoice) {
  if (!choice) return "turn off sync.";
  const scope =
    choice.ongoing && choice.backfill
      ? "new and existing titles"
      : choice.ongoing
        ? "new titles only"
        : "existing titles only";
  const name = syncProfile(pair, choice)?.name;
  return name ? `${scope} using ${name}.` : `${scope}, keeping the saved profile.`;
}
