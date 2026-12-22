import type { ArrConnectionEdits, ArrConnectionInfo } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { arrConnectionTestLabels, arrIntegrations, arrRoleLabels } from "./arrConnectionLabels.js";
import type { ConnectionTestJob } from "./ConnectionTestBatch.js";

export function savedArrConnectionChecks(connections: ArrConnectionInfo[]): ConnectionTestJob[] {
  return arrIntegrations.flatMap(({ kind, name, roles }) => {
    const primary = connections.find(row => row.role === roles[0]);
    const companion = connections.find(row => row.role === roles[1]);
    if (!primary || !companion) return [];
    const saved: ArrConnectionEdits = Object.fromEntries(
      [primary, companion].map(({ role, endpoint, libraryRoot }) => [role, { endpoint, libraryRoot, key: "" }]),
    );
    return [
      {
        name,
        check: async signal => {
          const result = await setupApi.testArrConnections({ kind, roles: saved }, signal);
          return result.results.map(({ role, status }) => ({
            name: arrRoleLabels[role],
            message: arrConnectionTestLabels[status],
          }));
        },
      },
    ];
  });
}
