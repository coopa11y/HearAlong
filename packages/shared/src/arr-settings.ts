export type InventoryMode = "ongoing" | "backfill";
export interface InventoryOptions {
  ongoing: boolean;
  backfill: boolean;
}
export interface InventoryFinding {
  identity: string;
  state: string;
  label?: string;
}
export interface InventoryScan {
  kind: "movie" | "series";
  state: "scanning" | "complete" | "changed" | "invalid-path" | "rate-limited" | "unavailable" | "unknown";
  checked: number;
  total: number;
  held: number;
  example: string;
  lastGood: number | null;
}
export interface InventoryPage {
  scans?: InventoryScan[];
  mode?: InventoryMode;
  configured: boolean;
  available: boolean;
  options: InventoryOptions;
  findings: InventoryFinding[];
  next: string | null;
}
export type CompanionSyncProvider = "radarr" | "sonarr";
export interface CompanionSyncChoice {
  ongoing: boolean;
  backfill: boolean;
  profileId: number;
  pin: string;
}
export type CompanionSyncOptions = Partial<Record<CompanionSyncProvider, CompanionSyncChoice>>;
export interface CompanionSyncPair {
  pin: string;
  profiles: Array<{ id: number; name: string }>;
  state: "ready" | "unavailable" | "review" | "running" | "disabled";
  added: number;
  updated: number;
  skipped: number;
  failed: number;
  issueRevision?: string;
  issues?: Array<{ externalId: number; title: string; reason: "invalid" | "monitor" | "add" }>;
  /** Controller check time in Unix seconds. */
  checkedAt: number;
}
export interface CompanionSyncPage {
  enabled: boolean;
  options: CompanionSyncOptions;
  revision: string | null;
  pairs: Partial<Record<CompanionSyncProvider, CompanionSyncPair>>;
}
export interface CompanionSyncUpdate {
  options: CompanionSyncOptions;
  expectedRevision: string | null;
}
export interface CompanionSyncSaved {
  options: CompanionSyncOptions;
  revision: string;
}

// Keep or narrow existing access during an outage, but never expand it or change the target.
export function isSyncReduction(next: CompanionSyncChoice, previous?: CompanionSyncChoice): boolean {
  return Boolean(
    previous &&
    next.pin === previous.pin &&
    next.profileId === previous.profileId &&
    (!next.ongoing || previous.ongoing) &&
    (!next.backfill || previous.backfill),
  );
}

export type CompanionSearchPhase =
  | "queued"
  | "dispatching"
  | "waiting-import"
  | "delivery-unknown"
  | "unsent"
  | "preparing"
  | "ready"
  | "previously-ready"
  | "review"
  | "no-match";
export interface CompanionSearchStatus {
  reason?: "disabled" | "plugin" | "storage" | "offline" | "busy" | "imports" | "unavailable";
  enabled: boolean;
  accepting: boolean;
  requests: Array<{ identity: string; phase: CompanionSearchPhase }>;
}
export type ArrRole = "primary_radarr" | "ad_radarr" | "primary_sonarr" | "ad_sonarr";
export interface ArrConnectionInfo {
  role: ArrRole;
  endpoint: string;
  libraryRoot: string;
}
export interface ArrConnectionEdit {
  endpoint: string;
  libraryRoot: string;
  key: string;
}
export type ArrConnectionEdits = Partial<Record<ArrRole, ArrConnectionEdit>>;
export interface ArrConnectionUpdate {
  kind: "radarr" | "sonarr";
  roles: ArrConnectionEdits;
  expectedRevision: string | null;
  resetInventory?: true;
}
export type ArrConnectionTest = Pick<ArrConnectionUpdate, "kind" | "roles">;
export const arrConnectionTestStatuses = ["passed", "configuration", "authentication", "unavailable"] as const;
export type ArrConnectionTestStatus = (typeof arrConnectionTestStatuses)[number];
export interface ArrConnectionTestResult {
  results: Array<{ role: ArrRole; status: ArrConnectionTestStatus }>;
}
export interface ArrConnectionSettings {
  editable: boolean;
  canTest?: boolean;
  connections: ArrConnectionInfo[];
  lastResult: { revision: string; result: "applied" | "rejected"; inventoryConflict?: CompanionSyncProvider } | null;
  pendingRevision?: string | null;
  pendingStage?: "staged" | "claimed";
  lastDiscarded?: { revision: string; result: "expired" | "cancelled" };
}
