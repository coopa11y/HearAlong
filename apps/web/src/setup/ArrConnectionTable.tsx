import type { ArrConnectionInfo } from "@hearalong/shared";
import { arrIntegrations, manageArrLabel, type ArrIntegration } from "./arrConnectionLabels.js";
import { ConnectionRecords } from "./ConnectionRecords.js";

export function ArrConnectionTable({
  connections,
  onManage,
}: {
  connections: ArrConnectionInfo[];
  onManage: (integration: ArrIntegration, opener: HTMLButtonElement) => void;
}) {
  const rows = arrIntegrations.flatMap(integration => {
    const primary = connections.find(item => item.role === integration.roles[0]);
    const companion = connections.find(item => item.role === integration.roles[1]);
    if (!primary && !companion) return [];
    const status =
      primary && companion ? "Configured" : primary ? "Needs companion connection" : "Needs primary connection";
    return [
      {
        id: integration.kind,
        title: integration.name,
        values: [integration.media, primary?.endpoint ?? "Not set", companion?.endpoint ?? "Not set", status],
        actions: (
          <button
            type="button"
            className="setup-secondary"
            aria-label={manageArrLabel(integration)}
            data-arr-kind={integration.kind}
            onClick={event => onManage(integration, event.currentTarget)}
          >
            Manage
          </button>
        ),
      },
    ];
  });
  return rows.length ? (
    <ConnectionRecords
      label="Arr connections"
      firstColumn="App"
      fields={["Type", "Primary URL", "Companion URL", "Status"]}
      actions
      rows={rows}
    />
  ) : null;
}
