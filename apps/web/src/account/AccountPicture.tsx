import { useId, useRef, useState, type FormEvent } from "react";
import { setupApi } from "../api/setupApi.js";
import { StepError } from "../setup/SetupShell.js";
import { ResetChanges } from "../setup/ResetChanges.js";
import { pictureTypes, profilePicture } from "./profilePicture.js";
import { PendingButton } from "../components/PendingButton.js";

export function AccountPicture({
  version,
  onChange,
}: {
  version: string | undefined;
  onChange: (version?: string) => void;
}) {
  const description = useId();
  const field = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState(false);
  const [operation, setOperation] = useState<"save" | "remove">();
  const busy = Boolean(operation);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = field.current?.files?.[0];
    if (busy || !file) return;
    setOperation("save");
    setNotice("");
    setError("");
    try {
      const picture = await profilePicture(file);
      // Do not start an upload under a different session if the account view
      // was removed while the image was being decoded.
      if (!field.current?.isConnected) return;
      const saved = await setupApi.saveAvatar(picture);
      if (field.current) field.current.value = "";
      setSelected(false);
      setNotice("Profile picture saved.");
      onChange(saved.version);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save your picture.");
    } finally {
      setOperation(undefined);
    }
  }

  async function remove(button: HTMLButtonElement) {
    if (busy) return;
    setOperation("remove");
    setNotice("");
    setError("");
    try {
      await setupApi.removeAvatar();
      if (document.activeElement === button) field.current?.focus();
      setNotice("Profile picture removed. The default icon is in use.");
      onChange();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not remove your picture.");
    } finally {
      setOperation(undefined);
    }
  }

  return (
    <form
      className="account-picture"
      data-settings-draft={busy ? "saving" : selected ? "dirty" : undefined}
      onSubmit={event => void save(event)}
    >
      <p>
        {version
          ? "Your profile picture replaces the default icon in the header."
          : "You’re using the default account icon."}
      </p>
      <p className="settings-lead" id={description}>
        Optional. Choose a PNG, JPEG, or WebP up to 8 MB. HearAlong crops it to a square and keeps only the resized
        picture.
      </p>
      <label className="setup-field">
        <span>Choose profile picture</span>
        <input
          type="file"
          disabled={operation === "save"}
          ref={field}
          accept={pictureTypes.join(",")}
          aria-describedby={description}
          onChange={event => {
            setSelected(Boolean(event.currentTarget.files?.length));
            setNotice("");
            setError("");
          }}
        />
      </label>
      <div className="account-picture-actions">
        <PendingButton
          type="submit"
          className="setup-secondary"
          blocked={!selected || busy}
          pending={operation === "save"}
          pendingLabel="Saving profile picture…"
        >
          Save profile picture
        </PendingButton>
        <ResetChanges
          disabled={!selected || busy}
          draft={{
            section: "profile picture selection",
            restore: () => {
              if (field.current) field.current.value = "";
              setSelected(false);
              setError("");
              setNotice("");
            },
          }}
        />
        {version ? (
          <PendingButton
            className="setup-secondary"
            blocked={busy}
            pending={operation === "remove"}
            pendingLabel="Removing picture…"
            onClick={event => void remove(event.currentTarget)}
          >
            Remove profile picture
          </PendingButton>
        ) : null}
      </div>
      <StepError message={error} />
      <p role="status">{notice}</p>
    </form>
  );
}
