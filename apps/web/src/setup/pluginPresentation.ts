import type { PluginSettings, PluginStatus } from "@hearalong/shared";

export const pluginInstalled = (plugin: PluginStatus) =>
  plugin.connection === "ready" || plugin.connection === "offline";
export const pluginSupport = (plugin: PluginStatus) =>
  plugin.support === "official" ? "Official" : plugin.support === "community" ? "Community / custom" : "Not identified";

export function pluginState(plugin: PluginStatus, managed: boolean): string {
  const policy = managed ? (plugin.enabled ? "Enabled" : "Disabled") : "Managed by Compose";
  const connection = { ready: "Connected", offline: "Offline", incompatible: "Incompatible", missing: "Not connected" }[
    plugin.connection
  ];
  return `${connection} · ${policy}`;
}

export function manageablePlugin(
  settings: PluginSettings | undefined,
  capability: PluginStatus["capability"] | undefined,
) {
  const plugin = settings?.plugins.find(row => row.capability === capability);
  return plugin && (pluginInstalled(plugin) || (settings?.managed && plugin.enabled)) ? plugin : undefined;
}
