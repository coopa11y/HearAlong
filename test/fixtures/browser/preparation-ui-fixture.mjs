import { randomUUID } from "node:crypto";

const outcomes = new Map();

export function fixturePreparationRetry(preparationStatus, url, response, json) {
  const issue = preparationStatus.issues.find(row => url.pathname.includes(row.id));
  if (!issue || issue.actionPending) return json(response, { error: "Fixture retry unavailable." }, 409);
  issue.actionPending = true;
  const revision = randomUUID();
  outcomes.set(revision, "queued");
  setTimeout(() => {
    outcomes.set(revision, "needs-review");
    issue.actionPending = false;
    issue.attempts++;
    issue.reason = "Preparation finished; this fixture still needs review.";
  }, 4_000).unref();
  return json(response, { queued: true, revision }, 202);
}

export function fixturePreparationOutcome(url, response, json) {
  return json(response, { outcome: outcomes.get(url.pathname.split("/").at(-1)) ?? "queued" });
}
