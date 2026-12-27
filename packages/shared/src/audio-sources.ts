export type CompanionAudioSource = "embedded" | "separate-library" | "standalone-audio";
export interface PreparationTrack {
  language: string;
  kind: "description" | "standard";
}

export function isPreparationTrack(value: unknown): value is PreparationTrack {
  return Boolean(
    value &&
    typeof value === "object" &&
    "language" in value &&
    typeof value.language === "string" &&
    /^[a-z]{3}$/.test(value.language) &&
    value.language !== "und" &&
    "kind" in value &&
    (value.kind === "standard" || value.kind === "description"),
  );
}
export interface CompanionAudioSources {
  embedded: boolean;
  prepared: boolean;
  separate: boolean;
}

export function companionAudioSources(
  source: CompanionAudioSource,
  selected?: CompanionAudioSources,
): CompanionAudioSources {
  return selected ?? { embedded: source === "embedded", prepared: true, separate: source !== "embedded" };
}

export interface CompanionAudioPathMapping {
  normalPath: string;
  companionPath: string;
  readable: boolean;
}
