import { useEffect, useState } from "react";
import type { ManagedAccount, MediaConnectionResult, SetupDraft } from "@hearalong/shared";
import { listenerChoices } from "../setup/accessChoices.js";
import { setupApi } from "../api/setupApi.js";

export function useAccountDirectory(policy: SetupDraft["access"]) {
  const [rows, setRows] = useState<ManagedAccount[] | null>(null);
  const [profiles, setProfiles] = useState<MediaConnectionResult | null>(null);
  const options = profiles ? listenerChoices(profiles, policy) : null;
  const [accountsAttempt, retryAccounts] = useState(0);
  const [profilesAttempt, retryProfiles] = useState(0);
  const [profilesFailed, setProfilesFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void setupApi
      .accounts()
      .then(value => {
        if (active) setRows(value);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load HearAlong accounts.");
      });
    return () => {
      active = false;
    };
  }, [accountsAttempt]);
  useEffect(() => {
    let active = true;
    void setupApi
      .options()
      .then(value => {
        if (active) setProfiles(value);
      })
      .catch(() => {
        if (active) setProfilesFailed(true);
      });
    return () => {
      active = false;
    };
  }, [profilesAttempt]);

  function saveRow(value: ManagedAccount) {
    setRows(current =>
      current?.some(row => row.id === value.id)
        ? current.map(row => (row.id === value.id ? value : row))
        : [...(current ?? []), value],
    );
  }

  const grantLabel = (row: ManagedAccount) => {
    if (row.role === "admin") return "Administrator access";
    if (row.needsRelink || (!row.embyUserId && !row.embyDeviceId)) return "Not linked to the current media server.";
    if (row.embyUserId)
      return `Linked profile: ${row.plexProfileName ?? options?.users.find(option => option.id === row.embyUserId)?.name ?? "Unavailable profile"}`;
    const device = options?.devices.find(option => option.id === row.embyDeviceId);
    return device
      ? `Shared device: ${device.name}${device.listenerEligible ? "" : " (blocked by server policy)"}`
      : "Shared device: unavailable";
  };

  return {
    rows,
    grantLabel,
    error,
    options,
    profilesFailed,
    saveRow,
    reloadAccounts() {
      setError(null);
      retryAccounts(n => n + 1);
    },
    reloadProfiles() {
      setProfilesFailed(false);
      retryProfiles(n => n + 1);
    },
  };
}
