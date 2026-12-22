import { config } from "./config.js";

export function matchesPlaybackPattern(
  name?: string,
  client?: string,
  pattern = config.playbackDevicePattern,
): boolean {
  return pattern.test(name ?? "") || pattern.test(`${client ?? ""} ${name ?? ""}`);
}

export function deviceAllowed(id: string | undefined): boolean {
  const allowed = config.allowedPlaybackDevices;
  return allowed === null || Boolean(id && allowed.has(id));
}
