import { useId } from "react";
import type { EmbyConnectionResult } from "@hearalong/shared";
import { PlexProfileLink } from "./PlexProfileLink.js";

export type Access = "profile" | "device";

export function ListenerAccessFields({ access, onAccess, options, providerName, plex, listenerId, linkVersion, onVerified }: {
  access: Access; onAccess: (value: Access) => void; options: EmbyConnectionResult | null; providerName: string; plex: boolean;
  listenerId?: string; linkVersion?: number; onVerified: (challenge: string) => void;
}) {
  const accessHelpId = useId();
  return <>
    <label className="setup-field">Grant playback access by
      <select aria-describedby={accessHelpId} value={access} onChange={(event) => onAccess(event.target.value === "device" ? "device" : "profile")}>
        <option value="profile">{providerName} profile (recommended)</option><option value="device">Shared playback device</option>
      </select>
    </label>
    <p id={accessHelpId}><strong>{providerName} profile:</strong> Follow that profile across devices and browse only titles it can access. {plex
      ? "Plex sign-in is needed once to verify the profile." : `Linking does not send an approval prompt to the ${providerName} user.`} <strong>Shared playback device:</strong> Listen to anything played on that device, regardless of the {providerName} user, without Browse access.</p>
    {plex && access === "profile" ? <PlexProfileLink key={linkVersion} listenerId={listenerId} onVerified={onVerified} />
      : <label className="setup-field">{access === "profile" ? `${providerName} profile` : "Shared playback device"}
      <select key={access} name="playbackGrant" defaultValue="" required>
        <option value="" disabled>Choose {access === "profile" ? "a profile" : "a device"}</option>
        {(access === "profile" ? options?.users : options?.devices.filter((option) => option.shareable))?.map((option) =>
          <option key={option.id} value={option.id}>{option.name}</option>)}
      </select>
    </label>}
  </>;
}
