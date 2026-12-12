import { randomBytes, scryptSync } from "node:crypto";
import type { SecretDigest } from "./crypto.js";

export function hashSecret(value: string, salt = randomBytes(16).toString("hex")): SecretDigest {
  return { salt, hash: scryptSync(value, salt, 64).toString("hex") };
}
