import { randomUUID } from "node:crypto";
import type { PlexLinkStart, PlexLinkStatus } from "@hearalong/shared";
import { readProviderBytes, type EmbyConnection } from "../emby-connection.js";
import { plexId } from "../plex-model.js";
import { plexProfileConnection, verifyPlexProfileConnection, type PlexProfile } from "../plex-profile.js";
import { verifyPlexLibraryAccess } from "../plex.js";
import { WorkLimit } from "../work-limit.js";

type Binding = { session: string; target: string; connection: EmbyConnection; revision: number };
type Challenge = {
  id: string;
  clientId: string;
  pin?: string;
  expires: number;
  nextCheck: number;
  busy: boolean;
  expiryTimer?: ReturnType<typeof setTimeout>;
  profile?: PlexProfile;
};
const lifetime = 5 * 60_000;
const tokenValue = (value: unknown) =>
  typeof value === "string" && /^[\w.-]{1,2048}$/.test(value) ? value : undefined;

async function plexCloud<T>(
  host: "plex.tv" | "clients.plex.tv",
  path: string,
  clientId: string,
  token?: string,
  method = "GET",
): Promise<T> {
  const response = await fetch(`https://${host}${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
    headers: {
      Accept: "application/json",
      "X-Plex-Product": "HearAlong",
      "X-Plex-Client-Identifier": clientId,
      ...(token ? { "X-Plex-Token": token } : {}),
    },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Plex could not verify the sign-in. Start a new Plex link if it has expired.");
  }
  try {
    return JSON.parse((await readProviderBytes(response, 1024 * 1024)).toString("utf8")) as T;
  } catch {
    throw new Error("Plex returned an invalid sign-in response.");
  }
}

async function verifyCloudProfile(token: string, clientId: string, connection: EmbyConnection): Promise<PlexProfile> {
  const [user, resources] = await Promise.all([
    plexCloud<{ id?: number | string; username?: string; title?: string }>("plex.tv", "/api/v2/user", clientId, token),
    plexCloud<Array<{ clientIdentifier?: string; provides?: string; accessToken?: string; owned?: boolean }>>(
      "clients.plex.tv",
      "/api/v2/resources?includeHttps=1",
      clientId,
      token,
    ),
  ]);
  const userId = plexId(user?.id);
  const name = [user?.username, user?.title]
    .find(value => typeof value === "string" && value.trim())
    ?.trim()
    .slice(0, 120);
  const matching = Array.isArray(resources)
    ? resources.filter(
        resource =>
          resource?.clientIdentifier === connection.serverId &&
          typeof resource.provides === "string" &&
          resource.provides.split(",").includes("server"),
      )
    : [];
  const resource = matching.length === 1 ? matching[0] : undefined;
  const serverToken = tokenValue(resource?.accessToken);
  if (!userId || !name || !serverToken)
    throw new Error("This Plex account does not have verified access to the selected server.");
  if (serverToken === connection.apiKey && resource?.owned !== true) {
    throw new Error("Plex did not return a separate listener credential. Check this account's server access.");
  }
  const profile = { userId, name, token: serverToken, clientId };
  // Ignore every connection URL in resources. Credentials only go to the configured PMS.
  const scoped = plexProfileConnection(connection, profile);
  await verifyPlexProfileConnection(scoped);
  try {
    await verifyPlexLibraryAccess(scoped);
  } catch {
    throw new Error("The selected server rejected this Plex account's library access.");
  }
  return profile;
}

export class PlexLinks {
  private readonly challenges = new Map<string, Challenge>();
  private readonly network = new WorkLimit(4, 1);

  async start(binding: Binding): Promise<PlexLinkStart> {
    const key = this.key(binding);
    const now = Date.now();
    for (const [id, challenge] of this.challenges) if (challenge.expires <= now) this.discard(id, challenge);
    const previous = this.challenges.get(key);
    if (previous && (previous.busy || previous.nextCheck > now))
      throw new Error("Wait a moment before starting another Plex link.");
    if (!previous && this.challenges.size >= 48)
      throw new Error("Too many Plex links are in progress. Try again shortly.");
    return this.network.run(binding.session, async () => {
      if (previous) this.discard(key, previous);
      const challenge: Challenge = {
        id: randomUUID(),
        clientId: randomUUID(),
        expires: now + lifetime,
        nextCheck: now,
        busy: true,
      };
      this.challenges.set(key, challenge);
      try {
        const pin = await plexCloud<{ id?: number | string; code?: string; expiresAt?: string }>(
          "plex.tv",
          "/api/v2/pins?strong=true",
          challenge.clientId,
          undefined,
          "POST",
        );
        const id = plexId(pin?.id);
        if (!id || !/^\d{1,24}$/.test(id) || typeof pin.code !== "string" || !/^[\w-]{4,128}$/.test(pin.code))
          throw new Error("Plex returned an invalid sign-in request.");
        challenge.pin = id;
        const expires = Date.parse(pin.expiresAt ?? "");
        if (Number.isFinite(expires)) challenge.expires = Math.min(challenge.expires, expires);
        if (challenge.expires <= Date.now() || this.challenges.get(key) !== challenge)
          throw new Error("This Plex link has expired.");
        challenge.expiryTimer = setTimeout(() => this.discard(key, challenge), challenge.expires - Date.now());
        challenge.expiryTimer.unref();
        const parameters = new URLSearchParams({
          clientID: challenge.clientId,
          code: pin.code,
          "context[device][product]": "HearAlong",
        });
        return { challenge: challenge.id, url: "https://app.plex.tv/auth#?" + parameters };
      } catch (error) {
        this.discard(key, challenge);
        throw error;
      } finally {
        challenge.busy = false;
      }
    });
  }

  async check(binding: Binding, id: unknown): Promise<PlexLinkStatus> {
    const challenge = this.find(binding, id);
    if (challenge.profile) return { status: "verified", profileName: challenge.profile.name };
    if (challenge.busy || challenge.nextCheck > Date.now()) return { status: "pending" };
    return this.network.run(binding.session, async () => {
      challenge.busy = true;
      challenge.nextCheck = Date.now() + 2000;
      try {
        const pin = await plexCloud<{ authToken?: string }>(
          "plex.tv",
          "/api/v2/pins/" + challenge.pin,
          challenge.clientId,
        );
        const token = tokenValue(pin?.authToken);
        if (!token) return { status: "pending" };
        const profile = await verifyCloudProfile(token, challenge.clientId, binding.connection);
        if (this.find(binding, id) !== challenge) throw new Error("This Plex link has expired.");
        challenge.profile = profile;
        return { status: "verified", profileName: profile.name };
      } finally {
        challenge.busy = false;
      }
    });
  }

  commit<T>(binding: Binding, id: unknown, save: (profile: PlexProfile) => T): T {
    const challenge = this.find(binding, id);
    if (!challenge.profile) throw new Error("Complete Plex sign-in and check it before saving listener access.");
    const result = save(challenge.profile);
    this.discard(this.key(binding), challenge);
    return result;
  }

  close(): void {
    for (const [key, challenge] of this.challenges) this.discard(key, challenge);
  }

  private discard(key: string, challenge: Challenge): void {
    clearTimeout(challenge.expiryTimer);
    delete challenge.profile;
    if (this.challenges.get(key) === challenge) this.challenges.delete(key);
  }

  private key({ session, target, connection, revision }: Binding): string {
    if (!session || connection.provider !== "plex" || !connection.serverId)
      throw new Error("Verify and save this Plex server in Connections before linking a profile.");
    return JSON.stringify([session, target, connection.source, revision]);
  }

  private find(binding: Binding, id: unknown): Challenge {
    const challenge = this.challenges.get(this.key(binding));
    if (!challenge?.pin || challenge.id !== id || challenge.expires <= Date.now())
      throw new Error("This Plex link has expired. Start a new link.");
    return challenge;
  }
}
