import { useContext, useId, useState, type FormEvent } from "react";
import { mediaProviderName, type EmbyConnectionResult, type MediaProvider, type SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { SettingsFormContext } from "./SettingsFormContext.js";

export function AccessStep({ provider, options, initialUserId, initialAllowAll, initialDevices, serverId, onComplete }: {
  provider?: MediaProvider | undefined;
  options: EmbyConnectionResult;
  initialUserId: string;
  initialAllowAll: boolean;
  initialDevices: string[];
  serverId?: string | undefined;
  onComplete: (status: SetupStatus) => void;
}) {
  const providerName = mediaProviderName(provider);
  const profilesHint = useId();
  const defaultUserId = options.users.find(({ id }) => id === initialUserId)?.id ?? options.users[0]?.id ?? "";
  const [userId, setUserId] = useState(defaultUserId);
  const [allowAll, setAllowAll] = useState(initialAllowAll);
  const selectable = options.devices.filter((device) => device.shareable === true);
  const [devices, setDevices] = useState(initialDevices);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [saved, setSaved] = useState(false);
  const settings = useContext(SettingsFormContext);

  function toggleDevice(id: string) {
    setDevices((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !userId) return;
    setBusy(true);
    setError(null);
    try {
      const next = await setupApi.access(userId, allowAll, devices, serverId);
      setSaved(true);
      onComplete(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "User and device access could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} onChange={() => setSaved(false)}>
      {!settings ? <h2>Choose users and devices</h2> : null}
      <p className="setup-intro">{provider === "plex" ? "HearAlong uses the libraries visible to this Plex token. Select which playback devices it may follow."
        : `Select the ${providerName} profile HearAlong uses for media access and the playback devices it may follow.`}</p>
      <fieldset className="setup-choice-list" aria-describedby={profilesHint}><legend>{provider === "plex" ? "Plex library access" : `${providerName} profile`}</legend>
        <p id={profilesHint} className="field-hint">{provider === "plex" ? "The server token defines the shared index. Linked listeners only see titles their own Plex account can access." : "This profile controls which media HearAlong can see."}</p>
        {options.users.map((user) => <label key={user.id}><input type="radio" name="emby-user" value={user.id} checked={userId === user.id} onChange={() => setUserId(user.id)} /> <span>{user.name}</span></label>)}
        {options.users.length === 0 ? <p>No {providerName} profiles were reported.</p> : null}
      </fieldset>
      <fieldset className="setup-choice-list"><legend>Playback devices</legend>
        <label><input type="checkbox" checked={allowAll} onChange={(event) => setAllowAll(event.target.checked)} /> <span>Allow every {providerName} playback device</span></label>
        {!allowAll ? <p>Only selected devices can be followed. With none selected, playback access is blocked.</p> : null}
        {!allowAll ? selectable.map((device) => <label key={device.id}><input type="checkbox" checked={devices.includes(device.id)} onChange={() => toggleDevice(device.id)} /> <span>{device.name}{selectable.some((other) => other.name === device.name && other.id !== device.id) ? ` (device ${device.id})` : ""}</span></label>) : null}
        {!allowAll && selectable.length === 0 ? <p>No devices with a stable ID were reported. Start playback in {providerName} and reload this page, or allow every device.</p> : null}
      </fieldset>
      <StepError message={error} />
      <SetupActions busy={busy} blocked={!userId} saved={saved} reset={{ section: "profiles and devices", restore: () => {
        setUserId(defaultUserId); setAllowAll(initialAllowAll); setDevices(initialDevices); setSaved(false); setError(null);
      } }} />
    </form>
  );
}
