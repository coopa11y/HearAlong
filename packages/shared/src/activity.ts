export type ActivitySection = "library" | "provider" | "preparation" | "inventory";

export interface LibraryScanStatus {
  availabilityStale?: boolean;
  lastVerifiedAt?: string | null;
  scanning: boolean;
  lastScanAt: string | null;
  lastFailureAt: string | null;
  failureLimit?: "items" | "bytes";
}

export interface ActivityNotification {
  id: string;
  title: string;
  message: string;
  occurredAt: string;
  scopeLabel: string;
  scope: "installation" | "personal";
  serverId: string;
  section: ActivitySection;
}
