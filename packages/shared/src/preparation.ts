export interface AudioPreparationStatus {
  mappingError?: string;
  storage?: {
    usedBytes: number;
    limitBytes: number;
    freeBytes: number;
    reserveBytes: number;
    blocked?: "byte-limit" | "free-space" | "generations";
  };
  issueOffset?: number;
  issueRevision?: string;
  queueRevision?: string;
  queued?: number;
  heartbeat?: "current" | "stale";
  available: boolean;
  configuredPairs: number;
  ready: number;
  reviewRequired: number;
  errors: number;
  lastCycle: string | null;
  message: string;
  issues: AudioPreparationIssue[];
  retryOutcomes?: Record<string, AudioPreparationRetryOutcome | "queued" | "unavailable">;
}

export type AudioPreparationRetryOutcome = "verified" | "needs-review" | "source-unavailable";

export type EndingRule = { mode: "percentage" | "timestamp"; value: number } | { mode: "strict" };

export interface EndingRuleTitle {
  id: string;
  title: string;
  rule: EndingRule | null;
}

export interface EndingRuleSettingsState {
  defaultPercentage: number | null;
  titles: EndingRuleTitle[];
  more?: boolean;
  indexUnavailable?: boolean;
}

export interface AudioPreparationIssue {
  retryable?: boolean;
  id: string;
  title: string;
  reason: string;
  attempts: number;
  error: boolean;
  actionPending: boolean;
  lastAttempt?: string;
}
