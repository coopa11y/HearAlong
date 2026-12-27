import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { PlexProfile } from "../plex-profile.js";

export function sealPlexProfile(
  profile: PlexProfile,
  key: string | undefined,
  accountId: string,
  source: string,
): string {
  if (!key || Buffer.from(key, "base64url").length !== 32) throw new Error("Plex profile storage is not initialized.");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), nonce);
  cipher.setAAD(Buffer.from(JSON.stringify([accountId, source])));
  return Buffer.concat([nonce, cipher.update(JSON.stringify(profile)), cipher.final(), cipher.getAuthTag()]).toString(
    "base64url",
  );
}

export function openPlexProfile(
  value: string,
  key: string | undefined,
  accountId: string,
  source: string,
): PlexProfile | undefined {
  if (!key || value.length > 8192) return;
  try {
    const bytes = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64url"), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(JSON.stringify([accountId, source])));
    decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(
      Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString("utf8"),
    ) as PlexProfile;
  } catch {
    return undefined;
  }
}
