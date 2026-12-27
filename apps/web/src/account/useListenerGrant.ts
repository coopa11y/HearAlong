import { useState } from "react";
import type { MediaConnectionResult } from "@hearalong/shared";
import type { Access } from "./ListenerAccessFields.js";

/** Create and relink use the same choices. A Plex verification belongs to one
 * profile selection; changing the grant type invalidates the challenge. */
export function useListenerGrant(plex: boolean, options: MediaConnectionResult | null, initial: Access) {
  const [access, setAccess] = useState(initial);
  const [challenge, setChallenge] = useState("");
  const [linkVersion, setLinkVersion] = useState(0);
  const devices = access === "device";
  const verify = plex && !devices;
  const choices = devices ? options?.devices : options?.users;
  const blocked = verify ? !challenge : !choices?.some(item => !devices || item.listenerEligible);

  function reset(next: Access = access) {
    setChallenge("");
    setAccess(next);
    setLinkVersion(version => version + 1);
  }
  function selected(fields: FormData) {
    if (verify && challenge) return { plexLinkChallenge: challenge };
    const value = fields.get("playbackGrant");
    const choice = choices?.find(item => item.id === value);
    if (verify || !choice || (devices && !choice.listenerEligible)) {
      throw new Error(devices ? "Choose an eligible playback device." : "Choose an available profile.");
    }
    return devices ? { embyDeviceId: choice.id } : { embyUserId: choice.id };
  }
  return {
    blocked,
    selected,
    reset,
    fields: { access, onAccess: reset, options, plex, linkVersion, onVerified: setChallenge },
  };
}
