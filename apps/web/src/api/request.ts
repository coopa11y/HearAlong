import { mediaServerApiUrl } from "./mediaServerUrl.js";

export const AUTH_REQUIRED_EVENT = "hearalong-auth-required";
const publicSetupPaths = new Set(["/api/setup/status", "/api/setup/login", "/api/setup/unlock"]);

export async function hearAlongFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(typeof input === "string" ? mediaServerApiUrl(input) : input, init);
  if (response.status === 401 && !(typeof input === "string" && publicSetupPaths.has(input))) {
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  }
  return response;
}
