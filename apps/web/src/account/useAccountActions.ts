import { useState, type FormEvent } from "react";
import type { ManagedAccount } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";

export function accountProblem(reason: unknown): string {
  return reason instanceof Error ? reason.message : "HearAlong could not update the accounts.";
}

export function takeOwnerPassword(form: HTMLFormElement): string {
  const confirmation = form.elements.namedItem("currentOwnerPassword");
  if (!(confirmation instanceof HTMLInputElement)) return "";
  const value = confirmation.value;
  confirmation.value = "";
  return value;
}

export function useAccountActions(
  account: ManagedAccount,
  onChanged: (account: ManagedAccount, message: string) => void,
) {
  const [operation, setOperation] = useState<"status" | "password">();
  const busy = Boolean(operation);
  const [error, setError] = useState<string | null>(null);
  async function change(value: Parameters<typeof setupApi.changeAccount>[1], done: string) {
    if (busy) return false;
    setOperation("password" in value ? "password" : "status");
    setError(null);
    try {
      onChanged(await setupApi.changeAccount(account.id, value), done);
      return true;
    } catch (reason) {
      setError(accountProblem(reason));
      return false;
    } finally {
      setOperation(undefined);
    }
  }
  async function reset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    const adminPassword = form.elements.namedItem("currentAdminPassword") as HTMLInputElement | null;
    const value =
      account.role === "admin"
        ? { password, currentOwnerPassword: takeOwnerPassword(form) }
        : { password, ...(adminPassword ? { currentAdminPassword: adminPassword.value } : {}) };
    if (adminPassword) adminPassword.value = "";
    if (await change(value, `Temporary password issued for ${account.username}. It expires in 24 hours.`)) form.reset();
  }
  async function enableAdministrator(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (await change({ enabled: true, currentOwnerPassword: takeOwnerPassword(form) }, `${account.username} enabled.`))
      form.reset();
  }
  function toggleEnabled() {
    return change({ enabled: !account.enabled }, `${account.username} ${account.enabled ? "disabled" : "enabled"}.`);
  }
  return { operation, busy, error, clearError: () => setError(null), toggleEnabled, reset, enableAdministrator };
}
