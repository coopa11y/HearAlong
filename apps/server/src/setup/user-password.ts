export function userPassword(value: unknown): string {
  if (typeof value !== "string" || value.trim().length < 12 || value.length > 1024) {
    throw new Error("Use a password of at least 12 characters and no more than 1024.");
  }
  return value;
}
