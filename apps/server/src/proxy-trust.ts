import { isIP } from "node:net";

export function trustedProxyRanges(value: string | undefined): string[] | false {
  const input = value?.trim();
  if (!input || input.toLowerCase() === "false") return false;
  const entries = input.split(",").map(item => item.trim());
  for (const entry of entries) {
    const [ip, bits, extra] = entry.split("/");
    const version = isIP(ip ?? "");
    if (
      !version ||
      extra !== undefined ||
      (bits !== undefined && (!/^\d+$/.test(bits) || Number(bits) < 1 || Number(bits) > (version === 4 ? 32 : 128)))
    ) {
      throw new Error("TRUST_PROXY must list specific proxy IP addresses or CIDR ranges, or be unset.");
    }
  }
  return entries;
}
