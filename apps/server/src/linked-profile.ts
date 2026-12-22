import { mediaProviderName, type MediaProvider } from "@hearalong/shared";

interface ProviderProfile {
  Id?: string;
  Policy?: { IsDisabled?: boolean };
}

export class DisabledProfileError extends Error {
  constructor(provider: MediaProvider) {
    super(
      `Your linked ${mediaProviderName(provider)} profile is disabled. Ask an administrator to re-enable it or link another profile.`,
    );
  }
}

/** Only a verified response for the linked user can tell the listener their profile was disabled. */
export function linkedProfilePolicy(profile: ProviderProfile | null, userId: string, provider: MediaProvider) {
  const policy = profile?.Policy;
  if (profile?.Id !== userId || !policy || typeof policy !== "object" || Array.isArray(policy)) return null;
  if (policy.IsDisabled === true) throw new DisabledProfileError(provider);
  if (policy.IsDisabled !== undefined && policy.IsDisabled !== false) return null;
  return policy;
}
