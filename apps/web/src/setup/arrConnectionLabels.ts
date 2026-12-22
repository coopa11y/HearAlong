import type { ArrConnectionTestStatus, ArrRole } from "@hearalong/shared";

export const arrConnectionTestLabels: Record<ArrConnectionTestStatus, string> = {
  passed: "Connection and library verified.",
  configuration: "Check the approved URL, application type, API key, and library binding.",
  authentication: "The application did not accept the API key.",
  unavailable: "The application did not respond successfully.",
};

export const arrRoleLabels: Record<ArrRole, string> = {
  primary_radarr: "Primary Radarr",
  ad_radarr: "Companion Radarr",
  primary_sonarr: "Primary Sonarr",
  ad_sonarr: "Companion Sonarr",
};

export const arrIntegrations = [
  { kind: "radarr", name: "Radarr", media: "Movies", roles: ["primary_radarr", "ad_radarr"] },
  { kind: "sonarr", name: "Sonarr", media: "TV", roles: ["primary_sonarr", "ad_sonarr"] },
] as const;

export type ArrIntegration = (typeof arrIntegrations)[number];

export function manageArrLabel(integration: ArrIntegration, action = "Manage"): string {
  return `${action} ${integration.name} (${integration.media})`;
}
