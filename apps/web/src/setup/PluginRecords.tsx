import type { PluginSettings, PluginStatus } from "@hearalong/shared";
import { ConnectionRecords } from "./ConnectionRecords.js";
import { pluginInstalled, pluginState, pluginSupport } from "./pluginPresentation.js";

const services = {
  preparation: { name: "preparation-worker", profile: "media-preparation" },
  arr: { name: "hearalong-arr-controller", profile: "arr-automation" },
} as const;

type Manage = (plugin: PluginStatus, opener: HTMLButtonElement) => void;

function ManagePlugin({ plugin, onManage }: { plugin: PluginStatus; onManage: Manage }) {
  return (
    <button
      className="setup-secondary"
      type="button"
      aria-haspopup="dialog"
      aria-label={`Manage ${plugin.name}`}
      data-plugin-manage={plugin.capability}
      onClick={event => onManage(plugin, event.currentTarget)}
    >
      Manage
    </button>
  );
}

export function InstalledPlugins({ settings, onManage }: { settings: PluginSettings; onManage: Manage }) {
  const rows = settings.plugins.filter(pluginInstalled).map(plugin => ({
    id: plugin.capability,
    title: plugin.name,
    values: [pluginSupport(plugin), pluginState(plugin, settings.managed)],
    actions: <ManagePlugin plugin={plugin} onManage={onManage} />,
  }));
  return rows.length ? (
    <ConnectionRecords
      label="Installed plugins"
      firstColumn="Plugin"
      fields={["Support", "Status"]}
      rows={rows}
      actions
      hideCaption
    />
  ) : (
    <p>No plugins are connected yet.</p>
  );
}

export function PluginNeedsAttention({ settings, onManage }: { settings: PluginSettings; onManage: Manage }) {
  const issues = settings.plugins.filter(
    plugin =>
      plugin.connection === "incompatible" || (settings.managed && plugin.enabled && plugin.connection === "missing"),
  );
  if (!issues.length) return null;
  return (
    <section className="settings-scope" aria-labelledby="plugin-issues-title">
      <h3 id="plugin-issues-title">Needs attention</h3>
      <ul>
        {issues.map(plugin => {
          const service = services[plugin.capability].name;
          const advice =
            plugin.connection === "incompatible"
              ? `Incompatible. Check the version and policy mount for ${service} in Compose, then refresh.`
              : `Not connected. Check the ${service} container in Compose, then refresh.`;
          return (
            <li key={plugin.capability}>
              <strong>{plugin.name}:</strong> {advice}{" "}
              {settings.managed && plugin.enabled ? <ManagePlugin plugin={plugin} onManage={onManage} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AddPlugins({ settings }: { settings: PluginSettings | undefined }) {
  const available = settings?.plugins.filter(
    plugin => plugin.connection === "missing" && !(settings.managed && plugin.enabled),
  );
  return (
    <section className="settings-scope" aria-labelledby="add-plugins-title">
      <h3 id="add-plugins-title">Add plugins</h3>
      <p>
        Start or remove plugin containers in Compose. Then choose Refresh plugin status. Re-enabling a plugin resumes
        its saved settings.
      </p>
      {available?.length ? (
        <ul>
          {available.map(plugin => {
            const { name, profile } = services[plugin.capability];
            return (
              <li key={plugin.capability}>
                <strong>{plugin.name} (Official):</strong> Start <code>{name}</code> with the <code>{profile}</code>{" "}
                profile.
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
