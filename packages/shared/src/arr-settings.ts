export type InventoryMode = "ongoing" | "backfill";
export interface InventoryOptions { ongoing: boolean; backfill: boolean }
export interface InventoryFinding { identity: string; state: string; label?: string }
export interface InventoryPage {
  configured: boolean;
  available: boolean;
  options: InventoryOptions;
  findings: InventoryFinding[];
  next: string | null;
}
export type CompanionSearchPhase = "queued" | "dispatching" | "waiting-import" | "preparing" | "ready" | "review";
export interface CompanionSearchStatus {
  enabled: boolean;
  accepting: boolean;
  requests: Array<{ identity: string; phase: CompanionSearchPhase }>;
}
export type ArrRole = "primary_radarr" | "ad_radarr" | "primary_sonarr" | "ad_sonarr";
export interface ArrConnectionInfo { role: ArrRole; endpoint: string; libraryRoot: string }
export interface ArrConnectionEdit { endpoint: string; libraryRoot: string; key: string }
export type ArrConnectionEdits = Partial<Record<ArrRole, ArrConnectionEdit>>;
export interface ArrConnectionUpdate {
  kind: "radarr" | "sonarr";
  roles: ArrConnectionEdits;
  expectedRevision: string | null;
}
export type ArrConnectionTest = Pick<ArrConnectionUpdate, "kind" | "roles">;
export const arrConnectionTestStatuses = ["passed", "configuration", "authentication", "unavailable"] as const;
export type ArrConnectionTestStatus = typeof arrConnectionTestStatuses[number];
export interface ArrConnectionTestResult {
  results: Array<{ role: ArrRole; status: ArrConnectionTestStatus }>;
}
export interface ArrConnectionSettings {
  editable: boolean;
  canTest?: boolean;
  connections: ArrConnectionInfo[];
  lastResult: { revision: string; result: "applied" | "rejected" } | null;
  pendingRevision?: string | null;
  pendingStage?: "staged" | "claimed";
  lastDiscarded?: { revision: string; result: "expired" | "cancelled" };
}
