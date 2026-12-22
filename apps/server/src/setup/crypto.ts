import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { WorkLimit } from "../work-limit.js";

export interface SecretDigest {
  salt: string;
  hash: string;
}

const prefix = "scrypt-v2:";
const stronger = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
const legacy = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };
const hashing = new WorkLimit(4, 4);
export const needsDigestUpgrade = (digest: SecretDigest): boolean => !digest.salt.startsWith(prefix);
const parameters = (salt: string) => (salt.startsWith(prefix) ? stronger : legacy);

export function hashAccountPassword(
  value: string,
  salt = prefix + randomBytes(16).toString("hex"),
): Promise<SecretDigest> {
  return hashing.run(
    "password",
    () =>
      new Promise((resolve, reject) =>
        scrypt(value, salt, 64, parameters(salt), (error, derived) => {
          if (error) reject(error);
          else resolve({ salt, hash: derived.toString("hex") });
        }),
      ),
  );
}

export async function verifyAccountPassword(value: string, digest: SecretDigest): Promise<boolean> {
  if (!/^(?:scrypt-v2:)?[a-f0-9]{32}$/i.test(digest.salt) || !/^[a-f0-9]{128}$/i.test(digest.hash)) return false;
  const actual = await hashAccountPassword(value, digest.salt);
  const expected = Buffer.from(digest.hash, "hex");
  const supplied = Buffer.from(actual.hash, "hex");
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function setupCode(): string {
  return randomBytes(16).toString("hex").toUpperCase().match(/.{8}/g)!.join("-");
}

export function normalizeSetupCode(value: string): string {
  return value.trim().replaceAll("-", "").toUpperCase();
}

export function configuredSetupCode(value: string): string {
  const code = normalizeSetupCode(value);
  if (!/^[A-F0-9]{32}$/.test(code) || new Set(code).size < 8) {
    throw new Error("HEARALONG_SETUP_CODE must be 32 randomly generated hexadecimal characters.");
  }
  return code;
}
