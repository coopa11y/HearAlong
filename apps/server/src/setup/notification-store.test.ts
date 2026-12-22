import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { NotificationStore } from "./notification-store.js";

it("acknowledges shared alerts for all admins but never reads or changes another admin’s personal alert", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const store = new NotificationStore(db);
    const shared = { scope: "installation" } as const;
    const privateAlert = { scope: "personal", recipient: "first-admin" } as const;
    expect(store.hidden("shared", shared, "second-admin")).toBe(false);
    expect(store.acknowledge("shared", shared, "first-admin")).toBe(true);
    expect(store.acknowledge("shared", shared, "second-admin")).toBe(false);
    expect(store.hidden("shared", shared, "second-admin")).toBe(true);
    expect(store.hidden("personal", privateAlert, "first-admin")).toBe(false);
    expect(store.hidden("personal", privateAlert, "second-admin")).toBe(true);
    expect(store.acknowledge("personal", privateAlert, "second-admin")).toBe(false);
    expect(store.hidden("personal", privateAlert, "first-admin")).toBe(false);
    expect(store.acknowledge("personal", privateAlert, "first-admin")).toBe(true);
    expect(store.hidden("personal", privateAlert, "first-admin")).toBe(true);
  } finally {
    db.close();
  }
});

it("keeps one timestamp for an ongoing issue and distinguishes a resolved-and-reopened issue", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const state = new NotificationStore(db);
    const opened = state.since("provider:a", true, 100);
    expect(state.since("provider:a", true, 200)).toBe(opened);
    expect(state.since("provider:a", false)).toBeNull();
    expect(state.since("provider:a", true, 300)).not.toBe(opened);
  } finally {
    db.close();
  }
});
