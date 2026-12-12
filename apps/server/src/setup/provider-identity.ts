export function verifiedServerIdentity(reported: string | undefined, previous: string | undefined, suppliedKey: boolean): string {
  if (!reported?.trim()) throw new Error("This media server did not provide a stable server ID.");
  const id = reported.trim();
  if (previous !== id && !suppliedKey) {
    throw new Error("Verify this media server identity again by entering its dedicated API key.");
  }
  return id;
}
