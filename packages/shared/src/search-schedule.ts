export interface SearchScheduleOptions {
  enabled: boolean;
  radarr: boolean;
  sonarr: boolean;
  intervalHours: number;
  startHour: number;
  endHour: number;
  moviesPerRun: number;
  episodesPerRun: number;
  dailyLimit: number;
  maxDownloads: number;
  retryDays: number;
  maxAttempts: number;
  minFreeGB: number;
  prioritizeNew: boolean;
  backfill: boolean;
}

export const searchScheduleLimits = {
  intervalHours: [1, 168],
  startHour: [0, 23],
  endHour: [0, 23],
  moviesPerRun: [1, 50],
  episodesPerRun: [1, 50],
  dailyLimit: [1, 500],
  maxDownloads: [1, 20],
  retryDays: [1, 90],
  maxAttempts: [1, 10],
  minFreeGB: [1, 100000],
} as const;

export const defaultSearchSchedule: SearchScheduleOptions = {
  enabled: false,
  radarr: false,
  sonarr: false,
  intervalHours: 6,
  startHour: 0,
  endHour: 0,
  moviesPerRun: 5,
  episodesPerRun: 10,
  dailyLimit: 50,
  maxDownloads: 3,
  retryDays: 7,
  maxAttempts: 4,
  minFreeGB: 50,
  prioritizeNew: true,
  backfill: false,
};

export type SearchScheduleAction = "pause" | "resume" | "run";

export const searchScheduleReasons = {
  off: "Scheduled searches are off.",
  paused: "Paused. Existing downloads and imports can still finish.",
  waiting: "Waiting for the next scheduled run.",
  window: "Outside the allowed UTC hours. No searches will start yet.",
  inventory: "Enable Monitor ongoing or Backfill in inventory and wait for a matching scan.",
  connection: "Connections changed or are unavailable. Check both instances and save the schedule again.",
  daily: "Daily limit reached. The allowance resets at midnight UTC.",
  capacity: "Waiting for a free download or import slot.",
  space: "Companion storage is below the free-space minimum.",
  backlog: "Waiting for the preparation queue to drain.",
  busy: "Waiting for an earlier search or the one-minute dispatch interval.",
  unavailable: "The controller could not verify current conditions. Check Arr and the storage mounts.",
  empty: "No eligible titles right now.",
  running: "Checking candidates one at a time.",
  complete: "Run finished. Check Search requests for individual results.",
} as const;

export interface SearchScheduleReport {
  checkedAt: number;
  nextRun: number | null;
  eligible: number;
  cooldown: number;
  used: number;
  downloads: number | null;
  pendingImports: number;
  lastRun: number | null;
  submitted: number;
  skipped: number;
  running: boolean;
  reason: string;
  preview: { identity: string; label: string }[];
}

export interface SearchSchedulePage {
  approval: string;
  requiresApproval: boolean;
  available: boolean;
  revision: string;
  pairs: { radarr: boolean; sonarr: boolean };
  options: SearchScheduleOptions;
  paused: boolean;
  requested: boolean;
  report: SearchScheduleReport | null;
}
