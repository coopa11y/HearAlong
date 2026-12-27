import { useContext, useId, useState } from "react";
import {
  mediaProviderName,
  providerCapabilities,
  type MediaConnectionResult,
  type MediaProvider,
  type SetupStatus,
} from "@hearalong/shared";
import { choiceLabels } from "./accessChoices.js";
import { useSettingsSave } from "./useSettingsSave.js";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { SettingsFormContext } from "./SettingsFormContext.js";

export function AccessStep({
  provider,
  options,
  initialUserId,
  initialAllowAll,
  initialDevices,
  unavailable = false,
  serverId,
  onComplete,
}: {
  provider?: MediaProvider | undefined;
  options: MediaConnectionResult;
  initialUserId: string;
  initialAllowAll: boolean;
  initialDevices: string[];
  unavailable?: boolean;
  serverId?: string | undefined;
  onComplete: (status: SetupStatus) => void;
}) {
  const providerName = mediaProviderName(provider);
  const tokenLibrary = providerCapabilities[provider ?? "emby"].libraryAccess === "token";
  const profilesHint = useId();
  const defaultUserId = initialUserId || options.users[0]?.id || "";
  const [userId, setUserId] = useState(defaultUserId);
  const [allowAll, setAllowAll] = useState(initialAllowAll);
  const selectable = options.devices.filter(device => device.shareable === true);
  const [devices, setDevices] = useState(initialDevices);
  const labels = choiceLabels(options.devices, "device");
  const profiles = choiceLabels(options.users, "profile");
  const missing = devices.filter(id => !selectable.some(option => option.id === id));
  const blocked = unavailable || !profiles.has(userId) || (!allowAll && missing.length > 0);
  const save = useSettingsSave(async () => {
    onComplete(await setupApi.access(userId, allowAll, allowAll ? [] : devices, serverId));
  }, blocked);
  const settings = useContext(SettingsFormContext);

  function toggleDevice(id: string) {
    setDevices(current => (current.includes(id) ? current.filter(value => value !== id) : [...current, id]));
  }

  return (
    <form {...save.form}>
      {!settings ? <h2>Choose users and devices</h2> : null}
      <p className="setup-intro">
        {tokenLibrary
          ? "HearAlong uses the libraries visible to this Plex token. Select which playback devices it may follow."
          : `Select the ${providerName} profile HearAlong uses for media access and the playback devices it may follow.`}
      </p>
      <fieldset className="setup-choice-list" aria-describedby={profilesHint}>
        <legend>{tokenLibrary ? `${providerName} library access` : `${providerName} profile`}</legend>
        <p id={profilesHint} className="field-hint">
          {tokenLibrary
            ? "The server token defines the shared index. Linked listeners only see titles their own Plex account can access."
            : "This profile controls which media HearAlong can see."}
        </p>
        {options.users.map(user => (
          <label key={user.id}>
            <input
              type="radio"
              name="emby-user"
              value={user.id}
              checked={userId === user.id}
              onChange={() => setUserId(user.id)}
            />{" "}
            <span>{profiles.get(user.id)}</span>
          </label>
        ))}
        {userId && !profiles.has(userId) ? (
          <p className="setup-error">The selected profile is unavailable. Choose another profile before saving.</p>
        ) : null}
        {options.users.length === 0 ? <p>No {providerName} profiles were reported.</p> : null}
      </fieldset>
      <fieldset className="setup-choice-list">
        <legend>Playback devices</legend>
        <label>
          <input type="checkbox" checked={allowAll} onChange={event => setAllowAll(event.target.checked)} />{" "}
          <span>Allow every {providerName} playback device</span>
        </label>
        {!allowAll ? (
          <p>Only selected devices can be followed. With none selected, playback access is blocked.</p>
        ) : null}
        {!allowAll
          ? selectable.map(device => (
              <label key={device.id}>
                <input type="checkbox" checked={devices.includes(device.id)} onChange={() => toggleDevice(device.id)} />{" "}
                <span>{labels.get(device.id)}</span>
              </label>
            ))
          : null}
        {!allowAll && missing.length ? (
          <>
            <p className="setup-error">
              Unavailable devices cannot be saved. Reconnect them and reopen this server or uncheck each one to remove
              it.
            </p>
            {missing.map((id, index) => (
              <label key={id}>
                <input type="checkbox" checked onChange={() => toggleDevice(id)} />
                <span>{labels.get(id) ?? `Saved device ${index + 1}`} (unavailable)</span>
              </label>
            ))}
          </>
        ) : null}
        {!allowAll && selectable.length === 0 ? (
          <p>
            No devices with a stable ID were reported. Start playback in {providerName} and reload this page, or allow
            every device.
          </p>
        ) : null}
      </fieldset>
      <StepError message={save.error} />
      <SetupActions
        {...save.actions}
        reset={{
          section: "profiles and devices",
          restore: () => {
            setUserId(defaultUserId);
            setAllowAll(initialAllowAll);
            setDevices(initialDevices);
            save.reset();
          },
        }}
      />
    </form>
  );
}
