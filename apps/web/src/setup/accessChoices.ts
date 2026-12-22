import type { MediaConnectionResult, MediaSetupOption, SetupDraft } from "@hearalong/shared";

/** Distinguish identical names consistently, without displaying provider or hardware IDs. */
export function choiceLabels(options: MediaSetupOption[], kind: "profile" | "device") {
  const groups = new Map<string, string[]>();
  for (const option of options) {
    const group = groups.get(option.name) ?? [];
    group.push(option.id);
    groups.set(option.name, group);
  }
  const labels = new Map<string, string>();
  for (const [name, ids] of groups) {
    ids.sort().forEach((id, index) => labels.set(id, ids.length > 1 ? `${name} (${kind} ${index + 1})` : name));
  }
  return labels;
}

export function listenerChoices(options: MediaConnectionResult, policy: SetupDraft["access"]): MediaConnectionResult {
  const labels = choiceLabels(options.devices, "device");
  const profiles = choiceLabels(options.users, "profile");
  return {
    ...options,
    users: options.users.map(option => ({ ...option, name: profiles.get(option.id) ?? option.name })),
    devices: options.devices.map(option => ({
      ...option,
      name: labels.get(option.id) ?? option.name,
      listenerEligible:
        option.shareable === true &&
        option.listenerEligible !== false &&
        (policy.allowAllDevices || policy.allowedDevices.includes(option.id)),
    })),
  };
}
