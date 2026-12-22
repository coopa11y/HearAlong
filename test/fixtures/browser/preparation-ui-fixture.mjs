import { randomUUID } from "node:crypto";

export const preparationStatus = {
  available: process.env.HEARALONG_FIXTURE_WORKER_OFFLINE !== "1",
  configuredPairs: 2,
  ready: 7,
  reviewRequired: 2,
  errors: 1,
  lastCycle: "2026-11-24T15:00:00.000Z",
  message:
    process.env.HEARALONG_FIXTURE_WORKER_OFFLINE === "1"
      ? "The preparation worker has not reported recently."
      : "2 items need preparation review.",
  issues: [
    {
      id: "a".repeat(64),
      title: "Prairie Signal",
      reason: "Timing confidence was too low.",
      attempts: 1,
      error: false,
      actionPending: false,
    },
    {
      id: "b".repeat(64),
      title: "Cedar Valley S01E02",
      reason: "No matching release was found.",
      attempts: 3,
      error: true,
      actionPending: false,
    },
  ],
};

if (process.env.HEARALONG_FIXTURE_LARGE_QUEUE === "1") {
  preparationStatus.issues = Array.from({ length: 127 }, (_, index) => ({
    id: (index + 1).toString(16).padStart(64, "0"),
    title: "Fixture movie " + (index + 1),
    reason:
      index % 25
        ? "The prepared audio failed verification."
        : "Restore the missing source files before retrying preparation.",
    attempts: 1,
    error: false,
    actionPending: false,
    retryable: index % 25 !== 0,
  }));
  Object.assign(preparationStatus, {
    issueRevision: "sample",
    reviewRequired: 127,
    errors: 0,
    message: "127 items need preparation review.",
  });
}
export function preparationPage(url) {
  const offset = Number(url.searchParams.get("offset"));
  return { ...preparationStatus, issueOffset: offset, issues: preparationStatus.issues.slice(offset, offset + 25) };
}
const outcomes = new Map();

export function fixturePreparationRetry(preparationStatus, url, response, json) {
  const issue = preparationStatus.issues.find(row => url.pathname.includes(row.id));
  if (!issue || issue.actionPending) return json(response, { error: "Fixture retry unavailable." }, 409);
  issue.actionPending = true;
  const revision = randomUUID();
  outcomes.set(revision, "queued");
  preparationStatus.queueRevision = revision;
  setTimeout(() => {
    outcomes.set(revision, "needs-review");
    issue.actionPending = false;
    issue.attempts++;
    preparationStatus.queueRevision = randomUUID();
    issue.reason = "Preparation finished; this fixture still needs review.";
  }, 4_000).unref();
  return json(response, { queued: true, revision }, 202);
}

export function fixturePreparationOutcome(url, response, json) {
  return json(response, { outcome: outcomes.get(url.pathname.split("/").at(-1)) ?? "queued" });
}
