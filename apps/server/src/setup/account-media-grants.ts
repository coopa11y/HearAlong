import type { DatabaseSync } from "node:sqlite";
import type { ManagedAccount } from "@hearalong/shared";
import { associatePlexProfile } from "../plex-profile.js";
import { openPlexProfile } from "./plex-profile-cipher.js";

export function withMediaGrant(
  db: DatabaseSync,
  account: ManagedAccount,
  source: string,
  key: () => string | undefined,
): ManagedAccount {
  if (account.role !== "listener") return account;
  const grant = db
    .prepare("SELECT user_id, device_id, plex_profile FROM account_media_grants WHERE account_id = ? AND source = ?")
    .get(account.id, source) as
    { user_id: string | null; device_id: string | null; plex_profile: string | null } | undefined;
  if (!grant) return { ...account, grantSource: null, embyUserId: null, embyDeviceId: null };
  const profile = grant.plex_profile ? openPlexProfile(grant.plex_profile, key(), account.id, source) : undefined;
  const result = {
    ...account,
    grantSource: source,
    embyUserId: grant.plex_profile && !profile ? null : grant.user_id,
    embyDeviceId: grant.device_id,
    ...(profile ? { plexProfileName: profile.name } : {}),
  };
  if (profile) associatePlexProfile(result, profile);
  return result;
}
