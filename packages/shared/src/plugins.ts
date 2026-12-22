export const pluginCapabilities = ["preparation", "arr"] as const;
export type PluginCapability = (typeof pluginCapabilities)[number];

export interface PluginStatus {
  capability: PluginCapability;
  name: string;
  pluginId: string | null;
  support: "official" | "community" | null;
  enabled: boolean;
  connection: "ready" | "offline" | "missing" | "incompatible";
}

export interface PluginSettings {
  managed: boolean;
  policyAvailable: boolean;
  plugins: PluginStatus[];
}
